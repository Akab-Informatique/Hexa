import { Hono } from "hono";
import { z } from "zod";
import { config } from "../config.ts";
import { pool } from "../db.ts";
import { audit } from "../auth/access.ts";
import { clientIp, requirePermission, type Env } from "../auth/session.ts";
import { mailReady } from "../lib/mail.ts";
import { ATTACHMENT_MAX, buildMassMail, normalizeFilters, readUnsubscribe, sniffAttachment } from "../lib/massMailCore.ts";
import { firmIdentity, massMailTick, selectFor, sharingAddress } from "../lib/massMail.ts";
import { auth, can, fail, invalid, isUuid } from "./util.ts";

// Mass email to active clients (Administration > Courriel aux clients). Admin-only: `mailing.mass.send`.
// Unsubscribe (public, signed link) and the opt-out switch of a client live here too. Invoices and reminders never look at the opt-out.
export const massMailingRoutes = new Hono<Env>();
export const publicUnsubscribeRoutes = new Hono<Env>();

const SEND = requirePermission("mailing.mass.send");
const noCtl = (v: string) => !/[\u0000-\u0008\u000a-\u001f\u007f]/.test(v);

const Filters = z.object({
  clientTypes: z.array(z.enum(["business", "individual"])).max(2).optional(),
  classKeys: z.array(z.string().max(60)).max(100).optional(),
  taskTypes: z.array(z.string().regex(/^[a-z_]{1,30}$/)).max(10).optional(),
}).default({});
const Preview = z.object({ filters: Filters });
const Create = z.object({
  subject: z.string().trim().min(1).max(200).refine(noCtl, "Sujet invalide"),
  body: z.string().trim().min(1).max(20000),
  filters: Filters,
  attachment: z.object({ name: z.string().trim().min(1).max(160), b64: z.string().min(1).max(Math.ceil(ATTACHMENT_MAX * 1.4)) }).nullish(),
  confirm: z.boolean().optional(),
  expectedCount: z.number().int().min(0).optional(),
});

massMailingRoutes.post("/preview", SEND, async (c) => {
  const p = Preview.safeParse(await c.req.json().catch(() => ({})));
  if (!p.success) return invalid(c, p.error);
  const sel = await selectFor(normalizeFilters(p.data.filters));
  return c.json({
    count: sel.recipients.length,
    recipients: sel.recipients.map((r) => ({ client: { id: r.clientId, name: r.name }, email: r.email })),
    excluded: sel.excluded.map((x) => ({ client: { id: x.clientId, name: x.name }, reason: x.reason })),
  });
});

// What one recipient will see: the author's text rendered the same way as the real send, with the footer (sample unsubscribe link).
massMailingRoutes.post("/preview-message", SEND, async (c) => {
  const p = z.object({ subject: z.string().max(200).default(""), body: z.string().max(20000) }).safeParse(await c.req.json().catch(() => ({})));
  if (!p.success) return invalid(c, p.error);
  const { firmName, firmAddress } = await firmIdentity();
  const m = buildMassMail({ subject: p.data.subject, body: p.data.body }, { firmName, firmAddress: firmAddress || "(adresse postale du cabinet à ajouter)", unsubscribeUrl: `${config.publicUrl}/desabonnement/exemple` });
  return c.json({ html: m.html, firmAddressMissing: !firmAddress });
});

