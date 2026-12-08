import { Hono } from "hono";
import type pg from "pg";
import { z } from "zod";
import { pool } from "../db.ts";
import { clientIp, requirePermission, type Env } from "../auth/session.ts";
import { appendBillEvent, billFileResponse, enqueueSharePoint, inTx, nextStatus, verifyBillChain, COMMENT_MAX, type Actor, type BillStatus } from "../lib/bills.ts";
import { kickSharePoint } from "../lib/billSharePoint.ts";
import { billSheetPdf } from "../lib/billSheetPdf.ts";
import { notifyToFix } from "../lib/billMail.ts";
import { pdfHeaders } from "../lib/documentPdf.ts";
import { Fail } from "./invoicing.ts";
import { auth, body, camel, camelRows, isUuid } from "./util.ts";

// /api/accounting/client-bills: the firm's side. Staff see only APPROVED bills (never drafts, submitted or refused ones) and never edit
// the allocation: a wrong centre or amount goes back to the client's approver through "to-fix".
export const clientBillRoutes = new Hono<Env>();
clientBillRoutes.onError((e, c) => {
  if (e instanceof Fail) return c.json({ error: e.code, ...e.extra }, e.status as 400);
  throw e;
});
const VIEW = requirePermission("accounting.clientbills.view", "accounting.clientbills.manage");
const MANAGE = requirePermission("accounting.clientbills.manage");
const INBOX: BillStatus[] = ["approved", "processing", "to_fix"];
// Once approved, staff may open it in any later state too (filed ones stay readable); never earlier states.
const VISIBLE: BillStatus[] = ["approved", "processing", "to_fix", "filed"];

const actorOf = (c: Parameters<typeof auth>[0]): Actor => {
  const a = auth(c);
  return { id: a.user.id, name: a.user.name, email: a.user.email, role: "staff", ip: clientIp(c), userAgent: c.req.header("user-agent") ?? "", mfa: a.mfaVerified };
};

async function loadBill(db: pg.Pool | pg.PoolClient, id: string, lock = false) {
  if (!isUuid(id)) throw new Fail(404, "not_found");
  const b = (await db.query(`select * from bills where id = $1 and status = any($2::text[])${lock ? " for update" : ""}`, [id, VISIBLE])).rows[0];
  if (!b) throw new Fail(404, "not_found");
  return b as Record<string, unknown> & { id: string; status: BillStatus };
}

// ------------------------------------------------------------------ Inbox: grouped by client, oldest approval first
clientBillRoutes.get("/", VIEW, async (c) => {
  const r = await pool.query(
    `select b.id, b.status, b.title, b.vendor, b.number, b.bill_date, b.total_cents, b.approved_at, b.staff_message, b.sp_status, b.sp_attempts, b.sp_error, b.version,
            b.client_id, cl.name as client_name, u.name as approver_name, u2.name as second_approver_name,
            (select count(*)::int from bill_files f where f.bill_id = b.id) as file_count
       from bills b join clients cl on cl.id = b.client_id left join users u on u.id = b.approved_by left join users u2 on u2.id = b.second_approved_by
      where b.status = any($1::text[]) order by b.approved_at asc nulls first, b.created_at asc limit 2000`, [INBOX]);
  const groups = new Map<string, { clientId: string; clientName: string; bills: Record<string, unknown>[] }>();
  for (const row of r.rows) {
    const g = groups.get(row.client_id) ?? { clientId: row.client_id, clientName: row.client_name, bills: [] as Record<string, unknown>[] };
    const { client_id: _a, client_name: _b, ...rest } = row;
    g.bills.push({ ...camel(rest), totalCents: row.total_cents == null ? null : Number(row.total_cents) });
    groups.set(row.client_id, g);
  }
  return c.json([...groups.values()]); // Map keeps insertion order: the client holding the oldest approval comes first
});

