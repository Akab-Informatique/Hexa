import { createHash, randomUUID } from "node:crypto";
import { roundCents } from "@hexa/shared/billing";
import { config } from "../config.ts";
import { readState, signState } from "./oauthState.ts";
import { http, loadIntegration, patchIntegration, redirectUri, ServiceError, URLS } from "./services.ts";

// QuickBooks Online through the firm's own Intuit app (OAuth 2.0 authorization code). Access tokens last an hour and are
// refreshed on demand; Intuit rotates the refresh token on every refresh, so the new one is always kept.
export const QB_CALLBACK = "/api/accounting/quickbooks/callback";
const SCOPE = "com.intuit.quickbooks.accounting";
export const qbState = { sign: (userId: string) => signState("qb", userId), read: (state: string) => readState("qb", state) };

export interface QbConn { environment: string; clientId: string; clientSecret: string; realmId: string | null; connected: boolean; needsReauth: boolean }

export async function qbConn(): Promise<QbConn | null> {
  const m = await loadIntegration("quickbooks");
  if (!m.enabled || !m.config.clientId || !m.secrets.clientSecret) return null;
  return { environment: m.config.environment || "sandbox", clientId: m.config.clientId, clientSecret: m.secrets.clientSecret, realmId: m.config.realmId || null, connected: Boolean(m.secrets.qbRefresh && m.config.realmId), needsReauth: m.config.qbNeedsReauth === "1" };
}

export async function authorizeUrl(userId: string): Promise<string> {
  const c = await qbConn();
  if (!c) throw new ServiceError(409, "quickbooks_not_configured");
  if (!config.publicUrl) throw new ServiceError(409, "public_url_missing");
  const q = new URLSearchParams({ client_id: c.clientId, scope: SCOPE, redirect_uri: redirectUri(QB_CALLBACK), response_type: "code", state: qbState.sign(userId) });
  return `${URLS.intuitAuth()}?${q}`;
}

interface Tokens { access_token: string; refresh_token: string; expires_in: number }
async function tokenCall(c: QbConn, params: Record<string, string>): Promise<Tokens> {
  const res = await http(URLS.intuitToken(), {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json", authorization: `Basic ${Buffer.from(`${c.clientId}:${c.clientSecret}`).toString("base64")}` },
    body: new URLSearchParams(params),
  });
  const j = (await res.json().catch(() => null)) as (Tokens & { error?: string }) | null;
  if (!res.ok || !j?.access_token) throw new ServiceError(res.status === 400 || res.status === 401 ? 401 : 502, j?.error === "invalid_grant" ? "qb_reauth" : "intuit_refused", j?.error);
  return j;
}

async function storeTokens(t: Tokens, extra: Record<string, string> = {}) {
  await patchIntegration("quickbooks", { secrets: { qbAccess: t.access_token, qbRefresh: t.refresh_token, qbExpires: String(Date.now() + t.expires_in * 1000) }, config: { qbNeedsReauth: "0", ...extra } });
}

/** Finishes the connection: the code and the company (realm) id come back from Intuit. */
export async function completeConnect(code: string, realmId: string): Promise<void> {
  const c = await qbConn();
  if (!c) throw new ServiceError(409, "quickbooks_not_configured");
  const t = await tokenCall(c, { grant_type: "authorization_code", code, redirect_uri: redirectUri(QB_CALLBACK) });
  await storeTokens(t, { realmId, connectedAt: new Date().toISOString() });
}

/** Disconnect: the tokens are revoked at Intuit (best effort) and then wiped here. */
export async function disconnect(): Promise<void> {
  const m = await loadIntegration("quickbooks");
  const c = await qbConn();
  const tok = m.secrets.qbRefresh;
  if (c && tok) {
    try { await http(URLS.intuitRevoke(), { method: "POST", headers: { "content-type": "application/json", accept: "application/json", authorization: `Basic ${Buffer.from(`${c.clientId}:${c.clientSecret}`).toString("base64")}` }, body: JSON.stringify({ token: tok }) }, 10_000); }
    catch { /* Intuit unreachable: the tokens are still wiped here and expire on their own. */ }
  }
  await patchIntegration("quickbooks", {}, ["qbAccess", "qbRefresh", "qbExpires", "realmId", "connectedAt", "qbNeedsReauth", "itemId", "lastPull", "lastCustomerSync"]);
}

