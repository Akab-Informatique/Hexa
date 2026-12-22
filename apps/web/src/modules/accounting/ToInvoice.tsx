import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, FileText, Pencil, RotateCcw, Trash2 } from "lucide-react";
import { api } from "../../lib/api";
import { fmtDate, money, useL, useLocale } from "../../lib/l";
import { Empty, errMsg } from "../../components/kit";
import { InvoiceSendPreview } from "./PdfPreview";

export interface ApprovedItem { id: string; clientId: string; clientName: string; contractId: string | null; contractName: string | null; source: string; description: string; quantity: number; unitPrice: number; workDate: string | null; createdByName: string | null }
interface Prev { clientId: string; name: string; count: number; lines?: number; adminFee?: number; subtotal: number; gst: number; qst: number; total: number; dueDate: string; poRequired: boolean; defaultNotes: string; deliver: null | "no_billing_contact" | "mailjet_not_configured"; recipient: string | null }
/** What was typed for one client's invoice (kept while the user flips between clients). */
interface Cfg { issueDate: string; dueDate: string; poNumber: string; notes: string | null; off: string[]; edit: boolean }
const EMPTY: Cfg = { issueDate: "", dueDate: "", poNumber: "", notes: null, off: [], edit: false };

const amount = (x: ApprovedItem) => x.quantity * x.unitPrice;
const groupName = (i: ApprovedItem) => i.contractName || ({ time: "Temps", manual: "Manuel", contract: "Contrat" } as Record<string, string>)[i.source] || i.source;

/**
 * The "À facturer" tab, like Facture › Éléments à facturer of the AKAB portal: the clients with approved work on the left (tick a
 * client: its whole invoice is previewed as a PDF on the right), the invoice's date / due / PO / notes and totals in the middle,
 * and "Modifier les lignes" to untick lines and split the invoice (unticked lines stay approved for a later invoice).
 * "Créer la facture" makes a draft for exactly what is ticked, then shows the exact PDF before it is sent.
 */
