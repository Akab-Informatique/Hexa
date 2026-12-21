import { Hono, type MiddlewareHandler } from "hono";
import { z } from "zod";
import { pool } from "../db.ts";
import { clientIp, type Env } from "../auth/session.ts";
import { rateLimit } from "../auth/hardening.ts";
import * as license from "../license.ts";
import {
  appendBillEvent, approvalOutcome, autoApproves, BILL_STATUSES, billFileResponse, canEdit, COMMENT_MAX, confirmationText, enqueueSharePoint, inTx,
  MAX_FILE_BYTES, MAX_FILES_PER_BILL, nextStatus, sha256Hex, sniffFile, statusAfterEdit, validateApproval, type Actor, type BillRole, type BillSettings, type BillStatus,
} from "../lib/bills.ts";
import { kickSharePoint } from "../lib/billSharePoint.ts";
import { notifyApproved, notifyReturned, notifySubmitted } from "../lib/billMail.ts";
import { Fail } from "./invoicing.ts";
import { auth, body, buildUpdate, camel, camelRows, isUuid } from "./util.ts";
import type pg from "pg";

// /api/portal/bills: what a signed-in CLIENT user does with supplier bills. The client id always comes from the session, never from the
// request; every query below is bound to it. Needs a bill_role (set by staff) and the feature switched on for the client.
export const portalBillRoutes = new Hono<Env>();
portalBillRoutes.onError((e, c) => {
  if (e instanceof Fail) return c.json({ error: e.code, ...e.extra }, e.status as 400);
  throw e;
});

const roleOf = (c: Parameters<typeof auth>[0]) => auth(c).user.billRole as "entry" | "approver";
const clientOf = (c: Parameters<typeof auth>[0]) => auth(c).user.clientId as string;

const billGuard = (approverOnly = false): MiddlewareHandler<Env> => async (c, next) => {
  const a = c.get("auth");
  if (!a || a.stage !== "ready") return c.json({ error: "unauthorized" }, 401);
  if (a.user.kind !== "client" || !a.user.clientId || !a.rights.includes("clientportal.view") || !a.user.billRole) return c.json({ error: "forbidden" }, 403);
  if (approverOnly && a.user.billRole !== "approver") return c.json({ error: "forbidden" }, 403);
  const on = (await pool.query("select 1 from client_bill_settings where client_id = $1 and enabled", [a.user.clientId])).rowCount;
  if (!on) return c.json({ error: "forbidden" }, 403);
  await next();
};
const ANY = billGuard(), APPROVER = billGuard(true);

const actorOf = (c: Parameters<typeof auth>[0]): Actor => {
  const a = auth(c);
  return { id: a.user.id, name: a.user.name, email: a.user.email, role: roleOf(c) as BillRole, ip: clientIp(c), userAgent: c.req.header("user-agent") ?? "", mfa: a.mfaVerified };
};

const settingsOf = async (db: pg.Pool | pg.PoolClient, clientId: string): Promise<BillSettings> => {
  const s = (await db.query("select * from client_bill_settings where client_id = $1", [clientId])).rows[0];
  return { autoApproveBelow: Number(s?.auto_approve_below ?? 0), secondApprovalAbove: s?.second_approval_above == null ? null : Number(s.second_approval_above), allowSelfApproval: s?.allow_self_approval ?? true, authorizePayment: s?.authorize_payment ?? false };
};

/** The bill of THIS client (locked for the transaction when asked). Anything else is "not found", never "forbidden". */
async function loadBill(db: pg.Pool | pg.PoolClient, id: string, clientId: string, lock = false) {
  if (!isUuid(id)) throw new Fail(404, "not_found");
  const b = (await db.query(`select * from bills where id = $1 and client_id = $2${lock ? " for update" : ""}`, [id, clientId])).rows[0];
  if (!b) throw new Fail(404, "not_found");
  return b as Record<string, unknown> & { status: BillStatus; created_by: string | null; approved_by: string | null; total_cents: number | null; vendor: string | null; number: string | null; bill_date: string | null; version: number };
}

