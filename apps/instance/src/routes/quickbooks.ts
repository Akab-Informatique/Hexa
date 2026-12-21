import { Hono } from "hono";
import { z } from "zod";
import { roundCents } from "@hexa/shared/billing";
import { pool } from "../db.ts";
import { audit } from "../auth/access.ts";
import { requirePermission, requireReady, type Env } from "../auth/session.ts";
import { config } from "../config.ts";
import { highestInQb } from "../lib/qbNumber.ts";
import { settings } from "./accounting.ts";
import { allCustomers, authorizeUrl, completeConnect, createCustomer, createItem, customerHash, detectedCodes, disconnect, invoiceBalance, listItems, normName, QB_CALLBACK, qbConn, qbSettings, qbState, taxCodes } from "../lib/quickbooks.ts";
import { loadIntegration, patchIntegration, redirectUri, ServiceError } from "../lib/services.ts";
import { applyBillingEmails, billingEmailPlan } from "../lib/qbBillingEmails.ts";
import { pushPendingPayments, retryPendingSyncs, syncCreditNote, syncInvoice } from "../lib/qbSync.ts";
import { SYNC_MAX, syncBatch } from "../lib/qbVerify.ts";
import { auth, body, isUuid } from "./util.ts";

// QuickBooks Online: connect with the firm's Intuit app, match clients with customers (reviewed first), send invoices
// (sent again = updated, never doubled), and bring payments back so the balances here follow QuickBooks.
export const quickbooksRoutes = new Hono<Env>();
quickbooksRoutes.use("*", requireReady);
quickbooksRoutes.onError((e, c) => {
  if (e instanceof ServiceError) return c.json({ error: e.code, detail: e.detail }, e.status as 400);
  throw e;
});
const ADMIN = requirePermission("admin.integrations.manage");
const SEE = requirePermission("admin.integrations.view", "admin.integrations.manage", "accounting.invoices.view", "accounting.invoices.manage");
const BILL = requirePermission("accounting.invoices.manage");

quickbooksRoutes.get("/status", SEE, async (c) => {
  const conn = await qbConn();
  const m = await loadIntegration("quickbooks");
  const counts = (await pool.query("select count(*) filter (where quickbooks_id is not null)::int as linked, count(*)::int as total from clients where status <> 'inactive'")).rows[0];
  const st = await qbSettings();
  const items = (await pool.query("select count(*)::int as n, max(synced_at) as at from quickbooks_items")).rows[0];
  return c.json({
    defaultItemId: st.defaultItemId || null, adminFeeItemId: st.adminFeeItemId || null, timeItemId: st.timeItemId || null, taxT1ItemId: st.taxT1ItemId || null, taxT2ItemId: st.taxT2ItemId || null, exemptTaxCodeId: st.exemptTaxCodeId || null, taxAuto: st.taxAuto, pushAt: st.pushAt, sync: st.sync, items: items.n, itemsSyncedAt: items.at ?? null,
    configured: Boolean(conn), connected: Boolean(conn?.connected), needsReauth: conn?.needsReauth ?? false, environment: conn?.environment ?? "sandbox", realmId: m.config.realmId ?? null, taxCodeId: m.config.taxCodeId ?? null,
    connectedAt: m.config.connectedAt ?? null, lastPull: m.config.lastPull ?? null, autoSync: m.config.autoSync === "1", redirectUri: config.publicUrl ? redirectUri(QB_CALLBACK) : null, linkedClients: counts.linked, clients: counts.total,
  });
});

quickbooksRoutes.get("/connect", ADMIN, async (c) => c.json({ url: await authorizeUrl(auth(c).user.id) }));

/** The return trip from Intuit (code and company id). */
quickbooksRoutes.get("/callback", ADMIN, async (c) => {
  const back = (q: string) => c.redirect(`/admin/integrations/quickbooks?${q}`);
  const code = c.req.query("code"), realm = c.req.query("realmId");
  if (c.req.query("error")) return back(`error=${encodeURIComponent(c.req.query("error")!)}`);
  if (!code || !realm || !/^\d{6,25}$/.test(realm) || qbState.read(c.req.query("state") ?? "") !== auth(c).user.id) return back("error=state");
  try {
    await completeConnect(code, realm);
    await audit("quickbooks.connected", { userId: auth(c).user.id, target: realm });
    return back("connected=1");
  } catch (e) { return back(`error=${encodeURIComponent(e instanceof ServiceError ? e.code : "failed")}`); }
});

