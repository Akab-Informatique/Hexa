import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Pencil, Plus, Power } from "lucide-react";
import { api } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { useL } from "../../lib/l";
import { billErr, fromCents, toCents, uploadRaw } from "../../lib/bills";
import { Chip, Empty, FormDialog, type FieldDef } from "../../components/kit";

interface Settings { enabled: boolean; autoApproveBelow: number; secondApprovalAbove: number | null; allowSelfApproval: boolean; authorizePayment: boolean; notifyMode: "immediate" | "digest"; staffNotifyEmail: string | null; spDrive: string | null; spRoot: string | null }
interface Centre { id: string; code: string; name: string; active: boolean; sort: number }
interface Account { id: string; number: string; description: string; internalNote: string | null; active: boolean }
interface Chart { centres: Centre[]; accounts: Account[]; links: { centreId: string; accountId: string; suggestedVendor: string | null }[] }
interface Preview { centres: { code: string; name: string }[]; accounts: { number: string; description: string }[]; links: number; accountsWithoutCentre: unknown[]; warnings: string[] }

/** Client file tab "Factures fournisseurs": settings, centres, accounts, the centre x account matrix and the Excel import. */
export function ClientBillsTab({ clientId }: { clientId: string }) {
  const l = useL();
  const { can } = useAuth();
  const manage = can("accounting.clientbills.manage");
  return (
    <div className="space-y-6">
      {!manage && <p className="text-sm text-muted">{l("Lecture seule.", "View only.")}</p>}
      <SettingsCard clientId={clientId} manage={manage} />
      <ChartCards clientId={clientId} manage={manage} />
    </div>
  );
}