// ------------------------------------------------------------------ Detail with the full proof log
clientBillRoutes.get("/:id", VIEW, async (c) => {
  const b = await loadBill(pool, c.req.param("id"));
  const lines = (await pool.query(
    `select l.id, l.amount_cents, ce.code as centre_code, ce.name as centre_name, a.number as account_number, a.description as account_description, a.internal_note
       from bill_lines l join bill_centres ce on ce.id = l.centre_id join bill_accounts a on a.id = l.account_id where l.bill_id = $1 order by l.sort, l.id`, [b.id])).rows;
  const files = (await pool.query("select id, name, mime, size, sha256, created_at from bill_files where bill_id = $1 order by created_at, id", [b.id])).rows;
  const events = (await pool.query("select * from bill_events where bill_id = $1 order by id", [b.id])).rows;
  const who = (await pool.query(
    "select (select name from clients where id = $1) as client_name, (select name from users where id = $2) as approver_name, (select name from users where id = $3) as second_approver_name, (select name from users where id = $4) as created_by_name",
    [b.client_id, b.approved_by, b.second_approved_by, b.created_by])).rows[0];
  return c.json({
    ...camel(b), totalCents: b.total_cents == null ? null : Number(b.total_cents as number), ...camel(who),
    lines: lines.map((l) => ({ ...camel<Record<string, unknown>>(l), amountCents: Number(l.amount_cents) })), files: files.map((x) => camel(x)), events: events.map((x) => camel(x)),
  });
});

clientBillRoutes.get("/:id/files/:fid", VIEW, async (c) => {
  const b = await loadBill(pool, c.req.param("id"));
  const fid = c.req.param("fid");
  if (!isUuid(fid)) throw new Fail(404, "not_found");
  const f = (await pool.query("select name, mime, data_b64 from bill_files where id = $1 and bill_id = $2", [fid, b.id])).rows[0];
  if (!f) throw new Fail(404, "not_found");
  return billFileResponse(f);
});

// ------------------------------------------------------------------ Processing steps (each one is an event in the log)
const step = (path: "processing" | "filed" | "to-fix", action: "processing" | "filed" | "to_fix") =>
  clientBillRoutes.post(`/:id/${path}`, MANAGE, async (c) => {
    const message = action === "to_fix" ? (await body(c, z.object({ message: z.string().trim().min(1).max(COMMENT_MAX) }))).message : null;
    const to = await inTx(pool, async (db) => {
      const b = await loadBill(db, c.req.param("id"), true);
      const next = nextStatus(action, b.status, "staff");
      if (!next) throw new Fail(409, "invalid_status");
      if (action === "to_fix") {
        // Back to the client's approver, who must approve again: the earlier approval no longer stands.
        await db.query(
          `update bills set status = 'to_fix', staff_message = $2, approved_by = null, second_approved_by = null, updated_at = now(),
             sp_status = case when sp_status in ('pending','error') then 'none' else sp_status end where id = $1`, [b.id, message]);
      } else await db.query("update bills set status = $2, updated_at = now() where id = $1", [b.id, next]);
      await appendBillEvent(db, b.id, action, actorOf(c), { comment: message });
      return next;
    });
    if (action === "to_fix") void notifyToFix(c.req.param("id"), message as string);
    return c.json({ status: to });
  });
step("processing", "processing");
step("filed", "filed");
step("to-fix", "to_fix");

/** Marks the SharePoint push as waiting again and tries it now (lib/billSharePoint.ts); the 15-minute tick retries what still fails. */
clientBillRoutes.post("/:id/sharepoint/retry", MANAGE, async (c) => {
  await inTx(pool, async (db) => {
    const b = await loadBill(db, c.req.param("id"), true);
    if (!["approved", "processing", "filed"].includes(b.status)) throw new Fail(409, "invalid_status");
    await enqueueSharePoint(db, b.id);
    await appendBillEvent(db, b.id, "sharepoint_retry", actorOf(c));
  });
  kickSharePoint(c.req.param("id"));
  return c.json({ ok: true });
});

/** Recomputes the hash chain: "broken" means an event was altered or removed behind the database triggers' back. */
clientBillRoutes.get("/:id/verify", VIEW, async (c) => {
  const b = await loadBill(pool, c.req.param("id"));
  const v = await verifyBillChain(pool, b.id);
  return c.json({ status: v.ok ? "ok" : "broken", events: v.events, brokenAt: v.brokenAt });
});

/** The approval sheet: bill, allocation, files with sha256, the whole event log and the chain check. */
clientBillRoutes.get("/:id/sheet.pdf", VIEW, async (c) => {
  const b = await loadBill(pool, c.req.param("id"));
  const pdf = await billSheetPdf(b.id);
  if (!pdf) throw new Fail(404, "not_found");
  return new Response(new Uint8Array(pdf), { headers: pdfHeaders(`fiche-approbation-${b.id.slice(0, 8)}.pdf`, c.req.query("inline") === "1") });
});
