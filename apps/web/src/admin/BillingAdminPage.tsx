import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { useL } from "../lib/l";
import { errMsg } from "../components/kit";
import { PageHeader } from "../components/ui";
import { HourlyRate } from "./TimeTypesPage";
import { BillingSettings } from "../modules/accounting/BillingSettings";

interface Settings { adminFee?: { enabled: boolean; percent: number; mode?: "included" | "line" }; timeLines?: "grouped" | "detailed"; gst: number; qst: number; paymentTermsDays: number; invoicePrefix: string }

/** Administration › Facturation: everything that sets how work is priced and invoiced, in one place. */
export default function BillingAdminPage() {
  const l = useL();
  const { can } = useAuth();
  const [more, setMore] = useState(false);
  return (
    <div>
      <PageHeader title={l("Facturation", "Billing")} subtitle={l("Taux horaire de base, frais d'administration et autres réglages de facturation.", "Base hourly rate, administration fee and other billing settings.")} />
      <div className="space-y-4">
        <section className="max-w-xl">
          <h2 className="mb-2 text-sm font-semibold">{l("1. Taux horaire de base", "1. Base hourly rate")}</h2>
          {can("admin.time.manage") ? <HourlyRate /> : <p className="glass p-4 text-sm text-muted">{l("Le taux horaire de base est réservé à l'administration du temps.", "The base hourly rate is reserved for time administration.")}</p>}
        </section>
        <section className="glass max-w-xl p-5">
          <h2 className="mb-2 text-sm font-semibold">{l("Priorité des taux", "Rate priority")}</h2>
          <ol className="list-decimal space-y-0.5 pl-5 text-sm">
            <li>{l("Taux inscrit sur la tâche", "Rate set on the task")}</li>
            <li>{l("Contrat à taux horaire actif du client", "The client's active hourly contract")}</li>
            <li>{l("Taux du client (fiche client)", "The client's own rate (client file)")}</li>
            <li>{l("Taux horaire de base (ci-dessus)", "Base hourly rate (above)")}</li>
          </ol>
          <p className="mt-2 text-xs text-muted">{l("Le premier taux trouvé s'applique. Le taux est figé quand le temps est saisi; changer le taux de base ne modifie que le temps encore en attente d'approbation.", "The first rate found applies. The rate is fixed when time is entered; changing the base rate only updates time still waiting for approval.")}</p>
        </section>
        <AdminFee />
        <section className="glass max-w-xl p-5">
          <h2 className="mb-2 text-sm font-semibold">{l("3. Autres réglages de facturation", "3. Other billing settings")}</h2>
          <p className="mb-3 text-xs text-muted">{l("Taxes (TPS/TVQ), délai de paiement, numérotation, coordonnées et logo de la facture, modèles de courriels.", "Taxes (GST/QST), payment terms, numbering, invoice details and logo, email templates.")}</p>
          <button className="btn" onClick={() => setMore(true)}>{l("Ouvrir les réglages", "Open the settings")}</button>
        </section>
      </div>
      {more && <BillingSettings onClose={() => setMore(false)} />}
    </div>
  );
}