const money = z.number().int().min(0).max(100_000_000_000);
const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((s) => !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().startsWith(s), "Date invalide");
const fields = {
  vendor: z.string().trim().max(200).nullish(), number: z.string().trim().max(100).nullish(), billDate: dateStr.nullish(),
  totalCents: money.nullish(), gstCents: money.nullish(), qstCents: money.nullish(),
  paymentMode: z.enum(["to_pay", "paid", "credit_card"]).nullish(), note: z.string().trim().max(COMMENT_MAX).nullish(),
};
const createSchema = z.object({ title: z.string().trim().min(1).max(200), ...fields });
const patchSchema = z.object({ title: z.string().trim().min(1).max(200).optional(), ...fields });
const COLUMNS = { title: "title", vendor: "vendor", number: "number", billDate: "bill_date", totalCents: "total_cents", gstCents: "gst_cents", qstCents: "qst_cents", paymentMode: "payment_mode", note: "note" };
const commentSchema = z.object({ comment: z.string().trim().min(1).max(COMMENT_MAX) });
const validDate = (s: string) => (dateStr.safeParse(s).success ? s : null);
const blank =(v: unknown) => (typeof v === "string" && v === "" ? null : v);

const billJson = (r: Record<string, unknown>) => {
  const o = camel(r);
  for (const k of ["totalCents", "gstCents", "qstCents"]) if (o[k] != null) o[k] = Number(o[k]);
  return o;
};
/** Back to "submitted" when an approver edits something already approved (or half approved): it must be approved again. */
async function afterEdit(db: pg.PoolClient, b: { id: unknown; status: BillStatus }, role: "entry" | "approver") {
  if (!canEdit(role, b.status)) throw new Fail(409, "not_editable");
  const to = statusAfterEdit(b.status);
  const post = !["draft", "returned"].includes(b.status);
  await db.query(
    `update bills set status = $2, version = version + $3, updated_at = now(),
       approved_by = case when $2 = 'submitted' then null else approved_by end, second_approved_by = case when $2 = 'submitted' then null else second_approved_by end,
       approved_at = case when $2 = 'submitted' then null else approved_at end,
       sp_status = case when $2 = 'submitted' and sp_status in ('pending','error') then 'none' else sp_status end
     where id = $1`, [b.id, to, post ? 1 : 0]);
}

// ------------------------------------------------------------------ Chart (approver): active centres with the accounts allowed for each
portalBillRoutes.get("/chart", APPROVER, async (c) => {
  const cid = clientOf(c);
  const centres = (await pool.query("select id, code, name from bill_centres where client_id = $1 and active order by sort, code", [cid])).rows;
  const links = (await pool.query(
    `select l.centre_id, a.id, a.number, a.description, l.suggested_vendor from bill_centre_accounts l
       join bill_accounts a on a.id = l.account_id join bill_centres ce on ce.id = l.centre_id
      where a.client_id = $1 and ce.client_id = $1 and a.active and ce.active order by a.number`, [cid])).rows;
  return c.json(centres.map((ce) => ({ ...ce, accounts: links.filter((l) => l.centre_id === ce.id).map((l) => ({ id: l.id, number: l.number, description: l.description, suggestedVendor: l.suggested_vendor })) })));
});

