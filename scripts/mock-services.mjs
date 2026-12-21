// Local stand-in for Mailjet, Microsoft (sign-in + Graph) and Intuit (sign-in + QuickBooks Online), for development and
// the smoke tests. It checks what the app sends (credentials, headers, bodies), so a mistake shows up here and not in
// front of a client. Started by `npm run dev`; never used in production (the app ignores the *_URL overrides there).
import http from "node:http";

const PORT = Number(process.env.MOCK_PORT ?? 9099);
const MS = { clientId: "ms-client-id", secret: "ms-secret", code: "MSCODE" };
const QB = { clientId: "qb-client-id", secret: "qb-secret", code: "QBCODE", realm: "9130000000000001" };
const MJ = { auth: "Basic " + Buffer.from("mock-key:mock-secret").toString("base64") };

const state = { mails: [], seq: 1, msAccess: new Set(), msRefresh: new Set(), qbAccess: new Set(), qbRefresh: new Set(), customers: [], items: [], invoices: [], creditMemos: [], payments: [], nextId: 100, rids: new Map(), taxPct: 14.975 };
const reset = () => {
  Object.assign(state, { mails: [], msAccess: new Set(), msRefresh: new Set(), qbAccess: new Set(), qbRefresh: new Set(), nextId: 100 });
  state.customers = [{ Id: "58", DisplayName: "Boulangerie Dupont", SyncToken: "0" }, { Id: "59", DisplayName: "Autre Client Ltée", SyncToken: "0" }];
  state.items = [];
  state.invoices = [];
  state.creditMemos = [];
  state.payments = [];
  state.taxPct = 14.975;
};
reset();