// ---- pure helpers (unit-tested)
/** The access token is good if it has more than a minute left. */
export const tokenFresh = (expires: string | number | undefined, now = Date.now()) => Number(expires) > now + 60_000;
/** Retry on throttling (429), Intuit trouble (500 to 504); never on other 4xx. */
export const retryable = (status: number) => status === 429 || (status >= 500 && status <= 504);
/** Wait before retry n (0-based): Retry-After (seconds, capped at 10 s) when given, else 0.5 s, 1 s, 2 s plus jitter. */
export const backoffMs = (attempt: number, retryAfter?: string | null, rand = Math.random()) => {
  const ra = Number(retryAfter);
  if (retryAfter && Number.isFinite(ra) && ra >= 0) return Math.min(ra, 10) * 1000;
  return 500 * 2 ** attempt + Math.floor(rand * 250);
};
export const MAX_ATTEMPTS = 4;
/** Escapes a value for a QuickBooks query string literal (backslash first, then the quote). */
export const qEscape = (s: string) => s.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
/** QuickBooks refuses colons, tabs and line breaks in names and caps them at 100 characters. */
export const cleanName = (s: string) => s.replace(/[:\t\r\n]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 100);
/** The same invoice content always gives the same request id, so a retried or doubled send is answered with the first result. */
export const requestIdFor = (kind: string, key: string, body: unknown) => createHash("sha256").update(`${kind}|${key}|${JSON.stringify(body)}`).digest("hex").slice(0, 40);
export const money = (qty: number, price: number) => roundCents(qty * price);
/** Intuit error (HTTP status + Fault) to a stable code. Missing objects come back as 400 + code 610, not 404. */
export function faultCode(status: number, f?: { code?: string }): string {
  const code = f?.code;
  if (code === "6240") return "qb_duplicate";
  if (code === "610" || status === 404) return "not_found";
  if (code === "5010") return "qb_stale";
  if (status === 401 || code === "3200" || code === "100") return "qb_auth";
  if (status === 429 || code === "3001") return "qb_throttled";
  if (status === 400 || status === 403) return "qb_validation";
  return "quickbooks_error";
}

// One refresh at a time: Intuit rotates the refresh token, so two parallel refreshes would burn it and force a reconnect.
let refreshing: Promise<string> | null = null;

async function access(force = false, failedToken?: string): Promise<{ token: string; conn: QbConn }> {
  const conn = await qbConn();
  if (!conn) throw new ServiceError(409, "quickbooks_not_configured");
  const m = await loadIntegration("quickbooks");
  if (!conn.connected || !m.secrets.qbRefresh) throw new ServiceError(409, "quickbooks_not_connected");
  if (m.config.qbNeedsReauth === "1") throw new ServiceError(401, "qb_reauth");
  // Fresh, and not the one that just got a 401 (another call may already have renewed it).
  if (m.secrets.qbAccess && tokenFresh(m.secrets.qbExpires) && (!force || m.secrets.qbAccess !== failedToken)) return { token: m.secrets.qbAccess, conn };
  if (!refreshing) {
    const refresh = m.secrets.qbRefresh;
    refreshing = (async () => {
      try {
        const t = await tokenCall(conn, { grant_type: "refresh_token", refresh_token: refresh });
        await storeTokens(t);
        return t.access_token;
      } catch (e) {
        if (e instanceof ServiceError && e.code === "qb_reauth") await patchIntegration("quickbooks", { config: { qbNeedsReauth: "1" } });
        throw e;
      } finally { refreshing = null; }
    })();
  }
  return { token: await refreshing, conn };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * One call to the accounting API (JSON in and out). A 401 gets one retry with a fresh token; throttling and 5xx are retried
 * with backoff. Every POST carries a requestid (same on each retry), so a retry never creates a second object.
 */
export async function qbo<T = any>(method: "GET" | "POST", path: string, payload?: unknown, requestId?: string): Promise<T> {
  const rid = method === "POST" ? (requestId ?? randomUUID()) : null;
  let refreshed = false, token: string | undefined;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const a = await access(refreshed, token);
    token = a.token;
    const url = `${URLS.qbo(a.conn.environment)}/v3/company/${encodeURIComponent(a.conn.realmId!)}${path}${path.includes("?") ? "&" : "?"}minorversion=75${rid ? `&requestid=${rid}` : ""}`;
    let res: Response;
    try { res = await http(url, { method, headers: { authorization: `Bearer ${token}`, accept: "application/json", ...(payload ? { "content-type": "application/json" } : {}) }, body: payload ? JSON.stringify(payload) : undefined }, 30_000); }
    catch (e) { if (attempt < MAX_ATTEMPTS - 1) { await sleep(backoffMs(attempt)); continue; } throw e; }
    if (res.status === 401 && !refreshed) { refreshed = true; attempt--; continue; }
    if (retryable(res.status) && attempt < MAX_ATTEMPTS - 1) { await sleep(backoffMs(attempt, res.headers.get("retry-after"))); continue; }
    const j = (await res.json().catch(() => null)) as any;
    if (!res.ok) {
      const f = j?.Fault?.Error?.[0];
      const code = faultCode(res.status, f);
      console.error(`[quickbooks] ${method} ${path.split("?")[0]} -> ${res.status} ${code}${f?.code ? ` (${f.code})` : ""}`);
      throw new ServiceError(code === "qb_auth" ? 401 : code === "not_found" ? 404 : code === "qb_validation" ? 422 : 502, code, f ? `${f.Message}${f.Detail ? `: ${f.Detail}` : ""}`.slice(0, 300) : `HTTP ${res.status}`);
    }
    return j as T;
  }
  throw new ServiceError(502, "quickbooks_error", "retries exhausted");
}

