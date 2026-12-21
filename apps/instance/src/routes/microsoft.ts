import { Hono } from "hono";
import { z } from "zod";
import { addDays, mondayOf, todayISO } from "@hexa/shared/billing";
import { pool } from "../db.ts";
import { audit } from "../auth/access.ts";
import { requirePermission, requireReady, type Env } from "../auth/session.ts";
import { config } from "../config.ts";
import { addMailbox, authorizeUrl, calendarEvents, completeSignIn, connectionOf, graphGet, mailboxBase, mailboxList, MS_CALLBACK, msApp, readState, removeMailbox } from "../lib/microsoft.ts";
import { redirectUri, ServiceError } from "../lib/services.ts";
import { attachmentBytes, listAttachments, mailForTask, MAIL_ID } from "../lib/mailTask.ts";
import { auth, body } from "./util.ts";

// Each person's own Microsoft 365 calendar and inbox (read only), through the firm's Entra app.
export const microsoftRoutes = new Hono<Env>();
microsoftRoutes.use("*", requireReady);
microsoftRoutes.onError((e, c) => {
  if (e instanceof ServiceError) return c.json({ error: e.code, detail: e.detail }, e.status as 400);
  throw e;
});
const USE = ["mytools.calendar.use", "mytools.mail.use"];
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

microsoftRoutes.get("/status", requirePermission(...USE), async (c) => {
  const conn = await connectionOf(auth(c).user.id);
  return c.json({ configured: Boolean(await msApp()), connected: Boolean(conn), email: conn?.email ?? null, needsReauth: conn?.needsReauth ?? false, redirectUri: config.publicUrl ? redirectUri(MS_CALLBACK) : null });
});

microsoftRoutes.get("/connect", requirePermission(...USE), async (c) => c.json({ url: await authorizeUrl(auth(c).user.id) }));

/** The return trip from Microsoft. The signed state must belong to the person who is signed in here. */
microsoftRoutes.get("/callback", async (c) => {
  const code = c.req.query("code"), state = c.req.query("state") ?? "";
  const me = auth(c).user.id;
  const back = (q: string) => c.redirect(`/my/calendar?${q}`);
  if (c.req.query("error")) return back(`error=${encodeURIComponent(c.req.query("error_description")?.slice(0, 120) ?? c.req.query("error")!)}`);
  if (!code || readState(state) !== me) return back("error=state");
  try {
    await completeSignIn(me, code);
    await audit("microsoft.connected", { userId: me });
    return back("connected=1");
  } catch (e) { return back(`error=${encodeURIComponent(e instanceof ServiceError ? e.code : "failed")}`); }
});

microsoftRoutes.delete("/disconnect", requirePermission(...USE), async (c) => {
  await pool.query("delete from ms_connections where user_id = $1", [auth(c).user.id]);
  await audit("microsoft.disconnected", { userId: auth(c).user.id });
  return c.json({ ok: true });
});

microsoftRoutes.get("/calendar", requirePermission("mytools.calendar.use"), async (c) => {
  const from = Day.safeParse(c.req.query("from")).success ? c.req.query("from")! : mondayOf(todayISO());
  const to = Day.safeParse(c.req.query("to")).success ? c.req.query("to")! : addDays(from, 6);
  if (to < from || (Date.parse(to) - Date.parse(from)) / 86_400_000 > 62) return c.json({ error: "range_invalid" }, 400);
  return c.json({ from, to, events: await calendarEvents(auth(c).user.id, from, to) });
});

/** ?mailbox= picks one of the person's mailboxes: their own, or one added after Microsoft confirmed their access. Anything else is refused. */
const baseOf = (c: Parameters<typeof auth>[0]) => mailboxBase(auth(c).user.id, c.req.query("mailbox"));

microsoftRoutes.get("/mailboxes", requirePermission("mytools.mail.use"), async (c) => c.json(await mailboxList(auth(c).user.id)));

/** Adds a mailbox only when Microsoft lets this person's own sign-in open it (full access or delegate right). */
microsoftRoutes.post("/mailboxes", requirePermission("mytools.mail.use"), async (c) => {
  const d = await body(c, z.object({ address: z.string().min(3).max(320) }));
  const address = await addMailbox(auth(c).user.id, d.address);
  await audit("microsoft.mailbox_added", { userId: auth(c).user.id, detail: { address } });
  return c.json({ ...(await mailboxList(auth(c).user.id)), added: address });
});

