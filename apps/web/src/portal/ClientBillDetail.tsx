import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, Camera, Paperclip, Plus, Trash2 } from "lucide-react";
import { api } from "../lib/api";
import { money, useL, useLocale } from "../lib/l";
import { billErr, fromCents, paymentLabel, toCents, uploadRaw } from "../lib/bills";
import { Modal } from "../components/ui";
import FilePreview from "../components/FilePreview";
import { fileSize, InlinePreview, StatusChip, Timeline, type BillFile, type TimelineEvent } from "../components/BillParts";

interface Line { id?: string; centreId: string; accountId: string; amountCents: number }
interface Detail {
  id: string; status: string; title: string; vendor: string | null; number: string | null; billDate: string | null; totalCents: number | null; gstCents: number | null; qstCents: number | null;
  paymentMode: string | null; note: string | null; staffMessage: string | null; role: "entry" | "approver"; editable: boolean; confirmationText: string | null;
  lines: Line[]; files: BillFile[]; events: TimelineEvent[];
}
interface Centre { id: string; code: string; name: string; accounts: { id: string; number: string; description: string; suggestedVendor: string | null }[] }
interface FormState { title: string; vendor: string; number: string; billDate: string; total: string; gst: string; qst: string; paymentMode: string; note: string }
interface LineState { key: number; centreId: string; accountId: string; amount: string; pct: string }

const empty: FormState = { title: "", vendor: "", number: "", billDate: "", total: "", gst: "", qst: "", paymentMode: "", note: "" };
const fromDetail = (d: Detail): FormState => ({ title: d.title, vendor: d.vendor ?? "", number: d.number ?? "", billDate: (d.billDate ?? "").slice(0, 10), total: fromCents(d.totalCents), gst: fromCents(d.gstCents), qst: fromCents(d.qstCents), paymentMode: d.paymentMode ?? "", note: d.note ?? "" });
const toBody = (f: FormState) => ({ title: f.title.trim(), vendor: f.vendor, number: f.number, billDate: f.billDate || null, totalCents: toCents(f.total), gstCents: toCents(f.gst), qstCents: toCents(f.qst), paymentMode: f.paymentMode || null, note: f.note });
let keySeq = 1;
const pctOf = (cents: number | null, total: number | null) => (cents != null && total ? String(Math.round((cents / total) * 10000) / 100) : "");