const q = qEscape;
export const qboQuery = async <T = any>(sql: string): Promise<T[]> => {
  const j = await qbo<{ QueryResponse?: Record<string, T[]> }>("GET", `/query?query=${encodeURIComponent(sql)}`);
  const resp = j.QueryResponse ?? {};
  return (Object.values(resp).find(Array.isArray) as T[] | undefined) ?? [];
};

export const normName = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/\b(inc|ltee|ltd|corp|enr|senc|s\.e\.n\.c)\b\.?/g, "").replace(/[^a-z0-9]+/g, " ").trim();

export interface QbCustomer { Id: string; DisplayName: string; SyncToken?: string }
export async function allCustomers(): Promise<QbCustomer[]> {
  const out: QbCustomer[] = [];
  for (let start = 1; start < 5000; start += 1000) {
    const page = await qboQuery<QbCustomer>(`select Id, DisplayName, SyncToken from Customer where Active in (true, false) startposition ${start} maxresults 1000`);
    out.push(...page);
    if (page.length < 1000) break;
  }
  return out;
}

export interface QbCustomerEmail { Id: string; DisplayName: string; PrimaryEmailAddr?: { Address?: string } }
/** Every QuickBooks customer (active or not) with its email, read in pages: one request per 1000 customers, not one per client. */
export async function allCustomerEmails(): Promise<QbCustomerEmail[]> {
  const out: QbCustomerEmail[] = [];
  for (let start = 1; start < 20000; start += 1000) {
    const page = await qboQuery<QbCustomerEmail>(`select Id, DisplayName, PrimaryEmailAddr from Customer where Active in (true, false) startposition ${start} maxresults 1000`);
    out.push(...page);
    if (page.length < 1000) break;
  }
  return out;
}

export async function createCustomer(c: { name: string; email?: string; address?: string; city?: string; province?: string; postalCode?: string; phone?: string }): Promise<QbCustomer> {
  const name = cleanName(c.name);
  const body = { DisplayName: name, ...customerFields(c) };
  try { return (await qbo<{ Customer: QbCustomer }>("POST", "/customer", body, requestIdFor("customer", name, body))).Customer; }
  catch (e) {
    // The name exists already (a duplicate): use that customer rather than failing.
    if (e instanceof ServiceError && e.code === "qb_duplicate") { const f = await qboQuery<QbCustomer>(`select Id, DisplayName, SyncToken from Customer where DisplayName = '${q(name)}'`); if (f[0]) return f[0]; }
    throw e;
  }
}

/** The service item invoice lines are sold under (made once: it needs an income account). */
export async function serviceItemId(): Promise<string> {
  const m = await loadIntegration("quickbooks");
  if (m.config.itemId) return m.config.itemId;
  let item = (await qboQuery<{ Id: string }>("select Id from Item where Name = 'Services' and Type = 'Service'"))[0];
  if (!item) {
    const acct = (await qboQuery<{ Id: string }>("select Id from Account where AccountType = 'Income' maxresults 1"))[0];
    if (!acct) throw new ServiceError(409, "qb_no_income_account");
    item = (await qbo<{ Item: { Id: string } }>("POST", "/item", { Name: "Services", Type: "Service", IncomeAccountRef: { value: acct.Id } })).Item;
  }
  await patchIntegration("quickbooks", { config: { itemId: item.Id } });
  return item.Id;
}