const Check = ({ label, checked, onChange, disabled }: { label: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) => (
  <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="h-4 w-4 shrink-0 accent-[var(--brand)]" disabled={disabled} checked={checked} onChange={(e) => onChange(e.target.checked)} />{label}</label>);

function SettingsCard({ clientId, manage }: { clientId: string; manage: boolean }) {
  const l = useL();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["bill-settings", clientId], queryFn: () => api<Settings>(`/api/clients/${clientId}/bills/settings`) });
  const libs = useQuery({ queryKey: ["docs-libs"], queryFn: () => api<{ id: string; name: string }[]>("/api/docs/libraries"), enabled: manage, retry: false });
  const [v, setV] = useState<Settings | null>(null), [auto, setAuto] = useState(""), [second, setSecond] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => { const s = q.data; if (s) { setV(s); setAuto(s.autoApproveBelow ? fromCents(s.autoApproveBelow) : ""); setSecond(s.secondApprovalAbove != null ? fromCents(s.secondApprovalAbove) : ""); } }, [q.dataUpdatedAt]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!v) return null;
  const set = <K extends keyof Settings>(k: K, x: Settings[K]) => setV({ ...v, [k]: x });
  const save = async () => {
    setMsg(null);
    try {
      await api(`/api/clients/${clientId}/bills/settings`, { method: "PUT", body: { ...v, autoApproveBelow: toCents(auto) ?? 0, secondApprovalAbove: toCents(second), staffNotifyEmail: v.staffNotifyEmail?.trim() || null, spDrive: v.spDrive?.trim() || null, spRoot: v.spRoot?.trim() || null } });
      await qc.invalidateQueries({ queryKey: ["bill-settings", clientId] });
      setMsg({ ok: true, text: l("Enregistré.", "Saved.") });
    } catch (e) { setMsg({ ok: false, text: billErr(e, l) }); }
  };
  const lib = libs.data ?? [];
  return (
    <section>
      <h3 className="mb-2 text-sm font-semibold uppercase tracking-wide text-muted">{l("Paramètres", "Settings")}</h3>
      <div className="glass grid gap-4 p-4 sm:grid-cols-2">
        <div className="sm:col-span-2"><Check label={l("Activer le dépôt de factures dans le portail de ce client", "Enable bill deposit in this client's portal")} checked={v.enabled} disabled={!manage} onChange={(x) => set("enabled", x)} /></div>
        <label className="block"><span className="label">{l("Approbation automatique sous ($, vide = jamais)", "Auto-approve below ($, empty = never)")}</span><input className="input" inputMode="decimal" disabled={!manage} value={auto} onChange={(e) => setAuto(e.target.value)} /></label>
        <label className="block"><span className="label">{l("Seconde approbation au-dessus de ($, vide = jamais)", "Second approval above ($, empty = never)")}</span><input className="input" inputMode="decimal" disabled={!manage} value={second} onChange={(e) => setSecond(e.target.value)} /></label>
        <Check label={l("Une approbatrice peut approuver sa propre facture", "An approver may approve their own bill")} checked={v.allowSelfApproval} disabled={!manage} onChange={(x) => set("allowSelfApproval", x)} />
        <Check label={l("L'approbation autorise aussi le paiement", "Approval also authorizes payment")} checked={v.authorizePayment} disabled={!manage} onChange={(x) => set("authorizePayment", x)} />
        <label className="block"><span className="label">{l("Courriels de notification", "Notification emails")}</span><select className="input" disabled={!manage} value={v.notifyMode} onChange={(e) => set("notifyMode", e.target.value as Settings["notifyMode"])}><option value="immediate">{l("Immédiats", "Immediate")}</option><option value="digest">{l("Résumé quotidien", "Daily digest")}</option></select></label>
        <label className="block"><span className="label">{l("Courriel du cabinet (factures approuvées)", "Firm email (approved bills)")}</span><input className="input" type="email" disabled={!manage} value={v.staffNotifyEmail ?? ""} onChange={(e) => set("staffNotifyEmail", e.target.value)} /></label>
        <label className="block"><span className="label">{l("Bibliothèque SharePoint", "SharePoint library")}</span>
          {lib.length ? <select className="input" disabled={!manage} value={v.spDrive ?? ""} onChange={(e) => set("spDrive", e.target.value)}><option value="">—</option>{v.spDrive && !lib.some((x) => x.id === v.spDrive) && <option value={v.spDrive}>{v.spDrive}</option>}{lib.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
            : <input className="input" disabled={!manage} value={v.spDrive ?? ""} onChange={(e) => set("spDrive", e.target.value)} />}</label>
        <label className="block"><span className="label">{l("Dossier de départ SharePoint", "SharePoint root folder")}</span><input className="input" placeholder="Clients/Acme" disabled={!manage} value={v.spRoot ?? ""} onChange={(e) => set("spRoot", e.target.value)} /></label>
        {manage && <div className="flex flex-wrap items-center gap-3 sm:col-span-2"><button className="btn btn-primary" onClick={() => void save()}>{l("Enregistrer", "Save")}</button>{msg && <span role="status" className="text-sm" style={{ color: msg.ok ? "var(--ok)" : "var(--danger)" }}>{msg.text}</span>}</div>}
      </div>
    </section>
  );
}

