import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../../lib/api";
import { useL } from "../../lib/l";
import { errMsg } from "../../components/kit";
import { Modal } from "../../components/ui";

interface Settings { gst: number; qst: number; paymentTermsDays: number; invoicePrefix: string; creditPrefix?: string; firmAddress?: string; gstNumber?: string; qstNumber?: string; invoiceFooter?: string; legalName?: string; phone?: string; email?: string; website?: string; paymentInstructions?: string }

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
    if (s && !v) setV({ gst: String(s.gst), qst: String(s.qst), paymentTermsDays: String(s.paymentTermsDays), invoicePrefix: s.invoicePrefix ?? "", creditPrefix: s.creditPrefix ?? "", firmAddress: s.firmAddress ?? "", legalName: s.legalName ?? "", phone: s.phone ?? "", email: s.email ?? "", website: s.website ?? "", paymentInstructions: s.paymentInstructions ?? "", gstNumber: s.gstNumber ?? "", qstNumber: s.qstNumber ?? "", invoiceFooter: s.invoiceFooter ?? "" });
  }, [q.data, v]);
  const set = (k: string, x: string) => setV((p) => ({ ...(p ?? {}), [k]: x }));
  const save = async () => {
    if (!v) return;
    setError(""); setMsg("");
    try {
      await api("/api/accounting/settings", { method: "PUT", body: { gst: Number(v.gst), qst: Number(v.qst), paymentTermsDays: Number(v.paymentTermsDays), invoicePrefix: v.invoicePrefix, creditPrefix: v.creditPrefix, legalName: v.legalName, phone: v.phone, email: v.email, website: v.website, paymentInstructions: v.paymentInstructions, firmAddress: v.firmAddress, gstNumber: v.gstNumber, qstNumber: v.qstNumber, invoiceFooter: v.invoiceFooter } });
      await qc.invalidateQueries({ queryKey: ["acct-settings"] }); await qc.invalidateQueries({ queryKey: ["acct-settings-full"] });
      setMsg(l("Enregistré", "Saved"));
    } catch (e) { setError(errMsg(e, "Error")); }
  };
  const [logoV, setLogoV] = useState(Date.now());
  const [hasLogo, setHasLogo] = useState(true);
  const upload = async (f: File | undefined) => {
    if (!f) return;
    setError("");
    try {
      const r = await fetch("/api/accounting/settings/invoice-logo", { method: "PUT", headers: { "content-type": "application/octet-stream" }, body: f });
      if (!r.ok) throw new Error(((await r.json().catch(() => ({}))) as { error?: string }).error ?? "Error");
      setHasLogo(true); setLogoV(Date.now()); setMsg(l("Logo enregistré", "Logo saved"));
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
          <div className="mb-3 grid gap-x-4 sm:grid-cols-4">
            {field("legalName", l("Nom légal", "Legal name"))}{field("phone", l("Téléphone", "Phone"))}{field("email", l("Courriel", "Email"))}{field("website", l("Site web", "Website"))}
          </div>
          <div className="mb-3"><span className="label">{l("Logo des factures (PNG ou JPG, 1 Mo max)", "Invoice logo (PNG or JPG, 1 MB max)")}</span>
            <div className="flex items-center gap-3">{hasLogo && <img src={`/api/accounting/settings/invoice-logo?v=${logoV}`} alt="" className="h-12 rounded border bg-white p-1" onError={() => setHasLogo(false)} />}<input type="file" accept="image/png,image/jpeg" className="text-sm" onChange={(e) => void upload(e.target.files?.[0])} /></div></div>
          <label className="mb-3 block"><span className="label">{l("Adresse du cabinet", "Firm address")}</span><textarea className="input" rows={3} value={v.firmAddress ?? ""} onChange={(e) => set("firmAddress", e.target.value)} /></label>
          <label className="mb-3 block"><span className="label">{l("Instructions de paiement (imprimées à côté des totaux)", "Payment instructions (printed beside the totals)")}</span><textarea className="input" rows={3} value={v.paymentInstructions ?? ""} onChange={(e) => set("paymentInstructions", e.target.value)} /></label>
          <label className="mb-3 block"><span className="label">{l("Pied de page des factures", "Invoice footer")}</span><textarea className="input" rows={2} value={v.invoiceFooter ?? ""} onChange={(e) => set("invoiceFooter", e.target.value)} /></label>
        </>)}
      {error && <p role="alert" className="mb-3 text-sm text-danger">{error}</p>}
      {msg && <p role="status" className="mb-3 text-sm text-muted">{msg}</p>}
      <div className="flex justify-end gap-2"><button className="btn" onClick={onClose}>{l("Fermer", "Close")}</button><button className="btn btn-primary" disabled={!v} onClick={() => void save()}>{l("Enregistrer", "Save")}</button></div>
    </Modal>
  );
}