quickbooksRoutes.post("/disconnect", ADMIN, async (c) => {
  await disconnect();
  await audit("quickbooks.disconnected", { userId: auth(c).user.id });
  return c.json({ ok: true });
});

/** Highest invoice / credit note numbers found in QuickBooks (same prefix, purely numeric), so the portal numbering can be moved after them. */
quickbooksRoutes.get("/numbering", ADMIN, async (c) => {
  const s = await settings();
  const h = await highestInQb(s.invoicePrefix, s.creditPrefix);
  return c.json({ invoice: { max: h.invoice, suggested: h.invoice + 1 }, credit: { max: h.credit, suggested: h.credit + 1 } });
});

/** The company's tax codes, to pick the GST/QST one for the integration ("Tax code id"). */
quickbooksRoutes.get("/tax-codes", ADMIN, async (c) => c.json({ rows: await taxCodes(), detected: await detectedCodes(true) }));

// A QuickBooks id is a short run of letters, digits, dash or underscore: nothing else is ever stored or sent back to QuickBooks.
const QbId = z.string().trim().regex(/^[A-Za-z0-9_-]{1,30}$/);
quickbooksRoutes.put("/settings", ADMIN, async (c) => {
  const d = await body(c, z.object({
    autoSync: z.boolean().optional(), defaultItemId: QbId.or(z.literal("")).optional(), adminFeeItemId: QbId.or(z.literal("")).optional(), timeItemId: QbId.or(z.literal("")).optional(), taxT1ItemId: QbId.or(z.literal("")).optional(), taxT2ItemId: QbId.or(z.literal("")).optional(), taxCodeId: QbId.or(z.literal("")).optional(), exemptTaxCodeId: QbId.or(z.literal("")).optional(), taxAuto: z.boolean().optional(),
    pushAt: z.enum(["send", "creation"]).optional(),
    sync: z.object({ customers: z.boolean(), invoices: z.boolean(), creditMemos: z.boolean(), payments: z.boolean() }).partial().optional(),
  }).strict());
  const f = (b: boolean) => (b ? "1" : "0");
  const cfg: Record<string, string> = {};
  if (d.autoSync !== undefined) cfg.autoSync = f(d.autoSync);
  if (d.defaultItemId !== undefined) cfg.defaultItemId = d.defaultItemId;
  if (d.adminFeeItemId !== undefined) cfg.adminFeeItemId = d.adminFeeItemId;
  if (d.timeItemId !== undefined) cfg.timeItemId = d.timeItemId;
  if (d.taxT1ItemId !== undefined) cfg.taxT1ItemId = d.taxT1ItemId;
  if (d.taxT2ItemId !== undefined) cfg.taxT2ItemId = d.taxT2ItemId;
  if (d.taxCodeId !== undefined) cfg.taxCodeId = d.taxCodeId;
  if (d.exemptTaxCodeId !== undefined) cfg.exemptTaxCodeId = d.exemptTaxCodeId;
  if (d.taxAuto !== undefined) cfg.taxAuto = f(d.taxAuto);
  if (d.pushAt !== undefined) cfg.pushAt = d.pushAt;
  if (d.sync?.customers !== undefined) cfg.syncCustomers = f(d.sync.customers);
  if (d.sync?.invoices !== undefined) cfg.syncInvoices = f(d.sync.invoices);
  if (d.sync?.creditMemos !== undefined) cfg.syncCreditMemos = f(d.sync.creditMemos);
  if (d.sync?.payments !== undefined) cfg.syncPayments = f(d.sync.payments);
  await patchIntegration("quickbooks", { config: cfg });
  await audit("quickbooks.settings", { userId: auth(c).user.id, detail: cfg });
  return c.json({ ok: true });
});

