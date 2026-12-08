import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, FileText, Paperclip, RefreshCw, ShieldCheck, ShieldAlert } from "lucide-react";
import { api } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { fmtDate, money, useL, useLocale } from "../../lib/l";
import { actionLabel, billErr, fmtStamp, paymentLabel, roleLabel } from "../../lib/bills";
import { Chip } from "../../components/kit";
import { Modal } from "../../components/ui";
import FilePreview from "../../components/FilePreview";
import { fileSize, StatusChip, type BillFile } from "../../components/BillParts";
import { SpBadge } from "./ClientBillsPage";

interface Ev { id: number; at: string; userName: string; userEmail: string; role: string; action: string; comment: string | null; ip: string | null; device: string | null; userAgent: string | null; mfa: boolean; confirmation: string | null; hash: string; snapshot: unknown }
interface Detail {
  id: string; status: string; title: string; vendor: string | null; number: string | null; billDate: string | null; totalCents: number | null; gstCents: number | null; qstCents: number | null; paymentMode: string | null; note: string | null;
  clientName: string; approverName: string | null; secondApproverName: string | null; createdByName: string | null; approvedAt: string | null; staffMessage: string | null; spStatus: string; spError: string | null; spPaths: unknown;
  lines: { id: string; amountCents: number; centreCode: string; centreName: string; accountNumber: string; accountDescription: string; internalNote: string | null }[]; files: BillFile[]; events: Ev[];
}

const KV = ({ k, children }: { k: string; children: React.ReactNode }) => <div className="min-w-0"><dt className="text-xs text-muted">{k}</dt><dd className="break-words text-sm">{children}</dd></div>;

