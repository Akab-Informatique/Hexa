import { Hono } from "hono";
import { z } from "zod";
import { computeInvoice, roundCents } from "@hexa/shared/billing";
import { pool } from "../db.ts";
import { audit } from "../auth/access.ts";
import { requirePermission, type Env } from "../auth/session.ts";
import { billingRecipient } from "../lib/billingContact.ts";
import { creditNotePdf, pdfHeaders } from "../lib/documentPdf.ts";
import { emailCreditNote } from "../lib/invoiceDelivery.ts";
import { allocateNumber } from "../lib/numberingDb.ts";
import { skipNumbersTakenInQb } from "../lib/qbNumber.ts";
import { autoSyncCreditNote, voidCreditNoteInQb } from "../lib/qbSync.ts";
import { ServiceError } from "../lib/services.ts";
import { CreditBuildError, exceedsBalance, fullCreditLines, partialCreditLines, type CreditLineOut } from "../lib/creditFromInvoice.ts";
import { settings } from "./accounting.ts";
import { auth, body, camel, camelRows, isUuid } from "./util.ts";

// Credit notes (notes de crédit): draft -> issued -> void. An issued credit note linked to an invoice is applied to it as a payment
// (method 'credit_note'), so the invoice balance and its paid status follow the one existing rule. One not linked to an invoice stays
// a credit of the client until it is applied to an invoice. Every credit note is mirrored to QuickBooks (CreditMemo) when connected.
export const creditNoteRoutes = new Hono<Env>();
creditNoteRoutes.onError((e, c) => {
  if (e instanceof ServiceError) return c.json({ error: e.code, detail: e.detail }, e.status as 400);
  throw e;
});
const VIEW = requirePermission("accounting.invoices.view", "accounting.invoices.edit", "accounting.invoices.manage");
const EDIT = requirePermission("accounting.invoices.edit", "accounting.invoices.manage");
const MANAGE = requirePermission("accounting.invoices.manage");
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const Line = z.object({ description: z.string().min(1).max(500), quantity: z.number().min(0.01).max(100000), unitPrice: z.number().min(0).max(1e7), taxable: z.boolean().default(true) });
const Input = z.object({ clientId: z.string().uuid(), invoiceId: z.string().uuid().nullable().optional(), reason: z.string().max(500).optional(), notes: z.string().max(2000).optional(), issueDate: Day.optional(), lines: z.array(Line).min(1).max(200) });
const cents = (n: number) => Math.round(Number(n) * 100);

type Db = { query: (sql: string, params?: unknown[]) => Promise<any> };

async function writeLines(id: string, lines: z.infer<typeof Line>[], db: Db = pool, s?: Awaited<ReturnType<typeof settings>>) {
  const calc = computeInvoice(lines.map((l) => ({ quantity: l.quantity, unitPrice: l.unitPrice, taxable: l.taxable })), s ?? await settings());
  await db.query("delete from credit_note_lines where credit_note_id = $1", [id]);
  for (const [i, l] of calc.lines.entries()) {
    await db.query("insert into credit_note_lines (credit_note_id, position, description, quantity, unit_price, taxable, amount) values ($1,$2,$3,$4,$5,$6,$7)", [id, i, lines[i]!.description, l.quantity, l.unitPrice, l.taxable, l.amount]);
  }
  await db.query("update credit_notes set subtotal = $2, gst = $3, qst = $4, total = $5 where id = $1", [id, calc.subtotal, calc.gst, calc.qst, calc.total]);
}

/** The invoice a credit note points at must be the same client's, and not a draft or a voided one. */
async function checkInvoice(clientId: string, invoiceId: string | null | undefined, creditTotal?: number) {
  if (!invoiceId) return;
  const inv = (await pool.query("select client_id, status, total from invoices where id = $1", [invoiceId])).rows[0];
  if (!inv || inv.client_id !== clientId) throw new ServiceError(409, "invoice_not_of_client");
  if (inv.status === "draft" || inv.status === "void") throw new ServiceError(409, "invoice_not_sent");
  if (creditTotal != null) await checkBalance(pool, invoiceId, inv.total, creditTotal);
}

/** The credit may not be more than what is still owed on the invoice (checked at creation and again at issue). */
async function checkBalance(db: Db, invoiceId: string, invoiceTotal: string | number, creditTotal: number) {
  const paid = Number((await db.query("select coalesce(sum(amount_cents),0) as p from invoice_payments where invoice_id = $1", [invoiceId])).rows[0].p);
  const r = exceedsBalance(creditTotal, Number(invoiceTotal), paid);
  if (r.exceeds) throw new ServiceError(409, "credit_exceeds_balance", String(r.balanceCents / 100));
}