microsoftRoutes.delete("/mailboxes/:address", requirePermission("mytools.mail.use"), async (c) => {
  await removeMailbox(auth(c).user.id, decodeURIComponent(c.req.param("address")));
  await audit("microsoft.mailbox_removed", { userId: auth(c).user.id, detail: { address: c.req.param("address").slice(0, 320) } });
  return c.json(await mailboxList(auth(c).user.id));
});

microsoftRoutes.get("/mail", requirePermission("mytools.mail.use"), async (c) => {
  const top = Math.min(50, Math.max(5, Number(c.req.query("top")) || 25));
  const q = new URLSearchParams({ $top: String(top), $orderby: "receivedDateTime desc", $select: "id,subject,from,receivedDateTime,isRead,bodyPreview,hasAttachments,webLink", ...(c.req.query("unread") === "1" ? { $filter: "isRead eq false" } : {}) });
  const j = (await graphGet(auth(c).user.id, `${await baseOf(c)}/mailFolders/inbox/messages?${q}`)) as { value?: Record<string, any>[] };
  return c.json({ messages: (j.value ?? []).map((m) => ({ id: m.id, subject: m.subject ?? "", from: m.from?.emailAddress?.name || m.from?.emailAddress?.address || "", fromEmail: m.from?.emailAddress?.address ?? "", receivedAt: m.receivedDateTime, isRead: Boolean(m.isRead), preview: m.bodyPreview ?? "", hasAttachments: Boolean(m.hasAttachments), webLink: m.webLink ?? null })) });
});

/** Prefill for a task made from one of the person's e-mails: a brief summary, never the whole text. */
microsoftRoutes.get("/mail/:id/for-task", requirePermission("mytools.mail.use"), requirePermission("tasks.edit", "command.pipeline.edit", "tasks.manage", "command.pipeline.manage"), async (c) => {
  const id = c.req.param("id");
  if (!MAIL_ID.test(id)) return c.json({ error: "not_found" }, 404);
  return c.json(await mailForTask(auth(c).user.id, await baseOf(c), id));
});

/** The attachments of a message, for the Attachments tab. */
microsoftRoutes.get("/mail/:id/attachments", requirePermission("mytools.mail.use"), async (c) => {
  const id = c.req.param("id");
  if (!MAIL_ID.test(id)) return c.json({ error: "not_found" }, 404);
  return c.json({ attachments: await listAttachments(auth(c).user.id, await baseOf(c), id) });
});

/** One attachment, always as a download (the page previews it itself from these bytes). */
microsoftRoutes.get("/mail/:id/attachments/:aid", requirePermission("mytools.mail.use"), async (c) => {
  const id = c.req.param("id"), aid = c.req.param("aid");
  if (!MAIL_ID.test(id) || !MAIL_ID.test(aid)) return c.json({ error: "not_found" }, 404);
  const f = await attachmentBytes(auth(c).user.id, await baseOf(c), id, aid);
  return new Response(new Uint8Array(f.bytes), { headers: { "content-type": "application/octet-stream", "x-content-type-options": "nosniff", "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(f.name)}` } });
});

/** One message as plain text (Microsoft converts it): nothing from a stranger's HTML ever reaches the page. */
microsoftRoutes.get("/mail/:id", requirePermission("mytools.mail.use"), async (c) => {
  const id = c.req.param("id");
  if (!/^[A-Za-z0-9_=\-]{10,400}$/.test(id)) return c.json({ error: "not_found" }, 404);
  const m = (await graphGet(auth(c).user.id, `${await baseOf(c)}/messages/${encodeURIComponent(id)}?$select=id,subject,from,toRecipients,receivedDateTime,body,webLink,hasAttachments`, { Prefer: 'outlook.body-content-type="text"' })) as Record<string, any>;
  return c.json({ id: m.id, subject: m.subject ?? "", from: m.from?.emailAddress?.name || m.from?.emailAddress?.address || "", fromEmail: m.from?.emailAddress?.address ?? "", to: (m.toRecipients ?? []).map((r: any) => r.emailAddress?.address).filter(Boolean), receivedAt: m.receivedDateTime, body: String(m.body?.content ?? "").slice(0, 100_000), webLink: m.webLink ?? null, hasAttachments: Boolean(m.hasAttachments) });
});
