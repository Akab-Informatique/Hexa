import { Fragment, useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { BellRing, Download, Eye, Mail, Pencil, Plus, Printer, Send, Trash2 } from "lucide-react";
import { computeWithAdminFee } from "@hexa/shared/billing";
import { api } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { useBranding } from "../../lib/theme";
import { fmtDate, money, percent, todayISO, useL, useLocale } from "../../lib/l";
import { Chip, errCode, errMsg, useClients, useFieldErrors } from "../../components/kit";
import { requiredMessage } from "@hexa/shared/errors";
import { Modal } from "../../components/ui";
import TaskDialog from "../tasks/TaskDialog";
import { TaskLink } from "./ApprovalsPage";
import { CreditNoteDialog, qbErrorText } from "./CreditNoteDialog";
import { InvoiceSendPreview, PdfFrame, invoicePdfUrl } from "./PdfPreview";
import { codeText as igCode } from "../../admin/IntegrationPanels";

interface Line { id?: string; kind?: "normal" | "admin_fee"; workedHours?: number | null; description: string; note?: string; unit?: "h" | ""; quantity: number; unitPrice: number; taxable: boolean; billingItemId?: string | null; contractName?: string | null; amount?: number; taskId?: string | null; taskTitle?: string | null }
interface Pay { id: string; paidOn: string; amountCents: number; method: string; reference: string; note: string; byName: string | null }
interface Detail {
  id: string; number: string; clientId: string; clientName: string; status: "draft" | "sent" | "paid" | "void"; view: string; issueDate: string; dueDate: string; sentAt: string | null; total: number; subtotal: number; gst: number; qst: number;
  notes: string; poNumber: string; emailedAt: string | null; paid: number; balance: number; lines: Line[]; payments: Pay[]; rates: { gst: number; qst: number; adminFee?: { enabled: boolean; percent: number } };
  address: string; city: string; province: string; postalCode: string; billingEmail: string; clientEmail: string;
  adminFeeApplies?: boolean; adminFeeMode?: "line" | "included"; quickbooksId: string | null; quickbooksError: string; quickbooksTaxTotal?: string | null; quickbooksTaxMismatch?: boolean; firmPayTaskId: string | null; recipient: { name: string; email: string | null; contactName: string | null };
}

export const viewTone = (v: string) => (v === "paid" ? "ok" : v === "overdue" ? "danger" : v === "partial" || v === "open" ? "warn" : "off") as "ok" | "warn" | "danger" | "off";
export const viewLabel = (v: string, l: (a: string, b: string) => string) => ({ draft: l("Brouillon", "Draft"), open: l("Envoyée", "Sent"), overdue: l("En retard", "Overdue"), partial: l("Partielle", "Partial"), paid: l("Payée", "Paid"), voided: l("Annulée", "Voided") }[v] ?? v);

function codeText(code: string, l: (a: string, b: string) => string) {
  const m: Record<string, [string, string]> = {
    invoice_has_payments: ["Une facture avec des paiements ne peut pas être annulée : retirez d'abord les paiements.", "An invoice with payments cannot be voided: remove the payments first."],
    no_billing_contact: ["Aucune personne ressource pour la facturation.", "No billing contact."],
    mailjet_not_configured: ["Mailjet n'est pas configuré.", "Mailjet is not configured."],
    mail_failed: ["Le courriel n'a pas pu être envoyé.", "The email could not be sent."],
    payment_exceeds_balance: ["Le paiement dépasse le solde.", "The payment is more than the balance."], invoice_not_sent: ["Envoyez la facture avant d'enregistrer un paiement.", "Send the invoice before recording a payment."],
  };
  return m[code] ? l(...m[code]!) : igCode(code, l);
}

export function InvoiceDialog({ id, onClose, onChanged, onStatement }: { id: string | null; onClose: () => void; onChanged: () => Promise<void>; onStatement: (clientId: string) => void }) {
  const l = useL();
  const loc = useLocale();
  const { can } = useAuth();
  const brand = useBranding();
  const clients = useClients();
  const detail = useQuery({ queryKey: ["invoice", id], queryFn: () => api<Detail>(`/api/accounting/invoices/${id}`), enabled: Boolean(id) });
  const settings = useQuery({ queryKey: ["acct-settings"], queryFn: () => api<{ gst: number; qst: number }>("/api/accounting/settings") });
  const [clientId, setClientId] = useState("");
  const [lines, setLines] = useState<Line[] | null>(null);
  const [issueDate, setIssueDate] = useState<string | null>(null);
  const [dueDate, setDueDate] = useState<string | null>(null);
  const [po, setPo] = useState<string | null>(null);
  const [notes, setNotes] = useState<string | null>(null);
  const [sheet, setSheet] = useState(false);
  const [task, setTask] = useState<string | null>(null);
  const [pay, setPay] = useState<null | { amount: string; method: string; reference: string; paidOn: string }>(null);
  const [error, setError] = useState("");
  const fe = useFieldErrors();
  const [send, setSend] = useState<null | "sent" | "reminder">(null);
  const [preview, setPreview] = useState(false);
  const [pdfBusy, setPdfBusy] = useState(false);
  const [credit, setCredit] = useState(false);
  const [feeToggle, setFeeToggle] = useState<boolean | null>(null);
  const [livePdf, setLivePdf] = useState<{ url: string | null; loading: boolean; error: boolean }>({ url: null, loading: false, error: false });
  const qb = useQuery({ queryKey: ["qb-status"], queryFn: () => api<{ connected: boolean }>("/api/accounting/quickbooks/status"), enabled: can("accounting.invoices.manage") });
  const d = detail.data;
  useEffect(() => { setLines(null); setSheet(false); setFeeToggle(null); }, [id]);
  useEffect(() => () => { if (livePdf.url) URL.revokeObjectURL(livePdf.url); }, [livePdf.url]);

  const draft = !d || d.status === "draft";
  const rows = lines ?? d?.lines.filter((r) => r.kind !== "admin_fee") ?? [{ description: "", quantity: 1, unitPrice: 0, taxable: true }];
  const rates = d?.rates ?? settings.data ?? { gst: 5, qst: 9.975 };
  // The administration fee line is worked out by the server (percent of the other lines); shown here read-only, with this toggle.
  const feePercent = d?.rates.adminFee?.percent ?? 5;
  const feeOn = feeToggle ?? Boolean(d?.adminFeeApplies);
  // Fee included in the rates: the prices on the lines are final, there is no fee line and no toggle.
  const feeIncluded = d?.adminFeeMode === "included";
  const calc = computeWithAdminFee(rows.map((r) => ({ quantity: Number(r.quantity) || 0, unitPrice: Number(r.unitPrice) || 0, taxable: r.taxable })), rates, d && feeOn && !feeIncluded ? feePercent : null);
  const feeLine = d ? d.lines.find((r) => r.kind === "admin_fee") : undefined;
  const feeDesc = feeLine?.description ?? `Frais d'administration (${new Intl.NumberFormat("fr-CA", { maximumFractionDigits: 3 }).format(feePercent)} %)`;
  const setRow = (i: number, patch: Partial<Line>) => setLines(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const manage = can("accounting.invoices.manage");
  const showSheet = sheet || (d && d.status !== "draft");
  const refreshAll = async () => { await onChanged(); await detail.refetch(); };
  const run = async (fn: () => Promise<unknown>, close = false) => { setError(""); fe.clear(); try { await fn(); await refreshAll(); if (close) onClose(); } catch (e) { setError(codeText(errCode(e), l)); fe.from(e); } };

  const save = () => {
    // A French message and a highlighted field before anything is sent.
    const missing: Record<string, string> = {};
    if (!id && !clientId) missing.clientId = requiredMessage("clientId");
    if (!rows.some((r) => r.description.trim())) missing.lines = requiredMessage("lines");
    if (Object.keys(missing).length) { fe.set(missing); setError(Object.values(missing)[0]!); return Promise.resolve(); }
    return saveNow();
  };
  const saveNow = () => run(async () => {
    const payload = { lines: rows.filter((r) => r.description.trim()).map((r) => ({ ...(r.id ? { id: r.id } : {}), description: r.description, note: r.note ?? "", unit: r.unit ?? "", quantity: Number(r.quantity), unitPrice: Number(r.unitPrice), taxable: r.taxable })), issueDate: issueDate ?? d?.issueDate, dueDate: dueDate ?? d?.dueDate, poNumber: po ?? d?.poNumber ?? "", notes: notes ?? d?.notes, ...(d && feeToggle !== null ? { adminFeeApplies: feeToggle } : {}) };
    if (id) await api(`/api/accounting/invoices/${id}`, { method: "PUT", body: payload }); else await api("/api/accounting/invoices", { body: { clientId, ...payload } });
  }, true);
  const downloadPdf = async () => {
    if (!d) return;
    setError(""); setPdfBusy(true);
    try {
      const r = await fetch(`/api/accounting/invoices/${d.id}/pdf`, { credentials: "same-origin" });
      if (!r.ok) throw new Error(String(r.status));
      const url = URL.createObjectURL(await r.blob());
      const a = document.createElement("a"); a.href = url; a.download = `Facture-${d.number}.pdf`; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch { setError(l("Le PDF n'a pas pu être téléchargé.", "The PDF could not be downloaded.")); } finally { setPdfBusy(false); }
  };
  // The PDF of the lines as they are on screen (saved or not): the server draws them, the fee line included, watermarked.
  const refreshPdf = async () => {
    if (!d) return;
    setLivePdf((p) => ({ ...p, loading: true, error: false }));
    try {
      const r = await fetch("/api/accounting/invoices/preview-pdf", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({
        clientId: d.clientId, invoiceId: d.id, lang: l("fr", "en"), lines: rows.filter((x) => x.description.trim()).map((x) => ({ description: x.description, note: x.note ?? "", unit: x.unit ?? "", quantity: Number(x.quantity) || 0.01, unitPrice: Number(x.unitPrice) || 0, taxable: x.taxable })),
        issueDate: issueDate ?? d.issueDate, dueDate: dueDate ?? d.dueDate, poNumber: po ?? d.poNumber ?? "", notes: notes ?? d.notes ?? "", ...(feeToggle !== null ? { adminFee: feeToggle } : {}) }) });
      if (!r.ok) throw new Error(String(r.status));
      const url = URL.createObjectURL(await r.blob());
      setLivePdf((p) => { if (p.url) URL.revokeObjectURL(p.url); return { url, loading: false, error: false }; });
    } catch { setLivePdf((p) => ({ ...p, loading: false, error: true })); }
  };
  const deleteDraft = () => { if (window.confirm(l(`Supprimer définitivement le brouillon ${d?.number} ? Le travail sera remis « À facturer ». Le numéro ne sera pas réutilisé.`, `Permanently delete draft ${d?.number}? The work goes back to “To invoice”. The number is not reused.`))) void run(() => api(`/api/accounting/invoices/${id}`, { method: "DELETE" }), true); };
  // The preview follows the edits: once it is open, it is redrawn about a second after the last change.
  const liveKey = JSON.stringify([rows, issueDate, dueDate, po, notes, feeToggle]);
  useEffect(() => {
    if (!d || !draft || !livePdf.url) return;
    const timer = setTimeout(() => void refreshPdf(), 900);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liveKey]);
  if (id && !d) return null; // after every hook
  const action = (a: "send" | "pay" | "void") => run(() => api(`/api/accounting/invoices/${id}/action`, { body: { action: a } }), a === "void");

  return (
    <Modal title={d ? `${l("Facture", "Invoice")} ${d.number}` : l("Nouvelle facture", "New invoice")} onClose={onClose} wide>
      {d && <div className="mb-3 flex flex-wrap items-center gap-2"><Chip tone={viewTone(d.view)}>{viewLabel(d.view, l)}</Chip>{d.status !== "draft" && d.view !== "paid" && d.view !== "voided" && <span className="text-sm">{l("Solde", "Balance")}: <b>{money(d.balance, loc)}</b></span>}
        <div className="flex-1" />
        {d.status === "draft" && <button className="btn !py-1 text-xs" onClick={() => setSheet(!sheet)}>{sheet ? <><Pencil size={13} />{l("Modifier", "Edit")}</> : <><Eye size={13} />{l("Aperçu", "Preview")}</>}</button>}
        {manage && d.status !== "draft" && d.status !== "void" && <button className="btn !py-1 text-xs" onClick={() => void run(() => api(`/api/accounting/invoices/${id}/emailed`, { body: { emailed: !d.emailedAt } }))}><Mail size={13} color={d.emailedAt ? "var(--ok)" : undefined} />{d.emailedAt ? l("Marquée envoyée par courriel", "Marked as emailed") : l("Marquer envoyée par courriel", "Mark as emailed")}</button>}
        {manage && d.status === "sent" && <button className="btn !py-1 text-xs" onClick={() => setSend("sent")}><Send size={13} />{l("Envoyer par courriel", "Email it")}</button>}
        {manage && d.status === "sent" && d.balance > 0 && d.dueDate < todayISO() && <button className="btn !py-1 text-xs" onClick={() => setSend("reminder")}><BellRing size={13} />{l("Rappel", "Reminder")}</button>}
        {manage && qb.data?.connected && d.status === "sent" && <button className="btn !py-1 text-xs" title={d.quickbooksError || undefined} onClick={() => void run(async () => { await api(`/api/accounting/quickbooks/invoices/${d.id}`, { body: {} }); })}>{d.quickbooksError ? l("Réessayer QuickBooks", "Retry QuickBooks") : "QuickBooks"}{d.quickbooksId ? " ✓" : ""}{d.quickbooksError ? " ⚠" : ""}</button>}
        {(d.status === "sent" || d.status === "paid") && can("accounting.invoices.edit", "accounting.invoices.manage") && <button className="btn !py-1 text-xs" onClick={() => setCredit(true)}>{l("Note de crédit", "Credit note")}</button>}
        <button className="btn !py-1 text-xs" onClick={() => onStatement(d.clientId)}>{l("Relevé du client", "Client statement")}</button></div>}

      {showSheet && d ? (
        <div id="print-area" className="invoice-sheet rounded-xl bg-white p-6 text-sm text-neutral-900">
          <div className="mb-4 flex items-start justify-between">
            <div><div className="text-xl font-bold">{brand.appName}</div><div className="text-xs text-neutral-500">{l("Facture", "Invoice")}</div></div>
            <div className="rounded-lg border border-neutral-300 p-3 text-right text-xs"><div className="text-neutral-500">{l("Date", "Date")}</div><div className="font-semibold">{fmtDate(d.issueDate, loc)}</div><div className="mt-1 text-neutral-500"># {l("facture", "invoice")}</div><div className="font-semibold">{d.number}</div></div>
          </div>
          <div className="mb-4 grid grid-cols-2 gap-4">
            <div className="rounded-lg border border-neutral-300 p-3"><div className="mb-1 text-xs text-neutral-500">{l("Facturé à", "Bill to")}</div><div className="font-semibold">{d.clientName}</div><div className="text-xs">{[d.address, d.city, d.province, d.postalCode].filter(Boolean).join(", ")}</div></div>
            <div className="rounded-lg border border-neutral-300 p-3 text-xs"><div className="flex justify-between"><span className="text-neutral-500">{l("Paiement dû", "Payment due")}</span><b>{fmtDate(d.dueDate, loc)}</b></div>{d.poNumber && <div className="flex justify-between"><span className="text-neutral-500">{l("Bon de commande", "PO number")}</span><b>{d.poNumber}</b></div>}</div>
          </div>
          <table className="w-full border-collapse text-xs"><thead><tr className="border-b-2 border-neutral-800 text-left"><th className="py-1.5">{l("Description", "Description")}</th><th className="text-right">{l("Qté", "Qty")}</th><th className="text-right">{l("Taux", "Rate")}</th><th className="text-right">{l("Montant", "Amount")}</th></tr></thead>
            <tbody>{d.lines.map((r, i) => <tr key={i} className="border-b border-neutral-200"><td className="py-1.5">{r.description}{r.note && <div className="whitespace-pre-line text-neutral-500">{r.note}</div>}{r.workedHours != null && <div className="print:hidden"><WorkedGap worked={r.workedHours} billed={Number(r.quantity) || 0} light /></div>}{r.taskId && <div className="print:hidden"><TaskLink id={r.taskId} title={r.taskTitle} onOpen={setTask} /></div>}{r.contractName && <div className="text-neutral-500">{r.contractName}</div>}</td><td className="text-right">{r.quantity}{r.unit === "h" ? " h" : ""}</td><td className="text-right">{money(r.unitPrice, loc)}</td><td className="text-right">{money(r.amount, loc)}</td></tr>)}</tbody></table>
          <div className="ml-auto mt-3 w-64 space-y-1 text-xs">
            <div className="flex justify-between"><span>{l("Sous-total", "Subtotal")}</span><span>{money(d.subtotal, loc)}</span></div><div className="flex justify-between"><span>TPS/GST ({percent(d.rates.gst, loc)})</span><span>{money(d.gst, loc)}</span></div><div className="flex justify-between"><span>TVQ/QST ({percent(d.rates.qst, loc)})</span><span>{money(d.qst, loc)}</span></div>
            <div className="flex justify-between border-t border-neutral-800 pt-1 text-sm font-bold"><span>Total</span><span>{money(d.total, loc)}</span></div>
            {d.paid > 0 && <div className="flex justify-between"><span>{l("Payé", "Paid")}</span><span>−{money(d.paid, loc)}</span></div>}
            {d.paid > 0 && <div className="flex justify-between font-bold"><span>{l("Solde dû", "Balance due")}</span><span>{money(d.balance, loc)}</span></div>}
          </div>
          {d.notes && <p className="mt-4 whitespace-pre-wrap text-xs text-neutral-600">{d.notes}</p>}
        </div>
      ) : (
        <>
          <div className="mb-4 grid gap-x-4 sm:grid-cols-4">
            <label className="mb-3"><span className="label">Client</span>{d ? <div className="py-2 text-sm font-medium">{d.clientName}</div> : <select className="input" data-field="clientId" aria-invalid={fe.errors.clientId ? true : undefined} value={clientId} onChange={(e) => { setClientId(e.target.value); fe.clear("clientId"); }}><option value="">—</option>{clients.data?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>}{fe.errors.clientId && <span role="alert" className="mt-1 block text-xs text-danger">{fe.errors.clientId}</span>}</label>
            <label className="mb-3"><span className="label">{l("Date d'émission", "Issue date")}</span><input className="input" type="date" value={issueDate ?? d?.issueDate ?? todayISO()} onChange={(e) => setIssueDate(e.target.value)} /></label>
            <label className="mb-3"><span className="label">{l("Échéance", "Due date")}</span><input className="input" type="date" value={dueDate ?? d?.dueDate ?? ""} onChange={(e) => setDueDate(e.target.value)} /></label>
            <label className="mb-3"><span className="label">{l("# bon de commande", "PO number")}</span><input className="input" value={po ?? d?.poNumber ?? ""} onChange={(e) => setPo(e.target.value)} /></label>
          </div>
          {d && <p className="-mt-2 mb-3 text-xs text-muted">{l("L'échéance se recalcule à l'envoi (jour d'envoi + délai du client + 1 jour), sauf si vous la modifiez ici.", "The due day is recalculated on sending (send day + client terms + 1 day), unless you change it here.")}</p>}
          <div className="overflow-x-auto"><table className="grid"><thead><tr><th>{l("Description", "Description")}</th><th style={{ width: 80 }}>{l("Qté", "Qty")}</th><th style={{ width: 110 }}>{l("Prix unitaire", "Unit price")}</th><th style={{ width: 60 }}>{l("Taxable", "Tax")}</th><th style={{ width: 100 }} className="text-right">{l("Montant", "Amount")}</th><th style={{ width: 36 }} /></tr></thead>
            <tbody>{rows.map((r, i) => (
              <Fragment key={i}><tr>
                <td><input className="input" {...(i === rows.findIndex((x) => !x.description.trim()) ? { "data-field": "lines" } : {})} aria-invalid={fe.errors.lines && !r.description.trim() ? true : undefined} value={r.description} onChange={(e) => { setRow(i, { description: e.target.value }); fe.clear("lines"); }} />{r.workedHours != null && <WorkedGap worked={r.workedHours} billed={Number(r.quantity) || 0} />}{r.taskId && <div className="mt-1"><TaskLink id={r.taskId} title={r.taskTitle} onOpen={setTask} /></div>}</td>
                <td><input className="input" type="number" step="0.01" value={r.quantity} onChange={(e) => setRow(i, { quantity: e.target.value as unknown as number })} /></td>
                <td><input className="input" type="number" step="0.01" value={r.unitPrice} onChange={(e) => setRow(i, { unitPrice: e.target.value as unknown as number })} /></td>
                <td className="text-center"><input type="checkbox" className="h-4 w-4 accent-[var(--brand)]" checked={r.taxable} onChange={(e) => setRow(i, { taxable: e.target.checked })} /></td>
                <td className="text-right">{money(calc.lines[i]?.amount, loc)}</td>
                <td>{rows.length > 1 && <button className="text-muted hover:text-danger" onClick={() => setLines(rows.filter((_, j) => j !== i))} aria-label={l("Supprimer la ligne", "Remove the line")}><Trash2 size={14} /></button>}</td>
              </tr>
              <tr className="border-b border-white/10"><td colSpan={6}><input className="input !py-1 text-xs" maxLength={1000} placeholder={l("Note sous la ligne (facultatif, imprimée sur la facture)", "Note under the line (optional, printed on the invoice)")} value={r.note ?? ""} onChange={(e) => setRow(i, { note: e.target.value })} /></td></tr>
              </Fragment>))}
              {d && feeOn && !feeIncluded && <tr className="opacity-80"><td><input className="input" disabled value={feeDesc} readOnly /></td><td /><td /><td className="text-center text-xs text-muted">✓</td><td className="text-right">{money(calc.feeLine ? calc.fee : 0, loc)}</td><td /></tr>}</tbody></table></div>
          {fe.errors.lines && <p role="alert" className="mt-1 text-xs text-danger">{fe.errors.lines}</p>}
          {d && !feeIncluded && (d.rates.adminFee?.enabled || d.adminFeeApplies) && <label className="mt-2 flex items-center gap-2 text-xs"><input type="checkbox" className="h-4 w-4 accent-[var(--brand)]" checked={feeOn} onChange={(e) => setFeeToggle(e.target.checked)} />{l(`Frais d'administration (${feePercent} %) sur cette facture`, `Administration fee (${feePercent}%) on this invoice`)}</label>}
          <button className="btn mt-2" onClick={() => setLines([...rows, { description: "", quantity: 1, unitPrice: 0, taxable: true }])}><Plus size={14} />{l("Ligne", "Line")}</button>
          <div className="ml-auto mt-4 w-full max-w-xs space-y-1 text-sm">
            <div className="flex justify-between"><span className="text-muted">{l("Sous-total", "Subtotal")}</span><span>{money(calc.subtotal, loc)}</span></div>
            <div className="flex justify-between"><span className="text-muted">TPS/GST ({rates.gst}%)</span><span>{money(calc.gst, loc)}</span></div>
            <div className="flex justify-between"><span className="text-muted">TVQ/QST ({percent(rates.qst, loc)})</span><span>{money(calc.qst, loc)}</span></div>
            <div className="flex justify-between border-t border-white/15 pt-1 text-base font-semibold"><span>Total</span><span>{money(calc.total, loc)}</span></div>
          </div>
          <label className="mb-4 mt-4 block"><span className="label">Notes</span><textarea className="input" rows={2} value={notes ?? d?.notes ?? ""} onChange={(e) => setNotes(e.target.value)} /></label>
          {d && draft && (
            <div className="mb-4">
              <button className="btn" type="button" disabled={livePdf.loading} onClick={() => void refreshPdf()}><Eye size={14} />{livePdf.url ? l("Rafraîchir l'aperçu PDF", "Refresh the PDF preview") : l("Aperçu PDF des lignes actuelles", "PDF preview of the current lines")}{livePdf.loading ? " …" : ""}</button>
              {livePdf.error && <p role="alert" className="mt-1 text-xs text-danger">{l("L'aperçu n'a pas pu être généré.", "The preview could not be generated.")}</p>}
              {livePdf.url && <iframe key={livePdf.url} src={livePdf.url} title="preview" className="mt-2 w-full rounded-lg border bg-white" style={{ height: "60vh" }} />}
            </div>)}
        </>
      )}

      {d && d.status !== "draft" && d.status !== "void" && (
        <section className="glass-flat mt-4 p-3">
          <div className="mb-2 flex items-center justify-between"><h3 className="text-sm font-semibold">{l("Paiements", "Payments")}</h3>
            {manage && d.balance > 0 && <button className="btn !py-1 text-xs" onClick={() => setPay({ amount: String(d.balance), method: "cheque", reference: "", paidOn: todayISO() })}><Plus size={13} />{l("Paiement", "Payment")}</button>}</div>
          {!d.payments.length ? <p className="text-xs text-muted">{l("Aucun paiement.", "No payments.")}</p> : (
            <table className="grid"><tbody>{d.payments.map((p) => (
              <tr key={p.id}><td>{fmtDate(p.paidOn, loc)}</td><td>{money(p.amountCents / 100, loc)}</td><td className="text-muted">{p.method === "credit_note" ? l("Note de crédit", "Credit note") : p.method}{p.reference ? ` · ${p.reference}` : ""}</td><td className="text-xs text-muted">{p.byName}</td>
                <td className="text-right">{manage && p.method !== "credit_note" && <button className="btn btn-danger !p-1.5" aria-label="remove payment" onClick={() => { if (window.confirm(l("Retirer ce paiement ?", "Remove this payment?"))) void run(() => api(`/api/accounting/invoices/${d.id}/payments/${p.id}`, { method: "DELETE" })); }}><Trash2 size={13} /></button>}</td></tr>))}</tbody></table>)}
          {pay && (
            <div className="mt-3 flex flex-wrap items-end gap-2">
              <label><span className="label">{l("Montant", "Amount")}</span><input className="input !w-28" type="number" step="0.01" value={pay.amount} onChange={(e) => setPay({ ...pay, amount: e.target.value })} /></label>
              <label><span className="label">{l("Date", "Date")}</span><input className="input" type="date" value={pay.paidOn} onChange={(e) => setPay({ ...pay, paidOn: e.target.value })} /></label>
              <label><span className="label">{l("Mode", "Method")}</span><select className="input" value={pay.method} onChange={(e) => setPay({ ...pay, method: e.target.value })}><option value="cheque">{l("Chèque", "Cheque")}</option><option value="transfer">{l("Virement", "Transfer")}</option><option value="card">{l("Carte", "Card")}</option><option value="cash">{l("Comptant", "Cash")}</option><option value="other">{l("Autre", "Other")}</option></select></label>
              <label className="min-w-[140px] flex-1"><span className="label">{l("Référence", "Reference")}</span><input className="input" value={pay.reference} onChange={(e) => setPay({ ...pay, reference: e.target.value })} /></label>
              <button className="btn btn-primary" onClick={() => void run(async () => { await api(`/api/accounting/invoices/${d.id}/payments`, { body: { amount: Number(pay.amount), paidOn: pay.paidOn, method: pay.method, reference: pay.reference } }); setPay(null); })}>{l("Enregistrer", "Record")}</button>
              <button className="btn" onClick={() => setPay(null)}>{l("Annuler", "Cancel")}</button>
            </div>)}
        </section>)}

      {error && <p role="alert" className="mb-3 mt-3 text-sm text-danger">{error}</p>}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
        <div className="flex gap-2">
          {d && <button className="btn" disabled={pdfBusy} onClick={() => void downloadPdf()}><Download size={15} />{l("Télécharger le PDF", "Download PDF")}</button>}
          {d && <button className="btn" onClick={() => window.print()}><Printer size={15} />{l("Imprimer", "Print")}</button>}
          {d && manage && d.status === "draft" && <button className="btn btn-danger" onClick={deleteDraft}><Trash2 size={15} />{l("Supprimer le brouillon", "Delete the draft")}</button>}
          {d && manage && d.paid === 0 && (d.status === "draft" || d.status === "sent") && <button className="btn btn-danger" onClick={() => { if (window.confirm(l("Annuler cette facture ? Le travail retournera dans À approuver.", "Void this invoice? The work goes back to approval."))) void action("void"); }}>{l("Annuler la facture", "Void")}</button>}
        </div>
        <div className="flex gap-2"><button className="btn" onClick={onClose}>{l("Fermer", "Close")}</button>
          {draft && !sheet && <button className="btn" onClick={() => void save()}>{l("Enregistrer", "Save")}</button>}
          {d && manage && d.status === "draft" && <button className="btn btn-primary" onClick={() => setPreview(true)}>{l("Envoyer (finaliser)", "Send (finalize)")}</button>}</div>
      </div>
      {d?.firmPayTaskId && <p className="mt-3 text-xs text-muted">{l("Tâche de paiement créée", "Payment task created")} → <Link className="text-brand-text underline" to={`/tasks?open=${d.firmPayTaskId}`} onClick={onClose}>{l("Ouvrir la tâche", "Open the task")}</Link></p>}
      {d?.quickbooksTaxMismatch && <p className="mt-3 text-xs text-warn" role="alert">⚠ {l("Taxes différentes dans QuickBooks", "Tax differs in QuickBooks")}{d.quickbooksTaxTotal != null ? ` (${Number(d.quickbooksTaxTotal).toFixed(2)} $)` : ""}</p>}
      {d?.quickbooksError && <p className="mt-3 text-xs text-warn">QuickBooks : {qbErrorText(d.quickbooksError, l)}</p>}
      {credit && d && <CreditNoteDialog id={null} prefill={{ clientId: d.clientId, invoiceId: d.id, lines: d.lines.map((r) => ({ description: r.description, quantity: r.quantity, unitPrice: r.unitPrice, taxable: r.taxable })) }} onClose={() => setCredit(false)} onChanged={async () => { await refreshAll(); }} />}
      {task && <TaskDialog taskId={task} onClose={() => { setTask(null); void detail.refetch(); }} />}
      {preview && d && <InvoiceSendPreview ids={[d.id]} onClose={() => setPreview(false)} onDone={refreshAll} extra={() => <button className="btn" onClick={() => { setPreview(false); void action("send"); }}>{l("Finaliser sans envoyer", "Finalize without sending")}</button>} />}
      {send && d && <SendDialog kind={send} invoiceId={d.id} number={d.number} clientId={d.clientId} recipient={d.recipient} onClose={() => setSend(null)} onSent={refreshAll} />}
    </Modal>
  );
}

/** « Travaillé : X h / Facturé : Y h (écart ±Z h) »: shown to administrators only (the server sends the worked hours only to them). */
function WorkedGap({ worked, billed, light }: { worked: number; billed: number; light?: boolean }) {
  const l = useL();
  const gap = Math.round((billed - worked) * 100) / 100;
  const h = (n: number) => String(Math.round(n * 100) / 100).replace(".", l(",", "."));
  return <div className={`mt-1 text-[11px] ${light ? "text-neutral-500" : "text-muted"}`}>{l("Travaillé", "Worked")} : {h(worked)} h / {l("Facturé", "Billed")} : {h(billed)} h ({l("écart", "gap")} {gap > 0 ? "+" : gap < 0 ? "−" : "±"}{h(Math.abs(gap))} h)</div>;
}

function NoContact({ clientId }: { clientId: string }) {
  const l = useL();
  return <p role="alert" className="text-sm text-danger">{l("Aucune personne ressource pour la facturation", "No billing contact")} · <Link className="underline" to={`/clients/${clientId}?tab=contacts`}>{l("Ajouter une personne ressource", "Add a contact")}</Link></p>;
}

/** Emails the invoice (or a reminder) with its PDF attached; the recipient is always the client's billing contact. */
function SendDialog({ kind, invoiceId, number, clientId, recipient, onClose, onSent }: { kind: "sent" | "reminder"; invoiceId: string; number: string; clientId: string; recipient: Detail["recipient"]; onClose: () => void; onSent: () => Promise<unknown> }) {
  const l = useL();
  const [lang, setLang] = useState<"" | "fr" | "en">(""); // "" = the client's own invoice language
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [noContact, setNoContact] = useState(!recipient.email);
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true); setError("");
    try { await api(`/api/accounting/invoices/${invoiceId}/${kind === "sent" ? "email" : "reminder"}`, { body: { ...(lang ? { lang } : {}), ...(kind === "sent" && note ? { note } : {}) } }); await onSent(); onClose(); }
    catch (e) { const c = errCode(e); if (c === "no_billing_contact") setNoContact(true); else setError(c === "nothing_due" ? l("Cette facture n'est pas en retard.", "This invoice is not late.") : codeText(c, l)); }
    finally { setBusy(false); }
  };
  return (
    <Modal title={kind === "sent" ? `${l("Envoyer la facture", "Email invoice")} ${number}` : `${l("Rappel de paiement", "Payment reminder")} · ${number}`} onClose={onClose} wide>
      <div className="mb-4"><PdfFrame url={invoicePdfUrl(invoiceId)} title={number} height="45vh" /></div>
      <div className="mb-4"><span className="label">{l("Destinataire", "Recipient")}</span>{noContact || !recipient.email ? <NoContact clientId={clientId} /> : <div className="py-1 text-sm">{recipient.contactName ? `${recipient.contactName} · ` : ""}{recipient.email}</div>}</div>
      <label className="mb-4 block"><span className="label">{l("Langue du message", "Message language")}</span><select className="input" value={lang} onChange={(e) => setLang(e.target.value as "" | "fr" | "en")}><option value="">{l("Langue du client", "Client's language")}</option><option value="fr">Français</option><option value="en">English</option></select></label>
      {kind === "sent" && <label className="mb-4 block"><span className="label">{l("Mot personnel (option)", "Personal note (optional)")}</span><textarea className="input" rows={3} value={note} onChange={(e) => setNote(e.target.value)} /></label>}
      <p className="mb-3 text-xs text-muted">{l("Le message contient le détail de la facture (échéance, solde) et le PDF est joint.", "The message holds the invoice's details (due date, balance) and the PDF is attached.")}</p>
      {error && <p role="alert" className="mb-3 text-sm text-danger">{error}</p>}
      <div className="flex justify-end gap-2"><button className="btn" onClick={onClose}>{l("Annuler", "Cancel")}</button><button className="btn btn-primary" disabled={busy || noContact || !recipient.email} onClick={() => void go()}><Send size={14} />{l("Envoyer", "Send")}</button></div>
    </Modal>
  );
}
