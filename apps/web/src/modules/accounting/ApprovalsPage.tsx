import { useEffect, useState } from "react";
import { InvoiceSendPreview } from "./PdfPreview";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ChevronDown, Search, ChevronLeft, ChevronRight, ExternalLink, FileSpreadsheet, FileText, Pencil, Plus, RefreshCw, RotateCcw, Trash2, X } from "lucide-react";
import { api } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { addDays, fmtDate, money, mondayOf, todayISO, useL, useLocale } from "../../lib/l";
import { Chip, Empty, errMsg, FormDialog, Tabs, type FieldDef } from "../../components/kit";
import { Modal, PageHeader } from "../../components/ui";
import { viewLabel } from "./InvoiceDialog";
import { ToInvoice } from "./ToInvoice";
import { DraftInvoices } from "./DraftInvoices";
import { QbBadge, QbSyncButton, useQbSync } from "./QbSync";
import TaskDialog from "../tasks/TaskDialog";

interface Item { id: string; clientId: string; clientName: string; clientType?: "individual" | "business"; contractId: string | null; contractName: string | null; source: string; description: string; quantity: number; unitPrice: number; status: string; excludedReason: string; workDate: string | null; createdByName: string | null; taskId?: string | null; taskTitle?: string | null; invoiceId?: string | null; invoiceNumber?: string | null; invoiceQbId?: string | null; invoiceQbError?: string | null; invoiceStatus?: string | null; invoiceTotal?: number | string | null; invoiceDueDate?: string | null; invoicePaidCents?: number | string | null }
interface PayInfo { view: "draft" | "open" | "overdue" | "partial" | "paid"; balance: number }
/** Payment status of the invoice behind a line (same rules as the invoice list). */
function payInfo(i: Item): PayInfo {
  const total = Number(i.invoiceTotal ?? 0), paid = Number(i.invoicePaidCents ?? 0) / 100;
  const balance = Math.max(0, Math.round((total - paid) * 100) / 100);
  if (i.invoiceStatus === "draft") return { view: "draft", balance };
  if (paid > 0 && balance === 0) return { view: "paid", balance };
  if (paid > 0) return { view: "partial", balance };
  return { view: i.invoiceDueDate && String(i.invoiceDueDate).slice(0, 10) < todayISO() ? "overdue" : "open", balance };
}
type Summary = Record<"pending" | "approved" | "excluded" | "invoiced", { count: number; total: number }>;
type Period = "day" | "week" | "month" | "custom";
const OPEN_KEY = "hexa.approvals.opened";
const readOpen = (): string[] => { try { return JSON.parse(sessionStorage.getItem(OPEN_KEY) ?? "[]"); } catch { return []; } };
const eom = (s: string) => { const d = new Date(`${s.slice(0, 7)}-01T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + 1); d.setUTCDate(0); return d.toISOString().slice(0, 10); };

/** The time frame (day, week, month or custom) limits every list and count, and the invoices made from it. */
function useFrame() {
  const [sp, setSp] = useSearchParams();
  const period = (sp.get("period") as Period) ?? "month";
  const anchor = sp.get("at") ?? todayISO();
  const range = period === "day" ? { from: anchor, to: anchor } : period === "week" ? { from: mondayOf(anchor), to: addDays(mondayOf(anchor), 6) }
    : period === "month" ? { from: `${anchor.slice(0, 7)}-01`, to: eom(anchor) } : { from: sp.get("from") ?? `${anchor.slice(0, 7)}-01`, to: sp.get("to") ?? todayISO() };
  const set = (patch: Record<string, string | null>) => { const n = new URLSearchParams(sp); for (const [k, v] of Object.entries(patch)) { if (v === null) n.delete(k); else n.set(k, v); } setSp(n, { replace: true }); };
  const shift = (dir: number) => {
    if (period === "day") set({ at: addDays(anchor, dir) }); else if (period === "week") set({ at: addDays(anchor, 7 * dir) });
    else if (period === "month") { const d = new Date(`${anchor.slice(0, 7)}-15T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + dir); set({ at: d.toISOString().slice(0, 10) }); }
  };
  return { period, range, set, shift, tab: (["approved", "invoiced"].includes(sp.get("tab") ?? "") ? sp.get("tab") : "pending") as "pending" | "approved" | "invoiced" };
}

const SEGMENT_KEY = "hexa.approvals.segment";
function useDebounced<T>(v: T, ms: number): T { const [d, setD] = useState(v); useEffect(() => { const t = setTimeout(() => setD(v), ms); return () => clearTimeout(t); }, [v, ms]); return d; }

