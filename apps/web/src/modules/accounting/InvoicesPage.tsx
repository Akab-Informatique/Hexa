import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ArrowDown, ArrowUp, ArrowUpDown, Ban, BellRing, ChevronLeft, ChevronRight, CircleCheck, CircleDashed, Clock, Download, Eye, FilePen, FileX, Mail, Plus, RefreshCw, Search, Send, Trash2, Wallet } from "lucide-react";
import { api } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { fmtDate, money, todayISO, useL, useLocale } from "../../lib/l";
import { Empty, errMsg, Tabs, Toolbar, useClients } from "../../components/kit";
import { PageHeader } from "../../components/ui";
import { InvoiceDialog, viewLabel } from "./InvoiceDialog";
import { StatementDialog } from "./Statement";
import { RemindersDialog } from "./Reminders";
import { BillingSettings } from "./BillingSettings";
import { CreditNotesPanel } from "./CreditNotesPanel";
import { QbBadge, QbSyncButton, useQbSync } from "./QbSync";

interface Inv { id: string; number: string; clientId: string; clientName: string; status: string; view: string; issueDate: string; dueDate: string; total: number; paid: number; balance: number; poNumber: string; emailedAt: string | null; quickbooksId?: string | null; quickbooksError?: string }
interface Page { rows: Inv[]; total: number; page: number; size: number; totals: { amount: number; balance: number }; summary: { count: number; amount: number; collected: number; receivable: number; overdueCount: number; overdueAmount: number } }

/** All invoices: filters, sorts and paging kept in the address (so a view can be shared or bookmarked). */
export default function InvoicesPage() {
  const l = useL();
  const [sp, setSp] = useSearchParams();
  const view = sp.get("view") === "credit" || sp.get("creditOpen") ? "credit" : "invoices";
  const setView = (v: string) => { const n = new URLSearchParams(sp); if (v === "credit") n.set("view", "credit"); else n.delete("view"); setSp(n, { replace: true }); };
  const tabs = <Tabs tabs={[{ key: "invoices", label: l("Factures", "Invoices") }, { key: "credit", label: l("Notes de crédit", "Credit notes") }]} value={view} onChange={setView} />;
  return view === "credit" ? <><PageHeader title={l("Notes de crédit", "Credit notes")} subtitle={l("Crédits accordés aux clients", "Credits granted to customers")} />{tabs}<CreditNotesPanel /></> : <InvoicesList tabs={tabs} />;
}

type Tone = "blue" | "red" | "green" | "amber" | "grey";
const TONE: Record<Tone, string> = { blue: "#60a5fa", red: "var(--danger)", green: "var(--ok)", amber: "var(--warn)", grey: "var(--muted)" };
const PILL: Record<string, { tone: Tone; Icon: typeof Clock }> = { open: { tone: "blue", Icon: Clock }, overdue: { tone: "red", Icon: AlertTriangle }, paid: { tone: "green", Icon: CircleCheck }, partial: { tone: "amber", Icon: CircleDashed }, draft: { tone: "grey", Icon: FilePen }, voided: { tone: "grey", Icon: FileX } };
const shortDay = (d: string, loc: string) => { const x = new Date(`${String(d).slice(0, 10)}T12:00:00`); return x.toLocaleDateString(loc, x.getFullYear() === new Date().getFullYear() ? { day: "numeric", month: "short" } : { day: "numeric", month: "short", year: "numeric" }); };
const mono = { fontVariantNumeric: "tabular-nums" as const };

/** Status pill with its icon (blue clock = unpaid, red triangle = overdue, green = paid, amber = partial, grey = draft, struck grey = voided). */
function StatusPill({ view }: { view: string }) {
  const l = useL();
  const { tone, Icon } = PILL[view] ?? PILL.open!;
  return <span className="chip inline-flex items-center gap-1 whitespace-nowrap" style={{ color: TONE[tone], textDecoration: view === "voided" ? "line-through" : undefined }}><Icon size={12} />{view === "open" ? l("Impayée", "Unpaid") : viewLabel(view, l)}</span>;
}