// ---------------------------------------------------------------- Settings (integration config, all strings)
export interface QbSettings {
  defaultItemId: string; adminFeeItemId: string; timeItemId: string; taxT1ItemId: string; taxT2ItemId: string; taxCodeId: string; exemptTaxCodeId: string; taxAuto: boolean; pushAt: "send" | "creation"; autoSync: boolean;
  sync: { customers: boolean; invoices: boolean; creditMemos: boolean; payments: boolean };
}
const on = (v: string | undefined) => v !== "0"; // every sync part is on unless switched off
/** The QuickBooks integration config read into typed settings with their defaults (pure, unit-tested). */
export function parseSettings(c: Record<string, string>): QbSettings {
  return {
    defaultItemId: (c.defaultItemId ?? "").trim(), adminFeeItemId: (c.adminFeeItemId ?? "").trim(), timeItemId: (c.timeItemId ?? "").trim(), taxT1ItemId: (c.taxT1ItemId ?? "").trim(), taxT2ItemId: (c.taxT2ItemId ?? "").trim(), taxCodeId: (c.taxCodeId ?? "").trim(), exemptTaxCodeId: (c.exemptTaxCodeId ?? "").trim(), taxAuto: c.taxAuto === "1",
    pushAt: c.pushAt === "creation" ? "creation" : "send", autoSync: c.autoSync === "1",
    sync: { customers: on(c.syncCustomers), invoices: on(c.syncInvoices), creditMemos: on(c.syncCreditMemos), payments: on(c.syncPayments) },
  };
}
export const qbSettings = async (): Promise<QbSettings> => parseSettings((await loadIntegration("quickbooks")).config);

// ---------------------------------------------------------------- Tax codes
export interface RawTaxCode { Id: string; Name: string; Active?: boolean; Taxable?: boolean }
/**
 * Finds the GST/QST (taxable) and the exempt tax code by their names (and QuickBooks' own Taxable flag), like the reference
 * portal: purchase-only codes (meals, 50 %) are never picked; a Quebec code wins over others. Pure, unit-tested.
 */
export function detectTaxCodes(codes: RawTaxCode[]): { taxable: string | null; exempt: string | null } {
  const live = codes.filter((c) => c.Active !== false);
  const both = /(tps|gst|hst).*(tvq|qst)|(tvq|qst).*(tps|gst)/i;
  const bad = /repas|meal|50\s*%|achat|purchase/i;
  const rank = (c: RawTaxCode) => (bad.test(c.Name) ? 2 : 0) + (/(^|[^a-z])qc([^a-z]|$)|qu[ée]bec/i.test(c.Name) ? 0 : 1);
  const taxable = live.filter((c) => c.Taxable !== false && both.test(c.Name)).sort((a, b) => rank(a) - rank(b))[0]?.Id ?? null;
  const names = [/exon|exempt/i, /d[ée]tax|zero|z[ée]ro/i, /^non$/i, /aucune|no tax/i, /out of scope/i];
  let exempt: string | null = null;
  for (const re of names) { const hit = live.find((c) => c.Taxable !== true && !both.test(c.Name) && re.test(c.Name)); if (hit) { exempt = hit.Id; break; } }
  exempt ??= live.find((c) => c.Taxable === false && !both.test(c.Name) && !bad.test(c.Name))?.Id ?? null;
  return { taxable, exempt };
}

/** QuickBooks tax codes (id and name), so the firm can pick the GST/QST one. */
export const taxCodes = () => qboQuery<RawTaxCode>("select Id, Name, Active, Taxable from TaxCode maxresults 200");
let codesSeen: { at: number; v: { taxable: string | null; exempt: string | null } } | null = null;
/** The detected codes, read at most every 10 minutes; unreadable = nothing detected (the push still works with what is configured). */
export async function detectedCodes(force = false): Promise<{ taxable: string | null; exempt: string | null }> {
  if (!force && codesSeen && Date.now() - codesSeen.at < 600_000) return codesSeen.v;
  const v = await taxCodes().then(detectTaxCodes).catch(() => ({ taxable: null, exempt: null }));
  codesSeen = { at: Date.now(), v };
  return v;
}

/** After a push: QuickBooks' own tax total against the portal's. Only meaningful when QuickBooks computed the tax (a tax code was used). */
export function taxCheck(qbTax: number | null | undefined, hexaTax: number, codeUsed: boolean): { total: number | null; mismatch: boolean } {
  if (!codeUsed) return { total: null, mismatch: false };
  const total = roundCents(Number(qbTax ?? 0) || 0);
  return { total, mismatch: Math.abs(total - roundCents(hexaTax)) > 0.005 };
}

// ---------------------------------------------------------------- Items
export interface QbItem { Id: string; Name: string; Type?: string; Active?: boolean; Sku?: string }
export async function listItems(): Promise<QbItem[]> {
  const out: QbItem[] = [];
  for (let start = 1; start < 5000; start += 1000) {
    const page = await qboQuery<QbItem>(`select Id, Name, Type, Active, Sku from Item where Active in (true, false) startposition ${start} maxresults 1000`);
    out.push(...page);
    if (page.length < 1000) break;
  }
  return out;
}

