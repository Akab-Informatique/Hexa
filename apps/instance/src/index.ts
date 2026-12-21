import { serve } from "@hono/node-server";
import { migrate } from "@hexa/shared/migrate";
import { config } from "./config.ts";
import fs from "node:fs";
import { getSetting, pool, setSetting } from "./db.ts";
import { sniffIcon } from "./lib/siteBrand.ts";
import * as license from "./license.ts";
import { loadModules } from "./modules.ts";
import { buildApp } from "./app.ts";
import { bootstrap } from "./bootstrap.ts";
import { reminderTick } from "./routes/mailing.ts";
import { dueSoonTick } from "./lib/dueSoon.ts";
import { autoTaskTick } from "./lib/autoTasks.ts";
import { refreshContractBilling } from "./lib/contractBilling.ts";
import { quickbooksTick } from "./routes/quickbooks.ts";
import { sharePointTick } from "./lib/billSharePoint.ts";
import { billDigestTick } from "./lib/billMail.ts";
import { massMailTick } from "./lib/massMail.ts";

/** Dev only (never in production): DEV_FAVICON_FILE gives the demo firm its tab icon the first time, without overwriting one the firm set. */
async function devFavicon() {
  const file = process.env.DEV_FAVICON_FILE;
  if (!file || config.isProd || (await getSetting("branding_favicon")) || license.brandingOverride().faviconUrl) return;
  try {
    const data = fs.readFileSync(file);
    const type = sniffIcon(data);
    if (!type || data.length > 256 * 1024) return;
    await setSetting("branding_favicon", { type, b64: data.toString("base64") });
    await license.setBrandingOverride({ ...license.brandingOverride(), faviconUrl: `/api/branding/favicon?v=${Date.now()}` });
  } catch { /* the dev icon is optional */ }
}

/** Dev only (never in production): DEV_INVOICE_LOGO_FILE gives the demo firm its invoice logo when none is set. */
async function devInvoiceLogo() {
  const file = process.env.DEV_INVOICE_LOGO_FILE;
  if (!file || config.isProd || (await getSetting("invoice_logo"))) return;
  try {
    const data = fs.readFileSync(file);
    if (data.length > 1024 * 1024 || data.subarray(1, 4).toString() !== "PNG") return;
    await setSetting("invoice_logo", { type: "image/png", b64: data.toString("base64") });
  } catch { /* the dev logo is optional */ }
}

/** Dev only (never in production): DEV_BILLING_SEED=1 fills the demo firm's empty billing details (the values of its QuickBooks invoice); nothing already set is overwritten. */
async function devBillingSeed() {
  if (process.env.DEV_BILLING_SEED !== "1" || config.isProd) return;
  try {
    const demo: Record<string, string> = { legalName: "Comptabilité A Bezeau", firmAddress: "5 Rue Industrielle\nSaint-Roch-De-L'Achigan QC\nJ0K 3H0", phone: "+1 514 262-1222", email: "info@abezeau.com", gstNumber: "705230027", qstNumber: "1232536281", paymentInstructions: "Veuillez procéder au paiement par virement Interac : info@abezeau.com" };
    const cur = (await getSetting<Record<string, unknown>>("accounting")) ?? {};
    const next = { ...cur };
    for (const [k, v] of Object.entries(demo)) if (!cur[k]) next[k] = v;
    if (JSON.stringify(next) !== JSON.stringify(cur)) await setSetting("accounting", next);
  } catch { /* the dev billing details are optional */ }
}

async function main() {
  console.log(`[hexa] instance v${config.version} starting`);
  const applied = await migrate(pool, config.migrationsDir, "core");
  if (applied.length) console.log(`[migrate] applied: ${applied.join(", ")}`);

  if (config.isProd && config.appSecret.length < 32) throw new Error("APP_SECRET (32+ chars) is required in production");
  await bootstrap();
  await license.loadCached();
  await devFavicon();
  await devInvoiceLogo();
  await devBillingSeed();
  await license.check();
  license.startPeriodicCheck();

  const app = buildApp();
  await loadModules(app);

  serve({ fetch: app.fetch, port: config.port }, (i) => console.log(`[hexa] listening on :${i.port}`));

  // Automatic invoice reminders (off until switched on) are checked every few minutes.
  setInterval(() => void reminderTick().catch((err) => console.error("[reminders]", err)), 5 * 60_000).unref();

  // Tasks the tax follow-up creates by itself (taxes, DAS, payroll, year-end, T4/RL-1): checked at start and every hour.
  void autoTaskTick().catch((err) => console.error("[auto-tasks]", err));
  setInterval(() => void autoTaskTick().catch((err) => console.error("[auto-tasks]", err)), 60 * 60_000).unref();

  // Tasks 48 h from their due date notify the resource person (or the assignees): checked at start and every hour.
  void dueSoonTick().catch((err) => console.error("[due-soon]", err));
  setInterval(() => void dueSoonTick().catch((err) => console.error("[due-soon]", err)), 60 * 60_000).unref();

  // Contract and fixed-fee charges that have come due become to-bill lines (pending approval), once each: checked hourly.
  setInterval(() => void refreshContractBilling().catch((err) => console.error("[contract-billing]", err)), 60 * 60_000).unref();

  // Expired sessions and one-time links are removed (they were only ever ignored): hourly, and at start.
  const purge = () => void Promise.all([
    pool.query("delete from sessions where expires_at < now() or last_seen_at < now() - interval '1 day'"),
    pool.query("delete from password_tokens where expires_at < now() - interval '7 days' or used_at < now() - interval '7 days'"),
  ]).catch((err) => console.error("[purge]", err));
  purge();
  setInterval(purge, 60 * 60_000).unref();

  // Client bills: files and approval sheets to SharePoint (retries with backoff), and the 7:00 digest emails.
  setInterval(() => void sharePointTick().catch((err) => console.error("[bill-sharepoint]", err)), 15 * 60_000).unref();
  setInterval(() => void billDigestTick().catch((err) => console.error("[bill-digest]", err)), 5 * 60_000).unref();

  // Mass emails to clients: sent in the background (batches of 50, a pause between); a restart resumes what was left.
  void massMailTick().catch((err) => console.error("[mass-mail]", err));
  setInterval(() => void massMailTick().catch((err) => console.error("[mass-mail]", err)), 60_000).unref();

  setInterval(() => void quickbooksTick().catch((err) => console.error("[quickbooks]", err)), 15 * 60_000).unref();

  const shutdown = () => {
    void pool.end().finally(() => process.exit(0));
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
