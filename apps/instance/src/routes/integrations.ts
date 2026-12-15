import { config as appConfig } from "../config.ts";
import { Hono } from "hono";
import { z } from "zod";
import { pool } from "../db.ts";
import { audit } from "../auth/access.ts";
import { open, seal } from "../auth/secrets.ts";
import { requirePermission, type Env } from "../auth/session.ts";
import { auth, body } from "./util.ts";
import { sendMail, validEmail } from "../lib/mail.ts";
import { ServiceError } from "../lib/services.ts";

// Each firm registers its own apps with Microsoft, Intuit and Mailjet and enters the credentials here.
// Secret fields are sealed at rest and never returned: the API only says whether they are set.
export interface FieldDef { key: string; label: { fr: string; en: string }; secret?: boolean; options?: string[]; placeholder?: string; optional?: boolean }
export const PROVIDERS: Record<string, { label: string; fields: FieldDef[] }> = {
  o365: { label: "Microsoft 365", fields: [
    { key: "tenantId", label: { fr: "ID de l'annuaire (tenant)", en: "Directory (tenant) ID" } },
    { key: "clientId", label: { fr: "ID de l'application (client)", en: "Application (client) ID" } },
    { key: "clientSecret", label: { fr: "Secret client", en: "Client secret" }, secret: true },
  ] },
  sharepoint: { label: "SharePoint", fields: [
    { key: "siteUrl", label: { fr: "Adresse du site SharePoint", en: "SharePoint site URL" }, placeholder: "https://firm.sharepoint.com/sites/docs" },
  ] },
  mailjet: { label: "Mailjet", fields: [
    { key: "apiKey", label: { fr: "Clé d'API", en: "API key" }, secret: true },
    { key: "secretKey", label: { fr: "Clé secrète", en: "Secret key" }, secret: true },
    { key: "senderEmail", label: { fr: "Courriel de l'expéditeur", en: "Sender email" } },
    { key: "senderName", label: { fr: "Nom de l'expéditeur", en: "Sender name" } },
    // Optional: send through Mailjet's SMTP relay instead of its API (same keys: API key = user, secret key = password).
    { key: "transport", label: { fr: "Mode d'envoi (vide = API)", en: "Sending mode (blank = API)" }, options: ["api", "smtp"], optional: true },
    { key: "smtpHost", label: { fr: "Serveur SMTP (mode smtp)", en: "SMTP host (smtp mode)" }, placeholder: "in-v3.mailjet.com", optional: true },
    { key: "smtpPort", label: { fr: "Port SMTP", en: "SMTP port" }, placeholder: "587", optional: true },
    { key: "smtpSecurity", label: { fr: "Sécurité SMTP (vide = starttls)", en: "SMTP security (blank = starttls)" }, options: ["starttls", "ssl", "none"], optional: true },
  ] },
  quickbooks: { label: "QuickBooks", fields: [
    { key: "environment", label: { fr: "Environnement", en: "Environment" }, options: ["sandbox", "production"] },
    { key: "clientId", label: { fr: "ID client Intuit", en: "Intuit client ID" } },
    { key: "clientSecret", label: { fr: "Secret client Intuit", en: "Intuit client secret" }, secret: true },
    { key: "taxCodeId", label: { fr: "ID du code de taxe QuickBooks (TPS/TVQ)", en: "QuickBooks tax code id (GST/QST)" }, placeholder: "ex. 5", optional: true },
  ] },
};

export const integrationRoutes = new Hono<Env>();

integrationRoutes.get("/", requirePermission("admin.integrations.view", "admin.integrations.manage"), async (c) => {
  const r = await pool.query("select provider, config, secret_enc, enabled, updated_at from integrations");
  const byProvider = new Map(r.rows.map((x) => [x.provider as string, x]));
  return c.json(Object.entries(PROVIDERS).map(([key, def]) => {
    const row = byProvider.get(key);
    const secrets = open(row?.secret_enc);
    return {
      provider: key, label: def.label, enabled: Boolean(row?.enabled), disabledInDemo: appConfig.demoMode, updatedAt: row?.updated_at ?? null,
      fields: def.fields.map((f) => ({
        ...f,
        // Plain fields come back with their value; secret fields only say whether something is stored.
        value: f.secret ? "" : (row?.config?.[f.key] ?? ""),
        isSet: f.secret ? Boolean(secrets[f.key]) : Boolean(row?.config?.[f.key]),
      })),
      configured: def.fields.filter((f) => f.key !== "senderName" && !f.optional).every((f) => (f.secret ? Boolean(secrets[f.key]) : Boolean(row?.config?.[f.key]))),
    };
  }));
});