/** A Service item on the first income account: found by name when it exists already (never doubled). */
export async function createItem(rawName: string): Promise<QbItem> {
  const name = cleanName(rawName);
  if (!name) throw new ServiceError(400, "name_required");
  const found = (await qboQuery<QbItem>(`select Id, Name, Type, Active, Sku from Item where Name = '${q(name)}'`))[0];
  if (found) return found;
  const acct = (await qboQuery<{ Id: string }>("select Id from Account where AccountType = 'Income' maxresults 1"))[0];
  if (!acct) throw new ServiceError(409, "qb_no_income_account");
  const body = { Name: name, Type: "Service", IncomeAccountRef: { value: acct.Id } };
  return (await qbo<{ Item: QbItem }>("POST", "/item", body, requestIdFor("item", name, body))).Item;
}

// ---------------------------------------------------------------- Documents
export interface DocLine { description: string; quantity: number; unitPrice: number; itemId?: string | null; taxable?: boolean }
export interface DocTotals { gst: number; qst: number; gstRate: number; qstRate: number }
/**
 * QuickBooks lines of a document (pure, unit-tested). Each line is sold under its mapped item, else the default one.
 * With a tax code the lines carry it (a non-taxable line carries the exempt code when there is one) and QuickBooks computes
 * the tax; without one, GST/QST go as their own lines so the total still equals the portal's.
 */
export function buildLines(lines: DocLine[], t: DocTotals, o: { defaultItem: string; taxCode: string; exemptCode: string }) {
  const line = (description: string, qty: number, price: number, item: string, code: string) => ({ Amount: money(qty, price), DetailType: "SalesItemLineDetail", Description: description.slice(0, 4000), SalesItemLineDetail: { ItemRef: { value: item }, Qty: qty, UnitPrice: price, ...(code ? { TaxCodeRef: { value: code } } : {}) } });
  const code = (l: DocLine) => (!o.taxCode ? "" : l.taxable === false && o.exemptCode ? o.exemptCode : o.taxCode);
  return [
    ...lines.map((l) => line(l.description, l.quantity, l.unitPrice, l.itemId || o.defaultItem, code(l))),
    ...(!o.taxCode && t.gst ? [line(`TPS/GST (${t.gstRate}%)`, 1, t.gst, o.defaultItem, "")] : []),
    ...(!o.taxCode && t.qst ? [line(`TVQ/QST (${t.qstRate}%)`, 1, t.qst, o.defaultItem, "")] : []),
  ];
}

/** Item and tax settings turned into what the lines need (the default item is only made when a line needs it). */
async function prepare(i: DocTotals & { lines: DocLine[] }, forceCode = false) {
  const s = await qbSettings();
  let taxCode = s.taxCodeId, exemptCode = s.exemptTaxCodeId;
  const needExempt = i.lines.some((l) => l.taxable === false);
  const autoCode = !taxCode && (s.taxAuto || forceCode);
  if (autoCode || (taxCode && !exemptCode && needExempt)) {
    const d = await detectedCodes();
    if (autoCode) taxCode = d.taxable ?? "";
    if (taxCode && !exemptCode) exemptCode = d.exempt ?? "";
  }
  const needDefault = i.lines.some((l) => !l.itemId) || (!taxCode && Boolean(i.gst || i.qst));
  const defaultItem = needDefault ? s.defaultItemId || (await serviceItemId()) : "";
  return { taxCode, lines: buildLines(i.lines, i, { defaultItem, taxCode, exemptCode }) };
}

export type DocNumberState = { state: "free" } | { state: "ours"; id: string } | { state: "taken" };
/** Same document number in QuickBooks: ours (same customer: adopt it), someone else's (stop), or free. Pure, unit-tested. */
export function docNumberState(rows: { Id: string; CustomerRef?: { value?: string } }[], customerId: string): DocNumberState {
  const mine = rows.find((r) => r.CustomerRef?.value === customerId);
  if (mine) return { state: "ours", id: mine.Id };
  return rows.length ? { state: "taken" } : { state: "free" };
}
async function docNumber(entity: "Invoice" | "CreditMemo", doc: string, customerId: string): Promise<DocNumberState> {
  return docNumberState(await qboQuery<{ Id: string; CustomerRef?: { value?: string } }>(`select Id, CustomerRef from ${entity} where DocNumber = '${q(doc)}'`), customerId);
}

/** QuickBooks shares one number line across sales documents: the same number on another type of document also blocks. */
async function usedByOtherType(entity: "Invoice" | "CreditMemo", doc: string): Promise<boolean> {
  for (const e of ["Invoice", "CreditMemo", "SalesReceipt"]) if (e !== entity && (await qboQuery(`select Id from ${e} where DocNumber = '${q(doc)}'`)).length) return true;
  return false;
}