// ------------------------------------------------------------------ Items (what a line is sold under in QuickBooks)
/** Pulls the QuickBooks item list into our copy (pick lists). Items that are gone there are dropped here. */
quickbooksRoutes.post("/items/sync", ADMIN, async (c) => {
  const items = await listItems();
  const ids = items.map((x) => x.Id);
  for (const x of items) {
    await pool.query(
      `insert into quickbooks_items (id, name, type, active, sku, synced_at) values ($1,$2,$3,$4,$5,now())
       on conflict (id) do update set name = excluded.name, type = excluded.type, active = excluded.active, sku = excluded.sku, synced_at = now()`,
      [x.Id, String(x.Name ?? "").slice(0, 200), String(x.Type ?? "").slice(0, 40), x.Active !== false, String(x.Sku ?? "").slice(0, 100)]);
  }
  await pool.query("delete from quickbooks_items where not (id = any($1::text[]))", [ids]);
  await audit("quickbooks.items_synced", { userId: auth(c).user.id, detail: { count: items.length } });
  return c.json({ count: items.length });
});

/** The cached items (active, sellable kinds) and the services with the item each one is mapped to. */
quickbooksRoutes.get("/items", ADMIN, async (c) => {
  const items = (await pool.query("select id, name, type, active, sku from quickbooks_items where active and type in ('Service','NonInventory','Inventory','') order by lower(name)")).rows;
  const services = (await pool.query("select id, name, kind, active, qb_item_id from services order by active desc, lower(name)")).rows;
  return c.json({ items, services: services.map((x) => ({ id: x.id, name: x.name, kind: x.kind, active: x.active, itemId: x.qb_item_id })) });
});

/** Maps a service to a QuickBooks item (or clears it). The item must be in our copy of the list, so no stray id gets in. */
quickbooksRoutes.put("/items/map", ADMIN, async (c) => {
  const d = await body(c, z.object({ serviceId: z.string().uuid(), itemId: QbId.nullable() }).strict());
  if (d.itemId && !(await pool.query("select 1 from quickbooks_items where id = $1", [d.itemId])).rowCount) throw new ServiceError(404, "item_not_found");
  const r = await pool.query("update services set qb_item_id = $2 where id = $1 returning name", [d.serviceId, d.itemId]);
  if (!r.rowCount) throw new ServiceError(404, "not_found");
  await audit("quickbooks.item_mapped", { userId: auth(c).user.id, target: r.rows[0].name, detail: { itemId: d.itemId } });
  return c.json({ ok: true });
});

/** Creates the item in QuickBooks when it is missing (an existing one of the same name is used, never doubled); optionally maps a service to it. */
quickbooksRoutes.post("/items/create", ADMIN, async (c) => {
  const d = await body(c, z.object({ name: z.string().trim().min(1).max(100), serviceId: z.string().uuid().optional() }).strict());
  const it = await createItem(d.name);
  await pool.query(
    `insert into quickbooks_items (id, name, type, active, sku, synced_at) values ($1,$2,$3,true,$4,now())
     on conflict (id) do update set name = excluded.name, type = excluded.type, active = excluded.active, sku = excluded.sku, synced_at = now()`,
    [it.Id, String(it.Name).slice(0, 200), String(it.Type ?? "Service").slice(0, 40), String(it.Sku ?? "").slice(0, 100)]);
  if (d.serviceId) await pool.query("update services set qb_item_id = $2 where id = $1", [d.serviceId, it.Id]);
  await audit("quickbooks.item_created", { userId: auth(c).user.id, target: it.Name, detail: { itemId: it.Id, serviceId: d.serviceId ?? null } });
  return c.json({ id: it.Id, name: it.Name });
});