integrationRoutes.put("/:provider", requirePermission("admin.integrations.manage"), async (c) => {
  if (appConfig.demoMode) return c.json({ error: "disabled_in_demo" }, 403);
  const def = PROVIDERS[c.req.param("provider")];
  if (!def) return c.json({ error: "unknown_provider" }, 404);
  const d = await body(c, z.object({ values: z.record(z.string().max(2000)).default({}), enabled: z.boolean().optional() }));
  const existing = (await pool.query("select config, secret_enc from integrations where provider = $1", [c.req.param("provider")])).rows[0];
  const config: Record<string, string> = { ...(existing?.config ?? {}) };
  const secrets = open(existing?.secret_enc);
  for (const f of def.fields) {
    const v = d.values[f.key];
    if (v === undefined) continue;
    // An empty secret field means "keep the stored one"; plain fields can be cleared.
    if (f.secret) { if (v !== "") secrets[f.key] = v; } else if (f.options && v && !f.options.includes(v)) return c.json({ error: "invalid_option", field: f.key }, 400); else config[f.key] = v;
  }
  await pool.query(
    `insert into integrations (provider, config, secret_enc, enabled, updated_by, updated_at) values ($1, $2::jsonb, $3, $4, $5, now())
     on conflict (provider) do update set config = excluded.config, secret_enc = excluded.secret_enc, enabled = coalesce($6, integrations.enabled), updated_by = excluded.updated_by, updated_at = now()`,
    [c.req.param("provider"), JSON.stringify(config), seal(secrets), d.enabled ?? false, auth(c).user.id, d.enabled ?? null],
  );
  await audit("integration.updated", { userId: auth(c).user.id, target: c.req.param("provider") });
  return c.json({ ok: true });
});

/** Sends a test message so the firm knows the Mailjet keys and the sender address work. */
integrationRoutes.post("/mailjet/test", requirePermission("admin.integrations.manage"), async (c) => {
  const d = await body(c, z.object({ to: z.string().email().optional() }));
  if (appConfig.demoMode) return c.json({ error: "disabled_in_demo" }, 403);
  const to = d.to ?? auth(c).user.email;
  if (!validEmail(to)) return c.json({ error: "invalid_address" }, 400);
  try {
    const r = await sendMail({ to: [{ email: to }], subject: "Test Hexa / Mailjet", html: "<p>Ceci est un message de test. Si vous le lisez, l'envoi de courriels fonctionne.</p><p>This is a test message. If you can read it, email sending works.</p>", text: "Test Hexa / Mailjet: email sending works." });
    if (!r.sent) return c.json({ error: "mail_failed", detail: r.failed[0]?.error }, 502);
    return c.json({ ok: true, to });
  } catch (e) {
    if (e instanceof ServiceError) return c.json({ error: e.code, detail: e.detail }, e.status as 400);
    throw e;
  }
});

/** Light status for pages that depend on an integration (calendar, inbox, email copy). */
export async function integrationStatus(): Promise<Record<string, { configured: boolean; enabled: boolean }>> {
  const r = await pool.query("select provider, config, secret_enc, enabled from integrations");
  const out: Record<string, { configured: boolean; enabled: boolean }> = {};
  for (const [key, def] of Object.entries(PROVIDERS)) {
    const row = r.rows.find((x) => x.provider === key);
    const secrets = open(row?.secret_enc);
    out[key] = {
      enabled: Boolean(row?.enabled),
      configured: Boolean(row) && def.fields.filter((f) => f.key !== "senderName" && !f.optional).every((f) => (f.secret ? Boolean(secrets[f.key]) : Boolean(row.config?.[f.key]))),
    };
  }
  return out;
}