export interface PushResult { id: string; total: number; taxTotal: number | null; taxMismatch: boolean }
export interface PushInvoice extends DocTotals { number: string; customerId: string; issueDate: string; dueDate: string; note: string; memo?: string; email: string; lines: DocLine[]; existing?: { id: string }; fresh?: boolean }

/**
 * Creates the invoice in QuickBooks (or updates it, sparse, if it was sent before: never doubled).
 * Duplicates are blocked three ways: the request id (same content = same id), a look-up by invoice number before creating
 * (ours = adopted; the same number on another customer = qb_docnumber_taken, nothing is created), and the saved QuickBooks id.
 * Taxes: with a tax code (chosen or detected) lines carry it (TaxExcluded) and QuickBooks computes GST/QST; the tax it worked
 * out is compared with the portal's. Without one, taxes go as their own lines so the total still equals the portal's.
 */
export async function pushInvoice(i: PushInvoice): Promise<PushResult> {
  return withTaxCodeRetry(i, (force) => pushInvoiceOnce(i, force));
}

/**
 * Taxes sent as their own lines (no code chosen, auto off) are refused by a QuickBooks company with sales tax on
 * ("every transaction needs a GST/HST rate"): on that refusal the push is tried once more with the detected GST/QST code.
 */
async function withTaxCodeRetry<T>(i: DocTotals & { lines: DocLine[] }, push: (forceCode: boolean) => Promise<T>): Promise<T> {
  try { return await push(false); }
  catch (e) {
    if (!(e instanceof ServiceError && e.code === "qb_validation") || !(i.gst || i.qst)) throw e;
    const { taxCode } = await prepare(i);
    if (taxCode || !(await detectedCodes(true)).taxable) throw e;
    return push(true);
  }
}

async function pushInvoiceOnce(i: PushInvoice, forceCode: boolean): Promise<PushResult> {
  const { taxCode, lines } = await prepare(i, forceCode);
  const body: Record<string, unknown> = { CustomerRef: { value: i.customerId }, TxnDate: i.issueDate, DueDate: i.dueDate, DocNumber: i.number.slice(0, 21), PrivateNote: i.note.slice(0, 4000), ...(i.memo?.trim() ? { CustomerMemo: { value: i.memo.trim().slice(0, 1000) } } : {}), Line: lines, ...(taxCode ? { GlobalTaxCalculation: "TaxExcluded" } : {}), ...(i.email ? { BillEmail: { Address: i.email } } : {}) };
  let existingId = i.existing?.id;
  if (!existingId) {
    const n = await docNumber("Invoice", String(body.DocNumber), i.customerId);
    if (n.state === "taken") throw new ServiceError(409, "qb_docnumber_taken", `Invoice number ${body.DocNumber} already exists in QuickBooks for another customer`);
    if (n.state === "ours") existingId = n.id; // lost answer on an earlier send: adopt it, do not create another
    else if (await usedByOtherType("Invoice", String(body.DocNumber))) throw new ServiceError(409, "qb_docnumber_taken", `Number ${body.DocNumber} is already used by another document in QuickBooks`);
  }
  type Saved = { Id: string; TotalAmt: number; TxnTaxDetail?: { TotalTax?: number } };
  let r: { Invoice: Saved };
  if (existingId) {
    const cur = (await qbo<{ Invoice: { SyncToken: string } }>("GET", `/invoice/${encodeURIComponent(existingId)}`)).Invoice;
    const upd = { ...body, Id: existingId, SyncToken: cur.SyncToken, sparse: true };
    r = await qbo<{ Invoice: Saved }>("POST", "/invoice", upd, requestIdFor("invoice-update", existingId, upd));
  } else r = await qbo<{ Invoice: Saved }>("POST", "/invoice", body, requestIdFor("invoice", i.fresh ? `${i.number}|${randomUUID()}` : i.number, body));
  const t = taxCheck(r.Invoice.TxnTaxDetail?.TotalTax, roundCents(i.gst + i.qst), Boolean(taxCode));
  return { id: r.Invoice.Id, total: Number(r.Invoice.TotalAmt), taxTotal: t.total, taxMismatch: t.mismatch };
}

/**
 * Voids the invoice in QuickBooks: reads it for its SyncToken, then POST /invoice?operation=void { Id, SyncToken }.
 * Already gone (not found) or already voided (zero total with a "Voided" note) counts as done. Any other failure throws.
 */
