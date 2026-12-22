import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Bold, Eye, Link2, Paperclip, Send, X } from "lucide-react";
import { api } from "../../lib/api";
import { useL, useLocale } from "../../lib/l";
import { Chip, Empty, errMsg } from "../../components/kit";
import { Field, Modal, PageHeader } from "../../components/ui";
import type { ClientClass } from "../clients/ClientsPage";

interface Filters { clientTypes: ("business" | "individual")[]; classKeys: string[]; taskTypes: string[] }
interface Preview { count: number; recipients: { client: { id: string; name: string }; email: string }[]; excluded: { client: { id: string; name: string }; reason: string }[] }
interface Row { id: string; subject: string; status: "queued" | "sending" | "done" | "failed"; total: number; sent: number; failed: number; skipped: number; createdAt: string; createdBy: string | null; attachmentName: string | null }
interface Detail extends Row { body: string; recipients: { id: string; client: string; email: string; status: "pending" | "sent" | "failed" | "skipped"; error: string | null; sentAt: string | null }[] }

const MAX_FILE = 5 * 1024 * 1024;
const toB64 = (buf: ArrayBuffer) => { let s = ""; const a = new Uint8Array(buf); for (let i = 0; i < a.length; i += 0x8000) s += String.fromCharCode(...a.subarray(i, i + 0x8000)); return btoa(s); };