export default function ApprovalsPage() {
  const l = useL();
  const loc = useLocale();
  const { can } = useAuth();
  const qc = useQueryClient();
  const f = useFrame();
  const [sel, setSel] = useState<string[]>([]);
  const [opened, setOpened] = useState<string[]>(readOpen);
  const [adding, setAdding] = useState(false);
  const [invoicing, setInvoicing] = useState<null | { mode: "send" | "draft"; itemIds?: string[] }>(null);
  const [task, setTask] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string[] | null>(null);
  const [msg, setMsg] = useState("");
  const [error, setError] = useState("");
  const [taskType, setTaskType] = useState<"" | "standard" | "impot">(""); // work of ordinary tasks or of tax-return (impôt) tasks
  const { from, to } = f.range;
  // Search + client type (personal / business): shared by the three tabs and applied by the server, so counts and totals match the lists. The segment is remembered.
  const [search, setSearch] = useState("");
  const [segment, setSegmentState] = useState<"" | "individual" | "business">(() => { try { const v = localStorage.getItem(SEGMENT_KEY); return v === "individual" || v === "business" ? v : ""; } catch { return ""; } });
  const setSegment = (v: "" | "individual" | "business") => { setSegmentState(v); setSel([]); try { if (v) localStorage.setItem(SEGMENT_KEY, v); else localStorage.removeItem(SEGMENT_KEY); } catch { /* ignore */ } };
  const term = useDebounced(search.trim(), 300);
  const extra = `${taskType ? `&taskType=${taskType}` : ""}${segment ? `&clientType=${segment}` : ""}${term ? `&search=${encodeURIComponent(term)}` : ""}`;
  const q = useQuery({ queryKey: ["billing-items", f.tab, from, to, taskType, segment, term], queryFn: () => api<Item[]>(`/api/accounting/billing-items?status=${f.tab}&from=${from}&to=${to}${extra}`) });
  const sum = useQuery({ queryKey: ["billing-summary", from, to, taskType, segment, term], queryFn: () => api<Summary>(`/api/accounting/billing-items/summary?from=${from}&to=${to}${extra}`) });
  const manage = can("accounting.approvals.manage");
  const qbSync = useQbSync();
  /** The invoices behind the listed (invoiced) lines: one entry per invoice, never per line. */
  const invoicesOf = (items: Item[]) => { const m = new Map<string, { id: string; number: string; quickbooksId: string | null; quickbooksError: string; pay: PayInfo }>(); for (const i of items) if (i.invoiceId && !m.has(i.invoiceId)) m.set(i.invoiceId, { id: i.invoiceId, number: i.invoiceNumber ?? "", quickbooksId: i.invoiceQbId ?? null, quickbooksError: i.invoiceQbError ?? "", pay: payInfo(i) }); return [...m.values()]; };
  const rows = q.data ?? [];
  const refresh = async () => { await qc.invalidateQueries({ queryKey: ["billing-items"] }); await qc.invalidateQueries({ queryKey: ["billing-summary"] }); setSel([]); };
  const run = async (fn: () => Promise<unknown>) => { try { setError(""); await fn(); await refresh(); } catch (e) { setError(errMsg(e)); } };
  const decide = (ids: string[], decision: "approve" | "exclude" | "restore", reason?: "billed" | "aside") => run(() => api("/api/accounting/billing-items/decision", { body: { ids, decision, reason } }));
  /** Asks to type the number of lines, then deletes the unbilled ones (the time itself stays in the timesheet). Invoiced lines are refused by the server and reported. */
  const remove = async (ids: string[]) => { if (ids.length) { setMsg(""); setDeleting(ids); } };
  const patch = (id: string, body: object) => run(() => api(`/api/accounting/billing-items/${id}`, { method: "PATCH", body }));
  const tot = (x: Item) => x.quantity * x.unitPrice;

  // client -> contract -> lines
  const clients = [...new Set(rows.map((r) => r.clientId))].map((id) => {
    const items = rows.filter((r) => r.clientId === id);
    const contracts = [...new Set(items.map((i) => i.contractId ?? ""))].map((cid) => ({ id: cid, name: cid ? items.find((i) => i.contractId === cid)!.contractName ?? "" : "", items: items.filter((i) => (i.contractId ?? "") === cid) }));
    return { id, name: items[0]!.clientName, items, contracts };
  });
  const save = (n: string[]) => { setOpened(n); try { sessionStorage.setItem(OPEN_KEY, JSON.stringify(n)); } catch { /* ignore */ } };
  const toggle = (k: string) => save(opened.includes(k) ? opened.filter((x) => x !== k) : [...opened, k]);
  const pick = (ids: string[], on: boolean) => setSel((s) => (on ? [...new Set([...s, ...ids])] : s.filter((x) => !ids.includes(x))));
  const selTotal = rows.filter((r) => sel.includes(r.id)).reduce((a, r) => a + tot(r), 0);
  const fields: FieldDef[] = [{ name: "clientId", label: ["Client", "Client"], type: "client", required: true }, { name: "description", label: ["Description", "Description"], required: true, span: 2 }, { name: "quantity", label: ["Quantité", "Quantity"], type: "number", step: "0.01", required: true }, { name: "unitPrice", label: ["Prix unitaire", "Unit price"], type: "number", step: "0.01", required: true }, { name: "workDate", label: ["Date du travail", "Work date"], type: "date" }];
  const periodLabel = f.period === "custom" ? `${fmtDate(from, loc)} → ${fmtDate(to, loc)}` : f.period === "day" ? fmtDate(from, loc) : f.period === "week" ? `${fmtDate(from, loc)} → ${fmtDate(to, loc)}` : new Date(`${from}T12:00:00`).toLocaleDateString(loc, { month: "long", year: "numeric" });
  const tabs = (["pending", "approved", "invoiced"] as const).map((k) => ({ key: k, label: `${{ pending: l("À approuver", "To approve"), approved: l("À facturer", "To invoice"), invoiced: l("Facturé", "Invoiced") }[k]} (${sum.data?.[k].count ?? 0})` }));

  return (
    <>
      <PageHeader title={l("Travail à facturer", "Work to bill")} subtitle={l("Approuvez le travail de la période, puis facturez-le", "Approve the period's work, then invoice it")}
        actions={<div className="flex flex-wrap gap-2">
          {manage && <button className="btn" onClick={() => void run(async () => { const r = await api<{ created: number }>("/api/clients/contracts/refresh-billing", { method: "POST" }); setMsg(l(`${r.created} ligne(s) de contrat ajoutée(s).`, `${r.created} contract line(s) added.`)); })}><RefreshCw size={15} />{l("Rafraîchir", "Refresh")}</button>}
          {manage && <button className="btn" onClick={() => setAdding(true)}><Plus size={15} />{l("Ligne manuelle", "Manual line")}</button>}
          {manage && <Link className="btn" to="/accounting/time-import"><FileSpreadsheet size={15} />{l("Importer du temps (Excel)", "Import time (Excel)")}</Link>}
</div>} />

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="relative min-w-[200px] flex-1"><Search size={15} className="pointer-events-none absolute left-3 top-3 text-muted" /><input className="input !pl-9" type="search" placeholder={l("Rechercher un client, une tâche, une description…", "Search a client, task, description…")} aria-label={l("Rechercher", "Search")} value={search} onChange={(e) => setSearch(e.target.value)} /></div>
        <Tabs tabs={[{ key: "", label: l("Tous", "All") }, { key: "individual", label: l("Personnel", "Personal") }, { key: "business", label: l("Commercial", "Business") }]} value={segment} onChange={(v) => setSegment(v as typeof segment)} />
      </div>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Tabs tabs={[{ key: "day", label: l("Jour", "Day") }, { key: "week", label: l("Semaine", "Week") }, { key: "month", label: l("Mois", "Month") }, { key: "custom", label: l("Personnalisé", "Custom") }]} value={f.period} onChange={(p) => f.set({ period: p, at: f.period === "custom" ? todayISO() : null, from: null, to: null })} />
        {f.period !== "custom" ? (<><button className="btn !p-2" onClick={() => f.shift(-1)} aria-label="prev"><ChevronLeft size={16} /></button><div className="glass-flat px-4 py-2 text-sm font-medium capitalize">{periodLabel}</div><button className="btn !p-2" onClick={() => f.shift(1)} aria-label="next"><ChevronRight size={16} /></button><button className="btn" onClick={() => f.set({ at: todayISO() })}>{l("Aujourd'hui", "Today")}</button></>)
          : (<><input className="input !w-auto" type="date" value={from} onChange={(e) => f.set({ from: e.target.value, to })} /><span className="text-muted">→</span><input className="input !w-auto" type="date" value={to} onChange={(e) => f.set({ from, to: e.target.value })} /></>)}
        <select className="input !w-auto" value={taskType} onChange={(e) => { setTaskType(e.target.value as typeof taskType); setSel([]); }} aria-label={l("Type de tâche", "Task type")}>
          <option value="">{l("Tous les types de tâche", "All task types")}</option><option value="standard">{l("Tâches standard", "Standard tasks")}</option><option value="impot">{l("Tâches d'impôt", "Tax tasks")}</option>
        </select>
      </div>
      <Tabs tabs={tabs} value={f.tab} onChange={(t) => { f.set({ tab: t }); setSel([]); }} />
      {f.tab === "approved" ? (<>
        {msg && <p role="status" className="mb-3 text-sm text-muted">{msg}</p>}
        {error && <p role="alert" className="mb-3 text-sm text-danger">{error}</p>}
        <DraftInvoices onChanged={refresh} />
        <ToInvoice rows={rows} from={from} to={to} manage={manage} onDelete={remove} canInvoice={can("accounting.invoices.edit", "accounting.invoices.manage")} onBulk={() => setInvoicing({ mode: "send" })} onDone={refresh} />
      </>) : (<>
      <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
        <span className="text-muted">{l("Total de l'onglet", "Tab total")}: <b className="text-white">{money(sum.data?.[f.tab].total, loc)}</b></span><div className="flex-1" />
        {f.tab === "invoiced" && <QbSyncButton sync={qbSync} ids={invoicesOf(rows).map((x) => x.id)} />}
        <button className="btn" onClick={() => save(opened.length ? [] : clients.flatMap((c) => [c.id, ...c.contracts.map((k) => `${c.id}:${k.id}`)]))}>{opened.length ? l("Tout réduire", "Collapse all") : l("Tout ouvrir", "Expand all")}</button>
        <button className="btn" onClick={() => pick(rows.map((r) => r.id), sel.length !== rows.length)}>{sel.length === rows.length && rows.length ? l("Tout désélectionner", "Select none") : l("Tout sélectionner", "Select all")}</button>
      </div>
      {msg && <p role="status" className="mb-3 text-sm text-muted">{msg}</p>}
      {error && <p role="alert" className="mb-3 text-sm text-danger">{error}</p>}
      {manage && sel.length > 0 && f.tab !== "invoiced" && (
        <div className="glass mb-3 flex flex-wrap items-center gap-2 p-3 text-sm"><span>{sel.length} {l("sélectionné(s)", "selected")} · {money(selTotal, loc)}</span>
          {<button className="btn" onClick={() => void decide(sel, "approve")}><Check size={14} color="var(--ok)" />{l("Approuver", "Approve")}</button>}
          {f.tab !== "pending" && <button className="btn" onClick={() => void decide(sel, "restore")}><RotateCcw size={14} />{l("Remettre à approuver", "Back to approve")}</button>}
          <button className="btn btn-danger" onClick={() => void remove(sel)}><Trash2 size={14} />{l("Supprimer", "Delete")} ({sel.length})</button></div>)}

      {!clients.length ? <div className="glass"><Empty>{l("Rien dans cette période.", "Nothing in this period.")}</Empty></div> : (
        <div className="space-y-3">{clients.map((c) => {
          const open = opened.includes(c.id);
          const ids = c.items.map((i) => i.id);
          return (
            <section key={c.id} className="glass p-2">
              <div className="flex items-center gap-2 px-2 py-2">
                {manage && f.tab !== "invoiced" && <input type="checkbox" className="h-4 w-4 accent-[var(--brand)]" checked={ids.every((i) => sel.includes(i))} onChange={(e) => pick(ids, e.target.checked)} aria-label="select client" />}
                <button className="flex flex-1 items-center gap-2 text-left" onClick={() => toggle(c.id)} aria-expanded={open}>{open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}<span className="font-medium">{c.name}</span></button>
                {f.tab === "invoiced" && <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">{invoicesOf(c.items).map((v) => <span key={v.id} className="inline-flex flex-wrap items-center gap-1"><Link className="text-muted hover:underline" to={`/accounting/invoices?open=${v.id}`}>#{v.number}</Link><Chip tone={v.pay.view === "paid" ? "ok" : v.pay.view === "overdue" ? "danger" : v.pay.view === "partial" ? "warn" : "off"}>{v.pay.view === "open" ? l("Impayée", "Unpaid") : viewLabel(v.pay.view, l)}</Chip>{v.pay.view !== "paid" && v.pay.view !== "draft" && <span className="text-muted">{money(v.pay.balance, loc)}</span>}<QbBadge row={v} sync={qbSync} compact /></span>)}<Link className="text-[var(--brand)] hover:underline" to="/accounting/invoices">{l("Voir les factures", "View invoices")}</Link></span>}
                <span className="text-xs text-muted">{c.items.length} {l("ligne(s)", "line(s)")}</span><span className="text-sm font-medium">{money(c.items.reduce((a, i) => a + tot(i), 0), loc)}</span>
              </div>
              {open && c.contracts.map((k) => {
                const key = `${c.id}:${k.id}`;
                const kopen = !k.id || opened.includes(key);
                return (
                  <div key={key} className="ml-4 border-l border-white/10 pl-3">
                    {k.id && <button className="flex w-full items-center gap-2 py-1.5 text-left text-sm text-muted" onClick={() => toggle(key)}>{kopen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}{k.name}<span className="ml-auto text-xs">{k.items.length} · {money(k.items.reduce((a, i) => a + tot(i), 0), loc)}</span></button>}
                    {kopen && (
                      <div className="overflow-x-auto"><table className="grid"><thead><tr>{manage && f.tab !== "invoiced" && <th style={{ width: 32 }} />}<th>{l("Date", "Date")}</th><th>{l("Description", "Description")}</th><th>{l("Employé", "Employee")}</th><th>{l("Qté", "Qty")}</th><th>{l("Prix unitaire", "Unit price")}</th><th>{l("Montant", "Amount")}</th><th /></tr></thead>
                        <tbody>{k.items.map((i) => {
                          const editable = manage && f.tab !== "invoiced";
                          return (
                            <tr key={i.id}>{manage && f.tab !== "invoiced" && <td><input type="checkbox" className="h-4 w-4 accent-[var(--brand)]" checked={sel.includes(i.id)} onChange={(e) => pick([i.id], e.target.checked)} aria-label="select" /></td>}
                              <td className="whitespace-nowrap text-muted">{fmtDate(i.workDate, loc)}</td>
                              <td>{i.taskId && !editable ? <button className="text-left hover:underline" onClick={() => setTask(i.taskId!)}>{i.description}</button> : <EditCell value={i.description} editable={editable} onSave={(v) => patch(i.id, { description: v })} />} {i.taskId && <TaskLink id={i.taskId} title={i.taskTitle} onOpen={setTask} />} <Chip>{i.source}</Chip>{i.excludedReason && i.status === "excluded" && <> <Chip tone="warn">{i.excludedReason === "billed" ? l("Déjà facturé", "Already invoiced") : l("Mis de côté", "Set aside")}</Chip></>}</td>
                              <td className="whitespace-nowrap text-xs text-muted">{i.createdByName || "—"}</td>
                              <td><EditCell value={String(i.quantity)} number editable={editable} onSave={(v) => patch(i.id, { quantity: Number(v) })} /></td>
                              <td><EditCell value={String(i.unitPrice)} number format={(v) => money(Number(v), loc)} editable={editable} onSave={(v) => patch(i.id, { unitPrice: Number(v) })} /></td>
                              <td>{money(tot(i), loc)}</td>
                              <td className="whitespace-nowrap text-right">{editable && <>
                                {f.tab === "pending" && <button className="btn !p-1.5" onClick={() => void decide([i.id], "approve")} aria-label="approve"><Check size={14} color="var(--ok)" /></button>}{" "}
                                
                                {f.tab !== "pending" && <button className="btn !p-1.5" onClick={() => void decide([i.id], "restore")} aria-label="restore"><RotateCcw size={14} /></button>}{" "}
                                <button className="btn btn-danger !p-1.5" onClick={() => void remove([i.id])} aria-label={l("Supprimer", "Delete")} title={l("Supprimer", "Delete")}><Trash2 size={14} /></button></>}</td></tr>);
                        })}</tbody></table></div>)}
                  </div>);
              })}
            </section>);
        })}</div>)}
      </>)}

      {adding && <FormDialog title={l("Ligne à facturer", "Line to bill")} fields={fields} initial={{ quantity: 1, unitPrice: 0, workDate: from <= todayISO() && todayISO() <= to ? todayISO() : from }} onSubmit={async (v) => { await api("/api/accounting/billing-items", { body: { clientId: v.clientId, description: v.description, quantity: Number(v.quantity), unitPrice: Number(v.unitPrice), workDate: v.workDate || null } }); await refresh(); }} onClose={() => setAdding(false)} />}
      {deleting && <DeleteLinesDialog ids={deleting} hasTime={rows.some((r) => deleting.includes(r.id) && r.source === "time")} onClose={() => setDeleting(null)} onDone={async (m) => { setMsg(m); setDeleting(null); await refresh(); }} />}
      {task && <TaskDialog taskId={task} onClose={() => { setTask(null); void refresh(); }} />}
      {invoicing && <ItemsToInvoice mode={invoicing.mode} itemIds={invoicing.itemIds} from={from} to={to} onClose={() => setInvoicing(null)} onDone={refresh} />}
    </>
  );
}

/** « Vous allez supprimer N lignes. Tapez N pour confirmer »: the button stays off until the typed number is exactly the number of ticked lines. */
function DeleteLinesDialog({ ids, hasTime, onClose, onDone }: { ids: string[]; hasTime: boolean; onClose: () => void; onDone: (msg: string) => Promise<unknown> }) {
  const l = useL();
  const n = ids.length;
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const ok = typed.trim() === String(n);
  const go = async () => {
    if (!ok || busy) return;
    setBusy(true); setError("");
    try {
      const r = await api<{ deleted: number; refused?: { id: string; reason: string }[] }>("/api/accounting/billing-items", { method: "DELETE", body: { ids, partial: true } });
      const refused = r.refused ?? [];
      const why = (x: string) => x === "billing_item_invoiced" ? l("déjà facturées ou liées à une facture", "already invoiced or linked to an invoice") : x === "not_found" ? l("introuvables ou déjà supprimées", "not found or already deleted") : x;
      const reasons = [...new Set(refused.map((x) => x.reason))].map(why).join(", ");
      await onDone(l(`${r.deleted} ligne(s) supprimée(s)${refused.length ? `, ${refused.length} refusée(s) : ${reasons}` : ""}.`, `${r.deleted} line(s) deleted${refused.length ? `, ${refused.length} refused: ${reasons}` : ""}.`));
    } catch (e) { setError(errMsg(e)); setBusy(false); }
  };
  return (
    <Modal title={l("Supprimer des lignes", "Delete lines")} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); void go(); }} className="space-y-3 text-sm">
        <p>{l(`Vous allez supprimer ${n} ligne(s). Tapez ${n} pour confirmer.`, `You are about to delete ${n} line(s). Type ${n} to confirm.`)}</p>
        <p className="text-xs text-muted">{l("Elles ne réapparaîtront pas.", "They will not come back.")}{hasTime && ` ${l("Le temps saisi n'est pas supprimé : il reste dans la feuille de temps et les rapports.", "The logged time is not deleted: it stays in the timesheet and in the reports.")}`} {l("Les lignes déjà facturées sont refusées.", "Lines already invoiced are refused.")}</p>
        <input className="input" inputMode="numeric" autoFocus value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={String(n)} aria-label={l("Nombre de lignes", "Number of lines")} />
        {error && <p role="alert" className="text-danger">{error}</p>}
        <div className="flex justify-end gap-2"><button type="button" className="btn" onClick={onClose}>{l("Annuler", "Cancel")}</button><button type="submit" className="btn btn-danger" disabled={!ok || busy}><Trash2 size={14} />{l("Supprimer", "Delete")} ({n})</button></div>
      </form>
    </Modal>
  );
}