/** One bill: entry form, read-only view, or the approver's screen (attachment beside the fields, allocation lines, decisions). */
export default function ClientBillDetail() {
  const { id = "new" } = useParams();
  const isNew = id === "new";
  const l = useL();
  const loc = useLocale();
  const nav = useNavigate();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["portal-bill", id], queryFn: () => api<Detail>(`/api/portal/bills/${id}`), enabled: !isNew });
  const d = q.data;
  const [f, setF] = useState<FormState>(empty);
  const [lines, setLines] = useState<LineState[]>([]);
  const [pending, setPending] = useState<File[]>([]);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<BillFile | null>(null);
  const [decision, setDecision] = useState<null | "approve" | "return" | "refuse">(null);
  const pick = useRef<HTMLInputElement>(null), cam = useRef<HTMLInputElement>(null);

  const approverMode = Boolean(d && d.role === "approver" && ["submitted", "awaiting_second", "to_fix"].includes(d.status));
  const chart = useQuery({ queryKey: ["portal-bill-chart"], queryFn: () => api<Centre[]>("/api/portal/bills/chart"), enabled: approverMode });
  const centres = chart.data ?? [];
  const editable = isNew || Boolean(d?.editable && d.status !== "approved"); // an approved bill is read-only here: editing it would void the approval
  const draftMode = isNew || Boolean(d && editable && ["draft", "returned"].includes(d.status));

  const mkLines = (x: Detail, total: number | null): LineState[] => x.lines.map((ln) => ({ key: keySeq++, centreId: ln.centreId, accountId: ln.accountId, amount: fromCents(ln.amountCents), pct: pctOf(ln.amountCents, total) }));
  useEffect(() => {
    if (!d) return;
    setF(fromDetail(d));
    setLines(d.lines.length ? mkLines(d, d.totalCents) : d.role === "approver" && d.totalCents ? [{ key: keySeq++, centreId: "", accountId: "", amount: fromCents(d.totalCents), pct: "100" }] : []);
  }, [q.dataUpdatedAt]); // eslint-disable-line react-hooks/exhaustive-deps

  const total = toCents(f.total);
  const allocated = lines.reduce((n, x) => n + (toCents(x.amount) ?? 0), 0);
  const remaining = (total ?? 0) - allocated;
  const initial = useMemo(() => (d ? JSON.stringify(toBody(fromDetail(d))) : ""), [d]);
  const initialLines = useMemo(() => (d ? JSON.stringify(d.lines.map((x) => [x.centreId, x.accountId, x.amountCents])) : "[]"), [d]);
  const linesNow = JSON.stringify(lines.filter((x) => x.centreId || x.accountId || x.amount).map((x) => [x.centreId, x.accountId, toCents(x.amount)]));
  const set = (k: keyof FormState, v: string) => setF((p) => ({ ...p, [k]: v }));
  const base = `/api/portal/bills/${id}`;
  const refresh = async () => { await qc.invalidateQueries({ queryKey: ["portal-bill", id] }); await qc.invalidateQueries({ queryKey: ["portal-bills"] }); };

  const upload = async (bid: string, files: File[]) => { for (const x of files) await uploadRaw(`/api/portal/bills/${bid}/files`, x, x.name); };
  const onFiles = async (list: FileList | null) => {
    const files = Array.from(list ?? []);
    if (!files.length) return;
    setMsg(null);
    if (isNew) { setPending((p) => [...p, ...files]); return; }
    setBusy(true);
    try { await upload(id, files); await refresh(); } catch (e) { setMsg({ ok: false, text: billErr(e, l) }); } finally { setBusy(false); }
  };
  const removeFile = async (fid: string) => {
    if (!window.confirm(l("Retirer cette pièce jointe ?", "Remove this attachment?"))) return;
    try { await api(`${base}/files/${fid}`, { method: "DELETE" }); await refresh(); } catch (e) { setMsg({ ok: false, text: billErr(e, l) }); }
  };

  /** Saves the fields (and creates the bill with its queued files when new). Returns the bill id. */
  const saveFields = async (): Promise<string> => {
    if (!f.title.trim()) throw new Error("title");
    if (isNew) {
      const r = await api<{ id: string }>("/api/portal/bills", { body: toBody(f) });
      await upload(r.id, pending);
      return r.id;
    }
    if (JSON.stringify(toBody(f)) !== initial) await api(base, { method: "PATCH", body: toBody(f) });
    return id;
  };
  const saveLines = async () => {
    const used = lines.filter((x) => x.centreId || x.accountId || x.amount);
    if (used.some((x) => !x.centreId || !x.accountId || !toCents(x.amount))) throw new Error("lines");
    if (linesNow === initialLines) return;
    await api(`${base}/lines`, { method: "PUT", body: used.map((x) => ({ centreId: x.centreId, accountId: x.accountId, amountCents: toCents(x.amount) })) });
  };
  const run = async (fn: () => Promise<void>, ok?: string) => {
    setBusy(true); setMsg(null);
    try { await fn(); if (ok) setMsg({ ok: true, text: ok }); }
    catch (e) {
      const m = e instanceof Error && !("status" in e) ? ({ title: l("Le titre est requis.", "The title is required."), lines: l("Chaque ligne doit avoir un centre, un poste et un montant.", "Every line needs a centre, an account and an amount.") } as Record<string, string>)[e.message] : null;
      setMsg({ ok: false, text: m ?? billErr(e, l) });
    } finally { setBusy(false); }
  };

  const saveDraft = () => run(async () => {
    const bid = await saveFields();
    await qc.invalidateQueries({ queryKey: ["portal-bills"] });
    if (isNew) { nav(`/bills/${bid}`, { replace: true }); return; }
    await refresh();
  }, l("Enregistré.", "Saved."));
  const submit = () => run(async () => {
    const bid = await saveFields();
    await api(`/api/portal/bills/${bid}/submit`, { body: {} });
    await qc.invalidateQueries({ queryKey: ["portal-bills"] });
    nav("/bills");
  });
  const saveAllocation = () => run(async () => { await saveFields(); await saveLines(); await refresh(); }, l("Répartition enregistrée.", "Allocation saved."));
  const askApprove = () => run(async () => {
    await saveFields(); await saveLines();
    await qc.invalidateQueries({ queryKey: ["portal-bill", id] });
    await q.refetch(); // the confirmation text is built from the stored amount
    setDecision("approve");
  });

  // --- allocation lines
  const patchLine = (key: number, p: Partial<LineState>) => setLines((ls) => ls.map((x) => (x.key === key ? { ...x, ...p } : x)));
  const setCentre = (key: number, centreId: string) => setLines((ls) => ls.map((x) => {
    if (x.key !== key) return x;
    const ok = centres.find((c) => c.id === centreId)?.accounts.some((a) => a.id === x.accountId);
    return { ...x, centreId, accountId: ok ? x.accountId : "" };
  }));
  const setAmount = (key: number, v: string) => patchLine(key, { amount: v, pct: pctOf(toCents(v), total) });
  const setPct = (key: number, v: string) => { const n = Number(v.replace(",", ".")); patchLine(key, { pct: v, amount: total && Number.isFinite(n) && v !== "" ? fromCents(Math.round((total * n) / 100)) : "" }); };
  const addLine = () => setLines((ls) => [...ls, { key: keySeq++, centreId: "", accountId: "", amount: remaining > 0 ? fromCents(remaining) : "", pct: remaining > 0 ? pctOf(remaining, total) : "" }]);

  if (!isNew && q.isError) return <div className="glass p-6 text-sm" role="alert" style={{ color: "var(--danger)" }}>{billErr(q.error, l)}</div>;
  if (!isNew && !d) return <div className="glass p-6 text-center text-sm text-muted">…</div>;

  const files = d?.files ?? [];
  const last = d ? [...d.events].reverse().find((e) => e.action === "return" || e.action === "refuse") : null;
  const banner = d && d.status === "to_fix" && d.staffMessage ? d.staffMessage : d && (d.status === "returned" || d.status === "refused") ? last?.comment : null;
  const inp = (k: keyof FormState, label: string, p: { type?: string; inputMode?: "decimal"; required?: boolean; wide?: boolean } = {}) => (
    <label className={`block ${p.wide ? "sm:col-span-2" : ""}`}><span className="label">{label}{p.required ? " *" : ""}</span>
      {editable ? <input className="input" type={p.type ?? "text"} inputMode={p.inputMode} value={f[k]} onChange={(e) => set(k, e.target.value)} /> : <div className="min-h-[2.25rem] break-words py-2 text-sm">{(f[k] || "—")}</div>}</label>);

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <button className="btn !p-2" onClick={() => nav("/bills")} aria-label={l("Retour", "Back")}><ArrowLeft size={16} /></button>
        <h1 className="min-w-0 flex-1 break-words text-xl font-semibold tracking-tight">{isNew ? l("Nouvelle facture", "New bill") : d!.title}</h1>
        {d && <StatusChip status={d.status} />}
      </div>
      {banner && <div role="status" className="glass mb-4 p-4 text-sm"><div className="mb-1 text-xs uppercase tracking-wide text-muted">{d!.status === "refused" ? l("Motif du refus", "Reason for refusal") : d!.status === "to_fix" ? l("Message d'A Bezeau", "Message from the firm") : l("Commentaire de l'approbateur", "Approver's comment")}</div><p className="whitespace-pre-wrap break-words">{banner}</p></div>}

      <div className={`grid items-start gap-4 ${files.length ? "lg:grid-cols-2" : ""}`}>
        {files.length > 0 && <div className="min-w-0 lg:sticky lg:top-3"><InlinePreview files={files} base={`${base}/files`} onOpen={setPreview} /></div>}
        <div className="min-w-0 space-y-4">
          <section className="glass p-4">
            <h2 className="mb-3 font-semibold">{l("Pièces jointes", "Attachments")}</h2>
            <ul className="space-y-1 text-sm">
              {files.map((x) => (
                <li key={x.id} className="flex items-center gap-2"><Paperclip size={13} className="shrink-0 text-muted" /><button type="button" className="min-w-0 flex-1 truncate text-left hover:underline" onClick={() => setPreview(x)}>{x.name}</button><span className="text-xs text-muted">{fileSize(x.size)}</span>
                  {editable && <button className="btn btn-danger !p-1.5" aria-label={l("Retirer", "Remove")} onClick={() => void removeFile(x.id)}><Trash2 size={13} /></button>}</li>))}
              {pending.map((x, i) => (
                <li key={i} className="flex items-center gap-2"><Paperclip size={13} className="shrink-0 text-muted" /><span className="min-w-0 flex-1 truncate">{x.name}</span><span className="text-xs text-muted">{fileSize(x.size)}</span>
                  <button className="btn btn-danger !p-1.5" aria-label={l("Retirer", "Remove")} onClick={() => setPending((p) => p.filter((_, j) => j !== i))}><Trash2 size={13} /></button></li>))}
              {!files.length && !pending.length && <li className="text-muted">{l("Aucune pièce jointe.", "No attachments.")}</li>}
            </ul>
            {editable && (
              <div className="mt-3 flex flex-wrap gap-2">
                <input ref={pick} type="file" className="hidden" multiple accept="application/pdf,image/jpeg,image/png,.pdf,.jpg,.jpeg,.png" onChange={(e) => { void onFiles(e.target.files); e.target.value = ""; }} />
                <input ref={cam} type="file" className="hidden" accept="image/*" capture="environment" onChange={(e) => { void onFiles(e.target.files); e.target.value = ""; }} />
                <button type="button" className="btn" disabled={busy} onClick={() => pick.current?.click()}><Paperclip size={14} />{l("Ajouter un fichier", "Add a file")}</button>
                <button type="button" className="btn" disabled={busy} onClick={() => cam.current?.click()}><Camera size={14} />{l("Prendre une photo", "Take a photo")}</button>
                <span className="self-center text-xs text-muted">PDF, JPG, PNG · 15 Mo</span>
              </div>)}
          </section>

          <section className="glass p-4">
            <h2 className="mb-3 font-semibold">{l("Renseignements", "Details")}</h2>
            <div className="grid gap-3 sm:grid-cols-2">
              {inp("title", l("Titre", "Title"), { required: true, wide: true })}
              {inp("vendor", l("Fournisseur", "Vendor"))}
              {inp("number", l("Numéro de facture", "Bill number"))}
              {inp("billDate", l("Date de la facture", "Bill date"), { type: "date" })}
              {inp("total", l("Total ($)", "Total ($)"), { inputMode: "decimal" })}
              {inp("gst", l("TPS ($)", "GST ($)"), { inputMode: "decimal" })}
              {inp("qst", l("TVQ ($)", "QST ($)"), { inputMode: "decimal" })}
              <label className="block"><span className="label">{l("Mode de paiement", "Payment mode")}</span>
                {editable ? <select className="input" value={f.paymentMode} onChange={(e) => set("paymentMode", e.target.value)}><option value="">—</option><option value="to_pay">{paymentLabel("to_pay", l)}</option><option value="paid">{paymentLabel("paid", l)}</option><option value="credit_card">{paymentLabel("credit_card", l)}</option></select>
                  : <div className="py-2 text-sm">{paymentLabel(f.paymentMode, l)}</div>}</label>
              <label className="block sm:col-span-2"><span className="label">{l("Note", "Note")}</span>
                {editable ? <textarea className="input" rows={3} value={f.note} onChange={(e) => set("note", e.target.value)} /> : <div className="whitespace-pre-wrap break-words py-2 text-sm">{f.note || "—"}</div>}</label>
            </div>
          </section>

          {(approverMode || (d && d.lines.length > 0)) && (
            <section className="glass p-4">
              <h2 className="mb-3 font-semibold">{l("Répartition", "Allocation")}</h2>
              {approverMode ? (
                <>
                  {chart.isLoading && <p className="text-sm text-muted">…</p>}
                  <div className="space-y-3">
                    {lines.map((x) => {
                      const accts = centres.find((c) => c.id === x.centreId)?.accounts ?? [];
                      const sug = accts.find((a) => a.id === x.accountId)?.suggestedVendor;
                      return (
                        <div key={x.key} className="glass-flat grid grid-cols-2 gap-2 p-3">
                          <label className="col-span-2 block"><span className="label">{l("Centre", "Centre")}</span>
                            <select className="input w-full min-w-0" disabled={!editable} value={x.centreId} onChange={(e) => setCentre(x.key, e.target.value)}><option value="">—</option>{centres.map((c) => <option key={c.id} value={c.id}>{c.code} – {c.name}</option>)}</select></label>
                          <label className="col-span-2 block"><span className="label">{l("Poste comptable", "Account")}</span>
                            <select className="input w-full min-w-0" disabled={!editable || !x.centreId} value={x.accountId} onChange={(e) => patchLine(x.key, { accountId: e.target.value })}><option value="">{x.centreId ? "—" : l("Choisissez d'abord un centre", "Pick a centre first")}</option>{accts.map((a) => <option key={a.id} value={a.id}>{a.number} – {a.description}</option>)}</select>
                            {sug && <span className="mt-1 block text-xs text-muted">{l("Fournisseur suggéré", "Suggested vendor")} : {sug}</span>}</label>
                          <label className="block"><span className="label">{l("Montant ($)", "Amount ($)")}</span><input className="input" inputMode="decimal" disabled={!editable} value={x.amount} onChange={(e) => setAmount(x.key, e.target.value)} /></label>
                          <div className="flex items-end gap-2"><label className="block min-w-0 flex-1"><span className="label">%</span><input className="input" inputMode="decimal" disabled={!editable || !total} value={x.pct} onChange={(e) => setPct(x.key, e.target.value)} /></label>
                            {editable && <button type="button" className="btn btn-danger !p-2" aria-label={l("Retirer la ligne", "Remove line")} onClick={() => setLines((ls) => ls.filter((y) => y.key !== x.key))}><Trash2 size={14} /></button>}</div>
                        </div>);
                    })}
                  </div>
                  {editable && <button type="button" className="btn mt-3" onClick={addLine}><Plus size={14} />{l("Ajouter une ligne", "Add a line")}</button>}
                  <div className="mt-3 grid grid-cols-2 gap-2 text-sm">
                    <div className="glass-flat p-2"><div className="text-xs text-muted">{l("Total réparti", "Total allocated")}</div><div className="font-semibold">{money(allocated / 100, loc)}</div></div>
                    <div className="glass-flat p-2"><div className="text-xs text-muted">{l("Reste à répartir", "Remaining to allocate")}</div><div className="font-semibold" style={{ color: remaining === 0 && total ? "var(--ok)" : "var(--warn)" }}>{money(remaining / 100, loc)}</div></div>
                  </div>
                </>
              ) : (
                <div className="overflow-x-auto"><table className="grid"><thead><tr><th>{l("Centre", "Centre")}</th><th>{l("Poste", "Account")}</th><th className="text-right">{l("Montant", "Amount")}</th></tr></thead>
                  <tbody>{d!.lines.map((x) => { const ln = x as Line & { centreCode?: string; centreName?: string; accountNumber?: string; accountDescription?: string }; return <tr key={ln.id}><td>{ln.centreCode} – {ln.centreName}</td><td>{ln.accountNumber} – {ln.accountDescription}</td><td className="text-right">{money(ln.amountCents / 100, loc)}</td></tr>; })}</tbody></table></div>)}
            </section>)}

          {msg && <p role={msg.ok ? "status" : "alert"} className="break-words text-sm" style={{ color: msg.ok ? "var(--ok)" : "var(--danger)" }}>{msg.text}</p>}
          {approverMode && d?.role === "approver" && (
            <div className="flex flex-wrap gap-2">
              {editable && <button className="btn" disabled={busy} onClick={() => void saveAllocation()}>{l("Enregistrer la répartition", "Save allocation")}</button>}
              <button className="btn btn-primary" disabled={busy || !editable} onClick={() => void askApprove()}>{l("Approuver", "Approve")}</button>
              <button className="btn" disabled={busy} onClick={() => setDecision("return")}>{l("Retourner à la saisie", "Return to entry")}</button>
              <button className="btn btn-danger" disabled={busy} onClick={() => setDecision("refuse")}>{l("Refuser", "Refuse")}</button>
            </div>)}
          {draftMode && (
            <div className="flex flex-wrap gap-2">
              <button className="btn" disabled={busy} onClick={() => void saveDraft()}>{l("Enregistrer le brouillon", "Save draft")}</button>
              <button className="btn btn-primary" disabled={busy} onClick={() => void submit()}>{l("Envoyer pour approbation", "Send for approval")}</button>
            </div>)}
          {d && <Timeline events={d.events} />}
        </div>
      </div>
      {preview && <FilePreview name={preview.name} url={`${base}/files/${preview.id}`} onClose={() => setPreview(null)} />}
      {decision === "approve" && d && <ApproveModal text={d.confirmationText} onClose={() => setDecision(null)} onDone={async () => { await qc.invalidateQueries({ queryKey: ["portal-bills"] }); nav("/bills"); }} id={id} />}
      {(decision === "return" || decision === "refuse") && <CommentModal kind={decision} id={id} onClose={() => setDecision(null)} onDone={async () => { await qc.invalidateQueries({ queryKey: ["portal-bills"] }); nav("/bills"); }} />}
    </>
  );
}

