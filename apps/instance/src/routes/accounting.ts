import { Hono } from "hono";
import { z } from "zod";
import { computeInvoice, DEFAULT_ADMIN_FEE, DEFAULT_RATES, addDays, todayISO, type AdminFeeSetting, type TaxRates } from "@hexa/shared/billing";
import { pool } from "../db.ts";
import { audit } from "../auth/access.ts";
import { requirePermission, type Env } from "../auth/session.ts";
import { getSetting, setSetting } from "../db.ts";
import { validEmail } from "../lib/mail.ts";
import { ServiceError } from "../lib/services.ts";
import { previewNumber, setNextNumber } from "../lib/numberingDb.ts";
import { auth, body, buildUpdate, camel, camelRows, isUuid } from "./util.ts";

export const accountingRoutes = new Hono<Env>();
accountingRoutes.onError((e, c) => {
  if (e instanceof ServiceError) return c.json({ error: e.code, detail: e.detail }, e.status as 400);
  throw e;
});

export interface AccountingSettings extends TaxRates { paymentTermsDays: number; invoicePrefix: string; creditPrefix: string; firmAddress: string; gstNumber: string; qstNumber: string; invoiceFooter: string; legalName: string; phone: string; email: string; website: string; paymentInstructions: string; invoiceDigits: number; defaultLang: "fr" | "en"; fromName: string; replyTo: string; ccEmail: string; bccEmail: string; adminFee: AdminFeeSetting; timeLines: "grouped" | "detailed" }
const DEFAULTS: AccountingSettings = { ...DEFAULT_RATES, paymentTermsDays: 30, invoicePrefix: "F-", creditPrefix: "NC-", firmAddress: "", gstNumber: "", qstNumber: "", invoiceFooter: "", legalName: "", phone: "", email: "", website: "", paymentInstructions: "", invoiceDigits: 0, defaultLang: "fr", fromName: "", replyTo: "", ccEmail: "", bccEmail: "", adminFee: DEFAULT_ADMIN_FEE, timeLines: "grouped" };
export const settings = async (): Promise<AccountingSettings> => {
  const stored = (await getSetting<Partial<AccountingSettings>>("accounting")) ?? {};
  return { ...DEFAULTS, ...stored, adminFee: { ...DEFAULT_ADMIN_FEE, ...(stored.adminFee ?? {}) } };
};

// The settings, plus what the next invoice / credit note number will look like (read from the sequences, nothing is taken).
accountingRoutes.get("/settings", requirePermission("accounting.invoices.view", "accounting.approvals.view"), async (c) => {
  const s = await settings();
  return c.json({ ...s, nextInvoiceNumber: await previewNumber("invoice", s.invoicePrefix, s.invoiceDigits), nextCreditNumber: await previewNumber("credit", s.creditPrefix, s.invoiceDigits) });
});
const hasControl = (v: string) => [...v].some((ch) => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127 || ch === "<" || ch === ">");
const optEmail = z.string().trim().max(200).refine((v) => v === "" || validEmail(v), "Adresse courriel invalide");
const noControl = z.string().trim().max(100).refine((v) => !hasControl(v), "Nom invalide");

// Sets where the numbering goes next. Forward only (409 number_not_forward); padding and prefix never rewrite old numbers.
accountingRoutes.post("/numbering", requirePermission("accounting.invoices.manage"), async (c) => {
  const d = await body(c, z.object({ kind: z.enum(["invoice", "credit"]), next: z.number().int().min(1).max(999_999_999) }));
  const r = await setNextNumber(d.kind, d.next);
  await audit("accounting.numbering", { userId: auth(c).user.id, target: d.kind, detail: { next: d.next } });
  const s = await settings();
  return c.json({ ok: true, ...r, preview: await previewNumber(d.kind, d.kind === "invoice" ? s.invoicePrefix : s.creditPrefix, s.invoiceDigits) });
});
accountingRoutes.put("/settings", requirePermission("accounting.invoices.manage"), async (c) => {
  const d = await body(c, z.object({ gst: z.number().min(0).max(30), qst: z.number().min(0).max(30), paymentTermsDays: z.number().int().min(0).max(365), invoicePrefix: z.string().max(10), creditPrefix: z.string().max(10).optional(), firmAddress: z.string().max(300).optional(), gstNumber: z.string().max(40).optional(), qstNumber: z.string().max(40).optional(), invoiceFooter: z.string().max(600).optional() , legalName: z.string().max(200).optional(), phone: z.string().max(60).optional(), email: z.string().max(200).optional(), website: z.string().max(200).optional(), paymentInstructions: z.string().max(2000).optional(), invoiceDigits: z.number().int().min(0).max(10).optional(), defaultLang: z.enum(["fr", "en"]).optional(), fromName: noControl.optional(), replyTo: optEmail.optional(), ccEmail: optEmail.optional(), bccEmail: optEmail.optional(), timeLines: z.enum(["grouped", "detailed"]).optional(), adminFee: z.object({ enabled: z.boolean(), mode: z.enum(["included", "line"]).optional(), percent: z.number().min(0).max(50).refine((n) => Math.abs(Math.round(n * 1000) - n * 1000) < 1e-6) }).optional() }));
  const before = await settings();
  await setSetting("accounting", { ...before, ...d, ...(d.adminFee ? { adminFee: { ...before.adminFee, ...d.adminFee } } : {}) });
  await audit("accounting.settings", { userId: auth(c).user.id, detail: d.adminFee || d.timeLines ? { ...(d.adminFee ? { adminFee: { before: before.adminFee, after: d.adminFee } } : {}), ...(d.timeLines ? { timeLines: { before: before.timeLines, after: d.timeLines } } : {}) } : undefined });
  return c.json({ ok: true });
});