// ------------------------------------------------------------------ List
portalBillRoutes.get("/", ANY, async (c) => {
  const q = (c.req.query("q") ?? "").trim().slice(0, 100).replace(/[\\%_]/g, (m) => `\\${m}`);
  const status = c.req.query("status") ?? "";
  const from = c.req.query("from") ?? "", to = c.req.query("to") ?? "";
  const asc = c.req.query("order") === "asc";
  const r = await pool.query(
    `select b.id, b.status, b.title, b.vendor, b.number, b.bill_date, b.total_cents, b.payment_mode, b.staff_message, b.version, b.submitted_at, b.approved_at, b.created_at, b.updated_at,
            u.name as created_by_name, (select count(*)::int from bill_files f where f.bill_id = b.id) as file_count, (select count(*)::int from bill_lines l where l.bill_id = b.id) as line_count
       from bills b left join users u on u.id = b.created_by
      where b.client_id = $1 and (b.status <> 'draft' or b.created_by = $2)
        and ($3 = '' or b.vendor ilike '%' || $3 || '%' or b.number ilike '%' || $3 || '%' or b.title ilike '%' || $3 || '%')
        and ($4 = '' or b.status = any(string_to_array($4, ',')))
        and ($5::date is null or b.bill_date >= $5::date) and ($6::date is null or b.bill_date <= $6::date)
      order by case when $7 then coalesce(b.submitted_at, b.created_at) end asc, coalesce(b.submitted_at, b.created_at) desc limit 500`,
    [clientOf(c), auth(c).user.id, q, status.split(",").filter((s) => (BILL_STATUSES as string[]).includes(s)).join(","), validDate(from), validDate(to), asc]);
  return c.json(camelRows(r).map((x) => billJson(x as Record<string, unknown>)));
});

// ------------------------------------------------------------------ Detail
portalBillRoutes.get("/:id", ANY, async (c) => {
  const cid = clientOf(c);
  const b = await loadBill(pool, c.req.param("id"), cid);
  if (b.status === "draft" && b.created_by !== auth(c).user.id) throw new Fail(404, "not_found"); // a draft is private to its author
  const lines = (await pool.query(
    `select l.id, l.centre_id, l.account_id, l.amount_cents, ce.code as centre_code, ce.name as centre_name, a.number as account_number, a.description as account_description
       from bill_lines l join bill_centres ce on ce.id = l.centre_id join bill_accounts a on a.id = l.account_id where l.bill_id = $1 order by l.sort, l.id`, [b.id])).rows;
  const files = (await pool.query("select id, name, mime, size, sha256, created_at from bill_files where bill_id = $1 order by created_at, id", [b.id])).rows;
  // The client sees who did what and when, with the comment: never ip, device or hashes.
  const events = (await pool.query(
    "select id, action, user_name, role, at, comment from bill_events where bill_id = $1 and action <> 'sharepoint_retry' order by id", [b.id])).rows;
  const s = await settingsOf(pool, cid);
  const { sp_status: _a, sp_attempts: _b, sp_error: _c, sp_paths: _d, ...visible } = b as Record<string, unknown>;
  return c.json({
    ...billJson(visible), role: roleOf(c), editable: canEdit(roleOf(c), b.status),
    lines: lines.map((l) => ({ ...camel<Record<string, unknown>>(l), amountCents: Number(l.amount_cents) })), files: files.map((x) => camel(x)), events: events.map((x) => camel(x)),
    confirmationText: b.total_cents ? confirmationText({ totalCents: Number(b.total_cents), authorizePayment: s.authorizePayment, firm: license.current().branding.appName }) : null,
  });
});

// ------------------------------------------------------------------ Create / edit
portalBillRoutes.post("/", ANY, async (c) => {
  const d = await body(c, createSchema);
  const id = await inTx(pool, async (db) => {
    const r = await db.query(
      `insert into bills (client_id, title, vendor, number, bill_date, total_cents, gst_cents, qst_cents, payment_mode, note, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning id`,
      [clientOf(c), d.title, blank(d.vendor) ?? null, blank(d.number) ?? null, d.billDate ?? null, d.totalCents ?? null, d.gstCents ?? null, d.qstCents ?? null, d.paymentMode ?? null, blank(d.note) ?? null, auth(c).user.id]);
    await appendBillEvent(db, r.rows[0].id, "create", actorOf(c));
    return r.rows[0].id as string;
  });
  return c.json({ id }, 201);
});

