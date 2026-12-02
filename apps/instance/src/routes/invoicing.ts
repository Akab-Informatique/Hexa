import { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";
import { aging, computeInvoice, dueAfterSent, roundCents, todayISO } from "@hexa/shared/billing";
import { pool } from "../db.ts";
import { audit } from "../auth/access.ts";
import { requirePermission, type Env } from "../auth/session.ts";
import { taskVisibleSql } from "../lib/taskAssignees.ts";
import { applyAutoApprove } from "../lib/autoApprove.ts";
import { voidInvoice } from "../lib/quickbooks.ts";
import { autoPushDraft, autoSyncInvoice, autoSyncPayment, voidPaymentInQb } from "../lib/qbSync.ts";
import { canDeliver, emailInvoice } from "../lib/invoiceDelivery.ts";
import { allocateNumber } from "../lib/numberingDb.ts";
import { billingRecipient } from "../lib/billingContact.ts";
import { invoicePdf, pdfHeaders, previewInvoicePdf } from "../lib/documentPdf.ts";
import { onInvoiceSent } from "../lib/firmPayTask.ts";
import { ServiceError } from "../lib/services.ts";
import { settings } from "./accounting.ts";
import { auth, body, buildUpdate, camel, camelRows, isUuid } from "./util.ts";

// Work to bill and invoices, modelled on the reference portal:
// - work to bill is filtered by a time frame, approved (by hand or by a client's auto-approve rule), edited or set aside
//   (with a reason such as "already invoiced"), then turned into invoices of the items of that time frame;
// - an invoice goes out when it is finalized: its due day counts from the day it is sent (sent day + terms + 1);
// - payments can be partial; the status follows the balance; an invoice with payments cannot be voided.
export const invoicingRoutes = new Hono<Env>();

export class Fail extends Error { constructor(public status: number, public code: string, public extra?: object) { super(code); } }
invoicingRoutes.onError((e, c) => {
  if (e instanceof Fail) return c.json({ error: e.code, ...e.extra }, e.status as 400);
  if (e instanceof ServiceError) return c.json({ error: e.code, detail: e.detail }, e.status as 400);
  throw e;
});
type Ctx = Context<Env>;
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const dayOrNull = (v: string | undefined) => (v && Day.safeParse(v).success ? v : null);
const INV_VIEW = ["accounting.invoices.view", "accounting.invoices.edit", "accounting.invoices.manage"];
const dollars = (cents: number) => Math.round(cents) / 100;

// =============================== Work to bill ===============================
const ItemInput = z.object({
  clientId: z.string().uuid(), description: z.string().min(1).max(500), quantity: z.number().min(0.01).max(100000),
  unitPrice: z.number().min(0).max(1e7), workDate: Day.nullable().optional(),
});

/** For a time line: the task its entry belongs to, only when user $n may see that task (else null). */
const TASK_JOIN = (user: string) => `left join timesheet_entries te on b.source = 'time' and te.id = b.source_id
       left join tasks t on t.id = te.task_id and ${taskVisibleSql(user)}`;

/** The time frame applies to the work date; a line with no date is always shown. */
const FRAME = "($3::date is null or b.work_date is null or b.work_date >= $3) and ($4::date is null or b.work_date is null or b.work_date <= $4)";

invoicingRoutes.get("/billing-items", requirePermission("accounting.approvals.view", "accounting.approvals.manage"), async (c) => {
  const status = c.req.query("status") ?? "pending";
  const client = c.req.query("client");
  const r = await pool.query(
    `select b.*, cl.name as client_name, u.name as created_by_name, k.name as contract_name, t.id as task_id, t.title as task_title
       from billing_items b join clients cl on cl.id = b.client_id left join users u on u.id = b.created_by left join client_contracts k on k.id = b.contract_id
       ${TASK_JOIN("$5")}
      where ($1 = 'all' or b.status = $1) and ($2::uuid is null or b.client_id = $2) and ${FRAME}
      order by cl.name, k.name nulls first, b.work_date nulls last, b.created_at limit 2000`,
    [["pending", "approved", "excluded", "invoiced", "all"].includes(status) ? status : "pending", client && isUuid(client) ? client : null, dayOrNull(c.req.query("from")), dayOrNull(c.req.query("to")), auth(c).user.id]);
  return c.json(camelRows(r));
});

/** Counts and totals per status for the same time frame (the tabs). */
invoicingRoutes.get("/billing-items/summary", requirePermission("accounting.approvals.view", "accounting.approvals.manage"), async (c) => {
  const r = await pool.query(
    `select b.status, count(*)::int as n, coalesce(sum(b.quantity * b.unit_price), 0) as total from billing_items b
      where ($1::date is null or b.work_date is null or b.work_date >= $1) and ($2::date is null or b.work_date is null or b.work_date <= $2) group by b.status`,
    [dayOrNull(c.req.query("from")), dayOrNull(c.req.query("to"))]);
  const out: Record<string, { count: number; total: number }> = { pending: { count: 0, total: 0 }, approved: { count: 0, total: 0 }, excluded: { count: 0, total: 0 }, invoiced: { count: 0, total: 0 } };
  for (const x of r.rows) out[x.status] = { count: x.n, total: roundCents(Number(x.total)) };
  return c.json(out);
});

invoicingRoutes.post("/billing-items", requirePermission("accounting.approvals.manage"), async (c) => {
  const d = await body(c, ItemInput);
  const r = await pool.query("insert into billing_items (client_id, source, description, quantity, unit_price, work_date, created_by) values ($1, 'manual', $2, $3, $4, $5, $6) returning id", [d.clientId, d.description, d.quantity, d.unitPrice, d.workDate ?? null, auth(c).user.id]);
  await applyAutoApprove(d.clientId);
  return c.json({ id: r.rows[0].id }, 201);
});

invoicingRoutes.patch("/billing-items/:id", requirePermission("accounting.approvals.manage"), async (c) => {
  const d = await body(c, ItemInput.omit({ clientId: true }).partial());
  const { sets, values } = buildUpdate(d, { description: "description", quantity: "quantity", unitPrice: "unit_price", workDate: "work_date" }, 2);
  if (!sets.length) return c.json({ error: "nothing to update" }, 400);
  const keep = d.unitPrice !== undefined ? ", rate_source = case when source = 'time' then 'manual' else rate_source end" : "";
  const r = await pool.query(`update billing_items set ${sets.join(", ")}${keep} where id = $1 and status in ('pending','approved','excluded') returning id`, [c.req.param("id"), ...values]);
  return r.rowCount ? c.json({ ok: true }) : c.json({ error: "not found or already invoiced" }, 409);
});

/** Set aside with a reason: "billed" = already invoiced elsewhere (never brought back by an import). */
invoicingRoutes.post("/billing-items/decision", requirePermission("accounting.approvals.manage"), async (c) => {
  const d = await body(c, z.object({ ids: z.array(z.string().uuid()).min(1).max(1000), decision: z.enum(["approve", "exclude", "restore"]), reason: z.enum(["billed", "aside", "other"]).optional(), note: z.string().max(300).optional() }));
  const status = d.decision === "approve" ? "approved" : d.decision === "exclude" ? "excluded" : "pending";
  const r = await pool.query(
    "update billing_items set status = $2, excluded_reason = case when $2 = 'excluded' then coalesce($3,'other') else '' end, reason = coalesce($4,''), decided_by = $5, decided_at = now() where id = any($1::uuid[]) and status <> 'invoiced' returning id",
    [d.ids, status, d.reason, d.note, auth(c).user.id]);
  return c.json({ updated: r.rowCount });
});

// =============================== Invoices ===============================
const LineInput = z.object({ description: z.string().min(1).max(500), quantity: z.number().min(0.01).max(100000), unitPrice: z.number().min(-1e7).max(1e7), taxable: z.boolean().default(true), billingItemId: z.string().uuid().nullable().optional() });

/** Anything that runs queries: the pool, or one connection that holds a transaction. */
type Db = { query: (sql: string, params?: unknown[]) => Promise<any> };
type Settings = Awaited<ReturnType<typeof settings>>;

async function writeInvoiceLines(invoiceId: string, lines: z.infer<typeof LineInput>[], db: Db = pool, s?: Settings) {
  const calc = computeInvoice(lines.map((l) => ({ quantity: l.quantity, unitPrice: l.unitPrice, taxable: l.taxable })), s ?? await settings());
  await db.query("delete from invoice_lines where invoice_id = $1", [invoiceId]);
  for (const [i, l] of calc.lines.entries()) {
    await db.query("insert into invoice_lines (invoice_id, position, description, quantity, unit_price, taxable, amount, billing_item_id) values ($1,$2,$3,$4,$5,$6,$7,$8)", [invoiceId, i, lines[i]!.description, l.quantity, l.unitPrice, l.taxable, l.amount, lines[i]!.billingItemId ?? null]);
  }
  await db.query("update invoices set subtotal = $2, gst = $3, qst = $4, total = $5 where id = $1", [invoiceId, calc.subtotal, calc.gst, calc.qst, calc.total]);
}

async function termsOf(clientId: string): Promise<number> {
  const k = (await pool.query("select terms_days from clients where id = $1", [clientId])).rows[0];
  return k?.terms_days ?? (await settings()).paymentTermsDays;
}

/**
 * Finalizes a draft: it goes out today (due day = today + terms + 1 unless typed). Then, never blocking the caller: the
 * "paid by the firm" task is made (first send only) and, when QuickBooks is connected, the invoice is pushed there.
 */
export async function finalizeInvoice(id: string, userId: string | null): Promise<{ quickbooks: "synced" | "off" | "error" }> {
  const inv = (await pool.query("select status, client_id, due_manual from invoices where id = $1", [id])).rows[0];
  if (!inv) throw new Fail(404, "not_found");
  const due = inv.due_manual ? null : dueAfterSent(todayISO(), await termsOf(inv.client_id));
  const r = await pool.query("update invoices set status = 'sent', sent_at = now(), due_date = coalesce($2, due_date) where id = $1 and status = 'draft' returning number", [id, due]);
  if (!r.rowCount) throw new Fail(409, "cannot send an invoice that is " + inv.status);
  await audit("invoice.send", { userId, target: id });
  await onInvoiceSent(id, userId).catch((e) => console.error("[firm-pay]", id, e));
  return { quickbooks: await autoSyncInvoice(id, userId) };
}

interface Dates { issueDate?: string; dueDate?: string; poNumber?: string }
/** `tx` runs it on one transaction connection; then `pre` (settings and the client's terms, read beforehand) keeps it off the pool. */
async function newInvoice(clientId: string, userId: string, lines: z.infer<typeof LineInput>[], o: Dates & { notes?: string } = {}, tx: Db = pool, pre?: { s: Settings; terms: number }): Promise<string> {
  const s = pre?.s ?? await settings();
  const today = todayISO();
  // The due day counts from the day it goes out (today), not from the issue date written on it. A due date typed by hand is kept.
  const due = o.dueDate ?? dueAfterSent(today, pre?.terms ?? await termsOf(clientId));
  const number = await allocateNumber(tx, "invoice", s.invoicePrefix, s.invoiceDigits);
  const r = await tx.query(
    "insert into invoices (number, client_id, issue_date, due_date, due_manual, po_number, notes, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8) returning id",
    [number, clientId, o.issueDate ?? today, due, Boolean(o.dueDate), o.poNumber ?? "", o.notes ?? "", userId]);
  await writeInvoiceLines(r.rows[0].id, lines, tx, s);
  return r.rows[0].id as string;
}

/** Invoices with what was paid, the balance and a view status: open | overdue | partial | paid | voided | draft. */
export const WITH_PAID = `with v as (
  select i.*, cl.name as client_name, coalesce(p.paid, 0) as paid_cents,
    case when i.status = 'void' then 'voided' when i.status = 'draft' then 'draft'
         when coalesce(p.paid, 0) >= round(i.total * 100) then 'paid'
         when coalesce(p.paid, 0) > 0 then 'partial'
         when i.due_date < $1::date then 'overdue' else 'open' end as view
    from invoices i join clients cl on cl.id = i.client_id
    left join (select invoice_id, sum(amount_cents) as paid from invoice_payments group by invoice_id) p on p.invoice_id = i.id)`;

const SORTS: Record<string, string> = {
  number: "length(number), number", client: "lower(client_name)", issued: "issue_date", due: "due_date", total: "total", balance: "(round(total * 100) - paid_cents)",
};

invoicingRoutes.get("/invoices", requirePermission(...INV_VIEW), async (c) => {
  const today = todayISO();
  const status = c.req.query("status") ?? "";
  const client = c.req.query("client");
  const q = (c.req.query("q") ?? "").trim();
  const emailed = c.req.query("emailed");
  const paged = c.req.query("page") !== undefined;
  const size = [10, 25, 50, 100].includes(Number(c.req.query("size"))) ? Number(c.req.query("size")) : 25;
  const page = Math.max(1, Number(c.req.query("page")) || 1);
  const sort = SORTS[c.req.query("sort") ?? ""] ?? "length(number), number";
  const dir = c.req.query("dir") === "asc" ? "asc" : "desc";
  // "open" = every sent invoice that still has a balance (open, overdue, partial); "due" = due today.
  const where = `where ($2::text = '' or ($2 = 'open' and view in ('open','overdue','partial')) or ($2 = 'due' and view in ('open','partial') and due_date = $1::date) or view = $2)
    and ($3::uuid is null or client_id = $3) and ($4::date is null or issue_date >= $4) and ($5::date is null or issue_date <= $5)
    and ($6 = '' or number ilike '%' || $6 || '%' or po_number ilike '%' || $6 || '%')
    and ($7 = '' or ($7 = 'yes' and emailed_at is not null) or ($7 = 'no' and emailed_at is null))`;
  const params = [today, ["open", "due", "overdue", "partial", "paid", "voided", "draft"].includes(status) ? status : "", client && isUuid(client) ? client : null, dayOrNull(c.req.query("from")), dayOrNull(c.req.query("to")), q, emailed === "yes" || emailed === "no" ? emailed : ""];
  const r = await pool.query(`${WITH_PAID} select * from v ${where} order by ${sort} ${dir}${paged ? ` limit ${size} offset ${(page - 1) * size}` : " limit 500"}`, params);
  const rows = camelRows<{ total: number; paidCents: number }>(r).map((x: any) => ({ ...x, paid: dollars(x.paidCents), balance: roundCents(Number(x.total) - dollars(x.paidCents)) }));
  if (!paged) return c.json(rows);
  const t = (await pool.query(`${WITH_PAID} select count(*)::int as n, coalesce(sum(total),0) as total, coalesce(sum(round(total*100) - paid_cents) filter (where view in ('open','overdue','partial')),0) as balance from v ${where}`, params)).rows[0];
  return c.json({ rows, total: t.n, page, size, totals: { amount: roundCents(Number(t.total)), balance: dollars(Number(t.balance)) } });
});

/** viewerId (staff only) adds the task link of time lines; the client portal passes none. */
export async function invoiceDetail(id: string, viewerId?: string) {
  if (!isUuid(id)) throw new Fail(404, "not_found");
  const r = (await pool.query(`${WITH_PAID} select v.*, cl.address, cl.city, cl.province, cl.postal_code, cl.billing_email, cl.email as client_email, cl.terms_days from v join clients cl on cl.id = v.client_id where v.id = $2`, [todayISO(), id])).rows[0];
  if (!r) throw new Fail(404, "not_found");
  const [lines, payments] = await Promise.all([
    viewerId
      ? pool.query(`select l.*, k.name as contract_name, t.id as task_id, t.title as task_title from invoice_lines l left join billing_items b on b.id = l.billing_item_id left join client_contracts k on k.id = b.contract_id
          ${TASK_JOIN("$2")} where l.invoice_id = $1 order by l.position`, [id, viewerId])
      : pool.query("select l.*, k.name as contract_name from invoice_lines l left join billing_items b on b.id = l.billing_item_id left join client_contracts k on k.id = b.contract_id where l.invoice_id = $1 order by l.position", [id]),
    pool.query("select p.id, p.paid_on, p.amount_cents, p.method, p.reference, p.note, u.name as by_name from invoice_payments p left join users u on u.id = p.created_by where p.invoice_id = $1 order by p.paid_on, p.created_at", [id]),
  ]);
  return { ...camel<Record<string, unknown>>(r), paid: dollars(Number(r.paid_cents)), balance: roundCents(Number(r.total) - dollars(Number(r.paid_cents))), lines: camelRows(lines), payments: camelRows(payments), rates: await settings(), recipient: await billingRecipient(r.client_id) };
}

invoicingRoutes.get("/invoices/:id", requirePermission(...INV_VIEW), async (c) => c.json(await invoiceDetail(c.req.param("id"), auth(c).user.id)));

/** The invoice as a PDF (staff with the invoice view right). The client portal has its own, limited to the client's invoices. */
invoicingRoutes.get("/invoices/:id/pdf", requirePermission(...INV_VIEW), async (c) => {
  const id = c.req.param("id");
  if (!isUuid(id)) throw new Fail(404, "not_found");
  const p = await invoicePdf(id, c.req.query("final") === "1"); // drafts too (staff preview before sending); ?inline=1 shows it in the browser
  return new Response(new Uint8Array(p.buffer), { headers: pdfHeaders(p.filename, c.req.query("inline") === "1") });
});

/**
 * The PDF an invoice WOULD have, for approved lines of one client: watermarked "APERÇU", nothing created, no number consumed
 * (the number shown is the next one, still free). Same generator as the real invoice.
 */
invoicingRoutes.post("/invoices/preview-pdf", requirePermission("accounting.invoices.edit", "accounting.invoices.manage"), async (c) => {
  const d = await body(c, z.object({
    clientId: z.string().uuid(), itemIds: z.array(z.string().uuid()).min(1).max(2000), issueDate: Day.optional(), dueDate: Day.optional(),
    poNumber: z.string().max(60).optional(), notes: z.string().max(2000).optional(), lang: z.enum(["fr", "en"]).optional(),
  }));
  const rows = (await pool.query(
    `select b.*, k.name as contract_name from billing_items b left join client_contracts k on k.id = b.contract_id
      where b.status = 'approved' and b.client_id = $1 and b.id = any($2::uuid[]) order by b.work_date nulls last, b.created_at`, [d.clientId, d.itemIds])).rows;
  if (!rows.length) throw new Fail(404, "no_items");
  const lines = rows.map((it) => ({
    description: `${it.contract_name ? `${it.contract_name} · ` : ""}${it.description}${it.work_date ? ` (${String(it.work_date).slice(0, 10)})` : ""}`,
    quantity: Number(it.quantity), unitPrice: Number(it.unit_price), taxable: it.taxable !== false,
  }));
  const p = await previewInvoicePdf(d.clientId, lines, d);
  return new Response(new Uint8Array(p.buffer), { headers: pdfHeaders(p.filename, true) });
});

/** Sends drafts: finalize (sent, QuickBooks), then email the PDF to the billing contact. Delivery runs after the DB work, on the pool. */
invoicingRoutes.post("/invoices/send", requirePermission("accounting.invoices.manage"), async (c) => {
  const d = await body(c, z.object({ ids: z.array(z.string().uuid()).min(1).max(200), lang: z.enum(["fr", "en"]).optional() }));
  const results: { invoiceId: string; number: string; status: "sent" | "failed"; to?: string; reason?: string; quickbooks?: string }[] = [];
  for (const id of [...new Set(d.ids)]) {
    const inv = (await pool.query("select number, status, client_id from invoices where id = $1", [id])).rows[0];
    if (!inv) { results.push({ invoiceId: id, number: "", status: "failed", reason: "not_found" }); continue; }
    const res: (typeof results)[number] = { invoiceId: id, number: inv.number, status: "failed" };
    results.push(res);
    if (inv.status !== "draft") { res.reason = "not_draft"; continue; }
    const can = await canDeliver(inv.client_id);
    if (!can.ok) { res.reason = can.reason; continue; }
    try {
      res.quickbooks = (await finalizeInvoice(id, auth(c).user.id)).quickbooks;
      res.to = (await emailInvoice(id, { lang: d.lang, userId: auth(c).user.id })).to;
      res.status = "sent";
    } catch (e) { res.reason = e instanceof Error ? e.message : "failed"; }
  }
  return c.json({ results });
});

invoicingRoutes.post("/invoices", requirePermission("accounting.invoices.edit", "accounting.invoices.manage"), async (c) => {
  const d = await body(c, z.object({ clientId: z.string().uuid(), lines: z.array(LineInput).min(1).max(200), issueDate: Day.optional(), dueDate: Day.optional(), poNumber: z.string().max(60).optional(), notes: z.string().max(2000).optional() }));
  const id = await newInvoice(d.clientId, auth(c).user.id, d.lines, d);
  await autoPushDraft(id, auth(c).user.id); // only when QuickBooks is set to "push at creation"
  return c.json({ id }, 201);
});

/**
 * Turns approved work to bill into draft invoices, one per client: only the items of the time frame (or the ids given).
 * `preview: true` works out the totals without creating anything. A client that requires a PO number and has none is skipped.
 */
invoicingRoutes.post("/invoices/from-items", requirePermission("accounting.invoices.edit", "accounting.invoices.manage"), async (c) => {
  const d = await body(c, z.object({
    from: Day.nullable().optional(), to: Day.nullable().optional(), ids: z.array(z.string().uuid()).max(2000).optional(), itemIds: z.array(z.string().uuid()).max(2000).optional(), preview: z.boolean().optional(),
    clientId: z.string().uuid().optional(),
    // 'draft' (default): drafts to review. 'send': finalize, email the PDF to the billing contact and push to QuickBooks.
    mode: z.enum(["draft", "send"]).optional(), lang: z.enum(["fr", "en"]).optional(), clientIds: z.array(z.string().uuid()).max(500).optional(),
    clients: z.array(z.object({ clientId: z.string().uuid(), issueDate: Day.optional(), dueDate: Day.optional(), poNumber: z.string().max(60).optional(), notes: z.string().max(2000).optional() })).max(500).optional(),
  }));
  const items = (await pool.query(
    `select b.*, k.name as contract_name from billing_items b left join client_contracts k on k.id = b.contract_id
      where b.status = 'approved' and ($1::uuid is null or b.client_id = $1) and (cardinality($2::uuid[]) = 0 or b.id = any($2::uuid[]))
        and ($3::date is null or b.work_date is null or b.work_date >= $3) and ($4::date is null or b.work_date is null or b.work_date <= $4)
      order by b.client_id, b.work_date nulls last, b.created_at`, [d.clientId ?? null, [...new Set([...(d.ids ?? []), ...(d.itemIds ?? [])])], d.from ?? null, d.to ?? null])).rows;
  // Ticked lines that are no longer approved (billed, set aside, voided meanwhile) are not invoiced: reported as `unavailable`.
  const unavailable = d.itemIds ? d.itemIds.filter((x) => !items.some((it) => it.id === x)).length : 0;
  const byClient = new Map<string, typeof items>();
  for (const it of items) { if (d.clientIds && !d.clientIds.includes(it.client_id)) continue; byClient.set(it.client_id, [...(byClient.get(it.client_id) ?? []), it]); }
  const s = await settings();
  const created: string[] = [], skipped: { clientId: string; name: string; reason: string }[] = [], preview: object[] = [];
  const results: { clientId: string; name: string; invoiceId: string; number: string; status: "sent" | "created"; to?: string; reason?: string; quickbooks?: string }[] = [];
  const send = d.mode === "send" && !d.preview;
  for (const [clientId, rows] of byClient) {
    const cl = (await pool.query("select name, po_required, invoice_notes from clients where id = $1", [clientId])).rows[0];
    const o = d.clients?.find((x) => x.clientId === clientId) ?? { clientId };
    if (cl.po_required && !o.poNumber?.trim()) { skipped.push({ clientId, name: cl.name, reason: "po_required" }); continue; }
    const toLines = (rs: typeof rows) => rs.map((it) => ({
      description: `${it.contract_name ? `${it.contract_name} · ` : ""}${it.description}${it.work_date ? ` (${String(it.work_date).slice(0, 10)})` : ""}`,
      quantity: Number(it.quantity), unitPrice: Number(it.unit_price), taxable: it.taxable !== false, billingItemId: it.id as string,
    }));
    const terms = await termsOf(clientId);
    // Sending needs somewhere to send to: checked before anything is claimed, so a skipped client keeps its approved work.
    const can = d.preview || send ? await canDeliver(clientId) : { ok: true as const };
    if (send && !can.ok) { skipped.push({ clientId, name: cl.name, reason: can.reason }); continue; }
    if (d.preview) {
      const calc = computeInvoice(toLines(rows).map((l) => ({ quantity: l.quantity, unitPrice: l.unitPrice, taxable: l.taxable })), s);
      preview.push({ clientId, name: cl.name, count: rows.length, subtotal: calc.subtotal, gst: calc.gst, qst: calc.qst, total: calc.total, dueDate: o.dueDate ?? dueAfterSent(todayISO(), terms), poRequired: cl.po_required, defaultNotes: cl.invoice_notes, deliver: can.ok ? null : can.reason, recipient: (await billingRecipient(clientId)).email });
      continue;
    }
    // Claim, invoice and mark in one transaction on one connection. The conditional update takes the row locks: a concurrent
    // request waits, then finds the items no longer 'approved', claims nothing and skips. Any failure rolls everything back.
    const db = await pool.connect();
    let newId = "";
    try {
      await db.query("begin");
      const claimed = (await db.query("update billing_items set status = 'invoiced' where id = any($1::uuid[]) and status = 'approved' returning id", [rows.map((r) => r.id)])).rows.map((r: { id: string }) => r.id);
      if (!claimed.length) { await db.query("rollback"); continue; }
      // Build the invoice from what was actually claimed, read again under the lock.
      const fresh = (await db.query(
        `select b.*, k.name as contract_name from billing_items b left join client_contracts k on k.id = b.contract_id
          where b.id = any($1::uuid[]) order by b.work_date nulls last, b.created_at`, [claimed])).rows;
      const id = await newInvoice(clientId, auth(c).user.id, toLines(fresh), { issueDate: o.issueDate, dueDate: o.dueDate, poNumber: o.poNumber, notes: o.notes ?? cl.invoice_notes }, db, { s, terms });
      await db.query("update billing_items set invoice_id = $2 where id = any($1::uuid[])", [claimed, id]);
      await db.query("commit");
      created.push(id);
      newId = id;
    } catch (e) {
      await db.query("rollback").catch(() => {});
      throw e;
    } finally {
      db.release();
    }
    // The transaction connection is released first: delivery (PDF, email, QuickBooks) uses the pool.
    if (send && newId) {
      const id = newId;
      const number = (await pool.query("select number from invoices where id = $1", [id])).rows[0].number as string;
      const res: (typeof results)[number] = { clientId, name: cl.name, invoiceId: id, number, status: "created" };
      try {
        const fin = await finalizeInvoice(id, auth(c).user.id);
        res.quickbooks = fin.quickbooks;
        res.to = (await emailInvoice(id, { lang: d.lang, userId: auth(c).user.id })).to;
        res.status = "sent";
      } catch (e) { res.reason = e instanceof Error ? e.message : "failed"; }
      results.push(res);
    } else if (newId) await autoPushDraft(newId, auth(c).user.id); // a draft goes to QuickBooks only in "push at creation" mode
  }
  return c.json(d.preview ? { clients: preview, skipped, unavailable } : { created, skipped, results, unavailable });
});

invoicingRoutes.put("/invoices/:id", requirePermission("accounting.invoices.edit", "accounting.invoices.manage"), async (c) => {
  const inv = (await pool.query("select status, due_date from invoices where id = $1", [c.req.param("id")])).rows[0];
  if (!inv) return c.json({ error: "not found" }, 404);
  if (inv.status !== "draft") return c.json({ error: "only drafts can be edited" }, 409);
  const d = await body(c, z.object({ lines: z.array(LineInput).min(1).max(200), issueDate: Day.optional(), dueDate: Day.optional(), poNumber: z.string().max(60).optional(), notes: z.string().max(2000).optional() }));
  // A due date the user changed is theirs: it is not recomputed when the invoice goes out.
  const manual = d.dueDate !== undefined && d.dueDate !== String(inv.due_date).slice(0, 10);
  await pool.query("update invoices set issue_date = coalesce($2, issue_date), due_date = coalesce($3, due_date), due_manual = due_manual or $4, po_number = coalesce($5, po_number), notes = coalesce($6, notes) where id = $1", [c.req.param("id"), d.issueDate ?? null, d.dueDate ?? null, manual, d.poNumber ?? null, d.notes ?? null]);
  await writeInvoiceLines(c.req.param("id"), d.lines);
  await autoPushDraft(c.req.param("id"), auth(c).user.id); // keeps the QuickBooks copy of a draft in step ("push at creation" mode)
  return c.json({ ok: true });
});

async function paidCents(id: string) {
  return Number((await pool.query("select coalesce(sum(amount_cents),0) as p from invoice_payments where invoice_id = $1", [id])).rows[0].p);
}

invoicingRoutes.post("/invoices/:id/action", requirePermission("accounting.invoices.manage"), async (c) => {
  const { action } = await body(c, z.object({ action: z.enum(["send", "pay", "void"]) }));
  const id = c.req.param("id");
  const inv = (await pool.query("select status, total, client_id, due_manual, quickbooks_id from invoices where id = $1", [id])).rows[0];
  if (!inv) return c.json({ error: "not found" }, 404);
  const allowed: Record<string, string[]> = { send: ["draft"], pay: ["sent"], void: ["draft", "sent"] };
  if (!allowed[action]!.includes(inv.status)) return c.json({ error: `cannot ${action} an invoice that is ${inv.status}` }, 409);
  if (action === "send") {
    const fin = await finalizeInvoice(id, auth(c).user.id);
    return c.json({ ok: true, quickbooks: fin.quickbooks });
  }
  if (action === "pay") {
    const balance = Math.round(Number(inv.total) * 100) - (await paidCents(id));
    const paid = balance > 0 ? (await pool.query("insert into invoice_payments (invoice_id, amount_cents, method, note, created_by) values ($1,$2,'other','paid in full',$3) returning id", [id, balance, auth(c).user.id])).rows[0] : null;
    await pool.query("update invoices set status = 'paid', paid_at = now() where id = $1", [id]);
    if (paid) await autoSyncPayment(paid.id, auth(c).user.id);
  }
  if (action === "void") {
    // Reference rule: an invoice with payments cannot be voided (record the refund instead).
    if ((await paidCents(id)) > 0) return c.json({ error: "invoice_has_payments" }, 409);
    // Fail closed: an invoice that exists in QuickBooks is voided there first. If that does not work, nothing changes here,
    // so the work stays locked to the live invoice and cannot be billed twice.
    if (inv.quickbooks_id) {
      try { await voidInvoice(String(inv.quickbooks_id)); }
      catch (e) {
        const code = e instanceof ServiceError ? e.code : "";
        return c.json({ error: "quickbooks_void_failed", reason: code || "unknown" }, code === "quickbooks_not_connected" || code === "quickbooks_not_configured" || code === "qb_reauth" ? 409 : 502);
      }
    }
    await pool.query("update invoices set status = 'void' where id = $1", [id]);
    // Voiding releases the work so it can be billed again.
    await pool.query("update billing_items set status = 'approved', invoice_id = null where invoice_id = $1", [id]);
  }
  await audit(`invoice.${action}`, { userId: auth(c).user.id, target: id });
  return c.json({ ok: true });
});

// ---- Payments
invoicingRoutes.post("/invoices/:id/payments", requirePermission("accounting.invoices.manage"), async (c) => {
  const d = await body(c, z.object({ paidOn: Day.optional(), amount: z.number().positive().max(1e8), method: z.string().max(40).optional(), reference: z.string().max(100).optional(), note: z.string().max(300).optional() }));
  const id = c.req.param("id");
  const inv = (await pool.query("select status, total from invoices where id = $1", [id])).rows[0];
  if (!inv) throw new Fail(404, "not_found");
  if (inv.status !== "sent" && inv.status !== "paid") throw new Fail(409, "invoice_not_sent");
  const balance = Math.round(Number(inv.total) * 100) - (await paidCents(id));
  const cents = Math.round(d.amount * 100);
  // Never more than what is still owed.
  if (cents > balance) throw new Fail(409, "payment_exceeds_balance", { balance: balance / 100 });
  const pid = (await pool.query("insert into invoice_payments (invoice_id, paid_on, amount_cents, method, reference, note, created_by) values ($1,coalesce($2, current_date),$3,coalesce($4,'other'),coalesce($5,''),coalesce($6,''),$7) returning id", [id, d.paidOn ?? null, cents, d.method, d.reference, d.note, auth(c).user.id])).rows[0].id;
  if (cents === balance) await pool.query("update invoices set status = 'paid', paid_at = now() where id = $1", [id]);
  await autoSyncPayment(pid, auth(c).user.id); // pushed to QuickBooks when payment sync is on; a failure is stored and retried, never blocks
  await audit("invoice.payment", { userId: auth(c).user.id, target: id, detail: { cents } });
  return c.json({ ok: true, paidInFull: cents === balance }, 201);
});

invoicingRoutes.delete("/invoices/:id/payments/:pid", requirePermission("accounting.invoices.manage"), async (c) => {
  const id = c.req.param("id");
  const r = await pool.query("delete from invoice_payments where id::text = $2 and invoice_id = $1 and credit_note_id is null returning amount_cents, quickbooks_id", [id, c.req.param("pid")]);
  if (!r.rowCount) return c.json({ ok: true });
  // A payment that reached QuickBooks is voided there (a failure is kept and retried by the tick).
  if (r.rows[0].quickbooks_id) await voidPaymentInQb(String(r.rows[0].quickbooks_id), id, auth(c).user.id);
  // A paid invoice that loses a payment is open again.
  await pool.query("update invoices set status = 'sent', paid_at = null where id = $1 and status = 'paid'", [id]);
  await audit("invoice.payment_removed", { userId: auth(c).user.id, target: id });
  return c.json({ ok: true });
});

/** Until the portal emails invoices itself (Mailjet), the "sent by email" mark is kept by hand. */
invoicingRoutes.post("/invoices/:id/emailed", requirePermission("accounting.invoices.manage"), async (c) => {
  const d = await body(c, z.object({ emailed: z.boolean() }));
  await pool.query("update invoices set emailed_at = case when $2 then now() else null end where id = $1", [c.req.param("id"), d.emailed]);
  return c.json({ ok: true });
});

// ---- Account statement: what a client still owes, by due day, with the aging of the debt
invoicingRoutes.get("/clients/:id/statement", requirePermission(...INV_VIEW), async (c) => c.json(await statementOf(c.req.param("id"))));

export async function statementOf(id: string) {
  if (!isUuid(id)) throw new Fail(404, "not_found");
  const today = todayISO();
  const cl = (await pool.query("select id, name, address, city, province, postal_code, billing_email, email from clients where id = $1", [id])).rows[0];
  if (!cl) throw new Fail(404, "not_found");
  const r = await pool.query(`${WITH_PAID} select * from v where client_id = $2 and view in ('open','overdue','partial') order by due_date, number`, [today, id]);
  const buckets = { notDue: 0, d1_30: 0, d31_60: 0, d61_90: 0, d90: 0 };
  const rows = camelRows<{ id: string; number: string; issueDate: string; dueDate: string; total: number; paidCents: number; poNumber: string }>(r).map((x) => {
    const balance = dollars(Math.round(Number(x.total) * 100) - Number(x.paidCents));
    const a = aging(String(x.dueDate).slice(0, 10), today);
    buckets[a.bucket] = roundCents(buckets[a.bucket] + balance);
    return { id: x.id, number: x.number, issueDate: x.issueDate, dueDate: x.dueDate, poNumber: x.poNumber, total: Number(x.total), balance, daysLate: a.daysLate, bucket: a.bucket };
  });
  const total = roundCents(rows.reduce((a, x) => a + x.balance, 0));
  const credits = roundCents(Number((await pool.query("select coalesce(sum(total),0) as t from credit_notes where client_id = $1 and status = 'issued' and invoice_id is null", [id])).rows[0].t));
  return { client: camel(cl), today, rows, buckets, total, pastDue: roundCents(total - buckets.notDue), credits };
}