function ApproveModal({ id, text, onClose, onDone }: { id: string; text: string | null; onClose: () => void; onDone: () => Promise<void> }) {
  const l = useL();
  const [ok, setOk] = useState(false), [busy, setBusy] = useState(false), [err, setErr] = useState("");
  const go = async () => {
    setBusy(true); setErr("");
    try { await api(`/api/portal/bills/${id}/approve`, { body: { confirm: true } }); await onDone(); } catch (e) { setErr(billErr(e, l)); setBusy(false); }
  };
  return (
    <Modal title={l("Approuver la facture", "Approve the bill")} onClose={onClose}>
      <label className="mb-4 flex items-start gap-3 text-sm"><input type="checkbox" className="mt-0.5 h-5 w-5 shrink-0 accent-[var(--brand)]" checked={ok} onChange={(e) => setOk(e.target.checked)} /><span className="break-words">{text ?? l("Le total de la facture est requis pour approuver.", "The bill total is required to approve.")}</span></label>
      {err && <p role="alert" className="mb-3 break-words text-sm" style={{ color: "var(--danger)" }}>{err}</p>}
      <div className="flex flex-wrap justify-end gap-2"><button className="btn" onClick={onClose}>{l("Annuler", "Cancel")}</button><button className="btn btn-primary" disabled={!ok || !text || busy} onClick={() => void go()}>{l("Confirmer l'approbation", "Confirm approval")}</button></div>
    </Modal>
  );
}