export function ToInvoice({ rows, from, to, manage, onDelete, canInvoice, onBulk, onDone }: { rows: ApprovedItem[]; from: string; to: string; manage: boolean; onDelete: (ids: string[]) => Promise<unknown>; canInvoice: boolean; onBulk: () => void; onDone: () => Promise<unknown> }) {
  const l = useL();
  const loc = useLocale();
  const lang = l("fr", "en") as "fr" | "en";
  const clients = useMemo(() => [...new Set(rows.map((r) => r.clientId))].map((id) => {
    const items = rows.filter((r) => r.clientId === id);
    return { id, name: items[0]!.clientName, items, total: items.reduce((a, i) => a + amount(i), 0) };
  }), [rows]);
  const [focusId, setFocusId] = useState<string | null>(null);
  const [ticked, setTicked] = useState<string[] | null>(null); // null = nothing chosen yet: the first client
  const [cfgs, setCfgs] = useState<Record<string, Cfg>>({});
  // lives here, not in the panel: once invoiced the clients leave the list, but the PDF step stays
  const [made, setMade] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const ids = clients.map((c) => c.id);
  const tickedIds = (ticked ?? (ids[0] ? [ids[0]] : [])).filter((x) => ids.includes(x));
  const focus = clients.find((c) => c.id === focusId) ?? clients.find((c) => tickedIds.includes(c.id)) ?? clients[0] ?? null;
  const cfgOf = (id: string): Cfg => cfgs[id] ?? EMPTY;
  const setCfg = (id: string, p: Partial<Cfg>) => setCfgs((o) => ({ ...o, [id]: { ...(o[id] ?? EMPTY), ...p } }));
  const linesOf = (id: string) => { const c = clients.find((x) => x.id === id); return c ? c.items.filter((i) => !cfgOf(id).off.includes(i.id)).map((i) => i.id) : []; };
  const pick = (id: string, on: boolean) => { setTicked(on ? [...new Set([...tickedIds, id])] : tickedIds.filter((x) => x !== id)); if (on) setFocusId(id); };
  const flip = (dir: number) => { if (!tickedIds.length) return; const i = Math.max(0, tickedIds.indexOf(focus?.id ?? "")); setFocusId(tickedIds[(i + dir + tickedIds.length) % tickedIds.length]!); };

  const create = async () => {
    setError(""); setBusy(true);
    try {
      const chosen = tickedIds.filter((id) => linesOf(id).length);
      const r = await api<{ created: string[]; skipped: { clientId: string; name: string; reason: string }[] }>("/api/accounting/invoices/from-items", {
        body: { itemIds: chosen.flatMap(linesOf), mode: "draft", lang, clientIds: chosen, clients: chosen.map((id) => { const c = cfgOf(id); return { clientId: id, issueDate: c.issueDate || undefined, dueDate: c.dueDate || undefined, poNumber: c.poNumber || undefined, notes: c.notes ?? undefined }; }) } });
      await onDone();
      if (r.skipped.length) setError(r.skipped.map((s) => `${s.name} : ${s.reason === "po_required" ? l("numéro de bon de commande requis", "PO number required") : s.reason}`).join(" · "));
      if (r.created.length) setMade(r.created);
    } catch (e) { setError(errMsg(e)); } finally { setBusy(false); }
  };

  const sendStep = made && <InvoiceSendPreview ids={made} onClose={() => setMade(null)} onDone={onDone} />;
  if (!clients.length) return <><div className="glass"><Empty>{l("Rien à facturer dans cette période. Approuvez d'abord du travail dans l'onglet « À approuver ».", "Nothing to invoice in this period. Approve some work in the “To approve” tab first.")}</Empty></div>{sendStep}</>;
  const nInvoices = tickedIds.filter((id) => linesOf(id).length).length;
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-[250px_minmax(0,1fr)] xl:grid-cols-[250px_minmax(0,0.9fr)_minmax(0,1.1fr)] 2xl:grid-cols-[320px_minmax(0,0.9fr)_minmax(0,1.1fr)]">
      {sendStep}
      <aside className="space-y-2">
        <div className="flex items-center justify-between gap-2 px-1">
          <p className="text-xs font-semibold uppercase tracking-wider text-muted">{l(`Clients (${clients.length})`, `Clients (${clients.length})`)}</p>
          {canInvoice && <button type="button" onClick={() => { setTicked(ids); }} className="text-[11px] text-brand-text hover:underline">{l("Tout cocher", "Tick all")}</button>}
        </div>
        <ul className="space-y-1">{clients.map((c) => {
          const on = tickedIds.includes(c.id);
          const groups = [...new Set(c.items.map(groupName))];
          const partial = cfgOf(c.id).off.length > 0;
          return (
            <li key={c.id}>
              <div role="button" tabIndex={0} onClick={() => pick(c.id, true)} onKeyDown={(e) => { if (e.key === "Enter") pick(c.id, true); }}
                className={`glass-flat flex w-full cursor-pointer items-start gap-2 px-3 py-2 text-left ${focus?.id === c.id ? "ring-2 ring-[var(--brand)]" : "hover:bg-white/5"}`}>
                <input type="checkbox" className="mt-1 h-4 w-4 accent-[var(--brand)]" checked={on} onClick={(e) => e.stopPropagation()} onChange={(e) => pick(c.id, e.target.checked)} aria-label={c.name} />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center justify-between gap-2"><span className="line-clamp-2 min-w-0 break-words text-sm font-medium" title={c.name}>{c.name}</span><span className="font-mono text-xs">{money(c.total, loc)}</span></span>
                  <span className="block truncate text-[11px] text-muted">{c.items.length} {l("ligne(s)", "line(s)")} · {groups.join(" · ")}{partial ? ` · ${l("partielle", "partial")}` : ""}</span>
                </span>
              </div>
            </li>);
        })}</ul>
        {canInvoice && <button type="button" onClick={onBulk} className="px-1 text-[11px] text-brand-text hover:underline">{l("Tout facturer d'un coup (avec envoi)", "Invoice everything at once (with sending)")}</button>}
      </aside>
      {focus && <Panel key={`${focus.id}:${from}:${to}`} client={focus} cfg={cfgOf(focus.id)} set={(p) => setCfg(focus.id, p)} lines={linesOf(focus.id)} lang={lang} manage={manage} onDelete={onDelete} busy={busy} onDone={onDone} setBusy={setBusy} setError={setError}
        on={tickedIds.includes(focus.id)} flip={tickedIds.length > 1 ? { tabs: clients.filter((c) => tickedIds.includes(c.id)), go: setFocusId, step: flip } : null}
        footer={<>
          {error && <p role="alert" className="text-sm text-danger">{error}</p>}
          {canInvoice && (
            <>
              <button className="btn btn-primary w-full justify-center" disabled={!nInvoices || busy} onClick={() => void create()}><FileText size={15} />{nInvoices > 1 ? l(`Créer les factures (${nInvoices})`, `Create the invoices (${nInvoices})`) : l("Créer la facture", "Create invoice")}</button>
              <p className="text-center text-[11px] text-muted">{l("Les factures sont créées en brouillon ; vous verrez le PDF exact avant de les envoyer.", "Invoices are created as drafts; you will see the exact PDF before they are sent.")}</p>
            </>)}
        </>} />}
    </div>
  );
}

