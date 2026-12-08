import { Hono } from "hono";
import { z } from "zod";
import { pool } from "../db.ts";
import { audit } from "../auth/access.ts";
import { requirePermission, type Env } from "../auth/session.ts";
import { inTx } from "../lib/bills.ts";
import { applyChart, ImportError, looksLikeZip, MAX_XLSX_BYTES, parseChart, previewOf } from "../lib/billImport.ts";
import { rateLimit } from "../auth/hardening.ts";
import { Fail } from "./invoicing.ts";
import { auth, body, buildUpdate, camel, camelRows, isUuid } from "./util.ts";

// /api/clients/:id/bills/*: the firm sets up, per client, the settings and the chart (centres x accounts) the client's approver chooses from,
// and who may deposit or approve. Removing a centre or account only switches it off: past bills keep their snapshot and lines.
export const clientBillChartRoutes = new Hono<Env>();
clientBillChartRoutes.onError((e, c) => {
  if (e instanceof Fail) return c.json({ error: e.code, ...e.extra }, e.status as 400);
  throw e;
});
const VIEW = requirePermission("accounting.clientbills.view", "accounting.clientbills.manage");
const MANAGE = requirePermission("accounting.clientbills.manage");

const clientId = (c: Parameters<typeof auth>[0]) => {
  const id = c.req.param("id") ?? "";
  if (!isUuid(id)) throw new Fail(404, "not_found");
  return id;
};
const own = async (table: "bill_centres" | "bill_accounts", id: string, cid: string) => {
  if (!isUuid(id)) throw new Fail(404, "not_found");
  if (!(await pool.query(`select 1 from ${table} where id = $1 and client_id = $2`, [id, cid])).rowCount) throw new Fail(404, "not_found");
};
const dupe = (e: unknown) => { if ((e as { code?: string }).code === "23505") throw new Fail(409, "already_exists"); throw e; };

// ------------------------------------------------------------------ Settings
const settingsSchema = z.object({
  enabled: z.boolean(), autoApproveBelow: z.number().int().min(0).max(100_000_000_000).default(0),
  secondApprovalAbove: z.number().int().min(0).max(100_000_000_000).nullable().default(null),
  allowSelfApproval: z.boolean().default(true), authorizePayment: z.boolean().default(false),
  notifyMode: z.enum(["immediate", "digest"]).default("immediate"),
  staffNotifyEmail: z.string().trim().email().max(200).nullable().default(null),
  spDrive: z.string().trim().max(300).nullable().default(null), spRoot: z.string().trim().max(500).nullable().default(null),
});
clientBillChartRoutes.get("/:id/bills/settings", VIEW, async (c) => {
  const id = clientId(c);
  const s = (await pool.query("select * from client_bill_settings where client_id = $1", [id])).rows[0];
  return c.json(s ? camel(s) : { clientId: id, enabled: false, autoApproveBelow: 0, secondApprovalAbove: null, allowSelfApproval: true, authorizePayment: false, notifyMode: "immediate", staffNotifyEmail: null, spDrive: null, spRoot: null });
});
clientBillChartRoutes.put("/:id/bills/settings", MANAGE, async (c) => {
  const id = clientId(c), d = await body(c, settingsSchema);
  if (!(await pool.query("select 1 from clients where id = $1", [id])).rowCount) throw new Fail(404, "not_found");
  await pool.query(
    `insert into client_bill_settings (client_id, enabled, auto_approve_below, second_approval_above, allow_self_approval, authorize_payment, notify_mode, staff_notify_email, sp_drive, sp_root, updated_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10, now())
     on conflict (client_id) do update set enabled = $2, auto_approve_below = $3, second_approval_above = $4, allow_self_approval = $5, authorize_payment = $6,
       notify_mode = $7, staff_notify_email = $8, sp_drive = $9, sp_root = $10, updated_at = now()`,
    [id, d.enabled, d.autoApproveBelow, d.secondApprovalAbove, d.allowSelfApproval, d.authorizePayment, d.notifyMode, d.staffNotifyEmail || null, d.spDrive || null, d.spRoot || null]);
  await audit("clientbills.settings", { userId: auth(c).user.id, target: id, detail: d });
  return c.json({ ok: true });
});

