import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Download, Plus, Send, Trash2 } from "lucide-react";
import { computeInvoice } from "@hexa/shared/billing";
import { api, ApiError, sharedText } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { fmtDate, money, percent, todayISO, useL, useLocale } from "../../lib/l";
import { Chip, useClients } from "../../components/kit";
import { Modal } from "../../components/ui";
import { PdfFrame, creditPdfUrl } from "./PdfPreview";
import { codeText as igCodeText } from "../../admin/IntegrationPanels";

/** The QuickBooks error kept on a document (« code: détail ») as a French sentence; the technical detail follows in parentheses. */
export function qbErrorText(raw: string, l: (a: string, b: string) => string): string {
  const [code = "", ...rest] = raw.split(":");
  const text = /^[a-z0-9_]+$/.test(code.trim()) ? igCodeText(code.trim(), l) : "";
  const detail = rest.join(":").trim();
  return text && text !== code.trim() ? `${text}${detail ? ` (${detail})` : ""}` : raw;
}

interface Line { description: string; quantity: number | string; unitPrice: number | string; taxable: boolean; amount?: number }
interface Detail {
  id: string; number: string; clientId: string; clientName: string; invoiceId: string | null; invoiceNumber: string | null; status: "draft" | "issued" | "void"; issueDate: string; reason: string; notes: string;
  total: number; subtotal: number; gst: number; qst: number; emailedAt: string | null; quickbooksId: string | null; quickbooksError: string; quickbooksTaxTotal?: string | null; quickbooksTaxMismatch?: boolean; lines: Line[]; rates: { gst: number; qst: number };
  recipient: { name: string; email: string | null; contactName: string | null };
}
interface OpenInv { id: string; number: string; balance: number; total: number }
export interface CreditPrefill { clientId: string; invoiceId: string; lines: Line[] }

export const creditTone = (s: string) => (s === "issued" ? "ok" : s === "void" ? "danger" : "off") as "ok" | "danger" | "off";
export const creditLabel = (s: string, l: (a: string, b: string) => string) => ({ draft: l("Brouillon", "Draft"), issued: l("Émise", "Issued"), void: l("Annulée", "Void") }[s] ?? s);

type L = (a: string, b: string) => string;
function codeText(code: string, detail: string, l: L) {
  const m: Record<string, [string, string]> = {
    invoice_not_of_client: ["Cette facture n'appartient pas à ce client.", "This invoice does not belong to this client."],
    invoice_not_sent: ["La facture doit d'abord être envoyée.", "The invoice must be sent first."],
    credit_exceeds_balance: [`La note de crédit dépasse le solde de la facture${detail ? ` (${detail} $)` : ""}.`, `The credit note is more than the invoice balance${detail ? ` ($${detail})` : ""}.`],
    credit_note_empty: ["La note de crédit est vide.", "The credit note is empty."],
    only_drafts_can_be_issued: ["Seul un brouillon peut être émis.", "Only a draft can be issued."],
    only_drafts_can_be_edited: ["Seul un brouillon peut être modifié.", "Only a draft can be edited."],
    already_void: ["Déjà annulée.", "Already void."],
    cannot_apply: ["Cette note de crédit ne peut pas être appliquée.", "This credit note cannot be applied."],
    credit_note_not_issued: ["La note de crédit n'est pas émise.", "The credit note is not issued."],
    no_billing_contact: ["Aucune personne ressource pour la facturation.", "No billing contact."],
    mailjet_not_configured: ["Mailjet n'est pas configuré.", "Mailjet is not configured."],
    mail_failed: ["Le courriel n'a pas pu être envoyé.", "The email could not be sent."],
  };
  return m[code] ? l(...m[code]!) : sharedText(code, l);
}
const errOf = (e: unknown, l: L) => {
  if (!(e instanceof ApiError)) return l("Une erreur est survenue.", "Something went wrong.");
  const b = e.body as { detail?: unknown } | null;
  return codeText(e.code, b?.detail && e.code === "credit_exceeds_balance" ? String(b.detail) : "", l);
};