// ------------------------------------------------------------------ Clients and customers (reviewed, then applied)
quickbooksRoutes.get("/customers/plan", ADMIN, async (c) => {
  const customers = await allCustomers();
  const byName = new Map(customers.map((x) => [normName(x.DisplayName), x]));
  const clients = (await pool.query("select id, name, quickbooks_id from clients where status <> 'inactive' order by lower(name)")).rows;
  const taken = new Set(clients.filter((x) => x.quickbooks_id).map((x) => x.quickbooks_id as string));
  return c.json({
    rows: clients.map((cl) => {
      if (cl.quickbooks_id) return { clientId: cl.id, name: cl.name, action: "linked", customer: customers.find((x) => x.Id === cl.quickbooks_id) ?? { Id: cl.quickbooks_id, DisplayName: "?" } };
      const m = byName.get(normName(cl.name));
      return m && !taken.has(m.Id) ? { clientId: cl.id, name: cl.name, action: "link", customer: m } : { clientId: cl.id, name: cl.name, action: "create", customer: null };
    }),
  });
});

quickbooksRoutes.post("/customers/sync", ADMIN, async (c) => {
  const d = await body(c, z.object({ clientIds: z.array(z.string().uuid()).min(1).max(500) }));
  const customers = await allCustomers();
  const byName = new Map(customers.map((x) => [normName(x.DisplayName), x]));
  let linked = 0, created = 0;
  const errors: { name: string; error: string }[] = [];
  for (const id of d.clientIds) {
    const cl = (await pool.query("select * from clients where id = $1", [id])).rows[0];
    if (!cl || cl.quickbooks_id) continue;
    try {
      let cu = byName.get(normName(cl.name));
      if (cu && (await pool.query("select 1 from clients where quickbooks_id = $1", [cu.Id])).rowCount) cu = undefined; // already tied to another client
      if (cu) linked++;
      else { cu = await createCustomer({ name: cl.name, email: cl.billing_email || cl.email, address: cl.address, city: cl.city, province: cl.province, postalCode: cl.postal_code, phone: cl.phone }); created++; }
      await pool.query("update clients set quickbooks_id = $2, qb_synced_at = now(), qb_sync_hash = $3 where id = $1", [id, cu.Id, customerHash({ email: cl.billing_email || cl.email, address: cl.address, city: cl.city, province: cl.province, postalCode: cl.postal_code, phone: cl.phone })]);
    } catch (e) { errors.push({ name: cl.name, error: e instanceof ServiceError ? `${e.code}${e.detail ? `: ${e.detail}` : ""}` : "failed" }); }
  }
  await audit("quickbooks.customers", { userId: auth(c).user.id, detail: { linked, created, errors: errors.length } });
  await patchIntegration("quickbooks", { config: { lastCustomerSync: new Date().toISOString() } });
  return c.json({ linked, created, errors });
});

// Billing emails: read from QuickBooks, reviewed in the portal, then copied only for the clients chosen.
quickbooksRoutes.get("/billing-emails", ADMIN, async (c) => c.json(await billingEmailPlan()));
quickbooksRoutes.post("/billing-emails/apply", ADMIN, async (c) => {
  const d = await body(c, z.object({ clientIds: z.array(z.string().uuid()).min(1).max(500) }));
  return c.json(await applyBillingEmails(d.clientIds, auth(c).user.id));
});

// ------------------------------------------------------------------ Invoices out, payments back
const sending = new Set<string>();
quickbooksRoutes.post("/invoices/:id", BILL, async (c) => {
  const id = c.req.param("id");
  if (!isUuid(id)) throw new ServiceError(404, "not_found");
  if (sending.has(id)) throw new ServiceError(409, "already_sending"); // a double click never races itself
  sending.add(id);
  try { return c.json(await syncInvoice(id, auth(c).user.id)); } finally { sending.delete(id); }
});

/**
 * The "Sync" button: per invoice (or credit note) shows whether QuickBooks has it (read-only check of id, number, total) and sends
 * again what is missing or in error. Statuses: synced | error | pending | off. At most 200 documents per call.
 */