export async function voidInvoice(id: string): Promise<{ alreadyVoid: boolean }> {
  let cur: { SyncToken: string; TotalAmt?: number; PrivateNote?: string };
  try { cur = (await qbo<{ Invoice: typeof cur }>("GET", `/invoice/${encodeURIComponent(id)}`)).Invoice; }
  catch (e) { if (e instanceof ServiceError && e.code === "not_found") return { alreadyVoid: true }; throw e; }
  if (Number(cur.TotalAmt) === 0 && /void/i.test(cur.PrivateNote ?? "")) return { alreadyVoid: true };
  const b = { Id: id, SyncToken: cur.SyncToken };
  await qbo("POST", "/invoice?operation=void", b, requestIdFor("void", id, b));
  return { alreadyVoid: false };
}

export async function invoiceBalance(id: string): Promise<{ balance: number; total: number } | null> {
  try { const r = (await qbo<{ Invoice: { Balance: number; TotalAmt: number } }>("GET", `/invoice/${encodeURIComponent(id)}`)).Invoice; return { balance: Number(r.Balance), total: Number(r.TotalAmt) }; }
  catch (e) { if (e instanceof ServiceError && e.code === "not_found") return null; throw e; }
}

// ---------------------------------------------------------------- Credit memos (notes de crédit)
export interface PushCredit extends DocTotals { number: string; customerId: string; issueDate: string; note: string; memo?: string; email: string; lines: DocLine[]; existing?: { id: string }; fresh?: boolean }

/**
 * Creates the credit memo in QuickBooks (or updates it, sparse, when it was sent before: never doubled). Same duplicate rules
 * as invoices: request id by content, look-up by document number before creating, saved QuickBooks id on the credit note.
 * Items and taxes follow the invoice rules (default item, tax code and exempt code, or GST/QST as their own lines).
 */
export async function pushCreditMemo(i: PushCredit): Promise<PushResult> {
  return withTaxCodeRetry(i, (force) => pushCreditOnce(i, force));
}

async function pushCreditOnce(i: PushCredit, forceCode: boolean): Promise<PushResult> {
  const { taxCode, lines } = await prepare(i, forceCode);
  const body: Record<string, unknown> = { CustomerRef: { value: i.customerId }, TxnDate: i.issueDate, DocNumber: i.number.slice(0, 21), PrivateNote: i.note.slice(0, 4000), ...(i.memo?.trim() ? { CustomerMemo: { value: i.memo.trim().slice(0, 1000) } } : {}), Line: lines, ...(taxCode ? { GlobalTaxCalculation: "TaxExcluded" } : {}), ...(i.email ? { BillEmail: { Address: i.email } } : {}) };
  let existingId = i.existing?.id;
  if (!existingId) {
    const n = await docNumber("CreditMemo", String(body.DocNumber), i.customerId);
    if (n.state === "taken") throw new ServiceError(409, "qb_docnumber_taken", `Credit memo number ${body.DocNumber} already exists in QuickBooks for another customer`);
    if (n.state === "ours") existingId = n.id;
    else if (await usedByOtherType("CreditMemo", String(body.DocNumber))) throw new ServiceError(409, "qb_docnumber_taken", `Number ${body.DocNumber} is already used by another document in QuickBooks`);
  }
  type Saved = { Id: string; TotalAmt: number; TxnTaxDetail?: { TotalTax?: number } };
  let r: { CreditMemo: Saved };
  if (existingId) {
    const cur = (await qbo<{ CreditMemo: { SyncToken: string } }>("GET", `/creditmemo/${encodeURIComponent(existingId)}`)).CreditMemo;
    const upd = { ...body, Id: existingId, SyncToken: cur.SyncToken, sparse: true };
    r = await qbo<{ CreditMemo: Saved }>("POST", "/creditmemo", upd, requestIdFor("creditmemo-update", existingId, upd));
  } else r = await qbo<{ CreditMemo: Saved }>("POST", "/creditmemo", body, requestIdFor("creditmemo", i.fresh ? `${i.number}|${randomUUID()}` : i.number, body));
  const t = taxCheck(r.CreditMemo.TxnTaxDetail?.TotalTax, roundCents(i.gst + i.qst), Boolean(taxCode));
  return { id: r.CreditMemo.Id, total: Number(r.CreditMemo.TotalAmt), taxTotal: t.total, taxMismatch: t.mismatch };
}

/** Voids the credit memo (read first for its SyncToken). Gone or already voided counts as done; any other failure throws. */
export async function voidCreditMemo(id: string): Promise<{ alreadyVoid: boolean }> {
  let cur: { SyncToken: string; TotalAmt?: number; PrivateNote?: string };
  try { cur = (await qbo<{ CreditMemo: typeof cur }>("GET", `/creditmemo/${encodeURIComponent(id)}`)).CreditMemo; }
  catch (e) { if (e instanceof ServiceError && e.code === "not_found") return { alreadyVoid: true }; throw e; }
  if (Number(cur.TotalAmt) === 0 && /void/i.test(cur.PrivateNote ?? "")) return { alreadyVoid: true };
  const b = { Id: id, SyncToken: cur.SyncToken };
  await qbo("POST", "/creditmemo?operation=void", b, requestIdFor("void-creditmemo", id, b));
  return { alreadyVoid: false };
}