/** Small chip on a time line: opens the task this time belongs to. */
export function TaskLink({ id, title, onOpen }: { id: string; title?: string | null; onOpen: (id: string) => void }) {
  return <button type="button" className="inline-flex max-w-[260px] items-center gap-1 rounded-full bg-white/5 px-2 py-0.5 align-middle text-xs text-[var(--brand)] hover:bg-white/10" title={title ?? ""} onClick={(e) => { e.stopPropagation(); onOpen(id); }}><ExternalLink size={11} className="shrink-0" /><span className="truncate">{title || "…"}</span></button>;
}

/** A value edited in place: nothing is applied until the check (or Enter); the cross (or Escape) puts it back. */
function EditCell({ value, editable, number, format, onSave }: { value: string; editable: boolean; number?: boolean; format?: (v: string) => string; onSave: (v: string) => Promise<unknown> }) {
  const [v, setV] = useState<string | null>(null);
  if (v === null) return <span className={editable ? "group inline-flex cursor-text items-center gap-1" : ""} onClick={() => editable && setV(value)}>{format ? format(value) : value}{editable && <Pencil size={11} className="opacity-0 group-hover:opacity-60" />}</span>;
  const commit = async () => { await onSave(v); setV(null); };
  return (
    <span className="inline-flex items-center gap-1">
      <input className="input !w-auto !py-1" autoFocus type={number ? "number" : "text"} step={number ? "0.01" : undefined} value={v} style={{ minWidth: number ? 90 : 220 }} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") void commit(); if (e.key === "Escape") setV(null); }} />
      <button className="btn !p-1" onClick={() => void commit()} aria-label="apply"><Check size={13} color="var(--ok)" /></button><button className="btn !p-1" onClick={() => setV(null)} aria-label="cancel"><X size={13} color="var(--danger)" /></button>
    </span>
  );
}