portalBillRoutes.patch("/:id", ANY, async (c) => {
  const d = await body(c, patchSchema);
  const cid = clientOf(c), role = roleOf(c);
  await inTx(pool, async (db) => {
    const b = await loadBill(db, c.req.param("id"), cid, true);
    if (b.status === "draft" && b.created_by !== auth(c).user.id) throw new Fail(404, "not_found");
    await afterEdit(db, b as never, role);
    const patch = Object.fromEntries(Object.entries(d).map(([k, v]) => [k, blank(v)]));
    const u = buildUpdate(patch, COLUMNS, 2);
    if (u.sets.length) await db.query(`update bills set ${u.sets.join(", ")} where id = $1`, [b.id, ...u.values]);
    await appendBillEvent(db, b.id as string, "update", actorOf(c), { comment: `Champs modifiés : ${Object.keys(d).filter((k) => (d as Record<string, unknown>)[k] !== undefined).join(", ")}` });
  });
  return c.json({ ok: true });
});

// ------------------------------------------------------------------ Files
portalBillRoutes.post("/:id/files", ANY, rateLimit("billupload", 40), async (c) => {
  const cid = clientOf(c);
  if (Number(c.req.header("content-length") ?? 0) > MAX_FILE_BYTES) throw new Fail(413, "file_too_large");
  if (c.req.header("x-hexa-upload") !== "1" || !(c.req.header("content-type") ?? "").startsWith("application/octet-stream")) throw new Fail(415, "raw_upload_required");
  const bytes = Buffer.from(await c.req.arrayBuffer());
  if (!bytes.length) throw new Fail(400, "empty_file");
  if (bytes.length > MAX_FILE_BYTES) throw new Fail(413, "file_too_large");
  const kind = sniffFile(bytes);
  if (!kind) throw new Fail(415, "file_type_refused"); // PDF, JPEG and PNG only, judged by content
  let raw = "";
  try { raw = decodeURIComponent(c.req.header("x-file-name") ?? ""); } catch { /* keep default */ }
  const base = raw.replace(/[\u0000-\u001f"*:<>?/\\|]/g, "_").replace(/\.[A-Za-z0-9]{1,5}$/, "").trim().slice(0, 150) || "facture";
  const name = `${base}.${kind.ext}`;
  const sha = sha256Hex(bytes);
  const file = await inTx(pool, async (db) => {
    const b = await loadBill(db, c.req.param("id"), cid, true);
    if (b.status === "draft" && b.created_by !== auth(c).user.id) throw new Fail(404, "not_found");
    await afterEdit(db, b as never, roleOf(c));
    const n = Number((await db.query("select count(*) as n from bill_files where bill_id = $1", [b.id])).rows[0].n);
    if (n >= MAX_FILES_PER_BILL) throw new Fail(409, "too_many_files");
    const r = await db.query(
      "insert into bill_files (bill_id, name, mime, size, sha256, data_b64, created_by) values ($1,$2,$3,$4,$5,$6,$7) returning id, name, mime, size, sha256, created_at",
      [b.id, name, kind.mime, bytes.length, sha, bytes.toString("base64"), auth(c).user.id]);
    await appendBillEvent(db, b.id as string, "file_add", actorOf(c), { comment: name });
    return r.rows[0];
  });
  return c.json(camel(file), 201);
});

portalBillRoutes.get("/:id/files/:fid", ANY, async (c) => {
  const cid = clientOf(c), fid = c.req.param("fid");
  const b = await loadBill(pool, c.req.param("id"), cid);
  if (b.status === "draft" && b.created_by !== auth(c).user.id) throw new Fail(404, "not_found");
  if (!isUuid(fid)) throw new Fail(404, "not_found");
  const f = (await pool.query("select name, mime, data_b64 from bill_files where id = $1 and bill_id = $2", [fid, b.id])).rows[0];
  if (!f) throw new Fail(404, "not_found");
  return billFileResponse(f);
});

portalBillRoutes.delete("/:id/files/:fid", ANY, async (c) => {
  const cid = clientOf(c), fid = c.req.param("fid");
  if (!isUuid(fid)) throw new Fail(404, "not_found");
  await inTx(pool, async (db) => {
    const b = await loadBill(db, c.req.param("id"), cid, true);
    if (b.status === "draft" && b.created_by !== auth(c).user.id) throw new Fail(404, "not_found");
    await afterEdit(db, b as never, roleOf(c));
    const f = (await db.query("delete from bill_files where id = $1 and bill_id = $2 returning name", [fid, b.id])).rows[0];
    if (!f) throw new Fail(404, "not_found");
    await appendBillEvent(db, b.id as string, "file_remove", actorOf(c), { comment: f.name });
  });
  return c.json({ ok: true });
});

// ------------------------------------------------------------------ Submit
portalBillRoutes.post("/:id/submit", ANY, async (c) => {
  const cid = clientOf(c), role = roleOf(c);
  const out = await inTx(pool, async (db) => {
    const b = await loadBill(db, c.req.param("id"), cid, true);
    if (b.status === "draft" && b.created_by !== auth(c).user.id) throw new Fail(404, "not_found");
    if (!nextStatus("submit", b.status, role)) throw new Fail(409, "invalid_status");
    const files = Number((await db.query("select count(*) as n from bill_files where bill_id = $1", [b.id])).rows[0].n);
    if (files < 1) throw new Fail(400, "file_required");
    const s = await settingsOf(db, cid);
    const complete = Boolean(b.vendor?.trim() && b.number?.trim() && b.bill_date && b.total_cents);
    if (autoApproves(s, b.total_cents == null ? null : Number(b.total_cents)) && complete) {
      // Below the client's threshold: no approver needed. The event says so, so the proof never claims a person approved it.
      await db.query("update bills set status = 'approved', submitted_at = now(), approved_at = now(), approved_by = null, second_approved_by = null, staff_message = null, updated_at = now() where id = $1", [b.id]);
      await enqueueSharePoint(db, b.id as string);
      await appendBillEvent(db, b.id as string, "auto_approve", actorOf(c), { confirmation: "Approbation automatique : montant sous le seuil fixé pour ce client." });
      return "approved";
    }
    await db.query("update bills set status = 'submitted', submitted_at = now(), updated_at = now() where id = $1", [b.id]);
    await appendBillEvent(db, b.id as string, "submit", actorOf(c));
    return "submitted";
  });
  if (out === "approved") { kickSharePoint(c.req.param("id")); void notifyApproved(c.req.param("id")); } else void notifySubmitted(c.req.param("id"));
  return c.json({ status: out });
});

// ------------------------------------------------------------------ Allocation (approver)
const linesSchema = z.array(z.object({ centreId: z.string().uuid(), accountId: z.string().uuid(), amountCents: z.number().int().min(1).max(100_000_000_000) })).max(300);
portalBillRoutes.put("/:id/lines", APPROVER, async (c) => {
  const lines = await body(c, linesSchema);
  const cid = clientOf(c);
  await inTx(pool, async (db) => {
    const b = await loadBill(db, c.req.param("id"), cid, true);
    if (b.status === "draft" && b.created_by !== auth(c).user.id) throw new Fail(404, "not_found");
    await afterEdit(db, b as never, "approver");
    if (lines.length) {
      const ok = await allowedPairs(db, cid, lines);
      if (lines.some((l) => !ok.has(`${l.centreId}:${l.accountId}`))) throw new Fail(400, "line_account_not_allowed");
    }
    await db.query("delete from bill_lines where bill_id = $1", [b.id]);
    for (const [i, l] of lines.entries()) await db.query("insert into bill_lines (bill_id, centre_id, account_id, amount_cents, sort) values ($1,$2,$3,$4,$5)", [b.id, l.centreId, l.accountId, l.amountCents, i]);
    await appendBillEvent(db, b.id as string, "lines", actorOf(c));
  });
  return c.json({ ok: true });
});

/** "centreId:accountId" pairs of these lines that exist in THIS client's chart, both active and linked. */
async function allowedPairs(db: pg.Pool | pg.PoolClient, clientId: string, lines: { centreId: string; accountId: string }[]): Promise<Set<string>> {
  const r = await db.query(
    `select l.centre_id, l.account_id from bill_centre_accounts l join bill_centres ce on ce.id = l.centre_id join bill_accounts a on a.id = l.account_id
      where ce.client_id = $1 and a.client_id = $1 and ce.active and a.active and l.centre_id = any($2::uuid[]) and l.account_id = any($3::uuid[])`,
    [clientId, lines.map((l) => l.centreId), lines.map((l) => l.accountId)]);
  return new Set(r.rows.map((x) => `${x.centre_id}:${x.account_id}`));
}

// ------------------------------------------------------------------ Decisions (approver)
portalBillRoutes.post("/:id/approve", APPROVER, async (c) => {
  await body(c, z.object({ confirm: z.literal(true) }));
  const a = auth(c);
  if (!a.mfaVerified || !a.user.totpEnabled) throw new Fail(403, "mfa_required"); // the proof says a second factor was used: it must be true
  const cid = clientOf(c);
  const out = await inTx(pool, async (db) => {
    const b = await loadBill(db, c.req.param("id"), cid, true);
    if (!nextStatus("approve", b.status, "approver")) throw new Fail(409, "invalid_status");
    const s = await settingsOf(db, cid);
    const total = b.total_cents == null ? null : Number(b.total_cents);
    const o = approvalOutcome(s, { status: b.status, totalCents: total, createdBy: b.created_by, approvedBy: b.approved_by }, a.user.id);
    if ("error" in o) throw new Fail(403, o.error);
    const lines = (await db.query("select centre_id, account_id, amount_cents from bill_lines where bill_id = $1", [b.id])).rows
      .map((l) => ({ centreId: l.centre_id as string, accountId: l.account_id as string, amountCents: Number(l.amount_cents) }));
    const files = Number((await db.query("select count(*) as n from bill_files where bill_id = $1", [b.id])).rows[0].n);
    const errors = validateApproval({ vendor: b.vendor, number: b.number, billDate: b.bill_date, totalCents: total }, lines, lines.length ? await allowedPairs(db, cid, lines) : new Set(), files);
    if (errors.length) throw new Fail(400, "validation", { errors });
    if (o.status === "awaiting_second") {
      await db.query("update bills set status = 'awaiting_second', approved_by = $2, second_approved_by = null, approved_at = null, staff_message = null, updated_at = now() where id = $1", [b.id, a.user.id]);
    } else if (o.second) {
      await db.query("update bills set status = 'approved', second_approved_by = $2, approved_at = now(), staff_message = null, updated_at = now() where id = $1", [b.id, a.user.id]);
      await enqueueSharePoint(db, b.id as string);
    } else {
      await db.query("update bills set status = 'approved', approved_by = $2, second_approved_by = null, approved_at = now(), staff_message = null, updated_at = now() where id = $1", [b.id, a.user.id]);
      await enqueueSharePoint(db, b.id as string);
    }
    // The text is built here from the stored amount, never taken from the browser, so it is exactly what the proof says was agreed.
    await appendBillEvent(db, b.id as string, o.status === "awaiting_second" ? "approve_first" : "approve", actorOf(c), {
      confirmation: confirmationText({ totalCents: total as number, authorizePayment: s.authorizePayment, firm: license.current().branding.appName }),
    });
    return o.status;
  });
  if (out === "approved") { kickSharePoint(c.req.param("id")); void notifyApproved(c.req.param("id")); } else void notifySubmitted(c.req.param("id"));
  return c.json({ status: out });
});

for (const [path, action, to] of [["refuse", "refuse", "refused"], ["return", "return", "returned"]] as const) {
  portalBillRoutes.post(`/:id/${path}`, APPROVER, async (c) => {
    const { comment } = await body(c, commentSchema);
    await inTx(pool, async (db) => {
      const b = await loadBill(db, c.req.param("id"), clientOf(c), true);
      if (!nextStatus(action, b.status, "approver")) throw new Fail(409, "invalid_status");
      await db.query("update bills set status = $2, approved_by = null, second_approved_by = null, approved_at = null, updated_at = now() where id = $1", [b.id, to]);
      await appendBillEvent(db, b.id as string, action, actorOf(c), { comment });
    });
    void notifyReturned(c.req.param("id"), action, comment);
    return c.json({ status: to });
  });
}
