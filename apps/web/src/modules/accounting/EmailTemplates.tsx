import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../../lib/api";
import { useL } from "../../lib/l";
import { errMsg } from "../../components/kit";
import { Modal } from "../../components/ui";
import { codeText } from "../../admin/IntegrationPanels";

type Lang = "fr" | "en";
interface Item { key: string; group: "invoice" | "credit" | "reminder"; variables: string[]; edited: Record<Lang, boolean> }
interface Detail { key: string; variables: string[]; locales: Record<Lang, { current: { subject: string; body: string }; default: { subject: string; body: string }; edited: boolean }> }

/** Editing the billing emails: invoice, credit note and one text per reminder level. Plain text with {{placeholders}}; a blank line starts a new paragraph. */
export function EmailTemplatesDialog({ onClose, initialKey }: { onClose: () => void; initialKey?: string }) {
  const l = useL();
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ["email-templates"], queryFn: () => api<Item[]>("/api/accounting/email-templates") });
  const [key, setKey] = useState(initialKey ?? "invoiceSent");
  const [lang, setLang] = useState<Lang>(l("fr", "en") as Lang);
  const detail = useQuery({ queryKey: ["email-template", key], queryFn: () => api<Detail>(`/api/accounting/email-templates/${key}`) });
  const [text, setText] = useState<{ subject: string; body: string } | null>(null);
  const [preview, setPreview] = useState<{ subject: string; html: string } | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const loc = detail.data?.locales[lang];
  // Load the saved (or default) text whenever the template or the language changes.
  useEffect(() => { setText(loc ? { ...loc.current } : null); setMsg(null); }, [key, lang, loc?.current.subject, loc?.current.body]); // eslint-disable-line react-hooks/exhaustive-deps
  // Live preview, rendered by the server with sample values, after a short pause in typing.
  useEffect(() => {
    if (!text || !text.subject.trim() || !text.body.trim()) { setPreview(null); return; }
    const t = setTimeout(() => { api<{ subject: string; html: string }>(`/api/accounting/email-templates/${key}/${lang}/preview`, { body: text }).then(setPreview).catch(() => setPreview(null)); }, 350);
    return () => clearTimeout(t);
  }, [text, key, lang]);
  const refresh = async () => { await qc.invalidateQueries({ queryKey: ["email-templates"] }); await qc.invalidateQueries({ queryKey: ["email-template", key] }); };
  const save = async () => {
    if (!text) return;
    setMsg(null);
    try { await api(`/api/accounting/email-templates/${key}/${lang}`, { method: "PUT", body: text }); await refresh(); setMsg({ ok: true, text: l("Enregistré.", "Saved.") }); }
    catch (e) { setMsg({ ok: false, text: codeText(errMsg(e, "Error"), l) }); }
  };
  const reset = async () => {
    setMsg(null);
    try { await api(`/api/accounting/email-templates/${key}/${lang}`, { method: "DELETE" }); await refresh(); setMsg({ ok: true, text: l("Texte par défaut rétabli.", "Default text restored.") }); }
    catch (e) { setMsg({ ok: false, text: codeText(errMsg(e, "Error"), l) }); }
  };
  const insert = (name: string) => {
    const el = bodyRef.current;
    if (!el || !text) return;
    const a = el.selectionStart ?? text.body.length, b = el.selectionEnd ?? a;
    const body = `${text.body.slice(0, a)}{{${name}}}${text.body.slice(b)}`;
    setText({ ...text, body });
    setTimeout(() => { el.focus(); el.setSelectionRange(a + name.length + 4, a + name.length + 4); }, 0);
  };
  const label = (it: Item) => it.group === "invoice" ? l("Facture", "Invoice") : it.group === "credit" ? l("Note de crédit", "Credit note") : l(`Rappel, niveau ${it.key.replace("invoiceReminder", "")}`, `Reminder, level ${it.key.replace("invoiceReminder", "")}`);
  return (
    <Modal title={l("Textes des courriels de facturation", "Billing email texts")} onClose={onClose} wide>
      <p className="mb-3 text-sm text-muted">{l("Texte simple : une ligne vide commence un nouveau paragraphe. Les {{variables}} sont remplacées à l'envoi ; le HTML n'est pas permis.", "Plain text: a blank line starts a new paragraph. {{Placeholders}} are replaced when sending; HTML is not allowed.")}</p>
      <div className="mb-3 flex flex-wrap items-end gap-3">
        <label className="block"><span className="label">{l("Courriel", "Email")}</span>
          <select className="input" value={key} onChange={(e) => setKey(e.target.value)}>{(list.data ?? []).map((it) => <option key={it.key} value={it.key}>{label(it)}{it.edited.fr || it.edited.en ? " *" : ""}</option>)}</select></label>
        <div role="tablist" className="flex gap-1">{(["fr", "en"] as const).map((x) => <button key={x} role="tab" aria-selected={lang === x} className={`btn ${lang === x ? "btn-primary" : ""}`} onClick={() => setLang(x)}>{x === "fr" ? "Français" : "English"}{loc && detail.data?.locales[x].edited ? " *" : ""}</button>)}</div>
      </div>
      {text && (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div>
            <label className="mb-3 block"><span className="label">{l("Objet", "Subject")}</span><input className="input" maxLength={200} value={text.subject} onChange={(e) => setText({ ...text, subject: e.target.value })} /></label>
            <label className="mb-2 block"><span className="label">{l("Message", "Message")}</span><textarea ref={bodyRef} className="input font-mono text-sm" rows={14} maxLength={10000} value={text.body} onChange={(e) => setText({ ...text, body: e.target.value })} /></label>
            <div className="mb-3 flex flex-wrap gap-1" aria-label={l("Variables", "Placeholders")}>{(detail.data?.variables ?? []).map((n) => <button key={n} type="button" className="btn text-xs" onClick={() => insert(n)}>{`{{${n}}}`}</button>)}</div>
          </div>
          <div>
            <span className="label">{l("Aperçu (valeurs d'exemple)", "Preview (sample values)")}</span>
            <p className="mb-1 truncate text-sm font-semibold" title={preview?.subject}>{preview?.subject ?? ""}</p>
            {/* The HTML is escaped text built by the server; the frame has no script rights at all. */}
            <iframe title={l("Aperçu du courriel", "Email preview")} sandbox="" srcDoc={preview?.html ?? ""} className="h-80 w-full rounded border bg-white" />
          </div>
        </div>
      )}
      {msg && <p role="status" className="mb-3 text-sm" style={{ color: msg.ok ? "var(--ok)" : "var(--danger)" }}>{msg.text}</p>}
      <div className="flex flex-wrap justify-between gap-2">
        <button className="btn" disabled={!loc?.edited} onClick={() => void reset()}>{l("Rétablir le texte par défaut", "Reset to default")}</button>
        <div className="flex gap-2"><button className="btn" onClick={onClose}>{l("Fermer", "Close")}</button><button className="btn btn-primary" disabled={!text?.subject.trim() || !text?.body.trim()} onClick={() => void save()}>{l("Enregistrer", "Save")}</button></div>
      </div>
    </Modal>
  );
}