function CommentModal({ id, kind, onClose, onDone }: { id: string; kind: "return" | "refuse"; onClose: () => void; onDone: () => Promise<void> }) {
  const l = useL();
  const [c, setC] = useState(""), [busy, setBusy] = useState(false), [err, setErr] = useState("");
  const go = async () => {
    setBusy(true); setErr("");
    try { await api(`/api/portal/bills/${id}/${kind}`, { body: { comment: c.trim() } }); await onDone(); } catch (e) { setErr(billErr(e, l)); setBusy(false); }
  };
  return (
    <Modal title={kind === "return" ? l("Retourner à la saisie", "Return to entry") : l("Refuser la facture", "Refuse the bill")} onClose={onClose}>
      <label className="mb-3 block"><span className="label">{l("Commentaire (obligatoire)", "Comment (required)")}</span><textarea className="input" rows={4} maxLength={2000} value={c} onChange={(e) => setC(e.target.value)} /></label>
      {kind === "refuse" && <p className="mb-3 text-xs text-muted">{l("Un refus est définitif.", "A refusal is final.")}</p>}
      {err && <p role="alert" className="mb-3 text-sm" style={{ color: "var(--danger)" }}>{err}</p>}
      <div className="flex flex-wrap justify-end gap-2"><button className="btn" onClick={onClose}>{l("Annuler", "Cancel")}</button><button className={`btn ${kind === "refuse" ? "btn-danger" : "btn-primary"}`} disabled={!c.trim() || busy} onClick={() => void go()}>{kind === "return" ? l("Retourner", "Return") : l("Refuser", "Refuse")}</button></div>
    </Modal>
  );
}
