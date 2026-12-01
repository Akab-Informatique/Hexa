import { aging, roundCents, todayISO } from "@hexa/shared/billing";
import { pool } from "../db.ts";
import { audit } from "../auth/access.ts";
import * as license from "../license.ts";
import { billingRecipient } from "./billingContact.ts";
import { creditNotePdf, invoicePdf } from "./documentPdf.ts";
import { mailReady, sendMail } from "./mail.ts";
import { creditVars, invoiceVars } from "./emailTemplateCore.ts";
import { renderSaved } from "./emailTemplates.ts";
import { clientLang, senderOptions } from "./mailSender.ts";
import { settings } from "../routes/accounting.ts";
import { ServiceError } from "./services.ts";

// Emailing an invoice or a credit note: always to the client's billing contact (never a typed address), with the PDF attached.
// No billing contact = nothing is sent: `no_billing_contact`, and `detail` is the client id so the screen can link to the
// contacts of that client's file.
const firm = () => license.current().branding.appName;

export async function requireRecipient(clientId: string) {
  const addr = await billingRecipient(clientId);
  if (!addr.email) throw new ServiceError(409, "no_billing_contact", clientId);
  return { ...addr, email: addr.email };
}

/** Checks that an email can go out for this client before anything is created or changed. */
export async function canDeliver(clientId: string): Promise<{ ok: true } | { ok: false; reason: "no_billing_contact" | "mailjet_not_configured" }> {
  if (!(await billingRecipient(clientId)).email) return { ok: false, reason: "no_billing_contact" };
  if (!(await mailReady())) return { ok: false, reason: "mailjet_not_configured" };
  return { ok: true };
}

export async function emailInvoice(id: string, o: { lang?: "fr" | "en"; note?: string; userId: string | null }): Promise<{ to: string }> {
  const row = (await pool.query(`select i.*, coalesce((select sum(p.amount_cents) from invoice_payments p where p.invoice_id = i.id), 0) as paid_cents from invoices i where i.id = $1`, [id])).rows[0];
  if (!row) throw new ServiceError(404, "not_found");
  if (row.status === "draft" || row.status === "void") throw new ServiceError(409, "invoice_not_sent");
  const addr = await requireRecipient(row.client_id);
  if (!(await mailReady())) throw new ServiceError(409, "mailjet_not_configured");
  const balance = roundCents(Number(row.total) - Number(row.paid_cents) / 100);
  const lang = o.lang ?? await clientLang(row.client_id);
  const pdf = await invoicePdf(id, false, lang);
  const m = await renderSaved("invoiceSent", lang, invoiceVars({ firm: firm(), name: addr.contactName ?? addr.name, company: addr.name, number: row.number, total: Number(row.total), balance, issueDate: row.issue_date, dueDate: row.due_date, poNumber: row.po_number, daysLate: 0, paymentInstructions: (await settings()).paymentInstructions, note: o.note }, lang));
  const r = await sendMail({ to: [{ email: addr.email, name: addr.contactName ?? addr.name }], ...(await senderOptions()), subject: m.subject, html: m.html, text: m.text, attachments: [{ filename: pdf.filename, contentType: "application/pdf", base64: pdf.buffer.toString("base64") }] });
  if (!r.sent) throw new ServiceError(502, "mail_failed", r.failed[0]?.error);
  await pool.query("update invoices set emailed_at = now() where id = $1", [id]);
  await audit("invoice.emailed", { userId: o.userId, target: row.number, detail: { to: addr.email, pdf: true } });
  return { to: addr.email };
}

export async function emailCreditNote(id: string, o: { lang?: "fr" | "en"; note?: string; userId: string | null }): Promise<{ to: string }> {
  const row = (await pool.query("select n.*, inv.number as invoice_number from credit_notes n left join invoices inv on inv.id = n.invoice_id where n.id = $1", [id])).rows[0];
  if (!row) throw new ServiceError(404, "not_found");
  if (row.status !== "issued") throw new ServiceError(409, "credit_note_not_issued");
  const addr = await requireRecipient(row.client_id);
  if (!(await mailReady())) throw new ServiceError(409, "mailjet_not_configured");
  const lang = o.lang ?? await clientLang(row.client_id);
  const pdf = await creditNotePdf(id, false, lang);
  const m = await renderSaved("creditNoteSent", lang, creditVars({ firm: firm(), name: addr.contactName ?? addr.name, company: addr.name, number: row.number, total: Number(row.total), issueDate: row.issue_date, invoiceNumber: row.invoice_number, reason: row.reason, note: o.note }, lang));
  const r = await sendMail({ to: [{ email: addr.email, name: addr.contactName ?? addr.name }], ...(await senderOptions()), subject: m.subject, html: m.html, text: m.text, attachments: [{ filename: pdf.filename, contentType: "application/pdf", base64: pdf.buffer.toString("base64") }] });
  if (!r.sent) throw new ServiceError(502, "mail_failed", r.failed[0]?.error);
  await pool.query("update credit_notes set emailed_at = now() where id = $1", [id]);
  await audit("credit_note.emailed", { userId: o.userId, target: row.number, detail: { to: addr.email } });
  return { to: addr.email };
}

export const daysLateOf = (due: string) => aging(String(due).slice(0, 10), todayISO()).daysLate;