function ChartCards({ clientId, manage }: { clientId: string; manage: boolean }) {
  const l = useL();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["bill-chart", clientId], queryFn: () => api<Chart>(`/api/clients/${clientId}/bills/chart`) });
  const [dlg, setDlg] = useState<null | { kind: "centre"; row?: Centre } | { kind: "account"; row?: Account }>(null);
  const [err, setErr] = useState("");
  const refresh = () => qc.invalidateQueries({ queryKey: ["bill-chart", clientId] });
  const c = q.data;
  const root = `/api/clients/${clientId}/bills`;
  const toggle = async (kind: "centres" | "accounts", id: string, active: boolean) => {
    setErr("");
    try { if (active) await api(`${root}/${kind}/${id}`, { method: "DELETE" }); else await api(`${root}/${kind}/${id}`, { method: "PATCH", body: { active: true } }); await refresh(); } catch (e) { setErr(billErr(e, l)); }
  };
  const centreFields: FieldDef[] = [{ name: "code", label: ["Code", "Code"], required: true }, { name: "name", label: ["Nom", "Name"], required: true }];
  const accountFields: FieldDef[] = [{ name: "number", label: ["Numéro", "Number"], required: true }, { name: "description", label: ["Description", "Description"], required: true }, { name: "internalNote", label: ["Consigne interne (équipe seulement)", "Internal note (team only)"], type: "textarea", rows: 2, span: 2 }];
  if (!c) return null;
  return (
    <>
      {err && <p role="alert" className="text-sm" style={{ color: "var(--danger)" }}>{err}</p>}
      <div className="grid gap-4 lg:grid-cols-2">
        <section className="min-w-0">
          <div className="mb-2 flex items-center gap-2"><h3 className="flex-1 text-sm font-semibold uppercase tracking-wide text-muted">{l("Centres de services", "Service centres")}</h3>{manage && <button className="btn !py-1 text-xs" onClick={() => setDlg({ kind: "centre" })}><Plus size={13} />{l("Ajouter", "Add")}</button>}</div>
          <div className="glass max-h-96 overflow-auto p-2">
            {c.centres.length === 0 ? <Empty>{l("Aucun centre.", "No centres.")}</Empty> : <ul className="divide-y divide-white/10">{c.centres.map((x) => (
              <li key={x.id} className="flex items-center gap-2 p-2 text-sm"><span className={`min-w-0 flex-1 break-words ${x.active ? "" : "text-muted line-through"}`}><span className="font-medium">{x.code}</span> – {x.name}</span>{!x.active && <Chip tone="off">{l("Inactif", "Inactive")}</Chip>}
                {manage && <><button className="btn !p-1.5" aria-label={l("Modifier", "Edit")} onClick={() => setDlg({ kind: "centre", row: x })}><Pencil size={13} /></button><button className="btn !p-1.5" title={x.active ? l("Désactiver", "Deactivate") : l("Réactiver", "Reactivate")} aria-label={x.active ? l("Désactiver", "Deactivate") : l("Réactiver", "Reactivate")} onClick={() => void toggle("centres", x.id, x.active)}><Power size={13} /></button></>}</li>))}</ul>}
          </div>
        </section>
        <section className="min-w-0">
          <div className="mb-2 flex items-center gap-2"><h3 className="flex-1 text-sm font-semibold uppercase tracking-wide text-muted">{l("Postes comptables", "Accounts")}</h3>{manage && <button className="btn !py-1 text-xs" onClick={() => setDlg({ kind: "account" })}><Plus size={13} />{l("Ajouter", "Add")}</button>}</div>
          <div className="glass max-h-96 overflow-auto p-2">
            {c.accounts.length === 0 ? <Empty>{l("Aucun poste.", "No accounts.")}</Empty> : <ul className="divide-y divide-white/10">{c.accounts.map((x) => (
              <li key={x.id} className="flex items-center gap-2 p-2 text-sm"><span className={`min-w-0 flex-1 break-words ${x.active ? "" : "text-muted line-through"}`}><span className="font-medium">{x.number}</span> – {x.description}{x.internalNote && <span className="block text-xs" style={{ color: "var(--warn)" }}>{x.internalNote}</span>}</span>{!x.active && <Chip tone="off">{l("Inactif", "Inactive")}</Chip>}
                {manage && <><button className="btn !p-1.5" aria-label={l("Modifier", "Edit")} onClick={() => setDlg({ kind: "account", row: x })}><Pencil size={13} /></button><button className="btn !p-1.5" title={x.active ? l("Désactiver", "Deactivate") : l("Réactiver", "Reactivate")} aria-label={x.active ? l("Désactiver", "Deactivate") : l("Réactiver", "Reactivate")} onClick={() => void toggle("accounts", x.id, x.active)}><Power size={13} /></button></>}</li>))}</ul>}
          </div>
        </section>
      </div>
      <Matrix clientId={clientId} chart={c} manage={manage} onSaved={refresh} />
      {manage && <ImportCard clientId={clientId} onApplied={refresh} />}
      {dlg?.kind === "centre" && <FormDialog title={dlg.row ? l("Modifier le centre", "Edit centre") : l("Nouveau centre", "New centre")} fields={centreFields} initial={dlg.row ? { code: dlg.row.code, name: dlg.row.name } : {}}
        onSubmit={async (v) => { if (dlg.row) await api(`${root}/centres/${dlg.row.id}`, { method: "PATCH", body: v }); else await api(`${root}/centres`, { body: v }); await refresh(); }} onClose={() => setDlg(null)} />}
      {dlg?.kind === "account" && <FormDialog title={dlg.row ? l("Modifier le poste", "Edit account") : l("Nouveau poste", "New account")} fields={accountFields} initial={dlg.row ? { number: dlg.row.number, description: dlg.row.description, internalNote: dlg.row.internalNote ?? "" } : {}}
        onSubmit={async (v) => { const body = { ...v, internalNote: String(v.internalNote ?? "") }; if (dlg.row) await api(`${root}/accounts/${dlg.row.id}`, { method: "PATCH", body }); else await api(`${root}/accounts`, { body }); await refresh(); }} onClose={() => setDlg(null)} />}
    </>
  );
}