// ------------------------------------------------------------------ Whole chart (staff view, with internal notes)
clientBillChartRoutes.get("/:id/bills/chart", VIEW, async (c) => {
  const id = clientId(c);
  const centres = await pool.query("select id, code, name, active, sort from bill_centres where client_id = $1 order by sort, code", [id]);
  const accounts = await pool.query("select id, number, description, internal_note, active from bill_accounts where client_id = $1 order by number", [id]);
  const links = await pool.query(
    "select l.centre_id, l.account_id, l.suggested_vendor from bill_centre_accounts l join bill_centres ce on ce.id = l.centre_id where ce.client_id = $1", [id]);
  return c.json({ centres: camelRows(centres), accounts: camelRows(accounts), links: camelRows(links) });
});

// ------------------------------------------------------------------ Centres
const centreSchema = z.object({ code: z.string().trim().min(1).max(40), name: z.string().trim().min(1).max(200), sort: z.number().int().min(0).max(100000).optional() });
clientBillChartRoutes.post("/:id/bills/centres", MANAGE, async (c) => {
  const id = clientId(c), d = await body(c, centreSchema);
  const r = await pool.query("insert into bill_centres (client_id, code, name, sort) values ($1,$2,$3,$4) returning id", [id, d.code, d.name, d.sort ?? 0]).catch(dupe);
  await audit("clientbills.centre_add", { userId: auth(c).user.id, target: id, detail: { code: d.code } });
  return c.json({ id: r.rows[0].id }, 201);
});
clientBillChartRoutes.patch("/:id/bills/centres/:cid", MANAGE, async (c) => {
  const id = clientId(c), cid = c.req.param("cid");
  await own("bill_centres", cid, id);
  const d = await body(c, centreSchema.partial().extend({ active: z.boolean().optional() }));
  const u = buildUpdate(d, { code: "code", name: "name", sort: "sort", active: "active" }, 3);
  if (u.sets.length) await pool.query(`update bill_centres set ${u.sets.join(", ")} where id = $1 and client_id = $2`, [cid, id, ...u.values]).catch(dupe);
  await audit("clientbills.centre_edit", { userId: auth(c).user.id, target: id, detail: { centre: cid, ...d } });
  return c.json({ ok: true });
});
clientBillChartRoutes.delete("/:id/bills/centres/:cid", MANAGE, async (c) => {
  const id = clientId(c), cid = c.req.param("cid");
  await own("bill_centres", cid, id);
  await pool.query("update bill_centres set active = false where id = $1 and client_id = $2", [cid, id]); // history keeps its snapshots
  await audit("clientbills.centre_off", { userId: auth(c).user.id, target: id, detail: { centre: cid } });
  return c.json({ ok: true });
});

// ------------------------------------------------------------------ Accounts
const accountSchema = z.object({ number: z.string().trim().min(1).max(40), description: z.string().trim().min(1).max(300), internalNote: z.string().trim().max(1000).nullish() });
clientBillChartRoutes.post("/:id/bills/accounts", MANAGE, async (c) => {
  const id = clientId(c), d = await body(c, accountSchema);
  const r = await pool.query("insert into bill_accounts (client_id, number, description, internal_note) values ($1,$2,$3,$4) returning id", [id, d.number, d.description, d.internalNote || null]).catch(dupe);
  await audit("clientbills.account_add", { userId: auth(c).user.id, target: id, detail: { number: d.number } });
  return c.json({ id: r.rows[0].id }, 201);
});
clientBillChartRoutes.patch("/:id/bills/accounts/:aid", MANAGE, async (c) => {
  const id = clientId(c), aid = c.req.param("aid");
  await own("bill_accounts", aid, id);
  const d = await body(c, accountSchema.partial().extend({ active: z.boolean().optional() }));
  const u = buildUpdate({ ...d, internalNote: d.internalNote === "" ? null : d.internalNote }, { number: "number", description: "description", internalNote: "internal_note", active: "active" }, 3);
  if (u.sets.length) await pool.query(`update bill_accounts set ${u.sets.join(", ")} where id = $1 and client_id = $2`, [aid, id, ...u.values]).catch(dupe);
  await audit("clientbills.account_edit", { userId: auth(c).user.id, target: id, detail: { account: aid, fields: Object.keys(d) } });
  return c.json({ ok: true });
});
clientBillChartRoutes.delete("/:id/bills/accounts/:aid", MANAGE, async (c) => {
  const id = clientId(c), aid = c.req.param("aid");
  await own("bill_accounts", aid, id);
  await pool.query("update bill_accounts set active = false where id = $1 and client_id = $2", [aid, id]);
  await audit("clientbills.account_off", { userId: auth(c).user.id, target: id, detail: { account: aid } });
  return c.json({ ok: true });
});