massMailingRoutes.post("/", SEND, async (c) => {
  const p = Create.safeParse(await c.req.json().catch(() => ({})));
  if (!p.success) return invalid(c, p.error);
  const d = p.data;
  if (d.confirm !== true || d.expectedCount === undefined) return fail(c, 409, "mass_mail_confirm_required");
  let att: { name: string; type: string; b64: string } | null = null;
  if (d.attachment) {
    const buf = Buffer.from(d.attachment.b64, "base64");
    if (!buf.length) return fail(c, 400, "mass_mail_attachment_type");
    if (buf.length > ATTACHMENT_MAX) return fail(c, 413, "mass_mail_attachment_too_large");
    const kind = sniffAttachment(buf);
    if (!kind) return fail(c, 400, "mass_mail_attachment_type");
    const stem = d.attachment.name.replace(/\.[A-Za-z0-9]{1,5}$/, "").replace(/[^\p{L}\p{N} _.\-()]+/gu, "_").trim().slice(0, 100) || "document";
    att = { name: `${stem}.${kind.ext}`, type: kind.type, b64: buf.toString("base64") };
  }
  if (!(await mailReady())) return fail(c, 409, "mailjet_not_configured");
  if (!(await firmIdentity()).firmAddress) return fail(c, 409, "mass_mail_firm_address_missing");
  const filters = normalizeFilters(d.filters);
  const sel = await selectFor(filters);
  if (!sel.recipients.length) return fail(c, 409, "mass_mail_no_recipients");
  if (sel.recipients.length !== d.expectedCount) return fail(c, 409, "mass_mail_count_changed", { count: sel.recipients.length });
  const userId = auth(c).user.id;
  const db = await pool.connect();
  let id: string;
  try {
    await db.query("begin");
    id = (await db.query(
      `insert into mass_mailings (subject, body, attachment_name, attachment_type, attachment_b64, filters, created_by, total_count)
       values ($1,$2,$3,$4,$5,$6::jsonb,$7,$8) returning id`,
      [d.subject, d.body, att?.name ?? null, att?.type ?? null, att?.b64 ?? null, JSON.stringify(filters), userId, sel.recipients.length])).rows[0].id;
    await db.query(
      "insert into mass_mailing_recipients (mailing_id, client_id, client_name, email) select $1, x.client_id, x.name, x.email from unnest($2::uuid[], $3::text[], $4::text[]) as x(client_id, name, email)",
      [id, sel.recipients.map((r) => r.clientId), sel.recipients.map((r) => r.name), sel.recipients.map((r) => r.email)]);
    await db.query("commit");
  } catch (e) { await db.query("rollback").catch(() => {}); throw e; } finally { db.release(); }
  await audit("mass_mailing.send", { userId, target: id, ip: clientIp(c), detail: { subject: d.subject, count: sel.recipients.length, filters, attachment: att?.name ?? null } });
  void massMailTick().catch((err) => console.error("[mass-mail]", err));
  return c.json({ id, count: sel.recipients.length }, 201);
});

massMailingRoutes.get("/", SEND, async (c) => {
  const r = await pool.query(
    `select m.id, m.subject, m.status, m.total_count, m.sent_count, m.failed_count, m.skipped_count, m.created_at, m.finished_at, m.filters, m.attachment_name, u.name as created_by_name
       from mass_mailings m left join users u on u.id = m.created_by order by m.created_at desc limit 200`);
  return c.json(r.rows.map((m) => ({
    id: m.id, subject: m.subject, status: m.status, total: m.total_count, sent: m.sent_count, failed: m.failed_count, skipped: m.skipped_count,
    createdAt: m.created_at, finishedAt: m.finished_at, filters: m.filters, attachmentName: m.attachment_name, createdBy: m.created_by_name,
  })));
});

// A client's switch (shown on the client page). Anyone who sees clients may read it; turning it back on needs the mass-mail right.
massMailingRoutes.get("/opt-out/:clientId", async (c, next) => (can(c, "clients.view", "mailing.mass.send") ? next() : c.json({ error: "forbidden" }, 403)), async (c) => {
  const id = c.req.param("clientId");
  if (!isUuid(id)) return fail(c, 404, "not_found");
  const r = (await pool.query("select mass_mail_opt_out_at, mass_mail_opt_out_source from clients where id = $1", [id])).rows[0];
  if (!r) return fail(c, 404, "not_found");
  return c.json({ optedOut: Boolean(r.mass_mail_opt_out_at), at: r.mass_mail_opt_out_at, source: r.mass_mail_opt_out_source });
});

