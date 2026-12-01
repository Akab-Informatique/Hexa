import { Hono } from "hono";
import { z } from "zod";
import { pool } from "../db.ts";
import { audit } from "../auth/access.ts";
import { requirePermission, type Env } from "../auth/session.ts";
import * as license from "../license.ts";
import { renderTemplate, TEMPLATES, templateDef, type Locale } from "../lib/emailTemplateCore.ts";
import { templateText } from "../lib/emailTemplates.ts";
import { auth, body } from "./util.ts";

// Editing the billing email texts (invoice, credit note, reminder levels). Plain text with {{placeholders}}; the preview is
// rendered here, on the server, with the same code that sends the email.
export const emailTemplateRoutes = new Hono<Env>();
const MANAGE = requirePermission("accounting.invoices.manage");
const Locale_ = z.enum(["fr", "en"]);
const Text = z.object({ subject: z.string().trim().min(1).max(200), body: z.string().trim().min(1).max(10_000) });

const getDef = (key: string) => templateDef(key);

emailTemplateRoutes.get("/email-templates", MANAGE, async (c) => {
  const edited = (await pool.query("select key, locale from email_templates")).rows as { key: string; locale: Locale }[];
  return c.json(TEMPLATES.map((t) => ({ key: t.key, group: t.group, variables: t.variables, edited: { fr: edited.some((e) => e.key === t.key && e.locale === "fr"), en: edited.some((e) => e.key === t.key && e.locale === "en") } })));
});

emailTemplateRoutes.get("/email-templates/:key", MANAGE, async (c) => {
  const def = getDef(c.req.param("key"));
  if (!def) return c.json({ error: "not_found" }, 404);
  const edited = (await pool.query("select locale from email_templates where key = $1", [def.key])).rows as { locale: Locale }[];
  const locales = {} as Record<Locale, { current: { subject: string; body: string }; default: { subject: string; body: string }; edited: boolean }>;
  for (const l of ["fr", "en"] as const) locales[l] = { current: await templateText(def.key, l), default: def.defaults[l], edited: edited.some((e) => e.locale === l) };
  return c.json({ key: def.key, group: def.group, variables: def.variables, locales });
});

emailTemplateRoutes.put("/email-templates/:key/:locale", MANAGE, async (c) => {
  const def = getDef(c.req.param("key"));
  const locale = Locale_.safeParse(c.req.param("locale"));
  if (!def || !locale.success) return c.json({ error: "not_found" }, 404);
  const d = await body(c, Text);
  await pool.query(
    `insert into email_templates (key, locale, subject, body, updated_by, updated_at) values ($1,$2,$3,$4,$5, now())
     on conflict (key, locale) do update set subject = excluded.subject, body = excluded.body, updated_by = excluded.updated_by, updated_at = now()`,
    [def.key, locale.data, d.subject, d.body, auth(c).user.id]);
  await audit("email.template.updated", { userId: auth(c).user.id, target: def.key, detail: { locale: locale.data } });
  return c.json({ ok: true });
});

/** Back to the built-in text. */
emailTemplateRoutes.delete("/email-templates/:key/:locale", MANAGE, async (c) => {
  const def = getDef(c.req.param("key"));
  const locale = Locale_.safeParse(c.req.param("locale"));
  if (!def || !locale.success) return c.json({ error: "not_found" }, 404);
  await pool.query("delete from email_templates where key = $1 and locale = $2", [def.key, locale.data]);
  await audit("email.template.reset", { userId: auth(c).user.id, target: def.key, detail: { locale: locale.data } });
  return c.json({ ok: true });
});

/** Renders unsaved text with sample values. The HTML is escaped text only; the screen shows it in a sandboxed frame. */
emailTemplateRoutes.post("/email-templates/:key/:locale/preview", MANAGE, async (c) => {
  const def = getDef(c.req.param("key"));
  const locale = Locale_.safeParse(c.req.param("locale"));
  if (!def || !locale.success) return c.json({ error: "not_found" }, 404);
  const d = await body(c, Text);
  const sample = { ...def.sample[locale.data], firm: license.current().branding.appName };
  const r = renderTemplate(def, d, sample, locale.data);
  return c.json({ subject: r.subject, html: r.html, text: r.text });
});
