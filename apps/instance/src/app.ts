import fs from "node:fs";
import path from "node:path";
import { Hono } from "hono";
import { compress } from "hono/compress";
import { serveStatic } from "@hono/node-server/serve-static";
import { compareVersions, VERSION_RE, type UpdaterStatus } from "@hexa/shared";
import { config } from "./config.ts";
import * as license from "./license.ts";
import { loadedModules } from "./modules.ts";
import { getSetting, pool } from "./db.ts";
import { licenseGate } from "./licenseGate.ts";
import { clientIp, loadAuth, requirePermission, requireReady, sameOriginWrites, type Env } from "./auth/session.ts";
import { audit } from "./auth/access.ts";
import { rateLimit, requestSizeLimit, securityHeaders } from "./auth/hardening.ts";
import { authRoutes } from "./routes/auth.ts";
import { adminRoutes } from "./routes/admin.ts";
import { clientRoutes } from "./routes/clients.ts";
import { trackingRoutes } from "./routes/tracking.ts";
import { autoTaskRuleRoutes } from "./routes/autoTaskRules.ts";
import { taskRoutes } from "./routes/tasks.ts";
import { evolutionRoutes } from "./routes/evolutions.ts";
import { notificationRoutes } from "./routes/notifications.ts";
import { teamRoutes } from "./routes/team.ts";
import { myToolsRoutes } from "./routes/mytools.ts";
import { accountingRoutes } from "./routes/accounting.ts";
import { hrRoutes } from "./routes/hr.ts";
import { portalAdminRoutes, portalRoutes } from "./routes/portal.ts";
import { portalBillRoutes } from "./routes/portalBills.ts";
import { clientBillRoutes } from "./routes/clientBills.ts";
import { clientBillChartRoutes } from "./routes/clientBillChart.ts";
import { taskTimerRoutes } from "./routes/taskTimer.ts";
import { timeImportRoutes } from "./routes/timeImport.ts";
import { docsRoutes } from "./routes/docs.ts";
import { timeRoutes } from "./routes/time.ts";
import { expenseRoutes } from "./routes/expenses.ts";
import { timeAdminRoutes } from "./routes/timeAdmin.ts";
import { serviceRoutes } from "./routes/services.ts";
import { invoicingRoutes } from "./routes/invoicing.ts";
import { creditNoteRoutes } from "./routes/creditNotes.ts";
import { reportRoutes } from "./routes/reports.ts";
import { meetingRoutes } from "./routes/meeting.ts";
import { pipelineRoutes } from "./routes/pipeline.ts";
import { vendorPaymentRoutes } from "./routes/vendorPayments.ts";
import { mailingRoutes } from "./routes/mailing.ts";
import { emailTemplateRoutes } from "./routes/emailTemplates.ts";
import { microsoftRoutes } from "./routes/microsoft.ts";
import { quickbooksRoutes } from "./routes/quickbooks.ts";
import { classRoutes } from "./routes/classes.ts";
import { directoryRoutes } from "./routes/directory.ts";
import { massMailingRoutes, publicUnsubscribeRoutes } from "./routes/massMailing.ts";
import { ensureIcons, iconsOrDefault } from "./lib/brandingIcons.ts";
import { integrationRoutes } from "./routes/integrations.ts";
import { z, ZodError } from "zod";
import { errorField, errorText, frZodErrorMap, pgError, zodIssues } from "@hexa/shared/errors";