// The logo printed on invoices and credit notes (PNG or JPG, checked by its first bytes). Falls back to the branding logo.
const isPng = (b: Buffer) => b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
const isJpg = (b: Buffer) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
accountingRoutes.get("/settings/invoice-logo", requirePermission("accounting.invoices.view", "accounting.approvals.view"), async (c) => {
  const logo = await getSetting<{ type: string; b64: string }>("invoice_logo");
  if (!logo) return c.json({ error: "not_found" }, 404);
  return new Response(Buffer.from(logo.b64, "base64"), { headers: { "content-type": logo.type, "x-content-type-options": "nosniff", "cache-control": "private, no-store", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox" } });
});
accountingRoutes.put("/settings/invoice-logo", requirePermission("accounting.invoices.manage"), async (c) => {
  const data = Buffer.from(await c.req.arrayBuffer());
  if (!data.length) return c.json({ error: "empty_file" }, 400);
  if (data.length > 1024 * 1024) return c.json({ error: "logo_too_large_1mb" }, 413);
  const type = isPng(data) ? "image/png" : isJpg(data) ? "image/jpeg" : "";
  if (!type) return c.json({ error: "logo_type_png_jpg" }, 400);
  await setSetting("invoice_logo", { type, b64: data.toString("base64") });
  await audit("accounting.invoice_logo_set", { userId: auth(c).user.id });
  return c.json({ ok: true });
});
accountingRoutes.delete("/settings/invoice-logo", requirePermission("accounting.invoices.manage"), async (c) => {
  await setSetting("invoice_logo", null);
  await audit("accounting.invoice_logo_removed", { userId: auth(c).user.id });
  return c.json({ ok: true });
});

// Work to bill and invoices live in routes/invoicing.ts.

// =============================== Vendors and bills to pay ===============================
const VendorInput = z.object({ name: z.string().min(1).max(200), contact: z.string().max(200).optional(), email: z.string().max(200).optional(), phone: z.string().max(60).optional(), paymentTerms: z.string().max(200).optional(), notes: z.string().max(2000).optional(), active: z.boolean().optional() });

accountingRoutes.get("/vendors", requirePermission("accounting.vendors.view", "accounting.vendors.manage"), async (c) => {
  const r = await pool.query(
    `select v.*, coalesce(sum(b.amount) filter (where b.status <> 'paid'), 0) as owed from vendors v left join vendor_bills b on b.vendor_id = v.id group by v.id order by v.active desc, lower(v.name)`);
  return c.json(camelRows(r));
});
accountingRoutes.post("/vendors", requirePermission("accounting.vendors.manage"), async (c) => {
  const d = await body(c, VendorInput);
  const r = await pool.query("insert into vendors (name, contact, email, phone, payment_terms, notes) values ($1, coalesce($2,''), coalesce($3,''), coalesce($4,''), coalesce($5,''), coalesce($6,'')) returning id", [d.name, d.contact, d.email, d.phone, d.paymentTerms, d.notes]);
  return c.json({ id: r.rows[0].id }, 201);
});
accountingRoutes.patch("/vendors/:id", requirePermission("accounting.vendors.manage"), async (c) => {
  const d = await body(c, VendorInput.partial());
  const { sets, values } = buildUpdate(d, { name: "name", contact: "contact", email: "email", phone: "phone", paymentTerms: "payment_terms", notes: "notes", active: "active" }, 2);
  if (sets.length) await pool.query(`update vendors set ${sets.join(", ")} where id = $1`, [c.req.param("id"), ...values]);
  return c.json({ ok: true });
});

const BillInput = z.object({
  vendorId: z.string().uuid(), number: z.string().max(60).optional(), billDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  amount: z.number().min(0).max(1e9), notes: z.string().max(1000).optional(), status: z.enum(["unpaid", "scheduled", "paid"]).optional(),
});

// The payments list, calendar, recurring payments, payroll plan and forecast live in routes/vendorPayments.ts.
accountingRoutes.post("/bills", requirePermission("accounting.vendors.manage"), async (c) => {
  const d = await body(c, BillInput);
  const r = await pool.query("insert into vendor_bills (vendor_id, number, bill_date, due_date, amount, notes, status) values ($1, coalesce($2,''), coalesce($3, current_date), $4::date, $5, coalesce($6,''), coalesce($7,'unpaid')) returning id", [d.vendorId, d.number, d.billDate, d.dueDate ?? null, d.amount, d.notes, d.status]);
  return c.json({ id: r.rows[0].id }, 201);
});
accountingRoutes.patch("/bills/:id", requirePermission("accounting.vendors.manage"), async (c) => {
  const d = await body(c, BillInput.partial());
  const { sets, values } = buildUpdate(d, { number: "number", billDate: "bill_date", dueDate: "due_date", amount: "amount", notes: "notes", status: "status" }, 2);
  if (d.status) sets.push(d.status === "paid" ? "paid_on = current_date" : "paid_on = null");
  if (sets.length) await pool.query(`update vendor_bills set ${sets.join(", ")} where id = $1`, [c.req.param("id"), ...values]);
  return c.json({ ok: true });
});
accountingRoutes.delete("/bills/:id", requirePermission("accounting.vendors.manage"), async (c) => {
  await pool.query("delete from vendor_bills where id = $1", [c.req.param("id")]);
  return c.json({ ok: true });
});