/** Accounts down the side (first column stays put), centres across the top; tick the accounts each centre allows, with an optional suggested vendor. */
function Matrix({ clientId, chart, manage, onSaved }: { clientId: string; chart: Chart; manage: boolean; onSaved: () => Promise<unknown> }) {
  const l = useL();
  const [m, setM] = useState<Map<string, string>>(new Map());
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [filter, setFilter] = useState("");
  useEffect(() => { setM(new Map(chart.links.map((x) => [`${x.centreId}:${x.accountId}`, x.suggestedVendor ?? ""]))); }, [chart]);
  const centres = chart.centres.filter((x) => x.active);
  const accounts = useMemo(() => chart.accounts.filter((a) => a.active && `${a.number} ${a.description}`.toLowerCase().includes(filter.toLowerCase())), [chart, filter]);
  const toggle = (k: string, on: boolean) => setM((p) => { const n = new Map(p); if (on) n.set(k, n.get(k) ?? ""); else n.delete(k); return n; });
  const vendor = (k: string, v: string) => setM((p) => new Map(p).set(k, v));
  const save = async () => {
    setMsg(null);
    try {
      await api(`/api/clients/${clientId}/bills/links`, { method: "PUT", body: { links: [...m.entries()].map(([k, v]) => { const [centreId, accountId] = k.split(":"); return { centreId, accountId, suggestedVendor: v.trim() || null }; }) } });
      await onSaved(); setMsg({ ok: true, text: l("Matrice enregistrée.", "Matrix saved.") });
    } catch (e) { setMsg({ ok: false, text: billErr(e, l) }); }
  };
  const orphan = accounts.filter((a) => !centres.some((c) => m.has(`${c.id}:${a.id}`))).length;
  return (
    <section>
      <div className="mb-2 flex flex-wrap items-center gap-2"><h3 className="flex-1 text-sm font-semibold uppercase tracking-wide text-muted">{l("Centres × postes permis", "Centres × allowed accounts")}</h3>
        <input className="input !w-auto min-w-0" type="search" placeholder={l("Filtrer les postes…", "Filter accounts…")} value={filter} onChange={(e) => setFilter(e.target.value)} />
        {manage && <button className="btn btn-primary" onClick={() => void save()}>{l("Enregistrer la matrice", "Save matrix")}</button>}</div>
      {msg && <p role="status" className="mb-2 text-sm" style={{ color: msg.ok ? "var(--ok)" : "var(--danger)" }}>{msg.text}</p>}
      <div className="glass max-h-[70vh] overflow-auto">
        {!centres.length || !accounts.length ? <Empty>{l("Ajoutez des centres et des postes (ou importez le fichier Excel).", "Add centres and accounts (or import the Excel file).")}</Empty> : (
          <table className="w-full border-separate border-spacing-0 text-sm">
            <thead><tr>
              <th className="sticky left-0 top-0 z-30 min-w-[12rem] border-b border-white/10 p-2 text-left" style={{ background: "#14121c" }}>{l("Poste", "Account")}</th>
              {centres.map((c) => <th key={c.id} className="sticky top-0 z-20 min-w-[7rem] border-b border-white/10 p-2 text-left align-bottom" style={{ background: "#14121c" }} title={c.name}><div>{c.code}</div><div className="max-w-[8rem] truncate text-xs font-normal text-muted">{c.name}</div></th>)}
            </tr></thead>
            <tbody>{accounts.map((a) => (
              <tr key={a.id}>
                <td className="sticky left-0 z-10 border-b border-white/5 p-2" style={{ background: "#14121c" }}><span className="font-medium">{a.number}</span> <span className="text-muted">{a.description}</span></td>
                {centres.map((c) => { const k = `${c.id}:${a.id}`; const on = m.has(k); return (
                  <td key={c.id} className="border-b border-white/5 p-2 align-top">
                    <input type="checkbox" className="h-4 w-4 accent-[var(--brand)]" disabled={!manage} checked={on} aria-label={`${a.number} / ${c.code}`} onChange={(e) => toggle(k, e.target.checked)} />
                    {on && <input className="input mt-1 !px-1.5 !py-0.5 text-xs" placeholder={l("Fournisseur", "Vendor")} disabled={!manage} value={m.get(k) ?? ""} onChange={(e) => vendor(k, e.target.value)} />}
                  </td>); })}
              </tr>))}</tbody>
          </table>)}
      </div>
      {orphan > 0 && <p className="mt-2 text-xs text-muted">{l(`${orphan} poste(s) sans centre : cachés pour le client.`, `${orphan} account(s) with no centre: hidden from the client.`)}</p>}
    </section>
  );
}