// ------------------------------------------------------------------ Matrix: which accounts each centre allows
const linksSchema = z.object({ links: z.array(z.object({ centreId: z.string().uuid(), accountId: z.string().uuid(), suggestedVendor: z.string().trim().max(200).nullish() })).max(50_000) });
clientBillChartRoutes.put("/:id/bills/links", MANAGE, async (c) => {
  const id = clientId(c), { links } = await body(c, linksSchema);
  await inTx(pool, async (db) => {
    const ce = new Set((await db.query("select id from bill_centres where client_id = $1", [id])).rows.map((r) => r.id as string));
    const ac = new Set((await db.query("select id from bill_accounts where client_id = $1", [id])).rows.map((r) => r.id as string));
    if (links.some((l) => !ce.has(l.centreId) || !ac.has(l.accountId))) throw new Fail(400, "unknown_centre_or_account"); // never link across clients
    await db.query("delete from bill_centre_accounts where centre_id in (select id from bill_centres where client_id = $1)", [id]);
    const seen = new Set<string>();
    for (const l of links) {
      const k = `${l.centreId}:${l.accountId}`;
      if (seen.has(k)) continue;
      seen.add(k);
      await db.query("insert into bill_centre_accounts (centre_id, account_id, suggested_vendor) values ($1,$2,$3)", [l.centreId, l.accountId, l.suggestedVendor || null]);
    }
  });
  await audit("clientbills.links", { userId: auth(c).user.id, target: id, detail: { count: links.length } });
  return c.json({ ok: true });
});

// ------------------------------------------------------------------ Excel import (preview with apply=0, write with apply=1)
clientBillChartRoutes.post("/:id/bills/import", MANAGE, rateLimit("billimport", 10), async (c) => {
  const id = clientId(c);
  if (!(await pool.query("select 1 from clients where id = $1", [id])).rowCount) throw new Fail(404, "not_found");
  if (Number(c.req.header("content-length") ?? 0) > MAX_XLSX_BYTES) throw new Fail(413, "file_too_large");
  if (c.req.header("x-hexa-upload") !== "1" || !(c.req.header("content-type") ?? "").startsWith("application/octet-stream")) throw new Fail(415, "raw_upload_required");
  const bytes = new Uint8Array(await c.req.arrayBuffer());
  if (!bytes.length) throw new Fail(400, "empty_file");
  if (bytes.length > MAX_XLSX_BYTES) throw new Fail(413, "file_too_large");
  if (!looksLikeZip(bytes)) throw new Fail(415, "not_xlsx");
  const row = Number(c.req.query("headerRow") ?? 5);
  if (!Number.isInteger(row) || row < 1 || row > 200) throw new Fail(400, "invalid_header_row");
  let parsed;
  try { parsed = parseChart(bytes, row); } catch (e) {
    if (e instanceof ImportError) throw new Fail(400, e.code);
    throw new Fail(400, "unreadable_file");
  }
  if (c.req.query("apply") !== "1") return c.json(previewOf(parsed));
  const done = await inTx(pool, (db) => applyChart(db, id, parsed));
  await audit("clientbills.import", { userId: auth(c).user.id, target: id, detail: { ...done, headerRow: row } });
  return c.json({ ok: true, ...done });
});

// ------------------------------------------------------------------ Who may deposit / approve
clientBillChartRoutes.put("/:id/portal/:cid/bill-role", MANAGE, async (c) => {
  const id = clientId(c), cid = c.req.param("cid");
  if (!isUuid(cid)) throw new Fail(404, "not_found");
  const { role } = await body(c, z.object({ role: z.enum(["entry", "approver"]).nullable() }));
  const k = (await pool.query("select k.user_id, k.email from client_contacts k join users u on u.id = k.user_id where k.id = $1 and k.client_id = $2 and u.kind = 'client' and u.client_id = $2", [cid, id])).rows[0];
  if (!k) throw new Fail(404, "not_found"); // the contact needs portal access first
  await pool.query("update users set bill_role = $2 where id = $1 and kind = 'client' and client_id = $3", [k.user_id, role, id]);
  // An approver without an authenticator app is sent to its setup at the next request (see stageOf).
  await audit("clientbills.role", { userId: auth(c).user.id, target: k.email, detail: { clientId: id, role } });
  return c.json({ ok: true });
});