/** One approved client bill for the firm: files, fields, the client's allocation (read-only), processing steps and the full proof log. */
export default function ClientBillStaffDetail() {
  const { id = "" } = useParams();
  const l = useL();
  const loc = useLocale();
  const nav = useNavigate();
  const qc = useQueryClient();
  const { can } = useAuth();
  const manage = can("accounting.clientbills.manage");
  const base = `/api/accounting/client-bills/${id}`;
  const q = useQuery({ queryKey: ["staff-client-bill", id], queryFn: () => api<Detail>(base) });
  const ver = useQuery({ queryKey: ["staff-client-bill-verify", id], queryFn: () => api<{ status: "ok" | "broken"; events: number; brokenAt?: number | null }>(`${base}/verify`) });
  const [preview, setPreview] = useState<{ name: string; url: string } | null>(null);
  const [fix, setFix] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const d = q.data;
  const refresh = async () => { await qc.invalidateQueries({ queryKey: ["staff-client-bill", id] }); await qc.invalidateQueries({ queryKey: ["staff-client-bill-verify", id] }); await qc.invalidateQueries({ queryKey: ["staff-client-bills"] }); };
  const act = async (path: string, body: unknown = {}) => {
    setBusy(true); setMsg(null);
    try { await api(`${base}/${path}`, { body }); await refresh(); setMsg({ ok: true, text: l("Fait.", "Done.") }); return true; } catch (e) { setMsg({ ok: false, text: billErr(e, l) }); return false; } finally { setBusy(false); }
  };
  if (q.isError) return <div role="alert" className="glass p-6 text-sm" style={{ color: "var(--danger)" }}>{billErr(q.error, l)}</div>;
  if (!d) return <div className="glass p-6 text-center text-sm text-muted">…</div>;
  const m = (c: number | null) => (c == null ? "—" : money(c / 100, loc));
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <button className="btn !p-2" onClick={() => nav("/accounting/client-bills")} aria-label={l("Retour", "Back")}><ArrowLeft size={16} /></button>
        <div className="min-w-0 flex-1"><h1 className="break-words text-xl font-semibold tracking-tight">{d.title}</h1><div className="text-sm text-muted">{d.clientName}</div></div>
        <StatusChip status={d.status} /><SpBadge status={d.spStatus} error={d.spError} />
      </div>
      {d.status === "to_fix" && d.staffMessage && <div className="glass mb-4 p-4 text-sm"><div className="mb-1 text-xs uppercase tracking-wide text-muted">{l("Message envoyé au client", "Message sent to the client")}</div><p className="whitespace-pre-wrap break-words">{d.staffMessage}</p></div>}
      {d.spStatus === "error" && <div role="alert" className="glass mb-4 p-4 text-sm" style={{ color: "var(--danger)" }}>{l("Dépôt SharePoint en erreur", "SharePoint filing failed")}{d.spError ? ` : ${d.spError}` : ""}</div>}

      <div className="mb-4 flex flex-wrap gap-2">
        {manage && d.status === "approved" && <button className="btn" disabled={busy} onClick={() => void act("processing")}>{l("En traitement", "Processing")}</button>}
        {manage && ["approved", "processing"].includes(d.status) && <button className="btn btn-primary" disabled={busy} onClick={() => void act("filed")}>{l("Classée", "Filed")}</button>}
        {manage && ["approved", "processing"].includes(d.status) && <button className="btn btn-danger" disabled={busy} onClick={() => setFix(true)}>{l("À corriger", "To fix")}</button>}
        {manage && ["error", "pending"].includes(d.spStatus) && <button className="btn" disabled={busy} onClick={() => void act("sharepoint/retry")}><RefreshCw size={14} />{l("Réessayer SharePoint", "Retry SharePoint")}</button>}
        <button className="btn" onClick={() => setPreview({ name: `${l("Fiche d'approbation", "Approval sheet")}.pdf`, url: `${base}/sheet.pdf` })}><FileText size={14} />{l("Fiche d'approbation (PDF)", "Approval sheet (PDF)")}</button>
      </div>
      {msg && <p role={msg.ok ? "status" : "alert"} className="mb-3 break-words text-sm" style={{ color: msg.ok ? "var(--ok)" : "var(--danger)" }}>{msg.text}</p>}

      <div className="grid items-start gap-4 lg:grid-cols-2">
        <div className="min-w-0 space-y-4">
          <section className="glass p-4">
            <h2 className="mb-3 font-semibold">{l("Pièces jointes", "Attachments")}</h2>
            <ul className="space-y-1 text-sm">{d.files.map((f) => (
              <li key={f.id} className="flex items-center gap-2"><Paperclip size={13} className="shrink-0 text-muted" /><button type="button" className="min-w-0 flex-1 truncate text-left hover:underline" onClick={() => setPreview({ name: f.name, url: `${base}/files/${f.id}` })}>{f.name}</button><span className="text-xs text-muted">{fileSize(f.size)}</span></li>))}</ul>
          </section>
          <section className="glass p-4">
            <h2 className="mb-3 font-semibold">{l("Renseignements", "Details")}</h2>
            <dl className="grid gap-3 sm:grid-cols-2">
              <KV k={l("Fournisseur", "Vendor")}>{d.vendor || "—"}</KV><KV k={l("Numéro", "Number")}>{d.number || "—"}</KV><KV k={l("Date", "Date")}>{fmtDate(d.billDate, loc)}</KV>
              <KV k="Total">{m(d.totalCents)}</KV><KV k={l("TPS", "GST")}>{m(d.gstCents)}</KV><KV k={l("TVQ", "QST")}>{m(d.qstCents)}</KV>
              <KV k={l("Mode de paiement", "Payment mode")}>{paymentLabel(d.paymentMode, l)}</KV><KV k={l("Déposée par", "Deposited by")}>{d.createdByName ?? "—"}</KV>
              <KV k={l("Approuvée par", "Approved by")}>{d.approverName ?? l("approbation automatique", "automatic approval")}{d.secondApproverName ? ` + ${d.secondApproverName}` : ""}</KV><KV k={l("Approuvée le", "Approved on")}>{d.approvedAt ? fmtStamp(d.approvedAt, loc) : "—"}</KV>
              {d.note && <div className="sm:col-span-2"><KV k={l("Note", "Note")}><span className="whitespace-pre-wrap">{d.note}</span></KV></div>}
            </dl>
          </section>
          <section className="glass p-4">
            <h2 className="mb-3 font-semibold">{l("Répartition approuvée", "Approved allocation")}</h2>
            <div className="overflow-x-auto"><table className="grid"><thead><tr><th>{l("Centre", "Centre")}</th><th>{l("Poste", "Account")}</th><th className="text-right">{l("Montant", "Amount")}</th></tr></thead>
              <tbody>{d.lines.map((x) => <tr key={x.id}><td>{x.centreCode} – {x.centreName}</td><td>{x.accountNumber} – {x.accountDescription}{x.internalNote && <div className="text-xs" style={{ color: "var(--warn)" }}>{x.internalNote}</div>}</td><td className="text-right">{money(x.amountCents / 100, loc)}</td></tr>)}</tbody></table></div>
          </section>
        </div>

        <section className="glass min-w-0 p-4">
          <div className="mb-3 flex flex-wrap items-center gap-2"><h2 className="flex-1 font-semibold">{l("Journal d'approbation", "Approval log")}</h2>
            {ver.data && (ver.data.status === "ok" ? <Chip tone="ok"><span className="inline-flex items-center gap-1"><ShieldCheck size={13} />{l(`Intégrité vérifiée (${ver.data.events})`, `Integrity verified (${ver.data.events})`)}</span></Chip>
              : <Chip tone="danger"><span className="inline-flex items-center gap-1"><ShieldAlert size={13} />{l("Journal altéré", "Log tampered")}{ver.data.brokenAt != null ? ` #${ver.data.brokenAt}` : ""}</span></Chip>)}</div>
          <ol className="space-y-3">
            {d.events.map((e) => (
              <li key={e.id} className="glass-flat p-3 text-sm">
                <div className="flex flex-wrap items-baseline gap-x-2"><span className="font-medium">{actionLabel(e.action, l)}</span><span className="text-xs text-muted">{new Date(e.at).toLocaleString(loc, { dateStyle: "medium", timeStyle: "medium" })}</span></div>
                <dl className="mt-2 grid gap-x-3 gap-y-1 text-xs sm:grid-cols-2">
                  <KV k={l("Qui", "Who")}>{e.userName} · {roleLabel(e.role, l)}</KV><KV k={l("Courriel", "Email")}>{e.userEmail}</KV>
                  <KV k={l("Appareil", "Device")}>{e.device || e.userAgent || "—"}</KV><KV k="IP">{e.ip || "—"}</KV>
                  <KV k="2FA">{e.mfa ? l("Oui", "Yes") : l("Non", "No")}</KV><KV k={l("Empreinte", "Hash")}><span className="break-all font-mono">{e.hash.slice(0, 16)}…</span></KV>
                </dl>
                {e.comment && <p className="mt-2 whitespace-pre-wrap break-words text-muted">{e.comment}</p>}
                {e.confirmation && <p className="mt-2 break-words rounded-lg border border-white/10 p-2 text-xs">{e.confirmation}</p>}
                {e.snapshot != null && <details className="mt-2"><summary className="cursor-pointer text-xs text-muted">{l("Instantané (JSON)", "Snapshot (JSON)")}</summary><pre className="mt-1 max-h-64 overflow-auto rounded-lg bg-black/30 p-2 text-[11px]">{JSON.stringify(e.snapshot, null, 2)}</pre></details>}
              </li>))}
          </ol>
        </section>
      </div>
      {fix && <FixModal onClose={() => setFix(false)} onSend={async (message) => { const ok = await act("to-fix", { message }); if (ok) setFix(false); }} />}
      {preview && <FilePreview name={preview.name} url={preview.url} onClose={() => setPreview(null)} />}
    </>
  );
}

function FixModal({ onClose, onSend }: { onClose: () => void; onSend: (m: string) => Promise<void> }) {
  const l = useL();
  const [t, setT] = useState("");
  return (
    <Modal title={l("Renvoyer au client pour correction", "Send back to the client to fix")} onClose={onClose}>
      <label className="mb-3 block"><span className="label">{l("Message (obligatoire)", "Message (required)")}</span><textarea className="input" rows={4} maxLength={2000} value={t} onChange={(e) => setT(e.target.value)} /></label>
      <p className="mb-3 text-xs text-muted">{l("L'approbation actuelle sera annulée : l'approbateur du client devra approuver de nouveau.", "The current approval is cancelled: the client's approver must approve again.")}</p>
      <div className="flex flex-wrap justify-end gap-2"><button className="btn" onClick={onClose}>{l("Annuler", "Cancel")}</button><button className="btn btn-primary" disabled={!t.trim()} onClick={() => void onSend(t.trim())}>{l("Envoyer", "Send")}</button></div>
    </Modal>
  );
}