creditNoteRoutes.get("/credit-notes", VIEW, async (c) => {
  const status = c.req.query("status") ?? "";
  const client = c.req.query("client");
  const q = (c.req.query("q") ?? "").trim();
  const r = await pool.query(
    `select n.*, cl.name as client_name, inv.number as invoice_number from credit_notes n join clients cl on cl.id = n.client_id left join invoices inv on inv.id = n.invoice_id
      where ($1 = '' or n.status = $1) and ($2::uuid is null or n.client_id = $2) and ($3 = '' or n.number ilike '%' || $3 || '%' or cl.name ilike '%' || $3 || '%')
      order by length(n.number) desc, n.number desc limit 500`,
    [["draft", "issued", "void"].includes(status) ? status : "", client && isUuid(client) ? client : null, q]);
  return c.json(camelRows(r));
});

export async function creditNoteDetail(id: string) {
  if (!isUuid(id)) throw new ServiceError(404, "not_found");
  const r = (await pool.query(
    `select n.*, cl.name as client_name, cl.address, cl.city, cl.province, cl.postal_code, inv.number as invoice_number
       from credit_notes n join clients cl on cl.id = n.client_id left join invoices inv on inv.id = n.invoice_id where n.id = $1`, [id])).rows[0];
  if (!r) throw new ServiceError(404, "not_found");
  const lines = await pool.query("select * from credit_note_lines where credit_note_id = $1 order by position", [id]);
  return { ...camel<Record<string, unknown>>(r), lines: camelRows(lines), rates: await settings(), recipient: await billingRecipient(r.client_id) };
}

creditNoteRoutes.get("/credit-notes/:id", VIEW, async (c) => c.json(await creditNoteDetail(c.req.param("id"))));

creditNoteRoutes.get("/credit-notes/:id/pdf", VIEW, async (c) => {
  const id = c.req.param("id");
  if (!isUuid(id)) throw new ServiceError(404, "not_found");
  const p = await creditNotePdf(id, c.req.query("final") === "1");
  return new Response(new Uint8Array(p.buffer), { headers: pdfHeaders(p.filename, c.req.query("inline") === "1") });
});

creditNoteRoutes.post("/credit-notes", EDIT, async (c) => {
  const d = await body(c, Input);
  const s = await settings();
  await checkInvoice(d.clientId, d.invoiceId, computeInvoice(d.lines, s).total);
  await skipNumbersTakenInQb("credit", s.creditPrefix, s.invoiceDigits); // same number as QuickBooks; never blocks when it is off
  const db = await pool.connect();
  let created = { id: "", number: "" };
  try {
    await db.query("begin");
    const number = await allocateNumber(db, "credit", s.creditPrefix, s.invoiceDigits);
    const r = await db.query("insert into credit_notes (number, client_id, invoice_id, issue_date, reason, notes, created_by) values ($1,$2,$3,coalesce($4::date, current_date),$5,$6,$7) returning id, number",
      [number, d.clientId, d.invoiceId ?? null, d.issueDate ?? null, d.reason ?? "", d.notes ?? "", auth(c).user.id]);
    await writeLines(r.rows[0].id, d.lines, db, s);
    await db.query("commit");
    created = { id: r.rows[0].id, number: r.rows[0].number };
  } catch (e) { await db.query("rollback").catch(() => {}); throw e; } finally { db.release(); }
  await audit("credit_note.create", { userId: auth(c).user.id, target: created.number, detail: await amountsOf(created.id) });
  return c.json(created, 201);
});

async function amountsOf(id: string) {
  const r = (await pool.query("select n.subtotal, n.gst, n.qst, n.total, n.invoice_id, n.client_id, n.status, inv.number as invoice_number from credit_notes n left join invoices inv on inv.id = n.invoice_id where n.id = $1", [id])).rows[0];
  return r ? { subtotal: Number(r.subtotal), gst: Number(r.gst), qst: Number(r.qst), total: Number(r.total), invoiceId: r.invoice_id, invoiceNumber: r.invoice_number, clientId: r.client_id } : {};
}