/** Applies a credit memo to an invoice in QuickBooks: a zero-amount Payment that links the two (so the invoice balance drops there too). */
export async function linkCreditToInvoice(i: { customerId: string; invoiceId: string; creditId: string; amount: number; date: string }): Promise<{ id: string }> {
  const body = { CustomerRef: { value: i.customerId }, TotalAmt: 0, TxnDate: i.date, Line: [{ Amount: i.amount, LinkedTxn: [{ TxnId: i.invoiceId, TxnType: "Invoice" }, { TxnId: i.creditId, TxnType: "CreditMemo" }] }] };
  const r = await qbo<{ Payment: { Id: string } }>("POST", "/payment", body, requestIdFor("credit-link", `${i.invoiceId}|${i.creditId}`, body));
  return { id: r.Payment.Id };
}

/** Voids the linking payment (already gone counts as done). */
export async function voidLinkPayment(id: string): Promise<void> {
  let cur: { SyncToken: string };
  try { cur = (await qbo<{ Payment: typeof cur }>("GET", `/payment/${encodeURIComponent(id)}`)).Payment; }
  catch (e) { if (e instanceof ServiceError && e.code === "not_found") return; throw e; }
  const b = { Id: id, SyncToken: cur.SyncToken };
  await qbo("POST", "/payment?operation=void", b, requestIdFor("void-payment", id, b));
}

// ---------------------------------------------------------------- Customer details and payments
export interface CustomerData { email?: string; address?: string; city?: string; province?: string; postalCode?: string; phone?: string }
/** The QuickBooks customer fields for a client's contact data (only what is filled in). Pure, unit-tested. */
export function customerFields(c: CustomerData) {
  return {
    ...(c.email?.trim() ? { PrimaryEmailAddr: { Address: c.email.trim().slice(0, 100) } } : {}),
    ...(c.phone?.trim() ? { PrimaryPhone: { FreeFormNumber: c.phone.trim().slice(0, 21) } } : {}),
    ...(c.address?.trim() || c.city?.trim() ? { BillAddr: { Line1: (c.address ?? "").trim().slice(0, 500), City: (c.city ?? "").trim().slice(0, 255), CountrySubDivisionCode: (c.province ?? "").trim().slice(0, 255), PostalCode: (c.postalCode ?? "").trim().slice(0, 30) } } : {}),
  };
}
/** Same data = same fingerprint: the customer is only updated in QuickBooks when this changes. */
export const customerHash = (c: CustomerData) => createHash("sha256").update(JSON.stringify(customerFields(c))).digest("hex").slice(0, 32);

/** Sparse update of the QuickBooks customer's e-mail, phone and billing address (the name is never changed). */
export async function updateCustomer(id: string, c: CustomerData): Promise<void> {
  const f = customerFields(c);
  if (!Object.keys(f).length) return;
  const cur = (await qbo<{ Customer: { SyncToken: string } }>("GET", `/customer/${encodeURIComponent(id)}`)).Customer;
  const body = { Id: id, SyncToken: cur.SyncToken, sparse: true, ...f };
  await qbo("POST", "/customer", body, requestIdFor("customer-update", id, body));
}

export interface PushPayment { customerId: string; invoiceId: string; amountCents: number; date: string; reference: string; number: string }
/** The QuickBooks Payment for a payment recorded here: the customer's, tied to its invoice. Pure, unit-tested. */
export function paymentBody(p: PushPayment) {
  const amount = Math.round(p.amountCents) / 100;
  const ref = p.reference.trim().slice(-21);
  return {
    CustomerRef: { value: p.customerId }, TotalAmt: amount, TxnDate: p.date,
    ...(ref ? { PaymentRefNum: ref } : {}),
    PrivateNote: `Payment recorded in the portal for invoice ${p.number}${p.reference.trim() ? ` (${p.reference.trim()})` : ""}`.slice(0, 4000),
    Line: [{ Amount: amount, LinkedTxn: [{ TxnId: p.invoiceId, TxnType: "Invoice" }] }],
  };
}
/** Sends the payment (the request id is the payment id plus its content: a retry never pays twice). */
export async function pushPaymentBody(paymentId: string, p: PushPayment): Promise<{ id: string }> {
  const body = paymentBody(p);
  const r = await qbo<{ Payment: { Id: string } }>("POST", "/payment", body, requestIdFor("payment", paymentId, body));
  return { id: r.Payment.Id };
}
