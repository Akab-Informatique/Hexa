import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../../lib/api";
import { useL } from "../../lib/l";
import { errMsg } from "../../components/kit";
import { Modal } from "../../components/ui";
import { codeText } from "../../admin/IntegrationPanels";
import { EmailTemplatesDialog } from "./EmailTemplates";

interface Settings { enabled: boolean; from: string | null; levels: { days: number; enabled: boolean }[]; lang: "fr" | "en"; lastRun: string | null }

/** Automatic reminders: one per invoice and level, on weekdays after 8:30, for invoices dated from a chosen day. Off until switched on. */
export function RemindersDialog({ onClose }: { onClose: () => void }) {
  const l = useL();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["reminder-settings"], queryFn: () => api<Settings>("/api/accounting/reminders/settings") });
  const [v, setV] = useState<{ enabled: boolean; from: string; levels: { days: string; enabled: boolean }[] } | null>(null);
  const [tpl, setTpl] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const s = q.data;
  if (!s) return null;
  const f = v ?? { enabled: s.enabled, from: s.from ?? "", levels: s.levels.map((x) => ({ days: String(x.days), enabled: x.enabled })) };
  const levels = f.levels.map((x) => ({ days: Number(x.days), enabled: x.enabled })).filter((x) => Number.isInteger(x.days) && x.days > 0 && x.days <= 365);
  // The email text of a level is the one at its position, lowest days first.
  const order = [...levels].sort((a, b) => a.days - b.days).map((x) => x.days);
  const setLevel = (i: number, p: Partial<{ days: string; enabled: boolean }>) => setV({ ...f, levels: f.levels.map((x, j) => (j === i ? { ...x, ...p } : x)) });
  const save = async () => {
    setMsg(null);
    try { await api("/api/accounting/reminders/settings", { method: "PUT", body: { enabled: f.enabled, from: f.from || null, levels } }); await qc.invalidateQueries({ queryKey: ["reminder-settings"] }); setV(null); setMsg({ ok: true, text: l("Enregistré.", "Saved.") }); }
    catch (e) { setMsg({ ok: false, text: codeText(errMsg(e, "Error"), l) }); }
  };
  const run = async () => {
    setMsg(null);
    try { const r = await api<{ sent: number; skipped: number }>("/api/accounting/reminders/run", { body: {} }); setMsg({ ok: true, text: l(`${r.sent} rappel(s) envoyé(s), ${r.skipped} ignoré(s).`, `${r.sent} reminder(s) sent, ${r.skipped} skipped.`) }); }
    catch (e) { setMsg({ ok: false, text: codeText(errMsg(e, "Error"), l) }); }
  };
  return (
    <Modal title={l("Rappels automatiques", "Automatic reminders")} onClose={onClose}>
      <p className="mb-4 text-sm text-muted">{l("Quand une facture envoyée est en retard, un courriel de rappel part au courriel de facturation du client, une fois par niveau (jamais un niveau plus bas après un plus haut). En semaine, après 8 h 30, une fois par jour. Un client sans courriel est ignoré.", "When a sent invoice is late, a reminder goes to the client's billing email, once per level (never a lower level after a higher one). On weekdays after 8:30, once a day. A client with no email is skipped.")}</p>
      <label className="mb-4 flex items-center gap-2 text-sm"><input type="checkbox" className="h-4 w-4 accent-[var(--brand)]" checked={f.enabled} onChange={(e) => setV({ ...f, enabled: e.target.checked })} />{l("Envoyer automatiquement", "Send automatically")}</label>
      <div className="mb-4"><span className="label">{l("Niveaux (jours de retard)", "Levels (days late)")}</span>
        {f.levels.map((x, i) => { const pos = order.indexOf(Number(x.days)) + 1; return (
          <div key={i} className="mb-2 flex flex-wrap items-center gap-2">
            <input type="checkbox" className="h-4 w-4 accent-[var(--brand)]" aria-label={l("Niveau actif", "Level on")} checked={x.enabled} onChange={(e) => setLevel(i, { enabled: e.target.checked })} />
            <input className="input w-24" type="number" min="1" max="365" aria-label={l("Jours de retard", "Days late")} value={x.days} onChange={(e) => setLevel(i, { days: e.target.value })} />
            <span className="text-sm text-muted">{l("jours", "days")}</span>
            <button type="button" className="btn text-xs" disabled={pos < 1 || v !== null} title={v ? l("Enregistrez d'abord", "Save first") : ""} onClick={() => setTpl(`invoiceReminder${pos}`)}>{l("Texte du courriel", "Email text")}</button>
            {f.levels.length > 1 && <button type="button" className="btn text-xs" onClick={() => setV({ ...f, levels: f.levels.filter((_, j) => j !== i) })}>{l("Retirer", "Remove")}</button>}
          </div>); })}
        {f.levels.length < 6 && <button type="button" className="btn text-xs" onClick={() => setV({ ...f, levels: [...f.levels, { days: "", enabled: true }] })}>{l("Ajouter un niveau", "Add a level")}</button>}
        <span className="mt-1 block text-xs text-muted">{l("Un niveau désactivé est ignoré ; un niveau plus haut actif part quand même, une seule fois. Le courriel part dans la langue de la facture du client.", "A switched-off level is skipped; a higher active level still goes out, once. The email goes out in the client's invoice language.")}</span></div>
      <label className="mb-4 block"><span className="label">{l("Seulement les factures datées à partir du (option)", "Only invoices dated from (optional)")}</span><input className="input" type="date" value={f.from} onChange={(e) => setV({ ...f, from: e.target.value })} /></label>
      {msg && <p role="status" className="mb-3 text-sm" style={{ color: msg.ok ? "var(--ok)" : "var(--danger)" }}>{msg.text}</p>}
      <div className="flex flex-wrap justify-between gap-2"><button className="btn" onClick={() => void run()}>{l("Envoyer maintenant ce qui est dû", "Send what is due now")}</button><div className="flex gap-2"><button className="btn" onClick={onClose}>{l("Fermer", "Close")}</button><button className="btn btn-primary" disabled={!levels.length || levels.length !== f.levels.length} onClick={() => void save()}>{l("Enregistrer", "Save")}</button></div></div>
      {tpl && <EmailTemplatesDialog initialKey={tpl} onClose={() => setTpl(null)} />}
    </Modal>
  );
}
