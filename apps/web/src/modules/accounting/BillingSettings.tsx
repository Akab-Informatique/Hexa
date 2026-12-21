import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, ApiError } from "../../lib/api";
import { useL } from "../../lib/l";
import { errCode, errMsg } from "../../components/kit";
import { Modal } from "../../components/ui";
import { codeText } from "../../admin/IntegrationPanels";
import { EmailTemplatesDialog } from "./EmailTemplates";

interface Settings { adminFee?: { enabled: boolean; percent: number }; gst: number; qst: number; paymentTermsDays: number; invoicePrefix: string; creditPrefix?: string; firmAddress?: string; gstNumber?: string; qstNumber?: string; invoiceFooter?: string; legalName?: string; phone?: string; email?: string; website?: string; paymentInstructions?: string; invoiceDigits?: number; defaultLang?: "fr" | "en"; fromName?: string; replyTo?: string; ccEmail?: string; bccEmail?: string; nextInvoiceNumber?: string; nextCreditNumber?: string }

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
    if (s && !v) setV({ adminFeeEnabled: (s.adminFee?.enabled ?? true) ? "1" : "0", adminFeePercent: String(s.adminFee?.percent ?? 5), gst: String(s.gst), qst: String(s.qst), paymentTermsDays: String(s.paymentTermsDays), invoicePrefix: s.invoicePrefix ?? "", creditPrefix: s.creditPrefix ?? "", firmAddress: s.firmAddress ?? "", legalName: s.legalName ?? "", phone: s.phone ?? "", email: s.email ?? "", website: s.website ?? "", paymentInstructions: s.paymentInstructions ?? "", gstNumber: s.gstNumber ?? "", qstNumber: s.qstNumber ?? "", invoiceFooter: s.invoiceFooter ?? "", invoiceDigits: String(s.invoiceDigits ?? 0), defaultLang: s.defaultLang ?? "fr", fromName: s.fromName ?? "", replyTo: s.replyTo ?? "", ccEmail: s.ccEmail ?? "", bccEmail: s.bccEmail ?? "" });
  }, [q.data, v]);
  const set = (k: string, x: string) => setV((p) => ({ ...(p ?? {}), [k]: x }));
  const save = async () => {
    if (!v) return;
    setError(""); setMsg("");
    try {
      await api("/api/accounting/settings", { method: "PUT", body: { adminFee: { enabled: v.adminFeeEnabled !== "0", percent: Number(String(v.adminFeePercent).replace(",", ".")) }, gst: Number(v.gst), qst: Number(v.qst), paymentTermsDays: Number(v.paymentTermsDays), invoicePrefix: v.invoicePrefix, creditPrefix: v.creditPrefix, legalName: v.legalName, phone: v.phone, email: v.email, website: v.website, paymentInstructions: v.paymentInstructions, firmAddress: v.firmAddress, gstNumber: v.gstNumber, qstNumber: v.qstNumber, invoiceFooter: v.invoiceFooter, invoiceDigits: Number(v.invoiceDigits || 0), defaultLang: v.defaultLang === "en" ? "en" : "fr", fromName: v.fromName, replyTo: v.replyTo, ccEmail: v.ccEmail, bccEmail: v.bccEmail } });
      await qc.invalidateQueries({ queryKey: ["acct-settings"] }); await qc.invalidateQueries({ queryKey: ["acct-settings-full"] });
      setMsg(l("Enregistré", "Saved"));
    } catch (e) { setError(errMsg(e)); }
  };
  const [templates, setTemplates] = useState(false);
  const [nextNo, setNextNo] = useState<{ invoice: string; credit: string }>({ invoice: "", credit: "" });
  const setNext = async (kind: "invoice" | "credit") => {
    const n = Number(nextNo[kind]);
    if (!Number.isInteger(n) || n < 1) return;
    setError(""); setMsg("");
    try {
      await api("/api/accounting/numbering", { body: { kind, next: n } });
      setNextNo((p) => ({ ...p, [kind]: "" })); await qc.invalidateQueries({ queryKey: ["acct-settings-full"] });
      setMsg(l("Numérotation mise à jour.", "Numbering updated."));
    } catch (e) { const c = errCode(e); setError(c === "number_not_forward" ? l("Le prochain numéro doit être supérieur au dernier numéro utilisé.", "The next number must be higher than the last number used.") : codeText(c, l)); }
  };
  // Reads the highest numbers in QuickBooks and, after a confirmation, moves the portal numbering just after them (forward only).
  const alignQb = async (kind: "invoice" | "credit") => {
    setError(""); setMsg("");
    try {
      const r = await api<{ invoice: { max: number; suggested: number }; credit: { max: number; suggested: number } }>("/api/accounting/quickbooks/numbering");
      const h = r[kind];
      if (!h.max) { setMsg(l("Aucun numéro correspondant trouvé dans QuickBooks.", "No matching number found in QuickBooks.")); return; }
      if (!window.confirm(l(`Le plus grand numéro dans QuickBooks est ${h.max}. Prochain numéro du portail : ${h.suggested}. Continuer ?`, `The highest number in QuickBooks is ${h.max}. Next portal number: ${h.suggested}. Continue?`))) return;
      await api("/api/accounting/numbering", { body: { kind, next: h.suggested } });
      await qc.invalidateQueries({ queryKey: ["acct-settings-full"] });
      setMsg(l("Numérotation alignée sur QuickBooks.", "Numbering aligned with QuickBooks."));
    } catch (e) { const c = errCode(e); setError(c === "number_not_forward" ? l("Le portail est déjà au-delà du numéro de QuickBooks.", "The portal is already past the QuickBooks number.") : codeText(c, l)); }
  };
  const [logoV, setLogoV] = useState(Date.now());
  const [hasLogo, setHasLogo] = useState(true);
  const upload = async (f: File | undefined) => {
    if (!f) return;
    setError("");
    try {
      const r = await fetch("/api/accounting/settings/invoice-logo", { method: "PUT", headers: { "content-type": "application/octet-stream" }, body: f });
      if (!r.ok) throw new ApiError(r.status, await r.json().catch(() => null));
      setHasLogo(true); setLogoV(Date.now()); setMsg(l("Logo enregistré", "Logo saved"));
    } catch (e) { setError(errMsg(e)); }
  };
  const field = (k: string, label: string, type = "text", step?: string) => <label className="mb-3 block"><span className="label">{label}</span><input className="input" type={type} step={step} value={v?.[k] ?? ""} onChange={(e) => set(k, e.target.value)} /></label>;
  return (
    <Modal title={l("Paramètres de facturation", "Billing settings")} onClose={onClose} wide>
      {!v ? null : (
        <>
          <div className="grid grid-cols-1 gap-x-4 sm:grid-cols-3">
            {field("gst", "TPS / GST (%)", "number", "0.001")}{field("qst", "TVQ / QST (%)", "number", "0.001")}{field("paymentTermsDays", l("Délai de paiement (jours)", "Payment terms (days)"), "number")}
            {field("invoicePrefix", l("Préfixe des factures", "Invoice prefix"))}{field("creditPrefix", l("Préfixe des notes de crédit", "Credit note prefix"))}<div />
            {field("invoiceDigits", l("Chiffres du numéro (0 = sans zéros)", "Number digits (0 = no padding)"), "number")}
            <label className="mb-3 block"><span className="label">{l("Langue par défaut des clients", "Default client language")}</span><select className="input" value={v.defaultLang ?? "fr"} onChange={(e) => set("defaultLang", e.target.value)}><option value="fr">Français</option><option value="en">English</option></select></label><div />
            {(["invoice", "credit"] as const).map((k) => <div key={k} className="mb-3 sm:col-span-3">
              <span className="label">{k === "invoice" ? l("Prochain numéro de facture", "Next invoice number") : l("Prochain numéro de note de crédit", "Next credit note number")} : <b>{(k === "invoice" ? q.data?.nextInvoiceNumber : q.data?.nextCreditNumber) ?? ""}</b></span>
              <div className="flex gap-2"><input className="input max-w-40" type="number" min="1" placeholder={l("Nouveau numéro", "New number")} value={nextNo[k]} onChange={(e) => setNextNo((p) => ({ ...p, [k]: e.target.value }))} /><button className="btn" type="button" disabled={!nextNo[k]} onClick={() => void setNext(k)}>{l("Définir", "Set")}</button><button className="btn" type="button" onClick={() => void alignQb(k)}>{l("Aligner sur QuickBooks", "Align with QuickBooks")}</button></div>
              <span className="mt-1 block text-xs text-muted">{l("On ne peut que avancer. Les zéros et le préfixe ne touchent que les nouveaux numéros.", "Forward only. Padding and prefix only affect new numbers.")}</span>
            </div>)}
            <p className="mb-3 text-xs text-muted sm:col-span-3">{l("Le taux horaire de base et les frais d'administration se règlent dans Administration › Facturation.", "The base hourly rate and the administration fee are set in Administration › Billing.")}</p>
            {field("gstNumber", l("Numéro de TPS", "GST number"))}{field("qstNumber", l("Numéro de TVQ", "QST number"))}<div />
          </div>
          <div className="mb-3 grid gap-x-4 sm:grid-cols-4">
            {field("legalName", l("Nom légal", "Legal name"))}{field("phone", l("Téléphone", "Phone"))}{field("email", l("Courriel", "Email"))}{field("website", l("Site web", "Website"))}
          </div>
          <div className="mb-3"><span className="label">{l("Logo des factures (PNG ou JPG, 1 Mo max)", "Invoice logo (PNG or JPG, 1 MB max)")}</span>
            <div className="flex items-center gap-3">{hasLogo && <img src={`/api/accounting/settings/invoice-logo?v=${logoV}`} alt="" className="h-12 rounded border bg-white p-1" onError={() => setHasLogo(false)} />}<input type="file" accept="image/png,image/jpeg" className="text-sm" onChange={(e) => void upload(e.target.files?.[0])} /></div></div>
          <div className="mb-3 grid gap-x-4 sm:grid-cols-4">
            {field("fromName", l("Nom d'expéditeur (défaut : nom du cabinet)", "Sender name (default: firm name)"))}{field("replyTo", l("Répondre à (courriel)", "Reply-to email"), "email")}{field("ccEmail", l("Copie conforme (Cc)", "Cc"), "email")}{field("bccEmail", l("Copie cachée (Cci)", "Bcc"), "email")}
          </div>
          <div className="mb-3"><button className="btn" type="button" onClick={() => setTemplates(true)}>{l("Modifier les textes des courriels…", "Edit the email texts…")}</button></div>
          <label className="mb-3 block"><span className="label">{l("Adresse du cabinet", "Firm address")}</span><textarea className="input" rows={3} value={v.firmAddress ?? ""} onChange={(e) => set("firmAddress", e.target.value)} /></label>
          <label className="mb-3 block"><span className="label">{l("Instructions de paiement (imprimées à côté des totaux)", "Payment instructions (printed beside the totals)")}</span><textarea className="input" rows={3} value={v.paymentInstructions ?? ""} onChange={(e) => set("paymentInstructions", e.target.value)} /></label>
          <label className="mb-3 block"><span className="label">{l("Pied de page des factures", "Invoice footer")}</span><textarea className="input" rows={2} value={v.invoiceFooter ?? ""} onChange={(e) => set("invoiceFooter", e.target.value)} /></label>
        </>)}
      {error && <p role="alert" className="mb-3 text-sm text-danger">{error}</p>}
      {msg && <p role="status" className="mb-3 text-sm text-muted">{msg}</p>}
      <div className="flex justify-end gap-2"><button className="btn" onClick={onClose}>{l("Fermer", "Close")}</button><button className="btn btn-primary" disabled={!v} onClick={() => void save()}>{l("Enregistrer", "Save")}</button></div>
      {templates && <EmailTemplatesDialog onClose={() => setTemplates(false)} />}
    </Modal>
  );
}