massMailingRoutes.put("/opt-out/:clientId", SEND, async (c) => {
  const id = c.req.param("clientId");
  if (!isUuid(id)) return fail(c, 404, "not_found");
  const d = z.object({ optedOut: z.boolean() }).safeParse(await c.req.json().catch(() => ({})));
  if (!d.success) return invalid(c, d.error);
  const before = (await pool.query("select mass_mail_opt_out_at from clients where id = $1", [id])).rows[0];
  if (!before) return fail(c, 404, "not_found");
  await pool.query(
    d.data.optedOut
      ? "update clients set mass_mail_opt_out_at = coalesce(mass_mail_opt_out_at, now()), mass_mail_opt_out_source = coalesce(mass_mail_opt_out_source, 'staff') where id = $1"
      : "update clients set mass_mail_opt_out_at = null, mass_mail_opt_out_source = null where id = $1", [id]);
  await audit("mass_mailing.opt_out_changed", { userId: auth(c).user.id, target: id, ip: clientIp(c), detail: { before: { optedOut: Boolean(before.mass_mail_opt_out_at) }, after: { optedOut: d.data.optedOut } } });
  return c.json({ ok: true, optedOut: d.data.optedOut });
});

massMailingRoutes.get("/:id", SEND, async (c) => {
  const id = c.req.param("id");
  if (!isUuid(id)) return fail(c, 404, "not_found");
  const m = (await pool.query(
    `select m.id, m.subject, m.body, m.status, m.total_count, m.sent_count, m.failed_count, m.skipped_count, m.created_at, m.finished_at, m.filters, m.attachment_name, u.name as created_by_name
       from mass_mailings m left join users u on u.id = m.created_by where m.id = $1`, [id])).rows[0];
  if (!m) return fail(c, 404, "not_found");
  const rec = (await pool.query("select id, client_id, client_name, email, status, error, sent_at from mass_mailing_recipients where mailing_id = $1 order by client_name, id", [id])).rows;
  return c.json({
    id: m.id, subject: m.subject, body: m.body, status: m.status, total: m.total_count, sent: m.sent_count, failed: m.failed_count, skipped: m.skipped_count,
    createdAt: m.created_at, finishedAt: m.finished_at, filters: m.filters, attachmentName: m.attachment_name, createdBy: m.created_by_name,
    recipients: rec.map((r) => ({ id: r.id, clientId: r.client_id, client: r.client_name, email: r.email, status: r.status, error: r.error, sentAt: r.sent_at })),
  });
});

// ------------------------------------------------------------------ Public unsubscribe (no sign-in; the link is signed)
async function resolve(token: string) {
  const id = readUnsubscribe(token.slice(0, 200), config.appSecret);
  if (!id) return null;
  const r = (await pool.query("select id, mass_mail_opt_out_at from clients where id = $1", [id])).rows[0];
  return r ? { id: r.id as string, already: Boolean(r.mass_mail_opt_out_at) } : null;
}

publicUnsubscribeRoutes.get("/unsubscribe/:token", async (c) => {
  const r = await resolve(c.req.param("token"));
  if (!r) return fail(c, 404, "unsubscribe_invalid");
  const { others } = await sharingAddress(r.id);
  return c.json({ firm: (await firmIdentity()).firmName, already: r.already, sharedCount: others.length }, 200, { "cache-control": "no-store" });
});

// scope "client" (default): only this client. scope "address": every client written to at the same address too (the person owns the address).
publicUnsubscribeRoutes.post("/unsubscribe/:token", async (c) => {
  const r = await resolve(c.req.param("token"));
  if (!r) return fail(c, 404, "unsubscribe_invalid");
  const body = z.object({ scope: z.enum(["client", "address"]).default("client") }).safeParse(await c.req.json().catch(() => ({})));
  const scope = body.success ? body.data.scope : "client";
  const ids = [r.id];
  if (scope === "address") ids.push(...(await sharingAddress(r.id)).others.map((o) => o.id));
  const upd = await pool.query("update clients set mass_mail_opt_out_at = now(), mass_mail_opt_out_source = 'link' where id = any($1::uuid[]) and mass_mail_opt_out_at is null returning id", [ids]);
  if (upd.rowCount) await audit("mass_mailing.unsubscribe", { target: r.id, ip: clientIp(c), detail: { source: "link", scope, clients: upd.rows.map((x) => x.id as string) } });
  return c.json({ ok: true, scope, firm: (await firmIdentity()).firmName }, 200, { "cache-control": "no-store" });
});