async function updater<T>(path: string, init?: RequestInit): Promise<T | null> {
  if (!config.updaterUrl) return null;
  try {
    const res = await fetch(`${config.updaterUrl}${path}`, {
      ...init,
      headers: { authorization: `Bearer ${config.updaterToken}`, "content-type": "application/json" },
      signal: AbortSignal.timeout(10_000),
    });
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

// Validation messages are in Québec French everywhere (a schema with its own message keeps it).
z.setErrorMap(frZodErrorMap);

export function buildApp(): Hono<Env> {
  const app = new Hono<Env>();

  // gzip/deflate for API JSON and CSV (the tracking calendar payload goes from ~10 MB to ~0.2 MB). BREACH needs a secret and attacker-chosen
  // text in the same compressed body: no API response here reflects request input next to a secret (no CSRF tokens exist, writes are protected by
  // the origin check, and the session lives in an HttpOnly cookie header, never in a body). To stay safe by default, responses that can carry
  // secrets or one-time material (sign-in/2FA setup, integration credentials, OAuth flows) are never compressed.
  const NO_COMPRESS = /^\/api\/(auth|admin\/integrations|microsoft|accounting\/quickbooks|update)(\/|$)/;
  const gzip = compress();
  app.use("*", securityHeaders);
  app.use("/api/*", (c, next) => (NO_COMPRESS.test(c.req.path) ? next() : gzip(c, next)));
  // Every JSON error answer carries `message` in French next to its `error` code (set here once, so no route can forget it).
  app.use("/api/*", async (c, next) => {
    await next();
    const res = c.res;
    if (res.status < 400 || !res.headers.get("content-type")?.includes("application/json")) return;
    const data = (await res.clone().json().catch(() => null)) as Record<string, unknown> | null;
    if (!data || typeof data.error !== "string" || data.message !== undefined) return;
    const headers = new Headers(res.headers);
    headers.delete("content-length");
    const field = errorField(data.error);
    c.res = new Response(JSON.stringify({ ...data, message: errorText(data.error), ...(field && data.field === undefined ? { field } : {}) }), { status: res.status, headers });
  });
  app.use("/api/*", requestSizeLimit);
  app.use("/api/*", sameOriginWrites);
  app.use("/api/*", loadAuth);
  // Public and expensive routes get their own ceilings (per user, or per address before sign-in).
  app.use("/api/config", rateLimit("public", 300));
  app.use("/api/branding/*", rateLimit("public", 300));
  app.use("/api/version", rateLimit("public", 300));
  app.use("/api/public/*", rateLimit("public-unsub", 30)); // unsubscribe links: a person clicks once; 30 a minute per address is generous
  app.post("/api/mass-mailings/preview", rateLimit("mass-preview", 60));
  app.use("/api/*", async (c, next) => (c.req.method === "GET" && /\/pdf$|\/preview-pdf$/.test(c.req.path) ? rateLimit("pdf", 120)(c, next) : next()));
  app.post("/api/accounting/invoices/preview-pdf", rateLimit("pdf", 120));
  app.use("/api/admin/branding/*", async (c, next) => (c.req.method !== "GET" && /(from-site|-from-url)$/.test(c.req.path) ? rateLimit("import", 30)(c, next) : next())); // admins only and SSRF-guarded: 30 leaves room for a few tries without allowing a crawl
  app.use("/api/*", async (c, next) => (c.req.method === "POST" && /\/(email|statement\/email|mailjet\/test)$/.test(c.req.path) ? rateLimit("mail", 30)(c, next) : next()));
  app.use("/api/*", licenseGate); // a suspended or expired license stops the portal (sign-in included), except what shows why

  // Public: Docker healthcheck, the updater, and the login screen (needs branding before sign-in).
  app.get("/api/health", async (c) => {
    const db = await pool.query("select 1").then(() => true, () => false);
    return c.json({ ok: db, version: config.version }, db ? 200 : 503);
  });
  app.get("/api/version", (c) => c.json({ version: config.version }));
  // The firm's own logo, uploaded in Administration. Public: the sign-in screen shows it.
  app.get("/api/branding/logo", async (c) => {
    const logo = await getSetting<{ type: string; b64: string }>("branding_logo");
    if (!logo) return c.json({ error: "not_found" }, 404);
    return new Response(Buffer.from(logo.b64, "base64"), { headers: {
      "content-type": logo.type, "x-content-type-options": "nosniff", "cache-control": "public, max-age=3600",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    } });
  });
  // The tab icon (public: the sign-in screen sets it before anyone is signed in).
  app.get("/api/branding/favicon", async (c) => {
    const icon = await getSetting<{ type: string; b64: string }>("branding_favicon");
    if (!icon) return c.json({ error: "not_found" }, 404);
    return new Response(Buffer.from(icon.b64, "base64"), { headers: {
      "content-type": icon.type, "x-content-type-options": "nosniff", "cache-control": "public, max-age=3600",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    } });
  });
  // Square tab icons built from the logo (public: the sign-in screen sets them). An uploaded PNG tab icon keeps priority for the 32 one.
  const pngReply = (b64: string) => new Response(Buffer.from(b64, "base64"), { headers: { "content-type": "image/png", "x-content-type-options": "nosniff", "cache-control": "public, max-age=3600" } });
  const explicitPng = async () => { const f = await getSetting<{ type: string; b64: string }>("branding_favicon"); return f?.type === "image/png" ? f : null; };
  app.get("/api/branding/icon-32.png", async (c) => {
    const f = await explicitPng();
    if (f) return pngReply(f.b64);
    const i = await iconsOrDefault();
    return i ? pngReply(i.i32.b64) : c.json({ error: "not_found" }, 404);
  });
  for (const n of [16, 512] as const) {
    app.get(`/api/branding/icon-${n}.png`, async (c) => {
      const i = await iconsOrDefault();
      return i ? pngReply(i[`i${n}` as const].b64) : c.json({ error: "not_found" }, 404);
    });
  }
  app.get("/api/branding/apple-touch-icon.png", async (c) => {
    const i = await ensureIcons();
    if (i) return pngReply(i.i180.b64);
    const f = await explicitPng();
    if (f) return pngReply(f.b64);
    const d = await iconsOrDefault();
    return d ? pngReply(d.i180.b64) : c.json({ error: "not_found" }, 404);
  });
  app.get("/api/config", (c) => {
    const lic = license.current();
    const a = c.get("auth");
    return c.json({
      version: config.version,
      branding: lic.branding,
      license: license.publicLicense(), // top level: the suspended screen needs it before anyone signs in
      // Detail only for signed-in users; the login page needs branding and nothing else.
      ...(a?.stage === "ready" ? { plan: lic.plan, maxUsers: lic.maxUsers, flags: lic.flags, modules: loadedModules } : {}),
    });
  });

  app.route("/api/auth", authRoutes);
  app.route("/api/admin/integrations", integrationRoutes);
  app.route("/api/admin/time", timeAdminRoutes);
  app.route("/api/admin/classes", classRoutes);
  app.route("/api/admin", adminRoutes);
  app.route("/api/mass-mailings", massMailingRoutes);
  app.route("/api/public", publicUnsubscribeRoutes);

  // Business modules. Each route file enforces its own permissions (see packages/shared/src/permissions.ts).
  app.route("/api/clients", portalAdminRoutes);
  app.route("/api/portal/bills", portalBillRoutes);
  app.route("/api/clients", clientBillChartRoutes);
  app.route("/api/portal", portalRoutes);
  app.route("/api/clients", clientRoutes);
  app.route("/api/tracking", trackingRoutes);
  app.route("/api/pipeline", pipelineRoutes);
  app.route("/api/microsoft", microsoftRoutes);
  app.route("/api/auto-task-rules", autoTaskRuleRoutes);
  app.route("/api/tasks", taskTimerRoutes);
  app.route("/api/tasks", taskRoutes);
  app.route("/api/evolutions", evolutionRoutes);
  app.route("/api/notifications", notificationRoutes);
  app.route("/api/team/meeting", meetingRoutes);
  app.route("/api/team", teamRoutes);
  app.route("/api/my", myToolsRoutes);
  app.route("/api/accounting/quickbooks", quickbooksRoutes);
  app.route("/api/accounting/client-bills", clientBillRoutes);
  app.route("/api/accounting/time-import", timeImportRoutes);
  app.route("/api/accounting", mailingRoutes);
  app.route("/api/accounting", emailTemplateRoutes);
  app.route("/api/accounting", vendorPaymentRoutes);
  app.route("/api/reports", reportRoutes);
  app.route("/api/accounting", creditNoteRoutes);
  app.route("/api/accounting", invoicingRoutes);
  app.route("/api/accounting", accountingRoutes);
  app.route("/api/hr", hrRoutes);
  app.route("/api/docs", docsRoutes);
  app.route("/api/time", timeRoutes);
  app.route("/api/expenses", expenseRoutes);
  app.route("/api/services", serviceRoutes);
  app.route("/api/directory", directoryRoutes);

  app.onError((err, c) => {
    if (err instanceof ZodError) return c.json({ error: "validation", ...zodIssues(err) }, 400);
    // Database refusals the person can act on (duplicate, still in use, missing field, bad value; a malformed id in the address is a missing record).
    const pg = pgError((err as { code?: string }).code);
    if (pg) {
      const col = (err as { column?: string }).column; // a missing value (23502) names its column
      return c.json({ error: pg.error, message: errorText(pg.error), ...(col ? { field: col.replace(/_([a-z])/g, (_, ch: string) => ch.toUpperCase()) } : {}) }, pg.status);
    }
    console.error(err);
    return c.json({ error: "internal", message: errorText("internal") }, 500);
  });

  // Module routes require a signed-in user and a usable license.
  app.use("/api/modules/*", requireReady, async (c, next) => {
    if (c.get("auth")!.user.kind !== "staff") return c.json({ error: "forbidden" }, 403); // client portal users never reach modules
    const s = license.status();
    if (!s.usable) return c.json({ error: "license", reason: s.reason }, 402);
    await next();
  });

  // ---- Updates (pull model, always manual). The master administrator and holders of admin.updates.install may use these. ----
  const updateStatus = async () => {
    const lic = license.current();
    const target = lic.pinnedVersion;
    const updateAvailable = Boolean(target) && VERSION_RE.test(target) && compareVersions(target, config.version) > 0;
    const run = await updater<UpdaterStatus>("/status");
    const st = license.status();
    return { current: config.version, target, updateAvailable, updater: run, updaterConfigured: Boolean(config.updaterUrl), lastCheckedAt: st.lastOkAt ?? null, checkError: st.lastError ?? null };
  };
  app.get("/api/update/status", requirePermission("admin.updates.install"), async (c) => c.json(await updateStatus()));

  // "Check now": ask the console right away instead of waiting for the hourly check.
  let lastManualCheck = 0;
  app.post("/api/update/check", requirePermission("admin.updates.install"), async (c) => {
    if (Date.now() - lastManualCheck < 5_000) return c.json({ error: "too_many_checks" }, 429);
    lastManualCheck = Date.now();
    await license.check();
    return c.json(await updateStatus());
  });

  app.post("/api/update/apply", requirePermission("admin.updates.install"), async (c) => {
    const a = c.get("auth")!;
    const target = license.current().pinnedVersion;
    if (!VERSION_RE.test(target) || compareVersions(target, config.version) <= 0) return c.json({ error: "no_update" }, 409);
    const res = await updater<{ accepted?: boolean; error?: string }>("/apply", { method: "POST", body: JSON.stringify({ version: target }) });
    if (!res) return c.json({ error: "updater_unreachable" }, 502);
    if (res.accepted) await audit("update.applied", { userId: a.user.id, target, detail: { from: config.version, to: target }, ip: clientIp(c) });
    return c.json(res, res.accepted ? 202 : 409);
  });

  app.all("/api/*", (c) => c.json({ error: "not_found" }, 404));

  // ---- Single-page app: static assets, with index.html fallback for client-side routes ----
  const index = path.resolve(config.webDir, "index.html");
  app.use("/*", serveStatic({ root: config.webDir }));
  app.get("*", (c) => (fs.existsSync(index) ? c.html(fs.readFileSync(index, "utf8")) : c.text("Web app not built (run: npm run build -w @hexa/web)", 503)));
  return app;
}