interface Prev { clientId: string; name: string; count: number; subtotal: number; gst: number; qst: number; total: number; dueDate: string; poRequired: boolean; defaultNotes: string; deliver: null | "no_billing_contact" | "mailjet_not_configured"; recipient: string | null }
interface Res { clientId: string; name: string; invoiceId: string; number: string; status: "sent" | "created"; to?: string; reason?: string; quickbooks?: "synced" | "off" | "error" }
interface Skip { clientId: string; name: string; reason: string }
/** Invoices from the approved lines of the time frame: one per client; "send" also finalizes, emails the PDF to the billing contact and syncs QuickBooks. */
function ItemsToInvoice({ mode, itemIds, from, to, onClose, onDone }: { mode: "send" | "draft"; itemIds?: string[]; from: string; to: string; onClose: () => void; onDone: () => Promise<unknown> }) {
  const l = useL();
  const loc = useLocale();
  const nav = useNavigate();
  const lang = l("fr", "en") as "fr" | "en";
  const send = mode === "send";
  const q = useQuery({ queryKey: ["invoice-preview", from, to, itemIds ?? null], queryFn: () => api<{ clients: Prev[]; skipped: Skip[] }>("/api/accounting/invoices/from-items", { body: itemIds ? { itemIds, preview: true } : { from, to, preview: true } }) });
  const [o, setO] = useState<Record<string, { issueDate?: string; dueDate?: string; poNumber?: string; notes?: string }>>({});
  const [unchecked, setUnchecked] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<null | { created: string[]; skipped: Skip[]; results: Res[] }>(null);
  const [previewIds, setPreviewIds] = useState<string[] | null>(null);
  const set = (id: string, p: object) => setO({ ...o, [id]: { ...o[id], ...p } });
  const rows = q.data?.clients ?? [];
  const blockedRow = (c: Prev) => send && c.deliver !== null;
  const isOn = (c: Prev) => !blockedRow(c) && !unchecked.includes(c.clientId);
  const checked = rows.filter(isOn);
  const toggleAll = (on: boolean) => setUnchecked(on ? [] : rows.map((c) => c.clientId));
  const reasonText = (r: string, id: string) => r === "po_required" ? l("Numéro de bon de commande requis", "PO number required") : r === "no_billing_contact" ? <>{l("Aucune personne ressource pour la facturation", "No billing contact")} · <ContactsLink id={id} /></> : r === "mailjet_not_configured" ? l("Mailjet n'est pas configuré", "Mailjet is not configured") : r === "mail_failed" ? l("Le courriel n'a pas pu être envoyé", "The email could not be sent") : r;
  const create = async () => {
    setError(""); setBusy(true);
    try {
      const r = await api<{ created: string[]; skipped: Skip[]; results?: Res[] }>("/api/accounting/invoices/from-items", { body: { ...(itemIds ? { itemIds } : { from, to }), mode: "draft", lang, clientIds: checked.map((c) => c.clientId), clients: checked.map((c) => ({ clientId: c.clientId, issueDate: o[c.clientId]?.issueDate || undefined, dueDate: o[c.clientId]?.dueDate || undefined, poNumber: o[c.clientId]?.poNumber || undefined, notes: o[c.clientId]?.notes ?? (c.defaultNotes || undefined) })) } });
      await onDone();
      // "Facturer et envoyer": the invoices are first made as drafts, then shown as the exact PDF before anything is emailed.
      if (send && r.created.length) { setDone({ created: r.created, skipped: r.skipped, results: [] }); setPreviewIds(r.created); return; }
      if (!send && !r.skipped.length) { onClose(); nav(r.created.length === 1 ? `/accounting/invoices?open=${r.created[0]}` : "/accounting/invoices"); }
      else setDone({ created: r.created, skipped: r.skipped, results: r.results ?? [] });
    } catch (e) { setError(errMsg(e)); } finally { setBusy(false); }
  };
  if (done && previewIds) {
    return <InvoiceSendPreview ids={previewIds} onClose={() => { setPreviewIds(null); if (!done.skipped.length) onClose(); }} onDone={onDone} />;
  }
  if (done) {
    return (
      <Modal title={l("Résultat de la facturation", "Invoicing result")} onClose={onClose} wide>
        <div className="space-y-2 text-sm">
          {done.results.map((r) => (
            <div key={r.clientId} className="glass-flat p-3">
              <b>{r.name}</b> · <Link className="text-[var(--brand)] hover:underline" to={`/accounting/invoices?open=${r.invoiceId}`} onClick={onClose}>{r.number}</Link>
              {r.status === "sent" ? <p style={{ color: "var(--ok)" }}>{l("Envoyée à", "Sent to")} {r.to}</p> : <p className="text-warn">{l("Facture finalisée, mais courriel non envoyé", "Invoice finalized, but the email was not sent")}{r.reason ? ` : ${r.reason}` : ""}</p>}
              {r.quickbooks === "error" && <p className="text-warn">{l("QuickBooks : à réessayer", "QuickBooks: retry needed")}</p>}
            </div>))}
          {done.created.length > 0 && <p className="text-muted">{done.created.length} {l("brouillon(s) créé(s).", "draft(s) created.")}</p>}
          {done.skipped.map((s) => <div key={s.clientId} className="glass-flat p-3"><b>{s.name}</b><p className="text-warn">{reasonText(s.reason, s.clientId)}</p></div>)}
          {!done.results.length && !done.created.length && !done.skipped.length && <Empty>{l("Rien n'a été facturé.", "Nothing was invoiced.")}</Empty>}
        </div>
        <div className="mt-4 flex justify-end gap-2">{done.created.length > 0 && <button className="btn" onClick={() => { onClose(); nav("/accounting/invoices"); }}>{l("Voir les factures", "View invoices")}</button>}<button className="btn btn-primary" onClick={onClose}>{l("Fermer", "Close")}</button></div>
      </Modal>
    );
  }
  return (
    <Modal title={send ? l("Facturer et envoyer", "Invoice and send") : l("Créer des brouillons", "Create drafts")} onClose={onClose} wide>
      <p className="mb-2 text-xs text-muted">{itemIds ? l(`Seules les ${itemIds.length} ligne(s) cochée(s) sont facturées (une facture par client).`, `Only the ${itemIds.length} ticked line(s) are invoiced (one invoice per client).`) : l(`Seules les lignes approuvées du ${fmtDate(from, loc)} au ${fmtDate(to, loc)} sont facturées. L'échéance part du jour où la facture est envoyée (+ délai du client + 1 jour).`, `Only approved lines from ${fmtDate(from, loc)} to ${fmtDate(to, loc)} are invoiced. The due day counts from the day the invoice is sent (+ client terms + 1 day).`)}</p>
      <p className="mb-3 text-xs">{send ? l("« Facturer et envoyer » crée les factures en brouillon, vous montre le PDF exact, puis (à votre confirmation) les finalise, envoie le PDF par courriel à la personne ressource de facturation et synchronise QuickBooks.", "“Invoice and send” creates draft invoices, shows you the exact PDF, then (once you confirm) finalizes them, emails the PDF to the client's billing contact and syncs QuickBooks.") : l("Les factures sont créées en brouillon : rien n'est envoyé.", "Invoices are created as drafts: nothing is sent.")}</p>
      {rows.length > 0 && <div className="mb-2 flex items-center gap-2 text-xs"><button className="btn !py-1" onClick={() => toggleAll(true)}>{l("Tout sélectionner", "Select all")}</button><button className="btn !py-1" onClick={() => toggleAll(false)}>{l("Tout désélectionner", "Select none")}</button><span className="text-muted">{checked.length} / {rows.length}</span></div>}
      {!rows.length && !(q.data?.skipped.length) ? <Empty>{l("Aucune ligne approuvée dans cette période.", "No approved lines in this period.")}</Empty> : (
        <div className="space-y-3">{rows.map((c) => (
          <div key={c.clientId} className={`glass-flat p-3 ${isOn(c) ? "" : "opacity-60"}`}>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <label className="flex items-center gap-2"><input type="checkbox" className="h-4 w-4 accent-[var(--brand)]" checked={isOn(c)} disabled={blockedRow(c)} onChange={(e) => setUnchecked(e.target.checked ? unchecked.filter((x) => x !== c.clientId) : [...unchecked, c.clientId])} /><b>{c.name}</b></label>
              <span className="text-sm">{c.count} {l("ligne(s)", "line(s)")} · <b>{money(c.total, loc)}</b> <span className="text-xs text-muted">({l("taxes incluses", "taxes included")})</span></span></div>
            {send && (c.deliver === "no_billing_contact" ? <p className="mb-2 text-xs text-danger">{l("Aucune personne ressource pour la facturation", "No billing contact")} · <ContactsLink id={c.clientId} /></p>
              : c.deliver === "mailjet_not_configured" ? <p className="mb-2 text-xs text-danger">{l("Mailjet n'est pas configuré : envoi impossible.", "Mailjet is not configured: cannot send.")}</p>
              : c.recipient && <p className="mb-2 text-xs text-muted">{l("Destinataire", "Recipient")}: {c.recipient}</p>)}
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-4">
              <label><span className="label">{l("Date de la facture", "Invoice date")}</span><input className="input" type="date" value={o[c.clientId]?.issueDate ?? ""} onChange={(e) => set(c.clientId, { issueDate: e.target.value })} /></label>
              <label><span className="label">{l("Échéance exacte (option)", "Exact due date (optional)")}</span><input className="input" type="date" value={o[c.clientId]?.dueDate ?? ""} onChange={(e) => set(c.clientId, { dueDate: e.target.value })} /></label>
              <label><span className="label">{l("# bon de commande", "PO number")}{c.poRequired && " *"}</span><input className="input" value={o[c.clientId]?.poNumber ?? ""} onChange={(e) => set(c.clientId, { poNumber: e.target.value })} /></label>
              <label><span className="label">{l("Notes", "Notes")}</span><input className="input" value={o[c.clientId]?.notes ?? c.defaultNotes} onChange={(e) => set(c.clientId, { notes: e.target.value })} /></label>
            </div>
            {c.dueDate && <p className="mt-1 text-xs text-muted">{l("Échéance prévue si envoyée aujourd'hui", "Due day if sent today")}: {fmtDate(c.dueDate, loc)}</p>}
          </div>))}</div>)}
      {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
      <div className="mt-4 flex justify-end gap-2"><button className="btn" onClick={onClose}>{l("Fermer", "Close")}</button><button className="btn btn-primary" disabled={!checked.length || busy} onClick={() => void create()}>{send ? l("Facturer et envoyer", "Invoice and send") : l("Créer les brouillons", "Create the drafts")}</button></div>
    </Modal>
  );
}

function ContactsLink({ id }: { id: string }) {
  const l = useL();
  return <Link className="text-[var(--brand)] underline" to={`/clients/${id}?tab=contacts`}>{l("Ajouter une personne ressource", "Add a contact")}</Link>;
}