function AdminFee() {
  const l = useL();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["acct-settings-full"], queryFn: () => api<Settings>("/api/accounting/settings") });
  const [on, setOn] = useState<boolean | null>(null);
  const [pct, setPct] = useState<string | null>(null);
  const [md, setMd] = useState<"included" | "line" | null>(null);
  const [tl, setTl] = useState<"grouped" | "detailed" | null>(null);
  const [msg, setMsg] = useState(""), [error, setError] = useState("");
  const s = q.data;
  const enabled = on ?? s?.adminFee?.enabled ?? true;
  const mode = md ?? s?.adminFee?.mode ?? "included";
  const timeLines = tl ?? s?.timeLines ?? "grouped";
  const shown = pct ?? String(s?.adminFee?.percent ?? 5);
  const n = Number(shown.replace(",", "."));
  const valid = shown.trim() !== "" && Number.isFinite(n) && n >= 0 && n <= 50 && Math.abs(Math.round(n * 1000) - n * 1000) < 1e-6;
  const save = async () => {
    if (!s) return;
    setError(""); setMsg("");
    try {
      await api("/api/accounting/settings", { method: "PUT", body: { gst: s.gst, qst: s.qst, paymentTermsDays: s.paymentTermsDays, invoicePrefix: s.invoicePrefix, adminFee: { enabled, percent: n, mode }, timeLines } });
      setOn(null); setPct(null); setMd(null); setTl(null); setMsg(l("Enregistré. S'applique aux factures créées à partir de maintenant.", "Saved. Applies to invoices created from now on."));
      await qc.invalidateQueries({ queryKey: ["acct-settings-full"] }); await qc.invalidateQueries({ queryKey: ["acct-settings"] });
    } catch (e) { setError(errMsg(e)); }
  };
  return (
    <section className="glass max-w-xl p-5">
      <h2 className="mb-2 text-sm font-semibold">{l("2. Frais d'administration", "2. Administration fee")}</h2>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="h-4 w-4 accent-[var(--brand)]" checked={enabled} onChange={(e) => setOn(e.target.checked)} />{l("Ajouter les frais d'administration aux nouvelles factures", "Add the administration fee to new invoices")}</label>
      <div className="mt-2 flex items-center gap-2"><input className="input max-w-24" type="number" min="0" max="50" step="0.001" disabled={!enabled} value={shown} onChange={(e) => setPct(e.target.value)} aria-label={l("Pourcentage des frais d'administration", "Administration fee percent")} /><span className="text-sm">%</span></div>
      <fieldset className="mt-3 space-y-1 text-sm" disabled={!enabled}>
        <legend className="mb-1 text-xs font-medium">{l("Présentation sur la facture", "Presentation on the invoice")}</legend>
        <label className="flex items-center gap-2"><input type="radio" name="fee-mode" checked={mode === "included"} onChange={() => setMd("included")} />{l("Ajoutés aux heures (défaut) : le pourcentage est ajouté au temps facturé (10 h deviennent 10,5 h à 5 %). Les taux et les prix fixes ne changent pas, aucune ligne de frais", "Added to the hours (default): the percent is added to the billed time (10 h becomes 10.5 h at 5%). Rates and fixed prices do not change, no fee line")}</label>
        <label className="flex items-center gap-2"><input type="radio" name="fee-mode" checked={mode === "line"} onChange={() => setMd("line")} />{l("Ligne séparée sur la facture", "Separate line on the invoice")}</label>
      </fieldset>
      <fieldset className="mt-4 space-y-1 text-sm">
        <legend className="mb-1 text-xs font-medium">{l("Lignes de temps sur la facture", "Time lines on the invoice")}</legend>
        <label className="flex items-center gap-2"><input type="radio" name="time-lines" checked={timeLines === "grouped"} onChange={() => setTl("grouped")} />{l("Regroupées (défaut) : une ligne par taux horaire avec le total des heures et la liste des tâches", "Grouped (default): one line per hourly rate with the total hours and the list of tasks")}</label>
        <label className="flex items-center gap-2"><input type="radio" name="time-lines" checked={timeLines === "detailed"} onChange={() => setTl("detailed")} />{l("Détaillées : une ligne par tâche", "Detailed: one line per task")}</label>
        <p className="text-xs text-muted">{l("Le détail des heures reste dans les feuilles de temps et le travail facturé. S'applique aux factures créées à partir de maintenant.", "The hours stay in the timesheets and billed work. Applies to invoices created from now on.")}</p>
      </fieldset>
      <p className="mt-2 text-xs text-muted">{l("Le mode « Ligne séparée » ajoute une ligne taxable (TPS/TVQ) calculée sur le total des autres lignes. Les frais ne s'ajoutent qu'aux factures créées après l'activation; les factures existantes ne changent pas. Un client peut être exempté dans sa fiche (onglet Facturation). Article QuickBooks dédié : Administration › QuickBooks.", "The separate line mode adds a taxable line (GST/QST) computed on the total of the other lines. Only invoices created after the fee is switched on get it; existing invoices do not change. A client can be exempt in its file (Billing tab). Dedicated QuickBooks item: Administration › QuickBooks.")}</p>
      <button className="btn btn-primary mt-3" disabled={!s || !valid || (on === null && pct === null && md === null && tl === null)} onClick={() => void save()}>{l("Enregistrer", "Save")}</button>
      {msg && <p className="mt-2 text-sm">{msg}</p>}
      {error && <p role="alert" className="mt-2 text-sm text-danger">{error}</p>}
    </section>
  );
}