const send = (res, status, body, headers = {}) => { if (res.__rid && status === 200) state.rids.set(res.__rid, body); res.writeHead(status, { "content-type": "application/json", ...headers }); res.end(JSON.stringify(body)); };
const readBody = (req) => new Promise((resolve) => { let d = ""; req.on("data", (c) => (d += c)); req.on("end", () => resolve(d)); });
const fault = (res, status, code, message, detail = "") => send(res, status, { Fault: { Error: [{ Message: message, Detail: detail, code }], type: "ValidationFault" } });
const bearer = (req, set) => { const h = req.headers.authorization ?? ""; return h.startsWith("Bearer ") && set.has(h.slice(7)); };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  const p = url.pathname;
  const raw = req.method === "POST" || req.method === "PUT" ? await readBody(req) : "";
  const json = () => { try { return JSON.parse(raw); } catch { return {}; } };
  const form = () => new URLSearchParams(raw);

  // ---------------- test controls
  if (p === "/_mock/reset") { reset(); return send(res, 200, { ok: true }); }
  if (p === "/_mock/mail") return send(res, 200, state.mails);
  if (p === "/_mock/expire") { state.msAccess.clear(); state.qbAccess.clear(); return send(res, 200, { ok: true }); }
  if (p === "/_mock/revoke") { state.msRefresh.clear(); state.msAccess.clear(); state.qbRefresh.clear(); state.qbAccess.clear(); return send(res, 200, { ok: true }); }
  if (p === "/_mock/qbo/pay") { const b = json(); const inv = state.invoices.find((i) => i.Id === b.invoiceId); if (inv) inv.Balance = Math.max(0, Math.round((inv.Balance - Number(b.amount)) * 100) / 100); return send(res, 200, { ok: Boolean(inv), balance: inv?.Balance }); }
  if (p === "/_mock/qbo/seed-item") { const b = json(); const it = { Id: String(state.nextId++), SyncToken: "0", Name: b.Name, Type: b.Type ?? "Service", Active: b.Active !== false, Sku: b.Sku ?? "", IncomeAccountRef: { value: "1" } }; state.items.push(it); return send(res, 200, it); }
  if (p === "/_mock/qbo/seed-customer-email") { const b = json(); const cu = state.customers.find((c) => c.Id === b.customerId); if (!cu) return send(res, 404, { ok: false }); if (b.email) cu.PrimaryEmailAddr = { Address: String(b.email) }; else delete cu.PrimaryEmailAddr; return send(res, 200, { ok: true }); }
  if (p === "/_mock/qbo/tax") { const b = json(); state.taxPct = Number(b.pct); return send(res, 200, { ok: true }); }
  // An invoice that exists in QuickBooks already, under a number of the portal (for another customer): the number collision test.
  // Pre-fills numbers already taken in QuickBooks: { "type": "Invoice" | "CreditMemo" | "SalesReceipt", "docNumbers": ["1726", ...], "customerId": "1" }.
  if (p === "/_mock/qbo/seed") { const b = json(); const t = b.type ?? "Invoice"; const list = t === "CreditMemo" ? state.creditMemos : t === "SalesReceipt" ? (state.salesReceipts ??= []) : state.invoices; for (const dn of b.docNumbers ?? []) list.push({ Id: String(state.nextId++), SyncToken: "0", DocNumber: String(dn), CustomerRef: { value: b.customerId ?? "0" }, TotalAmt: 10, Balance: 10, Line: [] }); return send(res, 200, { ok: true, count: list.length }); }
  if (p === "/_mock/qbo/seed-invoice") { const b = json(); const inv = { Id: String(state.nextId++), SyncToken: "0", DocNumber: b.DocNumber, CustomerRef: { value: b.CustomerId }, TotalAmt: 10, Balance: 10, Line: [] }; state.invoices.push(inv); return send(res, 200, inv); }
  // Sync-button tests: { "type": "Invoice" | "CreditMemo", "id"?: "...", "docNumber"?: "...", "remove"?: true, "total"?: 99.5 } removes a document (absent) or changes its total.
  if (p === "/_mock/qbo/require-tax-code") { state.requireTaxCode = Boolean(json().on); return send(res, 200, { ok: true }); }
  if (p === "/_mock/qbo/tamper") { const b = json(); const list = b.type === "CreditMemo" ? state.creditMemos : state.invoices; const i = list.findIndex((x) => (b.id && x.Id === String(b.id)) || (b.docNumber && x.DocNumber === String(b.docNumber))); if (i < 0) return send(res, 404, { ok: false }); if (b.remove) list.splice(i, 1); else if (b.total != null) list[i].TotalAmt = Number(b.total); return send(res, 200, { ok: true }); }
  if (p === "/_mock/qbo/state") return send(res, 200, { customers: state.customers, invoices: state.invoices, items: state.items, creditMemos: state.creditMemos, payments: state.payments });

  // ---------------- Mailjet
  if (p === "/v3.1/send" && req.method === "POST") {
    if (req.headers.authorization !== MJ.auth) return send(res, 401, { ErrorMessage: "API key authentication/authorization failure" });
    const b = json();
    const out = (b.Messages ?? []).map((m) => {
      // Attachments must carry ContentType, Filename and Base64Content (like Mailjet v3.1).
      const badAtt = (m.Attachments ?? []).some((a) => !a.ContentType || !a.Filename || typeof a.Base64Content !== "string" || !a.Base64Content);
      const bad = badAtt || !m.From?.Email || !m.To?.[0]?.Email || !m.Subject || !(m.HTMLPart || m.TextPart);
      if (bad || String(m.To[0].Email).startsWith("reject@")) return { Status: "error", Errors: [{ ErrorMessage: bad ? "Missing field" : "Recipient rejected" }] };
      state.mails.push({ id: state.seq++, from: m.From, to: m.To, replyTo: m.ReplyTo ?? null, cc: m.Cc ?? [], bcc: m.Bcc ?? [], subject: m.Subject, headers: m.Headers ?? null, html: m.HTMLPart ?? "", text: m.TextPart ?? "",
        attachments: (m.Attachments ?? []).map((a) => { const buf = Buffer.from(a.Base64Content, "base64"); return { filename: a.Filename, contentType: a.ContentType, size: buf.length, head: buf.subarray(0, 5).toString("latin1") }; }) });
      return { Status: "success", To: m.To.map((t) => ({ Email: t.Email, MessageID: 1000 + state.seq })) };
    });
    return send(res, out.some((o) => o.Status === "error") ? 400 : 200, { Messages: out });
  }

  // ---------------- Microsoft sign-in
  let m = /^\/mslogin\/([^/]+)\/oauth2\/v2\.0\/(authorize|token)$/.exec(p);
  if (m) {
    if (m[2] === "authorize") {
      if (url.searchParams.get("client_id") !== MS.clientId) return send(res, 400, { error: "invalid_client" });
      const to = new URL(url.searchParams.get("redirect_uri"));
      to.searchParams.set("code", MS.code); to.searchParams.set("state", url.searchParams.get("state") ?? "");
      res.writeHead(302, { location: to.toString() }); return res.end();
    }
    const f = form();
    if (f.get("client_id") !== MS.clientId || f.get("client_secret") !== MS.secret) return send(res, 401, { error: "invalid_client" });
    const grant = f.get("grant_type");
    const issue = (refresh) => { const a = `ms-access-${state.seq++}`; state.msAccess.add(a); const r = refresh ? `ms-refresh-${state.seq++}` : undefined; if (r) state.msRefresh.add(r); return { access_token: a, ...(r ? { refresh_token: r } : {}), expires_in: 3600, scope: f.get("scope") }; };
    if (grant === "authorization_code") { if (f.get("code") !== MS.code || !f.get("redirect_uri")) return send(res, 400, { error: "invalid_grant", error_description: "bad code" }); return send(res, 200, issue(true)); }
    if (grant === "refresh_token") { const rt = f.get("refresh_token"); if (!state.msRefresh.has(rt)) return send(res, 400, { error: "invalid_grant", error_description: "refresh token revoked" }); state.msRefresh.delete(rt); return send(res, 200, issue(true)); }
    if (grant === "client_credentials") return send(res, 200, issue(false));
    return send(res, 400, { error: "unsupported_grant_type" });
  }

  // ---------------- Microsoft Graph
  if (p.startsWith("/graph/v1.0/")) {
    if (!bearer(req, state.msAccess)) return send(res, 401, { error: { code: "InvalidAuthenticationToken" } });
    const path = p.slice("/graph/v1.0".length);
    if (path === "/me") return send(res, 200, { displayName: "Marie Test", mail: "marie@acme.test", userPrincipalName: "marie@acme.test" });
    if (path === "/me/calendarView") {
      const day = String(url.searchParams.get("startDateTime") ?? "2026-01-05").slice(0, 10);
      if (!req.headers.prefer?.includes("America/Toronto")) return send(res, 400, { error: { code: "MissingPrefer" } });
      return send(res, 200, { value: [
        { id: "ev1", subject: "Réunion client", start: { dateTime: `${day}T09:00:00.0000000`, timeZone: "Eastern Standard Time" }, end: { dateTime: `${day}T10:00:00.0000000`, timeZone: "Eastern Standard Time" }, isAllDay: false, location: { displayName: "Salle A" }, showAs: "busy", sensitivity: "normal", webLink: "https://outlook.example/ev1" },
        { id: "ev2", subject: "Rendez-vous médical", start: { dateTime: `${day}T14:00:00.0000000`, timeZone: "Eastern Standard Time" }, end: { dateTime: `${day}T15:00:00.0000000`, timeZone: "Eastern Standard Time" }, isAllDay: false, location: { displayName: "Clinique" }, showAs: "busy", sensitivity: "private", webLink: "https://outlook.example/ev2" },
        { id: "ev3", subject: "Congé férié", start: { dateTime: `${day}T00:00:00.0000000`, timeZone: "Eastern Standard Time" }, end: { dateTime: `${day}T23:59:00.0000000`, timeZone: "Eastern Standard Time" }, isAllDay: true, location: { displayName: "" }, showAs: "free", sensitivity: "normal", webLink: null },
      ] });
    }
    // A shared mailbox: Microsoft lets this person open shared@acme.test only; any other address is refused (no right on it).
    const sh = /^\/users\/([^/]+)\/mailFolders\/inbox(\/messages)?$/.exec(path);
    if (sh) {
      if (decodeURIComponent(sh[1]) !== "shared@acme.test") return send(res, 403, { error: { code: "ErrorAccessDenied" } });
      return send(res, 200, sh[2] ? { value: [{ id: "AAMkAGShared00001", subject: "Boîte partagée", from: { emailAddress: { name: "Client X", address: "x@client.example" } }, receivedDateTime: "2026-11-05T09:00:00Z", isRead: false, bodyPreview: "Bonjour…", hasAttachments: false, webLink: "https://outlook.example/s1" }] } : { id: "inbox" });
    }
    if (path === "/me/mailFolders/inbox/messages") return send(res, 200, { value: [
      { id: "AAMkAGMock0000001", subject: "Pièces justificatives T2", from: { emailAddress: { name: "Luc Lavoie", address: "luc@lavoie.example" } }, receivedDateTime: "2026-11-04T14:00:00Z", isRead: false, bodyPreview: "Voici les pièces demandées…", hasAttachments: true, webLink: "https://outlook.example/m1" },
      { id: "AAMkAGMock0000002", subject: "Question sur la TPS", from: { emailAddress: { name: "Marie Dupont", address: "marie@dupont.example" } }, receivedDateTime: "2026-11-03T10:30:00Z", isRead: true, bodyPreview: "Bonjour, une question…", hasAttachments: false, webLink: "https://outlook.example/m2" },
    ] });
    const att = /^\/me\/messages\/([^/]+)\/attachments(?:\/([^/]+))?$/.exec(path);
    if (att) {
      const files = [
        { "@odata.type": "#microsoft.graph.fileAttachment", id: "AATTMock0000001", name: "releve-t2.txt", size: 18, contentType: "text/plain", isInline: false, contentBytes: Buffer.from("releve bancaire T2").toString("base64") },
        { "@odata.type": "#microsoft.graph.fileAttachment", id: "AATTMock0000002", name: "logo.png", size: 4, contentType: "image/png", isInline: true, contentBytes: Buffer.from("png!").toString("base64") },
      ];
      if (att[2]) { const f = files.find((x) => x.id === att[2]); return f ? send(res, 200, f) : send(res, 404, { error: { code: "NotFound" } }); }
      return send(res, 200, { value: files.map(({ contentBytes, ...rest }) => rest) });
    }
    const msg = /^\/me\/messages\/(.+)$/.exec(path);
    if (msg) {
      if (!req.headers.prefer?.includes('body-content-type="text"')) return send(res, 400, { error: { code: "MissingPrefer" } });
      return send(res, 200, { id: msg[1], hasAttachments: true, subject: "TR: Pièces justificatives T2", from: { emailAddress: { name: "Luc Lavoie", address: "luc@lavoie.example" } }, toRecipients: [{ emailAddress: { address: "marie@acme.test" } }], receivedDateTime: "2026-11-04T14:00:00Z", body: { contentType: "text", content: "Bonjour,\nVoici les pièces demandées.\n<script>alert(1)</script>" }, webLink: "https://outlook.example/m1" });
    }
    return send(res, 404, { error: { code: "NotFound" } });
  }

  // ---------------- Intuit sign-in
  if (p === "/intuit/connect/oauth2") {
    if (url.searchParams.get("client_id") !== QB.clientId) return send(res, 400, { error: "invalid_client" });
    const to = new URL(url.searchParams.get("redirect_uri"));
    to.searchParams.set("code", QB.code); to.searchParams.set("state", url.searchParams.get("state") ?? ""); to.searchParams.set("realmId", QB.realm);
    res.writeHead(302, { location: to.toString() }); return res.end();
  }
  if (p === "/intuit/oauth2/v1/tokens/bearer" && req.method === "POST") {
    if (req.headers.authorization !== "Basic " + Buffer.from(`${QB.clientId}:${QB.secret}`).toString("base64")) return send(res, 401, { error: "invalid_client" });
    const f = form();
    const issue = () => { const a = `qb-access-${state.seq++}`, r = `qb-refresh-${state.seq++}`; state.qbAccess.add(a); state.qbRefresh.add(r); return { access_token: a, refresh_token: r, expires_in: 3600, x_refresh_token_expires_in: 8726400, token_type: "bearer" }; };
    if (f.get("grant_type") === "authorization_code") return f.get("code") === QB.code && f.get("redirect_uri") ? send(res, 200, issue()) : send(res, 400, { error: "invalid_grant" });
    if (f.get("grant_type") === "refresh_token") { const rt = f.get("refresh_token"); if (!state.qbRefresh.has(rt)) return send(res, 400, { error: "invalid_grant" }); state.qbRefresh.delete(rt); return send(res, 200, issue()); }
    return send(res, 400, { error: "unsupported_grant_type" });
  }

  if (p === "/intuit/revoke" && req.method === "POST") return send(res, 200, {});
  // ---------------- QuickBooks Online
  m = /^\/qbo\/v3\/company\/([^/]+)(\/.*)$/.exec(p);
  if (m) {
    if (!bearer(req, state.qbAccess)) return send(res, 401, { Fault: { Error: [{ Message: "AuthenticationFailed", code: "100" }], type: "AUTHENTICATION" } });
    if (m[1] !== QB.realm) return fault(res, 400, "610", "Company not found");
    if (!url.searchParams.get("minorversion")) return fault(res, 400, "2020", "minorversion missing");
    const path = m[2];
    // Like Intuit: the same requestid on a POST answers with the first result instead of creating again.
    const rid = url.searchParams.get("requestid");
    if (req.method === "POST" && rid && state.rids.has(rid)) return send(res, 200, state.rids.get(rid));
    if (req.method === "POST" && rid) res.__rid = rid;
    if (path === "/query") {
      const sql = url.searchParams.get("query") ?? "";
      if (/from Customer/i.test(sql)) {
        const name = /DisplayName = '((?:[^'\\]|\\.)*)'/i.exec(sql)?.[1]?.replace(/\\'/g, "'");
        return send(res, 200, { QueryResponse: { Customer: name ? state.customers.filter((c) => c.DisplayName === name) : state.customers } });
      }
      if (/from Item/i.test(sql)) { const nm = /Name = '((?:[^'\\]|\\.)*)'/i.exec(sql)?.[1]?.replace(/\\'/g, "'"); return send(res, 200, { QueryResponse: { Item: state.items.filter((i) => (nm ? i.Name === nm : true)).map((i) => ({ Id: i.Id, Name: i.Name, Type: i.Type ?? "Service", Active: i.Active !== false, Sku: i.Sku ?? "" })) } }); }
      // Document numbers: "where DocNumber = 'x'" answers the matches; without it, the list of numbers (newest first), as the portal's "align" reads it.
      const docs = /from (Invoice|CreditMemo|SalesReceipt)\b/i.exec(sql)?.[1];
      if (docs) {
        const list = docs === "Invoice" ? state.invoices : docs === "CreditMemo" ? state.creditMemos : (state.salesReceipts ??= []);
        const dn = /DocNumber = '((?:[^'\\]|\\.)*)'/i.exec(sql)?.[1]?.replace(/\\'/g, "'");
        return send(res, 200, { QueryResponse: { [docs]: dn !== undefined ? list.filter((i) => i.DocNumber === dn) : [...list].reverse() } });
      }
      if (/from TaxCode/i.test(sql)) return send(res, 200, { QueryResponse: { TaxCode: [{ Id: "5", Name: "GST/QST QC - 9.975", Active: true, Taxable: true }, { Id: "6", Name: "Exempt", Active: true, Taxable: false }, { Id: "7", Name: "TPS-TVQ Repas 50%", Active: true, Taxable: true }] } });
      if (/from Account/i.test(sql)) return send(res, 200, { QueryResponse: { Account: [{ Id: "1", Name: "Services", AccountType: "Income" }] } });
      return send(res, 200, { QueryResponse: {} });
    }
    const custOne = /^\/customer\/(.+)$/.exec(path);
    if (custOne && req.method === "GET") { const x = state.customers.find((i) => i.Id === custOne[1]); return x ? send(res, 200, { Customer: x }) : fault(res, 400, "610", "Object Not Found"); }
    if (path === "/customer" && req.method === "POST" && json().Id) {
      const b = json();
      const cur = state.customers.find((i) => i.Id === b.Id);
      if (!cur) return fault(res, 400, "610", "Object Not Found");
      if (b.SyncToken !== cur.SyncToken) return fault(res, 400, "5010", "Stale Object Error");
      Object.assign(cur, b, { SyncToken: String(Number(cur.SyncToken) + 1) });
      return send(res, 200, { Customer: cur });
    }
    if (path === "/customer" && req.method === "POST") {
      const b = json();
      if (!b.DisplayName) return fault(res, 400, "2020", "DisplayName required");
      if (state.customers.some((c) => c.DisplayName === b.DisplayName)) return fault(res, 400, "6240", "Duplicate Name Exists Error", `The name supplied already exists. : Id=${state.customers.find((c) => c.DisplayName === b.DisplayName).Id}`);
      const c = { Id: String(state.nextId++), SyncToken: "0", ...b };
      state.customers.push(c);
      return send(res, 200, { Customer: c });
    }
    if (path === "/item" && req.method === "POST") { const b = json(); if (!b.IncomeAccountRef?.value) return fault(res, 400, "2020", "IncomeAccountRef required"); const it = { Id: String(state.nextId++), SyncToken: "0", ...b }; state.items.push(it); return send(res, 200, { Item: it }); }
    if (path === "/invoice" && req.method === "POST") {
      const b = json();
      if (state.requireTaxCode && !url.searchParams.get("operation") && (b.Line ?? []).some((l) => l.SalesItemLineDetail && !l.SalesItemLineDetail.TaxCodeRef)) return fault(res, 400, "6000", "A business validation error has occurred while processing your request", "Business Validation Error: Make sure all your transactions have a GST/HST rate before you save.");
      if (url.searchParams.get("operation") === "void") {
        const cur = state.invoices.find((i) => i.Id === b.Id);
        if (!cur) return fault(res, 400, "610", "Object Not Found");
        if (b.SyncToken !== cur.SyncToken) return fault(res, 400, "5010", "Stale Object Error");
        Object.assign(cur, { TotalAmt: 0, Balance: 0, PrivateNote: "Voided", SyncToken: String(Number(cur.SyncToken) + 1) });
        return send(res, 200, { Invoice: cur });
      }
      if (!b.CustomerRef?.value || !state.customers.some((c) => c.Id === b.CustomerRef.value)) return fault(res, 400, "2500", "Invalid Reference Id", "CustomerRef");
      if (!Array.isArray(b.Line) || !b.Line.length || b.Line.some((l) => !l.SalesItemLineDetail?.ItemRef?.value)) return fault(res, 400, "2020", "Line with ItemRef required");
      const sub = Math.round(b.Line.reduce((a, l) => a + Number(l.Amount), 0) * 100) / 100;
      // Like QuickBooks with a tax code on the lines (TaxExcluded): the lines with the GST/QST code (5) are taxed; the exempt code (6) is not.
      const tax = b.GlobalTaxCalculation === "TaxExcluded" ? Math.round(b.Line.filter((l) => l.SalesItemLineDetail?.TaxCodeRef?.value === "5").reduce((a, l) => a + Number(l.Amount) * state.taxPct / 100, 0) * 100) / 100 : null;
      const total = Math.round((sub + (tax ?? 0)) * 100) / 100;
      if (tax !== null) b.TxnTaxDetail = { TotalTax: tax };
      if (!b.Id && b.DocNumber && state.invoices.some((i) => i.DocNumber === b.DocNumber)) return fault(res, 400, "6140", "Duplicate Document Number Error", "You must specify a different number.");
      if (b.Id) {
        const cur = state.invoices.find((i) => i.Id === b.Id);
        if (!cur) return fault(res, 400, "610", "Object Not Found");
        if (b.SyncToken !== cur.SyncToken) return fault(res, 400, "5010", "Stale Object Error");
        const paid = Math.round((cur.TotalAmt - cur.Balance) * 100) / 100;
        Object.assign(cur, b, { TotalAmt: total, Balance: Math.round((total - paid) * 100) / 100, SyncToken: String(Number(cur.SyncToken) + 1) });
        return send(res, 200, { Invoice: cur });
      }
      const inv = { Id: String(state.nextId++), SyncToken: "0", TotalAmt: total, Balance: total, ...b };
      state.invoices.push(inv);
      return send(res, 200, { Invoice: inv });
    }
    if (path === "/creditmemo" && req.method === "POST") {
      const b = json();
      if (state.requireTaxCode && !url.searchParams.get("operation") && (b.Line ?? []).some((l) => l.SalesItemLineDetail && !l.SalesItemLineDetail.TaxCodeRef)) return fault(res, 400, "6000", "A business validation error has occurred while processing your request", "Business Validation Error: Make sure all your transactions have a GST/HST rate before you save.");
      if (url.searchParams.get("operation") === "void") {
        const cur = state.creditMemos.find((i) => i.Id === b.Id);
        if (!cur) return fault(res, 400, "610", "Object Not Found");
        if (b.SyncToken !== cur.SyncToken) return fault(res, 400, "5010", "Stale Object Error");
        // Like Intuit: a credit memo that is still applied to an invoice must be unlinked (its payment voided) first.
        if (cur.Balance < cur.TotalAmt) return fault(res, 400, "6000", "Business Validation Error", "Credit memo is applied to a transaction");
        Object.assign(cur, { TotalAmt: 0, Balance: 0, PrivateNote: "Voided", SyncToken: String(Number(cur.SyncToken) + 1) });
        return send(res, 200, { CreditMemo: cur });
      }
      if (!b.CustomerRef?.value || !state.customers.some((c) => c.Id === b.CustomerRef.value)) return fault(res, 400, "2500", "Invalid Reference Id", "CustomerRef");
      if (!Array.isArray(b.Line) || !b.Line.length || b.Line.some((l) => !l.SalesItemLineDetail?.ItemRef?.value)) return fault(res, 400, "2020", "Line with ItemRef required");
      if (b.DueDate) return fault(res, 400, "2020", "DueDate is not a CreditMemo field");
      const total = Math.round(b.Line.reduce((a, l) => a + Number(l.Amount), 0) * 100) / 100;
      if (b.Id) {
        const cur = state.creditMemos.find((i) => i.Id === b.Id);
        if (!cur) return fault(res, 400, "610", "Object Not Found");
        if (b.SyncToken !== cur.SyncToken) return fault(res, 400, "5010", "Stale Object Error");
        const used = Math.round((cur.TotalAmt - cur.Balance) * 100) / 100;
        Object.assign(cur, b, { TotalAmt: total, Balance: Math.round((total - used) * 100) / 100, SyncToken: String(Number(cur.SyncToken) + 1) });
        return send(res, 200, { CreditMemo: cur });
      }
      const cm = { Id: String(state.nextId++), SyncToken: "0", TotalAmt: total, Balance: total, ...b };
      state.creditMemos.push(cm);
      return send(res, 200, { CreditMemo: cm });
    }
    const cmOne = /^\/creditmemo\/(.+)$/.exec(path);
    if (cmOne && req.method === "GET") { const cm = state.creditMemos.find((i) => i.Id === cmOne[1]); return cm ? send(res, 200, { CreditMemo: cm }) : fault(res, 400, "610", "Object Not Found"); }
    // A zero-amount payment that links a credit memo to an invoice: both balances drop by the linked amount.
    if (path === "/payment" && req.method === "POST") {
      const b = json();
      if (url.searchParams.get("operation") === "void") {
        const cur = state.payments.find((x) => x.Id === b.Id);
        if (!cur) return fault(res, 400, "610", "Object Not Found");
        if (b.SyncToken !== cur.SyncToken) return fault(res, 400, "5010", "Stale Object Error");
        if (!cur.voided) {
          for (const l of cur.Line ?? []) {
            const inv = state.invoices.find((i) => i.Id === l.LinkedTxn?.find((t) => t.TxnType === "Invoice")?.TxnId);
            const cm = state.creditMemos.find((i) => i.Id === l.LinkedTxn?.find((t) => t.TxnType === "CreditMemo")?.TxnId);
            if (inv) inv.Balance = Math.round((inv.Balance + Number(l.Amount)) * 100) / 100;
            if (cm) cm.Balance = Math.round((cm.Balance + Number(l.Amount)) * 100) / 100;
          }
          Object.assign(cur, { voided: true, SyncToken: String(Number(cur.SyncToken) + 1) });
        }
        return send(res, 200, { Payment: cur });
      }
      if (!b.CustomerRef?.value || !Array.isArray(b.Line) || !b.Line.length) return fault(res, 400, "2020", "CustomerRef and Line required");
      // A real payment (TotalAmt > 0) on invoices only: their balances drop by the paid amount.
      if (Number(b.TotalAmt) > 0) {
        const paid = [];
        for (const l of b.Line) {
          const inv = state.invoices.find((i) => i.Id === l.LinkedTxn?.find((t) => t.TxnType === "Invoice")?.TxnId);
          if (!inv) return fault(res, 400, "2500", "Invalid Reference Id", "LinkedTxn");
          if (Number(l.Amount) > inv.Balance + 0.001) return fault(res, 400, "6000", "Business Validation Error", "Amount exceeds balance");
          paid.push({ inv, amount: Number(l.Amount) });
        }
        for (const k of paid) k.inv.Balance = Math.round((k.inv.Balance - k.amount) * 100) / 100;
        const pay = { Id: String(state.nextId++), SyncToken: "0", ...b };
        state.payments.push(pay);
        return send(res, 200, { Payment: pay });
      }
      const links = [];
      for (const l of b.Line) {
        const inv = state.invoices.find((i) => i.Id === l.LinkedTxn?.find((t) => t.TxnType === "Invoice")?.TxnId);
        const cm = state.creditMemos.find((i) => i.Id === l.LinkedTxn?.find((t) => t.TxnType === "CreditMemo")?.TxnId);
        if (!inv || !cm) return fault(res, 400, "2500", "Invalid Reference Id", "LinkedTxn");
        if (Number(l.Amount) > inv.Balance + 0.001 || Number(l.Amount) > cm.Balance + 0.001) return fault(res, 400, "6000", "Business Validation Error", "Amount exceeds balance");
        links.push({ inv, cm, amount: Number(l.Amount) });
      }
      for (const k of links) { k.inv.Balance = Math.round((k.inv.Balance - k.amount) * 100) / 100; k.cm.Balance = Math.round((k.cm.Balance - k.amount) * 100) / 100; }
      const pay = { Id: String(state.nextId++), SyncToken: "0", ...b };
      state.payments.push(pay);
      return send(res, 200, { Payment: pay });
    }
    const payOne = /^\/payment\/(.+)$/.exec(path);
    if (payOne && req.method === "GET") { const x = state.payments.find((i) => i.Id === payOne[1]); return x ? send(res, 200, { Payment: x }) : fault(res, 400, "610", "Object Not Found"); }
    const one = /^\/invoice\/(.+)$/.exec(path);
    if (one && req.method === "GET") { const inv = state.invoices.find((i) => i.Id === one[1]); return inv ? send(res, 200, { Invoice: inv }) : fault(res, 400, "610", "Object Not Found"); }
    return send(res, 404, { Fault: { Error: [{ Message: "Not found" }] } });
  }

  send(res, 404, { error: "not found", path: p });
});

server.listen(PORT, "127.0.0.1", () => console.log(`[mock-services] on :${PORT} (Mailjet, Microsoft, Intuit)`));
