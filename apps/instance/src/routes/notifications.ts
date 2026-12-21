import { Hono } from "hono";
import { pool } from "../db.ts";
import { requireReady, type Env } from "../auth/session.ts";
import { auth, camelRows, isUuid } from "./util.ts";

/** The signed-in staff user's own notifications. Never anyone else's. */
export const notificationRoutes = new Hono<Env>();
notificationRoutes.use("*", requireReady, async (c, next) => {
  if (auth(c).user.kind !== "staff") return c.json({ error: "forbidden" }, 403);
  await next();
});

notificationRoutes.get("/", async (c) => {
  const uid = auth(c).user.id;
  const items = await pool.query(
    "select id, kind, title, body, link, task_id, client_id, created_at, read_at from notifications where user_id = $1 order by created_at desc limit 50", [uid]);
  const unread = await pool.query("select count(*)::int as n from notifications where user_id = $1 and read_at is null", [uid]);
  return c.json({ items: camelRows(items), unreadCount: unread.rows[0].n });
});

notificationRoutes.post("/read-all", async (c) => {
  await pool.query("update notifications set read_at = now() where user_id = $1 and read_at is null", [auth(c).user.id]);
  return c.json({ ok: true });
});

notificationRoutes.post("/:id/read", async (c) => {
  const id = c.req.param("id");
  if (!isUuid(id)) return c.json({ error: "not_found" }, 404);
  const r = await pool.query("update notifications set read_at = coalesce(read_at, now()) where id = $1 and user_id = $2", [id, auth(c).user.id]);
  return r.rowCount ? c.json({ ok: true }) : c.json({ error: "not_found" }, 404);
});
