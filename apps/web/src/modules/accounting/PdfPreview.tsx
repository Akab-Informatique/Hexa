import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Send } from "lucide-react";
import { api } from "../../lib/api";
import { useL } from "../../lib/l";
import { errMsg } from "../../components/kit";
import { Modal } from "../../components/ui";

/** Only our own PDF endpoints are ever put in a frame (same origin, path-checked): nothing else can be shown here. */
const SAFE = /^\/api\/accounting\/(invoices|credit-notes)\/[0-9a-f-]{36}\/pdf\?/i;

/** The PDF shown in the page; "Ouvrir le PDF" is the fallback for a browser that cannot render it. */
export function PdfFrame({ url, title, height = "60vh" }: { url: string; title: string; height?: string }) {
  const l = useL();
  if (!SAFE.test(url)) return null;
  return (
    <div>
      <iframe key={url} src={url} title={title} className="w-full rounded-lg border bg-white" style={{ height }} />
      <p className="mt-1 text-xs text-muted"><a className="text-[var(--brand)] underline" href={url} target="_blank" rel="noreferrer">{l("Ouvrir le PDF", "Open the PDF")}</a> · {l("Si l'aperçu n'apparaît pas, ouvrez le PDF dans un nouvel onglet.", "If the preview does not show, open the PDF in a new tab.")}</p>
    </div>
  );
}

export const invoicePdfUrl = (id: string, final = false) => `/api/accounting/invoices/${id}/pdf?inline=1${final ? "&final=1" : ""}`;
export const creditPdfUrl = (id: string, final = false) => `/api/accounting/credit-notes/${id}/pdf?inline=1${final ? "&final=1" : ""}`;

interface Inv { id: string; number: string; clientId: string; clientName: string; status: string; total: number; recipient: { name: string; email: string | null; contactName: string | null } }
interface SendRes { invoiceId: string; number: string; status: "sent" | "failed"; to?: string; reason?: string; quickbooks?: string }

/** The step before an invoice goes out: the exact PDF that will be emailed, the recipient, then Send / Send all / Keep as draft. */
export function InvoiceSendPreview({ ids, onClose, onDone, extra }: { ids: string[]; onClose: () => void; onDone: () => Promise<unknown> | void; extra?: (id: string) => React.ReactNode }) {
  const l = useL();
  const [sel, setSel] = useState(ids[0]!);
  const [res, setRes] = useState<Record<string, SendRes>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const q = useQuery({ queryKey: ["send-preview", ids.join(",")], queryFn: () => Promise.all(ids.map((id) => api<Inv>(`/api/accounting/invoices/${id}`))) });
  const invs = q.data ?? [];
  const cur = invs.find((i) => i.id === sel);
  const reasonText = (r?: string) => r === "no_billing_contact" ? l("Aucune personne ressource pour la facturation", "No billing contact") : r === "mailjet_not_configured" ? l("Mailjet n'est pas configuré", "Mailjet is not configured") : r === "mail_failed" ? l("Le courriel n'a pas pu être envoyé", "The email could not be sent") : r === "not_draft" ? l("Déjà envoyée", "Already sent") : (r ?? "");
  const send = async (list: string[]) => {
    setBusy(true); setError("");
    try {
      const r = await api<{ results: SendRes[] }>("/api/accounting/invoices/send", { body: { ids: list, lang: l("fr", "en") } });
      setRes((o) => ({ ...o, ...Object.fromEntries(r.results.map((x) => [x.invoiceId, x])) }));
      await onDone();
    } catch (e) { setError(errMsg(e, "Error")); } finally { setBusy(false); }
  };
  const pending = invs.filter((i) => res[i.id]?.status !== "sent" && i.status === "draft");
  const allDone = invs.length > 0 && pending.length === 0;
  return (
    <Modal title={l("Aperçu avant envoi", "Preview before sending")} onClose={onClose} wide>
      <div className={invs.length > 1 ? "grid gap-3 md:grid-cols-[220px_1fr]" : ""}>
        {invs.length > 1 && (
          <ul className="space-y-1 text-sm">{invs.map((i) => (
            <li key={i.id}><button className={`glass-flat w-full p-2 text-left ${i.id === sel ? "ring-2 ring-[var(--brand)]" : ""}`} onClick={() => setSel(i.id)}>
              <b>{i.number}</b><br /><span className="text-xs text-muted">{i.clientName}</span>
              {res[i.id] && <span className="block text-xs" style={{ color: res[i.id]!.status === "sent" ? "var(--ok)" : "var(--warn)" }}>{res[i.id]!.status === "sent" ? l("Envoyée", "Sent") : reasonText(res[i.id]!.reason)}</span>}
            </button></li>))}</ul>)}
        <div>
          {cur && <>
            <p className="mb-2 text-sm">{cur.recipient.email ? <>{l("Sera envoyée à", "Will be sent to")} : <b>{cur.recipient.contactName ? `${cur.recipient.contactName} · ` : ""}{cur.recipient.email}</b></> : <span className="text-danger">{l("Aucune personne ressource pour la facturation", "No billing contact")} · <Link className="underline" to={`/clients/${cur.clientId}?tab=contacts`} onClick={onClose}>{l("Ajouter une personne ressource", "Add a contact")}</Link></span>}</p>
            <PdfFrame url={invoicePdfUrl(cur.id, cur.status === "draft")} title={cur.number} />
            {res[cur.id] && <p className="mt-2 text-sm" style={{ color: res[cur.id]!.status === "sent" ? "var(--ok)" : "var(--warn)" }}>{res[cur.id]!.status === "sent" ? `${l("Envoyée à", "Sent to")} ${res[cur.id]!.to}${res[cur.id]!.quickbooks === "error" ? ` · ${l("QuickBooks : à réessayer", "QuickBooks: retry needed")}` : ""}` : reasonText(res[cur.id]!.reason)}</p>}
          </>}
          {q.isLoading && <p className="text-sm text-muted">…</p>}
        </div>
      </div>
      {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
      <div className="mt-4 flex flex-wrap justify-end gap-2">
        <button className="btn" onClick={onClose}>{allDone ? l("Fermer", "Close") : l("Garder en brouillon", "Keep as draft")}</button>
        {cur && extra?.(cur.id)}
        {cur && cur.status === "draft" && res[cur.id]?.status !== "sent" && <button className="btn btn-primary" disabled={busy || !cur.recipient.email} onClick={() => void send([cur.id])}><Send size={14} />{l("Envoyer", "Send")}</button>}
        {pending.length > 1 && <button className="btn btn-primary" disabled={busy} onClick={() => void send(pending.map((i) => i.id))}><Send size={14} />{l(`Tout envoyer (${pending.length})`, `Send all (${pending.length})`)}</button>}
      </div>
    </Modal>
  );
}