function ImportCard({ clientId, onApplied }: { clientId: string; onApplied: () => Promise<unknown> }) {
  const l = useL();
  const [file, setFile] = useState<File | null>(null), [row, setRow] = useState("5");
  const [pv, setPv] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const url = (apply: 0 | 1) => `/api/clients/${clientId}/bills/import?apply=${apply}&headerRow=${encodeURIComponent(row || "5")}`;
  const go = async (apply: 0 | 1) => {
    if (!file) return;
    setBusy(true); setMsg(null);
    try {
      const r = (await uploadRaw(url(apply), file, file.name)) as Preview;
      if (apply === 0) setPv(r);
      else { setPv(null); setFile(null); if (input.current) input.current.value = ""; await onApplied(); setMsg({ ok: true, text: l("Importation appliquée.", "Import applied.") }); }
    } catch (e) { setMsg({ ok: false, text: billErr(e, l) }); } finally { setBusy(false); }
  };
  return (
    <section>
      <h3 className="mb-2 text-sm font-semibold uppercase tracking-wide text-muted">{l("Importer un fichier Excel", "Import an Excel file")}</h3>
      <div className="glass p-4">
        <div className="flex flex-wrap items-end gap-3">
          <label className="block min-w-0 flex-1 basis-56"><span className="label">{l("Fichier (.xlsx)", "File (.xlsx)")}</span><input ref={input} className="input" type="file" accept=".xlsx" onChange={(e) => { setFile(e.target.files?.[0] ?? null); setPv(null); setMsg(null); }} /></label>
          <label className="block w-28"><span className="label">{l("Ligne d'en-tête", "Header row")}</span><input className="input" type="number" min={1} value={row} onChange={(e) => { setRow(e.target.value); setPv(null); }} /></label>
          <button className="btn" disabled={!file || busy} onClick={() => void go(0)}>{l("Aperçu", "Preview")}</button>
        </div>
        {pv && (
          <div className="mt-4 text-sm">
            <p>{l(`${pv.centres.length} centre(s), ${pv.accounts.length} poste(s), ${pv.links} lien(s) centre-poste.`, `${pv.centres.length} centre(s), ${pv.accounts.length} account(s), ${pv.links} centre-account link(s).`)}</p>
            {pv.accountsWithoutCentre.length > 0 && <p className="mt-1 text-muted">{l(`${pv.accountsWithoutCentre.length} poste(s) sans centre seront importés mais cachés.`, `${pv.accountsWithoutCentre.length} account(s) with no centre will be imported but hidden.`)}</p>}
            {pv.warnings.length > 0 && <ul className="mt-2 list-disc space-y-0.5 pl-5" style={{ color: "var(--warn)" }}>{pv.warnings.map((w, i) => <li key={i} className="break-words">{w}</li>)}</ul>}
            <div className="mt-3"><button className="btn btn-primary" disabled={busy} onClick={() => { if (window.confirm(l("Appliquer l'importation ? Le plan du client sera mis à jour.", "Apply the import? The client's chart will be updated."))) void go(1); }}>{l("Appliquer", "Apply")}</button></div>
          </div>)}
        {msg && <p role={msg.ok ? "status" : "alert"} className="mt-3 break-words text-sm" style={{ color: msg.ok ? "var(--ok)" : "var(--danger)" }}>{msg.text}</p>}
      </div>
    </section>
  );
}