/** Draft credit note prefilled from an invoice: the whole invoice, or chosen lines (the admin fee follows prorata). */
const FromInvoice = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("full"), reason: z.string().max(500).optional() }),
  z.object({ mode: z.literal("partial"), reason: z.string().max(500).optional(), lines: z.array(z.object({ invoiceLineId: z.string().uuid(), quantity: z.number().min(0.01).max(100000).optional(), amount: z.number().min(0.01).max(1e7).optional() })).min(1).max(200) }),
]);
creditNoteRoutes.post("/credit-notes/from-invoice/:invoiceId", EDIT, async (c) => {
  const invoiceId = c.req.param("invoiceId");
  if (!isUuid(invoiceId)) throw new ServiceError(404, "not_found");
  const d = await body(c, FromInvoice);
  const inv = (await pool.query("select id, number, client_id, status, total from invoices where id = $1", [invoiceId])).rows[0];
  if (!inv) throw new ServiceError(404, "not_found");
  if (inv.status === "draft") throw new ServiceError(409, "invoice_is_draft");
  if (inv.status === "void") throw new ServiceError(409, "invoice_is_void");
  const il = (await pool.query("select * from invoice_lines where invoice_id = $1 order by position", [invoiceId])).rows
    .map((l) => ({ id: l.id as string, description: l.description as string, quantity: Number(l.quantity), unitPrice: Number(l.unit_price), taxable: Boolean(l.taxable), amount: Number(l.amount), kind: (l.kind as string | undefined) ?? "normal" }));
  let lines: CreditLineOut[];
  try { lines = d.mode === "full" ? fullCreditLines(il) : partialCreditLines(il, d.lines); } catch (e) { if (e instanceof CreditBuildError) throw new ServiceError(409, e.code); throw e; }
  const s = await settings();
  await checkBalance(pool, invoiceId, inv.total, computeInvoice(lines, s).total);
  await skipNumbersTakenInQb("credit", s.creditPrefix, s.invoiceDigits); // same number as QuickBooks; never blocks when it is off
  const db = await pool.connect();
  let created = { id: "", number: "" };
  try {
    await db.query("begin");
    const number = await allocateNumber(db, "credit", s.creditPrefix, s.invoiceDigits);
    const reason = d.reason ?? (d.mode === "full" ? `Crédit total de la facture ${inv.number}` : `Crédit partiel de la facture ${inv.number}`);
    const r = await db.query("insert into credit_notes (number, client_id, invoice_id, issue_date, reason, notes, created_by) values ($1,$2,$3,current_date,$4,'',$5) returning id, number", [number, inv.client_id, invoiceId, reason, auth(c).user.id]);
    await writeLines(r.rows[0].id, lines, db, s);
    await db.query("commit");
    created = { id: r.rows[0].id, number: r.rows[0].number };
  } catch (e) { await db.query("rollback").catch(() => {}); throw e; } finally { db.release(); }
  await audit("credit_note.create", { userId: auth(c).user.id, target: created.number, detail: { ...(await amountsOf(created.id)), mode: d.mode, fromInvoice: inv.number } });
  return c.json(created, 201);
});

creditNoteRoutes.put("/credit-notes/:id", EDIT, async (c) => {
  const id = c.req.param("id");
  if (!isUuid(id)) throw new ServiceError(404, "not_found");
  const cn = (await pool.query("select status, client_id from credit_notes where id = $1", [id])).rows[0];
  if (!cn) throw new ServiceError(404, "not_found");
  if (cn.status !== "draft") throw new ServiceError(409, "only_drafts_can_be_edited");
  const d = await body(c, Input.omit({ clientId: true }));
  await checkInvoice(cn.client_id, d.invoiceId, computeInvoice(d.lines, await settings()).total);
  await pool.query("update credit_notes set invoice_id = $2, issue_date = coalesce($3::date, issue_date), reason = coalesce($4, reason), notes = coalesce($5, notes) where id = $1", [id, d.invoiceId ?? null, d.issueDate ?? null, d.reason ?? null, d.notes ?? null]);
  await writeLines(id, d.lines);
  await audit("credit_note.update", { userId: auth(c).user.id, target: id, detail: await amountsOf(id) });
  return c.json({ ok: true });
});

/** Applies an issued credit note to an invoice: one 'credit_note' payment; a balance that reaches zero closes the invoice. */
async function applyToInvoice(db: Db, cn: { id: string; number: string; total: string | number; issue_date: string }, invoiceId: string, userId: string) {
  const inv = (await db.query("select status, total from invoices where id = $1 for update", [invoiceId])).rows[0];
  if (!inv) throw new ServiceError(404, "not_found");
  if (inv.status !== "sent" && inv.status !== "paid") throw new ServiceError(409, "invoice_not_sent");
  const paid = Number((await db.query("select coalesce(sum(amount_cents),0) as p from invoice_payments where invoice_id = $1", [invoiceId])).rows[0].p);
  const balance = cents(inv.total) - paid;
  const credit = cents(Number(cn.total));
  if (credit > balance) throw new ServiceError(409, "credit_exceeds_balance", String(balance / 100));
  if (credit > 0) await db.query("insert into invoice_payments (invoice_id, paid_on, amount_cents, method, reference, note, created_by, credit_note_id) values ($1,coalesce($2::date, current_date),$3,'credit_note',$4,'credit note',$5,$6)", [invoiceId, String(cn.issue_date).slice(0, 10), credit, cn.number, userId, cn.id]);
  if (credit === balance) await db.query("update invoices set status = 'paid', paid_at = now() where id = $1", [invoiceId]);
}