function NoContact({ clientId }: { clientId: string }) {
  const l = useL();
  return <p role="alert" className="text-sm text-danger">{l("Aucune personne ressource pour la facturation", "No billing contact")} · <Link className="underline" to={`/clients/${clientId}?tab=contacts`}>{l("Ajouter une personne ressource", "Add a contact")}</Link></p>;
}

export function CreditNoteDialog({ id, prefill, onClose, onChanged }: { id: string | null; prefill?: CreditPrefill | null; onClose: () => void; onChanged: () => Promise<void> | void }) {
  const l = useL();
  const loc = useLocale();
  const { can } = useAuth();
  const clients = useClients();
  const detail = useQuery({ queryKey: ["credit-note", id], queryFn: () => api<Detail>(`/api/accounting/credit-notes/${id}`), enabled: Boolean(id) });
  const settings = useQuery({ queryKey: ["acct-settings"], queryFn: () => api<{ gst: number; qst: number }>("/api/accounting/settings") });
  const manage = can("accounting.invoices.manage");
  const qb = useQuery({ queryKey: ["qb-status"], queryFn: () => api<{ connected: boolean }>("/api/accounting/quickbooks/status"), enabled: manage });
  const d = detail.data;
  const [clientId, setClientId] = useState(prefill?.clientId ?? "");
  const [invoiceId, setInvoiceId] = useState<string | null>(prefill?.invoiceId ?? null);
  const [lines, setLines] = useState<Line[] | null>(prefill?.lines ?? null);
  const [reason, setReason] = useState<string | null>(null);
  const [issueDate, setIssueDate] = useState<string | null>(null);
  const [notes, setNotes] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [busy, setBusy] = useState(false);
  const [issuing, setIssuing] = useState(false);
  const [emailOnIssue, setEmailOnIssue] = useState(true);
  const [emailing, setEmailing] = useState(false);
  const [applyTo, setApplyTo] = useState("");
  const [fromMode, setFromMode] = useState<"" | "full" | "partial">("");
  const [picks, setPicks] = useState<Record<string, string>>({}); // invoice line id -> quantity to credit (a key present = line chosen)
  const cid = d?.clientId ?? clientId;
  const isDraft = !d || d.status === "draft";
  const invId = invoiceId;
  const invs = useQuery({ queryKey: ["open-invoices", cid], queryFn: () => api<{ rows: OpenInv[] }>(`/api/accounting/invoices?status=open&client=${cid}&size=100`).then((r) => r.rows), enabled: Boolean(cid) && (isDraft || (d?.status === "issued" && !d.invoiceId)) });
  const linkedInv = useQuery({ queryKey: ["invoice", invId], queryFn: () => api<{ number: string; balance: number; lines: (Line & { id: string; kind?: string })[] }>(`/api/accounting/invoices/${invId}`), enabled: isDraft && Boolean(invId) });
  useEffect(() => { if (d && d.status === "draft") setInvoiceId(d.invoiceId); }, [d?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  if (id && !d) return null;

  const rows: Line[] = lines ?? d?.lines ?? [{ description: "", quantity: 1, unitPrice: 0, taxable: true }];
  const rates = d?.rates ?? settings.data ?? { gst: 5, qst: 9.975 };
  const calc = computeInvoice(rows.map((r) => ({ quantity: Number(r.quantity) || 0, unitPrice: Number(r.unitPrice) || 0, taxable: r.taxable })), rates);
  const setRow = (i: number, patch: Partial<Line>) => setLines(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const reasonV = reason ?? d?.reason ?? "";
  const over = isDraft && linkedInv.data && calc.total > linkedInv.data.balance + 0.005;
  const refresh = async () => { await onChanged(); if (id) await detail.refetch(); };
  const run = async (fn: () => Promise<unknown>, close = false) => { setError(""); setBusy(true); try { await fn(); await refresh(); if (close) onClose(); } catch (e) { setError(errOf(e, l)); } finally { setBusy(false); } };

  const payload = () => ({ invoiceId: invId, reason: reasonV, notes: notes ?? d?.notes ?? "", issueDate: issueDate ?? d?.issueDate ?? todayISO(), lines: rows.filter((r) => r.description.trim()).map((r) => ({ description: r.description, quantity: Number(r.quantity), unitPrice: Number(r.unitPrice), taxable: r.taxable })) });
  const save = () => run(async () => { if (id) await api(`/api/accounting/credit-notes/${id}`, { method: "PUT", body: payload() }); else await api("/api/accounting/credit-notes", { body: { clientId, ...payload() } }); }, true);
  const prefillLines = () => { if (linkedInv.data) setLines(linkedInv.data.lines.map((x) => ({ description: x.description, quantity: x.quantity, unitPrice: x.unitPrice, taxable: x.taxable }))); };
  const createFromInvoice = () => run(async () => {
    const mode = fromMode as "full" | "partial";
    const lines = Object.entries(picks).map(([invoiceLineId, q]) => ({ invoiceLineId, quantity: Number(q) }));
    await api(`/api/accounting/credit-notes/from-invoice/${invId}`, { body: mode === "full" ? { mode, reason: reasonV || undefined } : { mode, reason: reasonV || undefined, lines } });
  }, true);
  const doIssue = async () => {
    setError(""); setInfo(""); setBusy(true);
    try {
      if (id) await api(`/api/accounting/credit-notes/${id}`, { method: "PUT", body: payload() });
      const r = await api<{ quickbooks: string; emailed?: { to?: string; error?: string } }>(`/api/accounting/credit-notes/${id}/action`, { body: { action: "issue", email: emailOnIssue } });
      const parts = [r.quickbooks === "synced" ? l("QuickBooks : synchronisée.", "QuickBooks: synced.") : r.quickbooks === "error" ? l("QuickBooks : à réessayer.", "QuickBooks: to retry.") : ""];
      if (r.emailed) parts.push(r.emailed.to ? l(`Courriel envoyé à ${r.emailed.to}.`, `Email sent to ${r.emailed.to}.`) : l(`Courriel non envoyé : ${codeText(String(r.emailed.error), "", l)}`, `Email not sent: ${codeText(String(r.emailed.error), "", l)}`));
      setInfo(parts.filter(Boolean).join(" ")); setIssuing(false); await refresh();
    } catch (e) { setError(errOf(e, l)); setIssuing(false); } finally { setBusy(false); }
  };
  const doVoid = (msg: string) => { if (window.confirm(msg)) void run(() => api(`/api/accounting/credit-notes/${id}/action`, { body: { action: "void" } }), d?.status === "draft"); };
  const downloadPdf = async () => {
    if (!d) return;
    setError("");
    try {
      const r = await fetch(`/api/accounting/credit-notes/${d.id}/pdf`, { credentials: "same-origin" });
      if (!r.ok) throw new Error(String(r.status));
      const url = URL.createObjectURL(await r.blob());
      const a = document.createElement("a"); a.href = url; a.download = `Note-de-credit-${d.number}.pdf`; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch { setError(l("Le PDF n'a pas pu être téléchargé.", "The PDF could not be downloaded.")); }
  };
  const sendEmail = () => run(async () => { const r = await api<{ to: string }>(`/api/accounting/credit-notes/${id}/email`, { body: {} }); setEmailing(false); setInfo(l(`Courriel envoyé à ${r.to}.`, `Email sent to ${r.to}.`)); });
  const noContact = d?.status === "issued" && !d.recipient.email;

  return (
    <Modal title={d ? `${l("Note de crédit", "Credit note")} ${d.number}` : l("Nouvelle note de crédit", "New credit note")} onClose={onClose} wide>
      {d && <div className="mb-3 flex flex-wrap items-center gap-2"><Chip tone={creditTone(d.status)}>{creditLabel(d.status, l)}</Chip>
        {d.status === "issued" && <span className="text-xs text-muted">{d.emailedAt ? l("Envoyée par courriel", "Emailed") : l("Pas envoyée par courriel", "Not emailed")}</span>}
        {d.status === "issued" && qb.data?.connected && <span className="text-xs" style={{ color: d.quickbooksError ? "var(--warn)" : d.quickbooksId ? "var(--ok)" : undefined }}>QuickBooks : {d.quickbooksError ? l("à réessayer ⚠", "to retry ⚠") : d.quickbooksId ? l("synchronisée ✓", "synced ✓") : l("non synchronisée", "not synced")}</span>}</div>}

      {isDraft ? (
        <>
          <div className="mb-2 grid gap-x-4 sm:grid-cols-3">
            <label className="mb-3"><span className="label">Client</span>{d ? <div className="py-2 text-sm font-medium">{d.clientName}</div> : <select className="input" value={clientId} onChange={(e) => { setClientId(e.target.value); setInvoiceId(null); }}><option value="">—</option>{clients.data?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>}</label>
            <label className="mb-3"><span className="label">{l("Facture liée (option)", "Related invoice (optional)")}</span><select className="input" value={invoiceId ?? ""} disabled={!cid} onChange={(e) => setInvoiceId(e.target.value || null)}><option value="">—</option>{invId && !invs.data?.some((x) => x.id === invId) && <option value={invId}>{linkedInv.data?.number ?? d?.invoiceNumber ?? invId}</option>}{invs.data?.map((x) => <option key={x.id} value={x.id}>{x.number} · {l("solde", "balance")} {money(x.balance, loc)}</option>)}</select></label>
            <label className="mb-3"><span className="label">{l("Date", "Date")}</span><input className="input" type="date" value={issueDate ?? d?.issueDate ?? todayISO()} onChange={(e) => setIssueDate(e.target.value)} /></label>
          </div>
          {invId && linkedInv.data && <div className="mb-3 flex flex-wrap items-center gap-2 text-xs text-muted"><span>{l("Solde de la facture", "Invoice balance")} : <b>{money(linkedInv.data.balance, loc)}</b></span><button className="btn !py-1 text-xs" onClick={prefillLines}>{l("Préremplir depuis la facture", "Prefill from the invoice")}</button></div>}
          {!id && invId && linkedInv.data && (
            <section className="glass-flat mb-3 p-3">
              <h3 className="mb-2 text-sm font-semibold">{l("Créer à partir de la facture", "Create from the invoice")} {linkedInv.data.number}</h3>
              <div className="mb-2 flex flex-wrap gap-2">
                <button className={`btn ${fromMode === "full" ? "btn-primary" : ""}`} onClick={() => setFromMode("full")}>{l("Totale", "Full")}</button>
                <button className={`btn ${fromMode === "partial" ? "btn-primary" : ""}`} onClick={() => setFromMode("partial")}>{l("Partielle", "Partial")}</button>
              </div>
              {fromMode === "partial" && (
                <div className="mb-2 overflow-x-auto"><table className="grid"><thead><tr><th style={{ width: 36 }} /><th>{l("Description", "Description")}</th><th className="text-right">{l("Qté facturée", "Invoiced qty")}</th><th style={{ width: 110 }}>{l("Qté à créditer", "Qty to credit")}</th></tr></thead>
                  <tbody>{linkedInv.data.lines.filter((x) => x.kind !== "admin_fee").map((x) => (
                    <tr key={x.id}>
                      <td><input type="checkbox" className="h-4 w-4 accent-[var(--brand)]" checked={x.id in picks} onChange={(e) => setPicks((p) => { const n = { ...p }; if (e.target.checked) n[x.id] = String(x.quantity); else delete n[x.id]; return n; })} /></td>
                      <td>{x.description}</td><td className="text-right">{x.quantity}</td>
                      <td><input className="input" type="number" step="0.01" min="0.01" max={Number(x.quantity)} disabled={!(x.id in picks)} value={picks[x.id] ?? ""} onChange={(e) => setPicks((p) => ({ ...p, [x.id]: e.target.value }))} /></td>
                    </tr>))}</tbody></table>
                  <p className="mt-1 text-xs text-muted">{l("Les frais d'administration sont crédités au prorata.", "The admin fee is credited prorata.")}</p></div>)}
              {fromMode && <button className="btn btn-primary" disabled={busy || (fromMode === "partial" && !Object.keys(picks).length)} onClick={() => void createFromInvoice()}>{l("Créer le brouillon", "Create the draft")}</button>}
            </section>)}
          <label className="mb-3 block"><span className="label">{l("Raison (obligatoire)", "Reason (required)")}</span><input className="input" value={reasonV} onChange={(e) => setReason(e.target.value)} /></label>
          <div className="overflow-x-auto"><table className="grid"><thead><tr><th>{l("Description", "Description")}</th><th style={{ width: 80 }}>{l("Qté", "Qty")}</th><th style={{ width: 110 }}>{l("Prix unitaire", "Unit price")}</th><th style={{ width: 60 }}>{l("Taxable", "Tax")}</th><th style={{ width: 100 }} className="text-right">{l("Montant", "Amount")}</th><th style={{ width: 36 }} /></tr></thead>
            <tbody>{rows.map((r, i) => (
              <tr key={i}>
                <td><input className="input" value={r.description} onChange={(e) => setRow(i, { description: e.target.value })} /></td>
                <td><input className="input" type="number" step="0.01" value={r.quantity} onChange={(e) => setRow(i, { quantity: e.target.value })} /></td>
                <td><input className="input" type="number" step="0.01" value={r.unitPrice} onChange={(e) => setRow(i, { unitPrice: e.target.value })} /></td>
                <td className="text-center"><input type="checkbox" className="h-4 w-4 accent-[var(--brand)]" checked={r.taxable} onChange={(e) => setRow(i, { taxable: e.target.checked })} /></td>
                <td className="text-right">{money(calc.lines[i]?.amount, loc)}</td>
                <td>{rows.length > 1 && <button className="text-muted hover:text-danger" onClick={() => setLines(rows.filter((_, j) => j !== i))} aria-label="remove"><Trash2 size={14} /></button>}</td>
              </tr>))}</tbody></table></div>
          <button className="btn mt-2" onClick={() => setLines([...rows, { description: "", quantity: 1, unitPrice: 0, taxable: true }])}><Plus size={14} />{l("Ligne", "Line")}</button>
          <Totals calc={calc} rates={rates} />
          {over && <p role="alert" className="mt-2 text-sm text-warn">{l(`Le total (${money(calc.total, loc)}) dépasse le solde de la facture (${money(linkedInv.data!.balance, loc)}).`, `The total (${money(calc.total, loc)}) is more than the invoice balance (${money(linkedInv.data!.balance, loc)}).`)}</p>}
          <label className="mb-4 mt-4 block"><span className="label">Notes</span><textarea className="input" rows={2} value={notes ?? d?.notes ?? ""} onChange={(e) => setNotes(e.target.value)} /></label>
        </>
      ) : d && (
        <div className="glass-flat p-4 text-sm">
          <div className="mb-3 grid gap-2 sm:grid-cols-3"><div><span className="label">Client</span>{d.clientName}</div><div><span className="label">{l("Facture liée", "Related invoice")}</span>{d.invoiceNumber ?? "—"}</div><div><span className="label">{l("Date", "Date")}</span>{fmtDate(d.issueDate, loc)}</div></div>
          <div className="mb-3"><span className="label">{l("Raison", "Reason")}</span>{d.reason || "—"}</div>
          <table className="grid"><thead><tr><th>{l("Description", "Description")}</th><th className="text-right">{l("Qté", "Qty")}</th><th className="text-right">{l("Prix unitaire", "Unit price")}</th><th className="text-right">{l("Montant", "Amount")}</th></tr></thead>
            <tbody>{d.lines.map((r, i) => <tr key={i}><td>{r.description}</td><td className="text-right">{r.quantity}</td><td className="text-right">{money(Number(r.unitPrice), loc)}</td><td className="text-right">{money(r.amount, loc)}</td></tr>)}</tbody></table>
          <Totals calc={{ subtotal: d.subtotal, gst: d.gst, qst: d.qst, total: d.total }} rates={rates} />
          {d.notes && <p className="mt-3 whitespace-pre-wrap text-xs text-muted">{d.notes}</p>}
          {d.quickbooksTaxMismatch && <p className="mt-3 text-xs text-warn" role="alert">⚠ {l("Taxes différentes dans QuickBooks", "Tax differs in QuickBooks")}{d.quickbooksTaxTotal != null ? ` (${Number(d.quickbooksTaxTotal).toFixed(2)} $)` : ""}</p>}
          {d.quickbooksError && <p className="mt-3 text-xs text-warn">QuickBooks : {qbErrorText(d.quickbooksError, l)}</p>}
        </div>
      )}

      {d?.status === "issued" && !d.invoiceId && manage && (
        <section className="glass-flat mt-4 p-3">
          <h3 className="mb-2 text-sm font-semibold">{l("Appliquer à une facture", "Apply to an invoice")}</h3>
          <div className="flex flex-wrap items-center gap-2"><select className="input !w-auto" value={applyTo} onChange={(e) => setApplyTo(e.target.value)}><option value="">—</option>{invs.data?.map((x) => <option key={x.id} value={x.id}>{x.number} · {l("solde", "balance")} {money(x.balance, loc)}</option>)}</select>
            <button className="btn btn-primary" disabled={!applyTo || busy} onClick={() => void run(async () => { await api(`/api/accounting/credit-notes/${d.id}/apply`, { body: { invoiceId: applyTo } }); setApplyTo(""); })}>{l("Appliquer", "Apply")}</button></div>
        </section>)}

      {emailing && d && (
        <section className="glass-flat mt-4 p-3"><span className="label">{l("Destinataire", "Recipient")}</span>
          {d.recipient.email ? <div className="mb-3 py-1 text-sm">{d.recipient.contactName ? `${d.recipient.contactName} · ` : ""}{d.recipient.email}</div> : <NoContact clientId={d.clientId} />}
          <div className="mb-3"><PdfFrame url={creditPdfUrl(d.id)} title={d.number} height="50vh" /></div>
          <div className="flex gap-2"><button className="btn btn-primary" disabled={busy || !d.recipient.email} onClick={() => void sendEmail()}><Send size={14} />{l("Envoyer", "Send")}</button><button className="btn" onClick={() => setEmailing(false)}>{l("Annuler", "Cancel")}</button></div>
        </section>)}

      {noContact && d && <div className="mt-3"><NoContact clientId={d.clientId} /></div>}

      {issuing && (
        <section className="glass-flat mt-4 p-3">
          <p className="mb-2 text-sm">{l("Émettre cette note de crédit ? Elle ne sera plus modifiable.", "Issue this credit note? It will no longer be editable.")}</p>
          {d && <div className="mb-3"><p className="mb-1 text-xs text-muted">{l("Aperçu : le PDF exact qui sera émis", "Preview: the exact PDF that will be issued")}{emailOnIssue && d.recipient.email ? ` · ${l("envoyé à", "sent to")} ${d.recipient.email}` : ""}</p><PdfFrame url={creditPdfUrl(d.id, true)} title={d.number} height="50vh" /></div>}
          <label className="mb-3 flex items-center gap-2 text-sm"><input type="checkbox" className="h-4 w-4 accent-[var(--brand)]" checked={emailOnIssue} onChange={(e) => setEmailOnIssue(e.target.checked)} />{l("Envoyer par courriel au contact de facturation", "Email it to the billing contact")}</label>
          <div className="flex gap-2"><button className="btn btn-primary" disabled={busy} onClick={() => void doIssue()}>{emailOnIssue ? l("Émettre et envoyer", "Issue and send") : l("Émettre", "Issue")}</button><button className="btn" onClick={() => setIssuing(false)}>{l("Annuler", "Cancel")}</button></div>
        </section>)}

      {error && <p role="alert" className="mb-3 mt-3 text-sm text-danger">{error}</p>}
      {info && <p role="status" className="mb-3 mt-3 text-sm" style={{ color: "var(--ok)" }}>{info}</p>}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-2">
          {d && d.status !== "draft" && <button className="btn" onClick={() => void downloadPdf()}><Download size={15} />{l("Télécharger le PDF", "Download PDF")}</button>}
          {d && manage && d.status === "issued" && <button className="btn" disabled={Boolean(noContact)} onClick={() => setEmailing(true)}><Send size={14} />{l("Envoyer par courriel", "Email it")}</button>}
          {d && manage && d.status === "issued" && qb.data?.connected && d.quickbooksError && <button className="btn" onClick={() => void run(() => api(`/api/accounting/quickbooks/credit-notes/${d.id}`, { body: {} }))}>{l("Réessayer QuickBooks", "Retry QuickBooks")}</button>}
          {d && manage && d.status === "issued" && <button className="btn btn-danger" onClick={() => doVoid(l("Annuler cette note de crédit ? Le solde de la facture sera rouvert et la note annulée dans QuickBooks.", "Void this credit note? The invoice balance is reopened and the note is voided in QuickBooks."))}>{l("Annuler la note de crédit", "Void credit note")}</button>}
          {d && manage && d.status === "draft" && <button className="btn btn-danger" onClick={() => doVoid(l("Supprimer ce brouillon ?", "Delete this draft?"))}>{l("Supprimer le brouillon", "Delete draft")}</button>}
        </div>
        <div className="flex gap-2"><button className="btn" onClick={onClose}>{l("Fermer", "Close")}</button>
          {isDraft && <button className="btn" disabled={busy || (!d && !clientId) || !reasonV.trim()} onClick={() => void save()}>{l("Enregistrer", "Save")}</button>}
          {d && manage && d.status === "draft" && <button className="btn btn-primary" disabled={busy || !reasonV.trim()} onClick={() => setIssuing(true)}>{l("Émettre", "Issue")}</button>}</div>
      </div>
    </Modal>
  );
}

function Totals({ calc, rates }: { calc: { subtotal: number; gst: number; qst: number; total: number }; rates: { gst: number; qst: number } }) {
  const l = useL();
  const loc = useLocale();
  return (
    <div className="ml-auto mt-4 w-full max-w-xs space-y-1 text-sm">
      <div className="flex justify-between"><span className="text-muted">{l("Sous-total", "Subtotal")}</span><span>{money(calc.subtotal, loc)}</span></div>
      <div className="flex justify-between"><span className="text-muted">TPS/GST ({rates.gst}%)</span><span>{money(calc.gst, loc)}</span></div>
      <div className="flex justify-between"><span className="text-muted">TVQ/QST ({percent(rates.qst, loc)})</span><span>{money(calc.qst, loc)}</span></div>
      <div className="flex justify-between border-t border-white/15 pt-1 text-base font-semibold"><span>Total</span><span>{money(calc.total, loc)}</span></div>
    </div>
  );
}
