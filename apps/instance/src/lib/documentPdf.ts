import { roundCents } from "@hexa/shared/billing";
import { getSetting, pool } from "../db.ts";
import * as license from "../license.ts";
import { settings } from "../routes/accounting.ts";
import { ServiceError } from "./services.ts";
import { renderPdf, type PdfDoc, type PdfFirm } from "./pdfDoc.ts";

// The PDF of an invoice or a credit note, built from the database (never from what a client sent).
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function firmInfo(): Promise<PdfFirm> {
  const b = license.current().branding;
  const s = await settings();
  const own = await getSetting<{ type: string; b64: string }>("invoice_logo");
  const brand = await getSetting<{ type: string; b64: string }>("branding_logo");
  const logo = own?.b64 ? own : brand && /^image\/(png|jpeg)$/.test(brand.type) ? brand : null;
  return {
    name: s.legalName || b.appName, color: b.primaryColor, phone: s.phone, email: s.email, website: s.website, paymentInstructions: s.paymentInstructions, address: s.firmAddress, gstNumber: s.gstNumber, qstNumber: s.qstNumber, footer: s.invoiceFooter,
    logo: logo?.b64 ? { type: logo.type, data: Buffer.from(logo.b64, "base64") } : null,
  };
}

/** `Facture-F-1001.pdf`: the number is cut down to safe characters, it ends up in a header and in an email. */
export const safeFilename = (prefix: string, number: string) => `${prefix}-${number.replace(/[^\w.-]+/g, "_").slice(0, 40)}.pdf`;

const docLang = (explicit: "fr" | "en" | undefined, own: string | null | undefined): "fr" | "en" => explicit ?? (own === "en" ? "en" : "fr");
export interface BuiltPdf { buffer: Buffer; filename: string; number: string }

/** `asSent`: a draft drawn as it will be once sent (no DRAFT mark, balance shown): the preview shown before sending. */
export async function invoicePdf(id: string, asSent = false, lang?: "fr" | "en"): Promise<BuiltPdf> {
  if (!UUID.test(id)) throw new ServiceError(404, "not_found");
  const r = (await pool.query(
    `select i.*, cl.name as client_name, cl.invoice_lang, cl.address, cl.city, cl.province, cl.postal_code, coalesce((select sum(p.amount_cents) from invoice_payments p where p.invoice_id = i.id), 0) as paid_cents
       from invoices i join clients cl on cl.id = i.client_id where i.id = $1`, [id])).rows[0];
  if (!r) throw new ServiceError(404, "not_found");
  const lines = (await pool.query("select description, quantity, unit_price, amount from invoice_lines where invoice_id = $1 order by position", [id])).rows;
  const rates = await settings();
  const paid = Number(r.paid_cents) / 100;
  const doc: PdfDoc = {
    kind: "invoice", number: r.number, status: asSent && r.status === "draft" ? "sent" : r.status, issueDate: String(r.issue_date).slice(0, 10), dueDate: String(r.due_date).slice(0, 10), poNumber: r.po_number,
    client: { name: r.client_name, address: r.address ?? "", city: r.city ?? "", province: r.province ?? "", postalCode: r.postal_code ?? "" },
    lines: lines.map((l) => ({ description: l.description, quantity: Number(l.quantity), unitPrice: Number(l.unit_price), amount: Number(l.amount) })),
    subtotal: Number(r.subtotal), gst: Number(r.gst), qst: Number(r.qst), total: Number(r.total), rates: { gst: rates.gst, qst: rates.qst },
    paid, balance: roundCents(Number(r.total) - paid), notes: r.notes ?? "", firm: await firmInfo(), lang: lang ?? (r.invoice_lang === "en" ? "en" : "fr"),
  };
  return { buffer: await renderPdf(doc), filename: safeFilename(docLang(lang, r.invoice_lang) === "en" ? "Invoice" : "Facture", r.number), number: r.number };
}

export async function creditNotePdf(id: string, asIssued = false, lang?: "fr" | "en"): Promise<BuiltPdf> {
  if (!UUID.test(id)) throw new ServiceError(404, "not_found");
  const r = (await pool.query(
    `select n.*, cl.name as client_name, cl.invoice_lang, cl.address, cl.city, cl.province, cl.postal_code, inv.number as invoice_number
       from credit_notes n join clients cl on cl.id = n.client_id left join invoices inv on inv.id = n.invoice_id where n.id = $1`, [id])).rows[0];
  if (!r) throw new ServiceError(404, "not_found");
  const lines = (await pool.query("select description, quantity, unit_price, amount from credit_note_lines where credit_note_id = $1 order by position", [id])).rows;
  const rates = await settings();
  const doc: PdfDoc = {
    kind: "credit", number: r.number, status: asIssued && r.status === "draft" ? "issued" : r.status, issueDate: String(r.issue_date).slice(0, 10), relatedNumber: r.invoice_number, reason: r.reason,
    client: { name: r.client_name, address: r.address ?? "", city: r.city ?? "", province: r.province ?? "", postalCode: r.postal_code ?? "" },
    lines: lines.map((l) => ({ description: l.description, quantity: Number(l.quantity), unitPrice: Number(l.unit_price), amount: Number(l.amount) })),
    subtotal: Number(r.subtotal), gst: Number(r.gst), qst: Number(r.qst), total: Number(r.total), rates: { gst: rates.gst, qst: rates.qst }, notes: r.notes ?? "", firm: await firmInfo(), lang: lang ?? (r.invoice_lang === "en" ? "en" : "fr"),
  };
  return { buffer: await renderPdf(doc), filename: safeFilename(docLang(lang, r.invoice_lang) === "en" ? "Credit-note" : "Note-de-credit", r.number), number: r.number };
}

/** The response headers of a PDF download. */
export const pdfHeaders = (filename: string, inline = false) => ({
  "content-type": "application/pdf", "content-disposition": `${inline ? "inline" : "attachment"}; filename="${filename}"`, "cache-control": "private, no-store", "x-content-type-options": "nosniff",
});