/** One icon button with a tooltip. */
function Act({ label, onClick, danger, disabled, children }: { label: string; onClick: () => void; danger?: boolean; disabled?: boolean; children: React.ReactNode }) {
  return <button type="button" className={`btn !rounded-lg !p-1 ${danger ? "btn-danger" : ""}`} title={label} aria-label={label} disabled={disabled} onClick={(e) => { e.stopPropagation(); onClick(); }}>{children}</button>;
}

function InvoicesList({ tabs }: { tabs: React.ReactNode }) {
  const l = useL();
  const loc = useLocale();
  const { can } = useAuth();
  const qc = useQueryClient();
  const clients = useClients();
  const [sp, setSp] = useSearchParams();
  const [open, setOpen] = useState<string | "new" | null>(null);
  const [statementFor, setStatementFor] = useState<string | null>(null);
  const [reminders, setReminders] = useState(false);
  const [settings, setSettings] = useState(false);
  const [err, setErr] = useState("");
  const get = (k: string, d = "") => sp.get(k) ?? d;
  const set = (patch: Record<string, string | null>, keepPage = false) => { const n = new URLSearchParams(sp); for (const [k, v] of Object.entries(patch)) { if (v === null || v === "") n.delete(k); else n.set(k, v); } if (!keepPage) n.delete("ipage"); setSp(n, { replace: true }); };
  const status = get("istatus", "all"), client = get("iclient"), from = get("ifrom"), to = get("ito"), q = get("iq"), emailed = get("iemailed");
  const sort = get("isort", "number"), dir = get("idir", "desc"), page = Number(get("ipage", "1")), size = Number(get("isize", "25"));
  const qs = `page=${page}&size=${size}&sort=${sort}&dir=${dir}&status=${status === "all" ? "" : status}${client ? `&client=${client}` : ""}${from ? `&from=${from}` : ""}${to ? `&to=${to}` : ""}${q ? `&q=${encodeURIComponent(q)}` : ""}${emailed ? `&emailed=${emailed}` : ""}`;
  const list = useQuery({ queryKey: ["invoices", qs], queryFn: () => api<Page>(`/api/accounting/invoices?${qs}`) });
  // `open=<id>` links (from a client file or the approvals page) open that invoice.
  useEffect(() => { const o = sp.get("open"); if (o) { setOpen(o); set({ open: null }, true); } }); // eslint-disable-line react-hooks/exhaustive-deps
  const rows = list.data?.rows ?? [];
  const sm = list.data?.summary;
  const qbSync = useQbSync();
  const manage = can("accounting.invoices.manage");
  const pages = Math.max(1, Math.ceil((list.data?.total ?? 0) / size));
  const today = todayISO();
  const refresh = () => qc.invalidateQueries({ queryKey: ["invoices"] });
  const sortBy = (k: string) => set(sort === k ? { idir: dir === "asc" ? "desc" : "asc" } : { isort: k, idir: k === "client" ? "asc" : "desc" });
  const th = (k: string, label: string, right = false) => <th className={right ? "text-right" : undefined}><button className="inline-flex items-center gap-1" onClick={() => sortBy(k)}>{label}{sort === k ? (dir === "asc" ? <ArrowUp size={12} /> : <ArrowDown size={12} />) : <ArrowUpDown size={11} className="opacity-30" />}</button></th>;
  const statuses: [string, string][] = [["all", l("Toutes", "All")], ["open", l("Impayées", "Unpaid")], ["overdue", l("En retard", "Overdue")], ["partial", l("Partielles", "Partial")], ["paid", l("Payées", "Paid")], ["draft", l("Brouillons", "Drafts")], ["voided", l("Annulées", "Voided")]];
  const daysLate = (d: string) => Math.round((Date.parse(today) - Date.parse(String(d).slice(0, 10))) / 86_400_000);
  const downloadPdf = async (i: Inv) => {
    setErr("");
    try {
      const r = await fetch(`/api/accounting/invoices/${i.id}/pdf`, { credentials: "same-origin" });
      if (!r.ok) throw new Error("pdf");
      const url = URL.createObjectURL(await r.blob());
      const a = document.createElement("a"); a.href = url; a.download = `Facture-${i.number}.pdf`; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch { setErr(l("Le PDF n'a pas pu être téléchargé.", "The PDF could not be downloaded.")); }
  };
  const voidInvoice = (i: Inv) => {
    if (!window.confirm(l(`Annuler la facture ${i.number} ? Le travail sera remis à facturer.`, `Void invoice ${i.number}? The work goes back to be billed.`))) return;
    setErr("");
    void api(`/api/accounting/invoices/${i.id}/action`, { body: { action: "void" } }).then(async () => { await refresh(); await qc.invalidateQueries({ queryKey: ["billing-items"] }); await qc.invalidateQueries({ queryKey: ["billing-summary"] }); }).catch((e) => setErr(errMsg(e)));
  };
  const card = (label: string, value: string, tone?: Tone, sub?: string) => <div className="glass min-w-0 p-4"><div className="text-xs text-muted">{label}</div><div className="mt-1 truncate whitespace-nowrap text-base font-semibold sm:text-xl 2xl:text-2xl" style={{ ...mono, color: tone ? TONE[tone] : undefined }}>{value}</div>{sub && <div className="mt-0.5 text-xs text-muted">{sub}</div>}</div>;

  return (
    <>
      <PageHeader title={l("Factures", "Invoices")} subtitle={l("Toutes les factures aux clients", "All customer invoices")}
        actions={<div className="flex flex-wrap gap-2">{manage && <button className="btn" onClick={() => setSettings(true)}>{l("Paramètres de facturation", "Billing settings")}</button>}{manage && <button className="btn" onClick={() => setReminders(true)}><BellRing size={15} />{l("Rappels automatiques", "Automatic reminders")}</button>}{client && <button className="btn" onClick={() => setStatementFor(client)}>{l("Relevé de compte", "Account statement")}</button>}{can("accounting.invoices.edit", "accounting.invoices.manage") && <button className="btn btn-primary" onClick={() => setOpen("new")}><Plus size={16} />{l("Nouvelle facture", "New invoice")}</button>}</div>} />
      <div>{tabs}</div>
      <div className="mb-4 grid grid-cols-2 gap-3 xl:grid-cols-4">
        {card(l(`${sm?.count ?? 0} facture(s)`, `${sm?.count ?? 0} invoice(s)`), money(sm?.amount, loc), undefined, l("Total du filtre", "Filter total"))}
        {card(l("Encaissé", "Collected"), money(sm?.collected, loc), "green")}
        {card(l("À recevoir", "To collect"), money(sm?.receivable, loc), "blue")}
        {card(l(`En retard (${sm?.overdueCount ?? 0})`, `Overdue (${sm?.overdueCount ?? 0})`), money(sm?.overdueAmount, loc), "red")}
      </div>
      <div className="mb-3 flex flex-wrap gap-1.5" role="tablist" aria-label={l("Statut", "Status")}>
        {statuses.map(([v, t]) => <button key={v} role="tab" aria-selected={status === v} className={`btn !py-1 text-xs ${status === v ? "btn-primary" : ""}`} onClick={() => set({ istatus: v === "all" ? null : v })}>{t}</button>)}
      </div>
      <Toolbar>
        <div className="relative min-w-[260px] flex-1"><Search size={15} className="pointer-events-none absolute left-3 top-3 text-muted" /><input className="input !pl-9" placeholder={l("Client, # facture ou bon de commande…", "Client, invoice # or PO number…")} value={q} onChange={(e) => set({ iq: e.target.value })} /></div>
        <select className="input !w-auto max-w-[240px]" value={client} onChange={(e) => set({ iclient: e.target.value })} aria-label="client"><option value="">{l("Tous les clients", "All clients")}</option>{clients.data?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
        <select className="input !w-auto" value={emailed} onChange={(e) => set({ iemailed: e.target.value })} aria-label="emailed"><option value="">{l("Courriel : tous", "Emailed: any")}</option><option value="yes">{l("Envoyées par courriel", "Emailed")}</option><option value="no">{l("Pas envoyées", "Not emailed")}</option></select>
        {/* Second row below 1536 px: dates and sync; one single row on wider screens. */}
        <div className="flex flex-wrap items-center gap-2 max-2xl:basis-full">
          <input className="input !w-auto" type="date" value={from} onChange={(e) => set({ ifrom: e.target.value })} aria-label="from" title={l("Émise à partir du", "Issued from")} /><input className="input !w-auto" type="date" value={to} onChange={(e) => set({ ito: e.target.value })} aria-label="to" title={l("Émise jusqu'au", "Issued to")} />
          <QbSyncButton sync={qbSync} ids={rows.filter((i) => i.status !== "draft" && i.status !== "void").map((i) => i.id)} />
        </div>
      </Toolbar>
      {err && <p role="alert" className="mb-3 text-sm text-danger">{err}</p>}
      <div className="glass overflow-x-auto p-2">
        {rows.length === 0 ? <Empty>{l("Aucune facture pour ce filtre.", "No invoices for this filter.")}</Empty> : (
          <table className="grid nowrap tight"><thead><tr>{th("number", l("Numéro", "Number"))}{th("client", l("Client", "Client"))}{th("issued", l("Émise", "Issued"))}{th("due", l("Échéance", "Due"))}{th("total", "Total", true)}{th("balance", l("Solde", "Balance"), true)}<th>{l("Statut", "Status")}</th><th title={l("Courriel", "Email")}><Mail size={14} aria-label={l("Courriel", "Email")} /></th><th title="QuickBooks">QB</th><th>{l("Actions", "Actions")}</th></tr></thead>
            <tbody>{rows.map((i) => {
              const live = i.status !== "draft" && i.status !== "void";
              const late = live && i.view === "overdue" && i.balance > 0;
              return (
                <tr key={i.id} className="cursor-pointer" onClick={() => setOpen(i.id)}>
                  <td><span className="font-medium tabular-nums">{i.number}</span>{i.poNumber && <div className="text-xs text-muted">PO {i.poNumber}</div>}</td>
                  <td><span className="line-clamp-2 min-w-[140px] max-w-[190px] break-words leading-tight 2xl:max-w-[320px]" title={i.clientName}>{i.clientName}</span></td>
                  <td className="text-muted">{shortDay(i.issueDate, loc)}</td>
                  <td style={{ color: late ? "var(--danger)" : undefined }}>{shortDay(i.dueDate, loc)}{late && <div className="text-xs" title={l(`${daysLate(i.dueDate)} jour(s) de retard`, `${daysLate(i.dueDate)} day(s) late`)}>{l(`${daysLate(i.dueDate)} j de retard`, `${daysLate(i.dueDate)} d late`)}</div>}</td>
                  <td className="text-right" style={mono}>{money(i.total, loc)}</td>
                  <td className="text-right" style={{ ...mono, color: i.balance > 0 && live ? undefined : "var(--muted)" }}>{live ? money(i.balance, loc) : "—"}</td>
                  <td><StatusPill view={i.view} /></td>
                  <td title={i.emailedAt ? l("Envoyée par courriel", "Emailed") : l("Jamais envoyée par courriel", "Never emailed")}><Mail size={15} color={i.emailedAt ? "var(--ok)" : "var(--muted)"} className={i.emailedAt ? "" : "opacity-40"} /></td>
                  <td onClick={(e) => e.stopPropagation()}>{live ? <QbBadge row={i} sync={qbSync} compact /> : <span className="text-muted">—</span>}</td>
                  <td onClick={(e) => e.stopPropagation()}><div className="flex flex-nowrap gap-0.5">
                    {manage && live && i.balance > 0 && <Act label={l("Enregistrer un paiement", "Record a payment")} onClick={() => setOpen(i.id)}><Wallet size={13} /></Act>}
                    {manage && live && <Act label={l("Renvoyer le courriel", "Resend the email")} onClick={() => setOpen(i.id)}><Send size={13} /></Act>}
                    {manage && late && <Act label={l("Relance de paiement", "Payment reminder")} onClick={() => setOpen(i.id)}><BellRing size={13} /></Act>}
                    <Act label={l("Aperçu", "Preview")} onClick={() => window.open(`/api/accounting/invoices/${i.id}/pdf?inline=1`, "_blank", "noopener")}><Eye size={13} /></Act>
                    <Act label="PDF" onClick={() => void downloadPdf(i)}><Download size={13} /></Act>
                    {live && qbSync.canSync && qbSync.connected && <Act label={l("Resynchroniser QuickBooks", "Resync QuickBooks")} disabled={qbSync.busy} onClick={() => void qbSync.run([i.id], true)}><RefreshCw size={13} className={qbSync.busy ? "animate-spin" : ""} /></Act>}
                    {manage && i.paid === 0 && (i.status === "sent" || i.status === "draft") && <Act label={l("Annuler la facture", "Void the invoice")} danger onClick={() => voidInvoice(i)}><Ban size={13} /></Act>}
                    {i.status === "draft" && manage && <Act label={l("Supprimer le brouillon", "Delete the draft")} danger onClick={() => { if (window.confirm(l(`Supprimer définitivement le brouillon ${i.number} ? Le travail sera remis « À facturer ». Le numéro ne sera pas réutilisé.`, `Permanently delete draft ${i.number}? The work goes back to “To invoice”. The number is not reused.`))) void api(`/api/accounting/invoices/${i.id}`, { method: "DELETE" }).then(() => refresh()).catch((e) => setErr(errMsg(e))); }}><Trash2 size={13} /></Act>}
                  </div></td></tr>);
            })}</tbody></table>)}
        <div className="flex flex-wrap items-center justify-between gap-2 p-3 text-xs text-muted">
          <span>{list.data?.total ?? 0} {l("facture(s)", "invoice(s)")}</span>
          <div className="flex items-center gap-2">
            <select className="input !w-auto !py-1" value={size} onChange={(e) => set({ isize: e.target.value })} aria-label="page size">{[10, 25, 50, 100].map((n) => <option key={n} value={n}>{n}</option>)}</select>
            <button className="btn !p-1.5" disabled={page <= 1} onClick={() => set({ ipage: String(page - 1) }, true)} aria-label="prev"><ChevronLeft size={14} /></button><span>{page} / {pages}</span><button className="btn !p-1.5" disabled={page >= pages} onClick={() => set({ ipage: String(page + 1) }, true)} aria-label="next"><ChevronRight size={14} /></button>
          </div>
        </div>
      </div>
      {open && <InvoiceDialog id={open === "new" ? null : open} onClose={() => setOpen(null)} onStatement={(cid) => { setOpen(null); setStatementFor(cid); }} onChanged={async () => { await qc.invalidateQueries({ queryKey: ["invoices"] }); await qc.invalidateQueries({ queryKey: ["billing-items"] }); await qc.invalidateQueries({ queryKey: ["billing-summary"] }); await qc.invalidateQueries({ queryKey: ["invoice"] }); }} />}
      {settings && <BillingSettings onClose={() => setSettings(false)} />}
      {reminders && <RemindersDialog onClose={() => setReminders(false)} />}
      {statementFor && <StatementDialog clientId={statementFor} onClose={() => setStatementFor(null)} />}
    </>
  );
}