const SyncBody = z.object({ kind: z.enum(["invoice", "credit_note"]).default("invoice"), invoiceIds: z.array(z.string().uuid()).max(SYNC_MAX).optional(), resend: z.boolean().optional() });
let syncing = false;
quickbooksRoutes.post("/sync-invoices", BILL, async (c) => {
  const b = await body(c, SyncBody);
  if (syncing) throw new ServiceError(409, "already_sending");
  syncing = true;
  try {
    const r = await syncBatch(b.kind, b.invoiceIds, auth(c).user.id, b.resend === true);
    const count = (s: string) => r.results.filter((x) => x.status === s).length;
    const summary = { synced: count("synced"), error: count("error"), pending: count("pending"), off: count("off") };
    await audit("quickbooks.sync_batch", { userId: auth(c).user.id, detail: { kind: b.kind, ...summary } });
    return c.json({ ...r, summary });
  } finally { syncing = false; }
});

/** A payment entered in QuickBooks becomes a payment here (the difference between the two balances). */
export async function pullPayments(userId: string | null): Promise<{ checked: number; recorded: number; cents: number; errors: number; skipped?: string }> {
  if (!(await qbSettings()).sync.payments) return { checked: 0, recorded: 0, cents: 0, errors: 0, skipped: "sync_off" };
  // Not an invoice that waits for a deleted payment of ours to be voided in QuickBooks (its balance there is still lower: that is not a new payment).
  const rows = (await pool.query(
    `select i.id, i.total, i.number, coalesce((select sum(p.amount_cents) from invoice_payments p where p.invoice_id = i.id), 0) as paid_cents, i.quickbooks_id
       from invoices i where i.status = 'sent' and i.quickbooks_id is not null
        and not exists (select 1 from quickbooks_pending_voids v where v.invoice_id = i.id)`)).rows;
  let recorded = 0, cents = 0, errors = 0;
  for (const i of rows) {
    try {
      const qb = await invoiceBalance(i.quickbooks_id);
      if (!qb) continue;
      const ours = Math.round(Number(i.total) * 100) - Number(i.paid_cents);
      const theirs = Math.round(qb.balance * 100);
      if (ours > 0 && theirs < ours) {
        const diff = ours - theirs;
        await pool.query("insert into invoice_payments (invoice_id, amount_cents, method, reference, note, created_by) values ($1,$2,'quickbooks',$3,'brought from QuickBooks',$4)", [i.id, diff, i.quickbooks_id, userId]);
        if (theirs === 0) await pool.query("update invoices set status = 'paid', paid_at = now() where id = $1", [i.id]);
        recorded++; cents += diff;
      }
    } catch (err) { errors++; console.error("[quickbooks] pull", i.number, err instanceof ServiceError ? err.code : err); }
  }
  await patchIntegration("quickbooks", { config: { lastPull: new Date().toISOString() } });
  return { checked: rows.length, recorded, cents, errors };
}

quickbooksRoutes.post("/payments/pull", BILL, async (c) => {
  const r = await pullPayments(auth(c).user.id);
  await audit("quickbooks.payments_pulled", { userId: auth(c).user.id, detail: r });
  return c.json({ ...r, amount: roundCents(r.cents / 100) });
});

/** Payments recorded here that did not reach QuickBooks yet (offline, switched off, invoice sent later): pushed now. Never twice. */
quickbooksRoutes.post("/payments/push", BILL, async (c) => {
  const r = await pushPendingPayments(auth(c).user.id);
  await audit("quickbooks.payments_pushed", { userId: auth(c).user.id, detail: r });
  return c.json(r);
});

/** A credit note (re)sent to QuickBooks by hand: the "Retry" button. */
quickbooksRoutes.post("/credit-notes/:id", BILL, async (c) => {
  const id = c.req.param("id");
  if (!isUuid(id)) throw new ServiceError(404, "not_found");
  return c.json(await syncCreditNote(id, auth(c).user.id));
});

/** Every 15 minutes when connected: documents still waiting are pushed; payments are pulled when automatic sync is on. */
export async function quickbooksTick(): Promise<void> {
  const conn = await qbConn();
  if (!conn?.connected || conn.needsReauth) return;
  await retryPendingSyncs();
  if ((await loadIntegration("quickbooks")).config.autoSync !== "1") return;
  await pullPayments(null); // honours the payment sync switch itself
}