/** Administration > Courriel aux clients: one email per active client (never the others' addresses), with the anti-spam footer and unsubscribe link. */
export default function MassMailingPage() {
  const l = useL();
  const locale = useLocale();
  const qc = useQueryClient();
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [filters, setFilters] = useState<Filters>({ clientTypes: [], classKeys: [], taskTypes: [] });
  const [file, setFile] = useState<{ name: string; b64: string; size: number } | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const [msgHtml, setMsgHtml] = useState<{ html: string; firmAddressMissing: boolean } | null>(null);
  // Live preview of the message exactly as the server renders it (bold, links, paragraphs, footer).
  useEffect(() => {
    if (!body.trim()) { setMsgHtml(null); return; }
    const t = setTimeout(() => { api<{ html: string; firmAddressMissing: boolean }>("/api/mass-mailings/preview-message", { body: { subject, body } }).then(setMsgHtml).catch(() => setMsgHtml(null)); }, 400);
    return () => clearTimeout(t);
  }, [body, subject]);
  const wrap = (before: string, after: string, fallback: string) => {
    const el = bodyRef.current; if (!el) return;
    const a = el.selectionStart, b = el.selectionEnd, sel = body.slice(a, b) || fallback;
    setBody(body.slice(0, a) + before + sel + after + body.slice(b));
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(a + before.length, a + before.length + sel.length); });
  };
  const addLink = () => { const u = window.prompt(l("Adresse du lien (https://...)", "Link address (https://...)"), "https://"); if (u && /^(https?:\/\/|mailto:)\S+$/.test(u.trim())) wrap("[", `](${u.trim()})`, l("texte du lien", "link text")); };
  const classes = useQuery({ queryKey: ["client-classes"], queryFn: () => api<ClientClass[]>("/api/clients/classes") });
  const history = useQuery({ queryKey: ["mass-mailings"], queryFn: () => api<Row[]>("/api/mass-mailings"), refetchInterval: (q) => (q.state.data?.some((m) => m.status === "queued" || m.status === "sending") ? 4000 : false) });

  const toggle = <K extends keyof Filters>(k: K, v: Filters[K][number]) => { setPreview(null); setFilters((f) => ({ ...f, [k]: (f[k] as string[]).includes(v as string) ? (f[k] as string[]).filter((x) => x !== v) : [...(f[k] as string[]), v] })); };
  const run = async (fn: () => Promise<void>) => { setError(""); setBusy(true); try { await fn(); } catch (e) { setError(errMsg(e)); } finally { setBusy(false); } };
  const doPreview = () => run(async () => { setNotice(""); setPreview(await api<Preview>("/api/mass-mailings/preview", { body: { filters } })); });
  const pick = async (f?: File) => {
    if (!f) return;
    if (f.size > MAX_FILE) { setError(l("La pièce jointe dépasse 5 Mo.", "The attachment is over 5 MB.")); return; }
    setError(""); setFile({ name: f.name, b64: toB64(await f.arrayBuffer()), size: f.size });
  };
  const send = () => run(async () => {
    if (!preview) return;
    await api("/api/mass-mailings", { body: { subject, body, filters, attachment: file ? { name: file.name, b64: file.b64 } : null, confirm: true, expectedCount: preview.count } });
    setConfirming(false); setPreview(null); setSubject(""); setBody(""); setFile(null);
    setNotice(l("Envoi en cours : suivez l'avancement dans l'historique.", "Sending started: follow progress in the history."));
    await qc.invalidateQueries({ queryKey: ["mass-mailings"] });
  }).finally(() => setConfirming(false));
  const reason = (r: string) => r === "opted_out" ? l("Désabonné", "Unsubscribed") : r === "no_valid_email" ? l("Aucun courriel valide", "No valid email") : l("Adresse déjà utilisée", "Address already used");
  const status = (s: string) => ({ queued: l("En attente", "Queued"), sending: l("Envoi en cours", "Sending"), done: l("Terminé", "Done"), failed: l("Échec", "Failed"), pending: l("En attente", "Pending"), sent: l("Envoyé", "Sent"), skipped: l("Ignoré", "Skipped") }[s] ?? s);
  const tone = (s: string) => (s === "done" || s === "sent" ? "ok" : s === "failed" ? "danger" : s === "skipped" ? "warn" : "off") as "ok" | "danger" | "warn" | "off";
  const ready = subject.trim().length > 0 && body.trim().length > 0;

  return (
    <>
      <PageHeader title={l("Envoyer un courriel à tous mes clients", "Email all my clients")} subtitle={l("Un courriel individuel à chaque client actif, avec pied de page légal (LCAP) et lien de désabonnement", "One individual email to each active client, with an unsubscribe link")} />
      <div className="glass mb-4 p-5">
        <Field label={l("Sujet", "Subject")}><input className="input" maxLength={200} value={subject} onChange={(e) => setSubject(e.target.value)} /></Field>
        <Field label={l("Message", "Message")}>
          <div>
            <div className="mb-1 flex flex-wrap items-center gap-2">
              <button className="btn" type="button" onClick={() => wrap("**", "**", l("texte en gras", "bold text"))}><Bold size={15} />{l("Gras", "Bold")}</button>
              <button className="btn" type="button" onClick={addLink}><Link2 size={15} />{l("Lien", "Link")}</button>
              <span className="text-xs text-muted">{l("Une ligne vide commence un nouveau paragraphe.", "A blank line starts a new paragraph.")}</span>
            </div>
            <textarea ref={bodyRef} className="input" rows={9} maxLength={20000} value={body} onChange={(e) => setBody(e.target.value)} />
          </div>
        </Field>
        {msgHtml && (
          <div className="mb-4">
            <div className="label mb-1">{l("Aperçu du courriel (pied de page légal inclus)", "Email preview (legal footer included)")}</div>
            <iframe title={l("Aperçu du courriel", "Email preview")} sandbox="" srcDoc={`<body style="margin:12px;background:#fff">${msgHtml.html}</body>`} className="w-full rounded-lg" style={{ height: 320, background: "#fff", border: "1px solid rgb(255 255 255 / 0.1)" }} />
            {msgHtml.firmAddressMissing && <p role="alert" className="mt-1 text-xs text-danger">{l("L'adresse postale du cabinet manque : ajoutez-la (Comptabilité > Paramètres de facturation) avant d'envoyer.", "The firm's mailing address is missing: add it (Accounting > Billing settings) before sending.")}</p>}
          </div>
        )}
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <input ref={fileRef} type="file" className="hidden" accept=".pdf,.png,.jpg,.jpeg,.docx,.xlsx" onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ""; }} />
          <button className="btn" type="button" onClick={() => fileRef.current?.click()}><Paperclip size={15} />{l("Joindre un fichier", "Attach a file")}</button>
          {file ? <span className="chip !whitespace-normal break-all">{file.name} ({Math.round(file.size / 1024)} Ko)<button type="button" className="ml-2" aria-label={l("Retirer", "Remove")} onClick={() => setFile(null)}><X size={12} /></button></span> : <span className="text-xs text-muted">{l("PDF, PNG, JPG, DOCX ou XLSX, 5 Mo maximum", "PDF, PNG, JPG, DOCX or XLSX, 5 MB max")}</span>}
        </div>
        <div className="mb-2 text-sm font-medium">{l("Destinataires (clients actifs seulement)", "Recipients (active clients only)")}</div>
        <div className="mb-4 flex flex-wrap gap-x-6 gap-y-2 text-sm">
          <fieldset><legend className="label">{l("Type de client", "Client type")}</legend>
            {(["business", "individual"] as const).map((t) => <label key={t} className="mr-3 inline-flex items-center gap-1.5"><input type="checkbox" checked={filters.clientTypes.includes(t)} onChange={() => toggle("clientTypes", t)} />{t === "business" ? l("Entreprise", "Business") : l("Particulier", "Individual")}</label>)}
          </fieldset>
          <fieldset><legend className="label">{l("Classe", "Class")}</legend>
            {(classes.data ?? []).map((k) => <label key={k.key} className="mr-3 inline-flex items-center gap-1.5"><input type="checkbox" checked={filters.classKeys.includes(k.key)} onChange={() => toggle("classKeys", k.key)} />{l(k.labelFr, k.labelEn)}</label>)}
            {!classes.data?.length && <span className="text-xs text-muted">{l("Aucune classe", "No classes")}</span>}
          </fieldset>
          <fieldset><legend className="label">{l("Tâches", "Tasks")}</legend>
            <label className="inline-flex items-center gap-1.5"><input type="checkbox" checked={filters.taskTypes.includes("impot")} onChange={() => toggle("taskTypes", "impot")} />{l("Clients ayant au moins une tâche d'impôt", "Clients with at least one tax task")}</label>
          </fieldset>
        </div>
        <p className="mb-3 text-xs text-muted">{l("Sans filtre, tous les clients actifs reçoivent le courriel. Les filtres se combinent (ET).", "With no filter, every active client receives the email. Filters combine (AND).")}</p>
        <div className="flex flex-wrap items-center gap-2">
          <button className="btn" disabled={busy} onClick={() => void doPreview()}><Eye size={15} />{l("Aperçu des destinataires", "Preview recipients")}</button>
          <button className="btn btn-primary" disabled={busy || !ready || !preview || preview.count === 0} onClick={() => setConfirming(true)}><Send size={15} />{l("Envoyer", "Send")}</button>
          {!ready && <span className="text-xs text-muted">{l("Sujet et message requis.", "Subject and message required.")}</span>}
        </div>
        {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
        {notice && <p role="status" className="mt-3 text-sm" style={{ color: "var(--ok)" }}>{notice}</p>}
      </div>

      {preview && (
        <div className="glass mb-4 overflow-x-auto p-2">
          <div className="p-3 text-sm font-medium">{l(`${preview.count} destinataire(s)`, `${preview.count} recipient(s)`)}{preview.excluded.length > 0 && <span className="ml-2 text-muted">{l(`${preview.excluded.length} exclu(s)`, `${preview.excluded.length} excluded`)}</span>}</div>
          {preview.count === 0 ? <Empty>{l("Aucun destinataire ne correspond.", "No recipient matches.")}</Empty> : (
            <table className="grid"><thead><tr><th>{l("Client", "Client")}</th><th>{l("Courriel", "Email")}</th></tr></thead>
              <tbody>{preview.recipients.map((r) => <tr key={r.client.id}><td>{r.client.name}</td><td>{r.email}</td></tr>)}</tbody></table>)}
          {preview.excluded.length > 0 && (
            <table className="grid mt-3"><thead><tr><th>{l("Clients exclus", "Excluded clients")}</th><th>{l("Raison", "Reason")}</th></tr></thead>
              <tbody>{preview.excluded.map((r) => <tr key={r.client.id}><td>{r.client.name}</td><td><Chip tone="warn">{reason(r.reason)}</Chip></td></tr>)}</tbody></table>)}
        </div>
      )}

      <div className="glass overflow-x-auto p-2">
        <div className="p-3 text-sm font-medium">{l("Historique", "History")}</div>
        {!history.data?.length ? <Empty>{l("Aucun envoi pour l'instant.", "Nothing sent yet.")}</Empty> : (
          <table className="grid"><thead><tr><th>{l("Date", "Date")}</th><th>{l("Sujet", "Subject")}</th><th>{l("Statut", "Status")}</th><th>{l("Envoyés", "Sent")}</th><th>{l("Échecs", "Failed")}</th><th>{l("Par", "By")}</th></tr></thead>
            <tbody>{history.data.map((m) => (
              <tr key={m.id} className="cursor-pointer" onClick={() => setOpen(m.id)}>
                <td>{new Date(m.createdAt).toLocaleString(locale)}</td><td>{m.subject}</td><td><Chip tone={tone(m.status)}>{status(m.status)}</Chip></td>
                <td>{m.sent} / {m.total}</td><td>{m.failed + m.skipped}</td><td className="text-muted">{m.createdBy ?? "—"}</td></tr>))}</tbody></table>)}
      </div>

      {confirming && preview && (
        <Modal title={l(`Envoyer à ${preview.count} clients ?`, `Send to ${preview.count} clients?`)} onClose={() => setConfirming(false)}>
          <p className="mb-2 text-sm">{l("Chaque client reçoit son propre courriel. L'envoi ne peut pas être annulé.", "Each client receives their own email. Sending cannot be undone.")}</p>
          <p className="mb-4 text-sm text-muted">{l("Sujet : ", "Subject: ")}{subject}{file ? ` — ${file.name}` : ""}</p>
          <div className="flex justify-end gap-2"><button className="btn" onClick={() => setConfirming(false)}>{l("Annuler", "Cancel")}</button><button className="btn btn-primary" disabled={busy} onClick={() => void send()}><Send size={15} />{l(`Envoyer à ${preview.count} clients`, `Send to ${preview.count} clients`)}</button></div>
        </Modal>
      )}
      {open && <MailingDetail id={open} onClose={() => setOpen(null)} status={status} tone={tone} />}
    </>
  );
}

