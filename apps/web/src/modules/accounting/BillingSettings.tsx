import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../../lib/api";
import { useL } from "../../lib/l";
import { errMsg } from "../../components/kit";
import { Modal } from "../../components/ui";

interface Settings { gst: number; qst: number; paymentTermsDays: number; invoicePrefix: string; creditPrefix?: string; firmAddress?: string; gstNumber?: string; qstNumber?: string; invoiceFooter?: string }

/** Firm-wide billing settings: tax rates, terms, numbering and the details printed on invoices. */
export function BillingSettings({ onClose }: { onClose: () => void }) {
  const l = useL();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["acct-settings-full"], queryFn: () => api<Settings>("/api/accounting/settings") });
  const [v, setV] = useState<Record<string, string> | null>(null);
  const [error, setError] = useState("");
  const [msg, setMsg] = useState("");
  useEffect(() => {
    const s = q.data;
    if (s && !v) setV({ gst: String(s.gst), qst: String(s.qst), paymentTermsDays: String(s.paymentTermsDays), invoicePrefix: s.invoicePrefix ?? "", creditPrefix: s.creditPrefix ?? "", firmAddress: s.firmAddress ?? "", gstNumber: s.gstNumber ?? "", qstNumber: s.qstNumber ?? "", invoiceFooter: s.invoiceFooter ?? "" });
  }, [q.data, v]);
  const set = (k: string, x: string) => setV((p) => ({ ...(p ?? {}), [k]: x }));
  const save = async () => {
    if (!v) return;
    setError(""); setMsg("");
    try {
      await api("/api/accounting/settings", { method: "PUT", body: { gst: Number(v.gst), qst: Number(v.qst), paymentTermsDays: Number(v.paymentTermsDays), invoicePrefix: v.invoicePrefix, creditPrefix: v.creditPrefix, firmAddress: v.firmAddress, gstNumber: v.gstNumber, qstNumber: v.qstNumber, invoiceFooter: v.invoiceFooter } });
      await qc.invalidateQueries({ queryKey: ["acct-settings"] }); await qc.invalidateQueries({ queryKey: ["acct-settings-full"] });
      setMsg(l("Enregistré", "Saved"));
    } catch (e) { setError(errMsg(e, "Error")); }
  };
  const field = (k: string, label: string, type = "text", step?: string) => <label className="mb-3 block"><span className="label">{label}</span><input className="input" type={type} step={step} value={v?.[k] ?? ""} onChange={(e) => set(k, e.target.value)} /></label>;
  return (
    <Modal title={l("Paramètres de facturation", "Billing settings")} onClose={onClose} wide>
      {!v ? null : (
        <>
          <div className="grid gap-x-4 sm:grid-cols-3">
            {field("gst", "TPS / GST (%)", "number", "0.001")}{field("qst", "TVQ / QST (%)", "number", "0.001")}{field("paymentTermsDays", l("Délai de paiement (jours)", "Payment terms (days)"), "number")}
            {field("invoicePrefix", l("Préfixe des factures", "Invoice prefix"))}{field("creditPrefix", l("Préfixe des notes de crédit", "Credit note prefix"))}<div />
            {field("gstNumber", l("Numéro de TPS", "GST number"))}{field("qstNumber", l("Numéro de TVQ", "QST number"))}<div />
          </div>
          <label className="mb-3 block"><span className="label">{l("Adresse du cabinet", "Firm address")}</span><textarea className="input" rows={3} value={v.firmAddress ?? ""} onChange={(e) => set("firmAddress", e.target.value)} /></label>
          <label className="mb-3 block"><span className="label">{l("Pied de page des factures", "Invoice footer")}</span><textarea className="input" rows={2} value={v.invoiceFooter ?? ""} onChange={(e) => set("invoiceFooter", e.target.value)} /></label>
        </>)}
      {error && <p role="alert" className="mb-3 text-sm text-danger">{error}</p>}
      {msg && <p role="status" className="mb-3 text-sm text-muted">{msg}</p>}
      <div className="flex justify-end gap-2"><button className="btn" onClick={onClose}>{l("Fermer", "Close")}</button><button className="btn btn-primary" disabled={!v} onClick={() => void save()}>{l("Enregistrer", "Save")}</button></div>
    </Modal>
  );
}