creditNoteRoutes.post("/credit-notes/:id/action", MANAGE, async (c) => {
  const d = await body(c, z.object({ action: z.enum(["issue", "void"]), email: z.boolean().optional(), lang: z.enum(["fr", "en"]).optional() }));
  const id = c.req.param("id");
  if (!isUuid(id)) throw new ServiceError(404, "not_found");
  const userId = auth(c).user.id;
  const db = await pool.connect();
  let cn: Record<string, any> | undefined;
  try {
    await db.query("begin");
    cn = (await db.query("select * from credit_notes where id = $1 for update", [id])).rows[0];
    if (!cn) throw new ServiceError(404, "not_found");
    if (d.action === "issue") {
      if (cn.status !== "draft") throw new ServiceError(409, "only_drafts_can_be_issued");
      if (!(Number(cn.total) > 0)) throw new ServiceError(409, "credit_note_empty");
      if (cn.invoice_id) await applyToInvoice(db, cn as never, cn.invoice_id, userId);
      await db.query("update credit_notes set status = 'issued', issued_at = now() where id = $1", [id]);
    } else {
      if (cn.status === "void") throw new ServiceError(409, "already_void");
      // The credit it made on the invoice goes away; an invoice that was closed by it is open again.
      if (cn.status === "issued" && cn.invoice_id) {
        await db.query("delete from invoice_payments where credit_note_id = $1", [id]);
        await db.query("update invoices set status = 'sent', paid_at = null where id = $1 and status = 'paid' and round(total * 100) > coalesce((select sum(amount_cents) from invoice_payments where invoice_id = $1), 0)", [cn.invoice_id]);
      }
      await db.query("update credit_notes set status = 'void', voided_at = now() where id = $1", [id]);
    }
    await db.query("commit");
  } catch (e) { await db.query("rollback").catch(() => {}); throw e; } finally { db.release(); }
  await audit(`credit_note.${d.action}`, { userId, target: cn!.number, detail: { ...(await amountsOf(id)), statusBefore: cn!.status } });
  // Never blocks: failures are stored on the credit note (shown with a "Retry" button) and retried by the tick.
  const quickbooks = d.action === "issue" ? await autoSyncCreditNote(id, userId) : await voidCreditNoteInQb(id, userId);
  let emailed: { to?: string; error?: string } | undefined;
  if (d.action === "issue" && d.email) {
    try { emailed = await emailCreditNote(id, { lang: d.lang, userId }); } catch (e) { emailed = { error: e instanceof ServiceError ? e.code : "failed" }; }
  }
  return c.json({ ok: true, quickbooks, emailed });
});

/** An issued credit note not yet tied to an invoice is applied to one of the same client's invoices. */
creditNoteRoutes.post("/credit-notes/:id/apply", MANAGE, async (c) => {
  const d = await body(c, z.object({ invoiceId: z.string().uuid() }));
  const id = c.req.param("id");
  if (!isUuid(id)) throw new ServiceError(404, "not_found");
  const userId = auth(c).user.id;
  let applied = "";
  const db = await pool.connect();
  try {
    await db.query("begin");
    const cn = (await db.query("select * from credit_notes where id = $1 for update", [id])).rows[0];
    if (!cn) throw new ServiceError(404, "not_found");
    if (cn.status !== "issued" || cn.invoice_id) throw new ServiceError(409, "cannot_apply");
    const inv = (await db.query("select client_id from invoices where id = $1", [d.invoiceId])).rows[0];
    if (!inv || inv.client_id !== cn.client_id) throw new ServiceError(409, "invoice_not_of_client");
    await applyToInvoice(db, cn, d.invoiceId, userId);
    await db.query("update credit_notes set invoice_id = $2 where id = $1", [id, d.invoiceId]);
    await db.query("commit");
    applied = cn.number;
  } catch (e) { await db.query("rollback").catch(() => {}); throw e; } finally { db.release(); }
  await audit("credit_note.apply", { userId, target: applied, detail: { invoiceId: d.invoiceId } });
  return c.json({ ok: true, quickbooks: await autoSyncCreditNote(id, userId) });
});

creditNoteRoutes.post("/credit-notes/:id/email", MANAGE, async (c) => {
  const d = await body(c, z.object({ lang: z.enum(["fr", "en"]).optional(), note: z.string().max(2000).optional() }));
  const id = c.req.param("id");
  if (!isUuid(id)) throw new ServiceError(404, "not_found");
  return c.json({ ok: true, ...(await emailCreditNote(id, { lang: d.lang, note: d.note, userId: auth(c).user.id })) });
});

/** What a client has in unapplied credit (issued, not tied to an invoice). */
export async function unappliedCredit(clientId: string): Promise<number> {
  const r = await pool.query("select coalesce(sum(total),0) as t from credit_notes where client_id = $1 and status = 'issued' and invoice_id is null", [clientId]);
  return roundCents(Number(r.rows[0].t));
}