function MailingDetail({ id, onClose, status, tone }: { id: string; onClose: () => void; status: (s: string) => string; tone: (s: string) => "ok" | "danger" | "warn" | "off" }) {
  const l = useL();
  const q = useQuery({ queryKey: ["mass-mailing", id], queryFn: () => api<Detail>(`/api/mass-mailings/${id}`), refetchInterval: (s) => (s.state.data && (s.state.data.status === "queued" || s.state.data.status === "sending") ? 3000 : false) });
  const d = q.data;
  return (
    <Modal title={d?.subject ?? "…"} onClose={onClose} xl>
      {d && (<>
        <p className="mb-3 text-sm text-muted">{status(d.status)} — {l(`${d.sent} envoyé(s), ${d.failed} échec(s), ${d.skipped} ignoré(s) sur ${d.total}`, `${d.sent} sent, ${d.failed} failed, ${d.skipped} skipped of ${d.total}`)}</p>
        <pre className="mb-4 max-h-40 overflow-auto whitespace-pre-wrap rounded-lg p-3 text-sm" style={{ background: "rgb(255 255 255 / 0.04)" }}>{d.body}</pre>
        <table className="grid"><thead><tr><th>{l("Client", "Client")}</th><th>{l("Courriel", "Email")}</th><th>{l("Statut", "Status")}</th><th>{l("Détail", "Detail")}</th></tr></thead>
          <tbody>{d.recipients.map((r) => <tr key={r.id}><td>{r.client}</td><td>{r.email}</td><td><Chip tone={tone(r.status)}>{status(r.status)}</Chip></td><td className="text-muted">{r.error ?? ""}</td></tr>)}</tbody></table>
      </>)}
    </Modal>
  );
}