function Panel({ client, cfg, set, lines, lang, manage, onDelete, busy, setBusy, setError, onDone, on, flip, footer }: {
  client: { id: string; name: string; items: ApprovedItem[]; total: number }; cfg: Cfg; set: (p: Partial<Cfg>) => void; lines: string[]; lang: "fr" | "en"; manage: boolean; onDelete: (ids: string[]) => Promise<unknown>; busy: boolean;
  setBusy: (b: boolean) => void; setError: (e: string) => void; onDone: () => Promise<unknown>; on: boolean;
  flip: null | { tabs: { id: string; name: string }[]; go: (id: string) => void; step: (d: number) => void }; footer: React.ReactNode;
}) {
  const l = useL();
  const loc = useLocale();
  const [open, setOpen] = useState<string | null>(null);
  const groups = [...new Set(client.items.map(groupName))];
  const key = lines.join(",");
  const sum = lines.reduce((a, id) => a + amount(client.items.find((i) => i.id === id)!), 0);
  const setGroup = (g: string, v: boolean) => { const gi = client.items.filter((i) => groupName(i) === g).map((i) => i.id); set({ off: v ? cfg.off.filter((x) => !gi.includes(x)) : [...new Set([...cfg.off, ...gi])] }); };

  // totals, due day, PO rule, recipient: worked out by the server for exactly the ticked lines (nothing is created)
  const pv = useQuery({
    queryKey: ["to-invoice-totals", client.id, key],
    queryFn: async () => (await api<{ clients: Prev[] }>("/api/accounting/invoices/from-items", { body: { itemIds: lines, clientIds: [client.id], preview: true, mode: "send" } })).clients[0] ?? null,
    enabled: lines.length > 0, placeholderData: (p) => p,
  });
  const p = pv.data;
  const notes = cfg.notes ?? p?.defaultNotes ?? "";
  const body = { clientId: client.id, itemIds: lines, lang, ...(cfg.issueDate ? { issueDate: cfg.issueDate } : {}), ...(cfg.dueDate ? { dueDate: cfg.dueDate } : {}), ...(cfg.poNumber ? { poNumber: cfg.poNumber } : {}), ...(notes ? { notes } : {}) };

  // the PDF of the would-be invoice (watermarked APERÇU, no number consumed), refreshed shortly after each change
  const [pdf, setPdf] = useState<{ url: string | null; loading: boolean; error: string }>({ url: null, loading: false, error: "" });
  const bodyKey = JSON.stringify(body);
  useEffect(() => {
    if (!lines.length) { setPdf({ url: null, loading: false, error: "" }); return; }
    const ctl = new AbortController();
    let made: string | null = null;
    setPdf((s) => ({ ...s, loading: true, error: "" }));
    const t = setTimeout(() => {
      fetch("/api/accounting/invoices/preview-pdf", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: bodyKey, signal: ctl.signal })
        .then(async (r) => { if (!r.ok) throw new Error(String(r.status)); made = URL.createObjectURL(await r.blob()); setPdf({ url: made, loading: false, error: "" }); })
        .catch((e) => { if ((e as Error).name !== "AbortError") setPdf({ url: null, loading: false, error: l("Aperçu indisponible.", "Preview unavailable.") }); });
    }, 350);
    return () => { clearTimeout(t); ctl.abort(); if (made) URL.revokeObjectURL(made); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bodyKey]);

  const back = async (ids: string[]) => { setBusy(true); setError(""); try { await api("/api/accounting/billing-items/decision", { body: { ids, decision: "restore" } }); await onDone(); } catch (e) { setError(errMsg(e)); } finally { setBusy(false); } };
  const noContact = p?.deliver === "no_billing_contact";
  return (
    <>
      <div className="space-y-4">
        <p className="text-sm font-medium">{client.name}{!on && <span className="ml-2 text-xs text-muted">({l("non cochée : ne sera pas facturée", "not ticked: will not be invoiced")})</span>}</p>
        <section className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label><span className="label">{l("Date de la facture", "Invoice date")}</span><input className="input" type="date" value={cfg.issueDate} onChange={(e) => set({ issueDate: e.target.value })} /></label>
          <label><span className="label">{l("Échéance exacte (option)", "Exact due date (optional)")}</span><input className="input" type="date" value={cfg.dueDate} onChange={(e) => set({ dueDate: e.target.value })} /><span className="mt-1 block text-[11px] leading-snug text-muted">{p ? `${l("Échéance prévue si envoyée aujourd'hui", "Due day if sent today")} : ${fmtDate(p.dueDate, loc)}` : ""}</span></label>
          <label><span className="label">{l("# bon de commande", "PO number")}{p?.poRequired && <span className="ml-1 text-warn">· {l("requis", "required")}</span>}</span><input className="input" maxLength={60} value={cfg.poNumber} onChange={(e) => set({ poNumber: e.target.value })} /></label>
          <label className="sm:col-span-2"><span className="label">{l("Notes", "Notes")}</span><textarea className="input" rows={3} maxLength={2000} value={notes} onChange={(e) => set({ notes: e.target.value })} /></label>
        </section>

        {p && lines.length > 0 && (
          <section className="glass-flat space-y-0.5 p-3 text-sm">
            <p className="flex justify-between text-xs text-muted"><span>{lines.length} / {client.items.length} {l("ligne(s)", "line(s)")}</span><span /></p>
            <p className="flex justify-between"><span className="text-muted">{l("Montant avant taxes", "Amount before taxes")}</span><span className="font-mono">{money(p.subtotal, loc)}</span></p>
            {p.adminFee ? <p className="flex justify-between text-xs"><span className="text-muted">{l("dont frais d'administration", "incl. administration fee")}</span><span className="font-mono">{money(p.adminFee, loc)}</span></p> : null}
            <p className="flex justify-between"><span className="text-muted">TPS</span><span className="font-mono">{money(p.gst, loc)}</span></p>
            <p className="flex justify-between"><span className="text-muted">TVQ</span><span className="font-mono">{money(p.qst, loc)}</span></p>
            <p className="flex justify-between font-semibold"><span>{l("Grand total", "Grand total")}</span><span className="font-mono">{money(p.total, loc)}</span></p>
            {noContact
              ? <p className="pt-1 text-xs text-danger">{l("Aucune personne ressource pour la facturation", "No billing contact")} · <Link className="underline" to={`/clients/${client.id}?tab=contacts`}>{l("Ajouter une personne ressource", "Add a contact")}</Link></p>
              : p.deliver === "mailjet_not_configured" ? <p className="pt-1 text-xs text-danger">{l("Mailjet n'est pas configuré : envoi impossible.", "Mailjet is not configured: cannot send.")}</p>
              : p.recipient && <p className="pt-1 text-xs text-muted">{l("Destinataire", "Recipient")} : {p.recipient}</p>}
            {noContact && <p className="text-[11px] text-muted">{l("Vous pourrez créer le brouillon, mais l'envoi demandera d'abord une personne ressource de facturation.", "You can create the draft, but sending first needs a billing contact.")}</p>}
            {p.poRequired && !cfg.poNumber.trim() && <p className="pt-1 text-xs text-warn">{l("Ce client exige un numéro de bon de commande : sans lui, la facture ne sera pas créée.", "This client requires a PO number: without it the invoice will not be created.")}</p>}
          </section>)}

        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn" onClick={() => set({ edit: !cfg.edit })}><Pencil size={14} />{cfg.edit ? l("Terminer la modification", "Done editing lines") : l("Modifier les lignes", "Edit lines")}</button>
          {manage && lines.length > 0 && <button type="button" className="btn" disabled={busy} onClick={() => void back(lines)}><RotateCcw size={14} />{l("Remettre à approuver", "Back to approve")} ({lines.length})</button>}
        </div>
        {cfg.edit && (
          <section className="space-y-2">
            <p className="text-xs text-muted">{l("Décochez des lignes pour scinder la facture : elles restent « À facturer » pour une prochaine facture.", "Untick lines to split the invoice: they stay “To invoice” for a later invoice.")}</p>
            <ul className="divide-y divide-white/10 overflow-hidden rounded-xl border border-white/10">{groups.map((g) => {
              const list = client.items.filter((i) => groupName(i) === g);
              const chosen = list.filter((i) => !cfg.off.includes(i.id));
              return (
                <li key={g}>
                  <div className="flex items-center gap-3 px-3 py-2 text-sm">
                    <input type="checkbox" className="h-4 w-4 accent-[var(--brand)]" checked={chosen.length > 0} ref={(el) => { if (el) el.indeterminate = chosen.length > 0 && chosen.length < list.length; }} onChange={(e) => setGroup(g, e.target.checked)} aria-label={g} />
                    <span className="flex-1">{g}</span>
                    <span className="text-xs text-muted">{list.length} {l("ligne(s)", "line(s)")}</span>
                    <span className="w-24 text-right font-mono text-xs">{money(chosen.reduce((a, i) => a + amount(i), 0), loc)}</span>
                    <button type="button" onClick={() => setOpen(open === g ? null : g)} className="text-[11px] text-brand-text hover:underline">{open === g ? l("Masquer", "Hide") : l("Lignes", "Lines")}</button>
                  </div>
                  {open === g && (
                    <ul className="space-y-0.5 border-t border-dashed border-white/10 bg-black/10 px-3 py-2">{list.map((i) => (
                      <li key={i.id} className="flex items-start gap-2">
                        <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-2 text-xs">
                          <input type="checkbox" className="mt-0.5 h-3.5 w-3.5 accent-[var(--brand)]" checked={!cfg.off.includes(i.id)} onChange={(e) => set({ off: e.target.checked ? cfg.off.filter((x) => x !== i.id) : [...cfg.off, i.id] })} />
                          <span className="min-w-0 flex-1">{i.description}<span className="block text-[11px] text-muted">{[fmtDate(i.workDate, loc), i.createdByName, `${i.quantity} × ${money(i.unitPrice, loc)}`].filter(Boolean).join(" · ")}</span></span>
                          <span className="font-mono">{money(amount(i), loc)}</span>
                        </label>
                        {manage && <button type="button" className="btn !p-1" disabled={busy} aria-label={l("Remettre à approuver", "Back to approve")} title={l("Remettre à approuver", "Back to approve")} onClick={() => void back([i.id])}><RotateCcw size={12} /></button>}
                        {manage && <button type="button" className="btn btn-danger !p-1" aria-label={l("Supprimer", "Delete")} title={l("Supprimer", "Delete")} onClick={() => void onDelete([i.id])}><Trash2 size={12} /></button>}
                      </li>))}</ul>)}
                </li>);
            })}</ul>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="text-muted">{lines.length} / {client.items.length} {l("ligne(s)", "line(s)")} · {money(sum, loc)} {l("avant taxes", "before taxes")}</span>
              {manage && lines.length > 0 && <button type="button" className="btn btn-danger !py-1 text-xs" disabled={busy} onClick={() => void onDelete(lines)}><Trash2 size={12} />{l("Supprimer", "Delete")} ({lines.length})</button>}
            </div>
          </section>)}
        {footer}
      </div>

      <div className="space-y-2 lg:col-span-2 xl:col-span-1">
        {flip && (
          <div className="flex flex-wrap items-center gap-1">
            <button type="button" className="btn !p-1.5" onClick={() => flip.step(-1)} aria-label="prev"><ChevronLeft size={14} /></button>
            {flip.tabs.map((t) => <button key={t.id} type="button" onClick={() => flip.go(t.id)} className={`rounded-full px-2.5 py-1 text-xs ${t.id === client.id ? "bg-[var(--brand-fill)] text-white" : "bg-white/5 text-muted hover:bg-white/10"}`}>{t.name}</button>)}
            <button type="button" className="btn !p-1.5" onClick={() => flip.step(1)} aria-label="next"><ChevronRight size={14} /></button>
          </div>)}
        <p className="text-xs font-semibold uppercase tracking-wider text-muted">{l("Aperçu de la facture (PDF)", "Invoice preview (PDF)")}{pdf.loading ? " …" : ""}</p>
        {!lines.length && <p className="rounded-2xl border border-dashed border-white/15 p-10 text-center text-sm text-muted">{l("Cochez au moins une ligne pour voir la facture.", "Tick at least one line to see the invoice.")}</p>}
        {lines.length > 0 && pdf.url && <iframe key={pdf.url} src={pdf.url} title="preview" className="w-full rounded-lg border bg-white" style={{ height: "78vh" }} />}
        {lines.length > 0 && pdf.error && <p className="text-sm text-danger">{l("L'aperçu n'a pas pu être généré.", "The preview could not be generated.")}</p>}
        <p className="text-[11px] text-muted">{l("Aperçu filigrané : aucun numéro n'est utilisé tant que la facture n'est pas créée.", "Watermarked preview: no invoice number is used until the invoice is created.")}</p>
      </div>
    </>
  );
}
