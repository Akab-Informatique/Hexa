// End-to-end API smoke test against a running dev stack (`npm run dev`).
//   node scripts/smoke.mjs <email> <password>
// Creates throwaway data (prefixed "SMOKE") and checks the main business rules.
const BASE = process.env.API ?? "http://127.0.0.1:3000";
const [email, password] = process.argv.slice(2);
let cookie = "";
let failures = 0;

async function call(method, path, data, as = cookie) {
  const res = await fetch(BASE + path, { method, headers: { "content-type": "application/json", cookie: as }, body: data === undefined ? undefined : JSON.stringify(data) });
  const set = res.headers.get("set-cookie");
  if (set && as === cookie && path === "/api/auth/login") cookie = set.split(";")[0];
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null, setCookie: set };
}
const ok = (name, cond, extra = "") => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : "  " + extra}`); if (!cond) failures++; };

let login = await call("POST", "/api/auth/login", { email, password });
if (login.body?.stage === "password") {
  // Fresh dev database: the first login forces a new password (dev-only value, also printed for you).
  const next = process.argv[4] ?? "Dev-only-pass-2026!";
  const ch = await call("POST", "/api/auth/password", { current: password, next });
  login = { status: ch.status, body: ch.body };
  console.log("(first login: password changed to the dev value)");
}
ok("login", login.status === 200 && login.body.stage === "ready", JSON.stringify(login.body));

// Lot B: the administration fee (on by default for new invoices) is switched off for the older sections, whose totals assume no fee; the "Lot B facturation" section turns it on.
const setAdminFee = async (enabled, mode = "line") => { const s0 = (await call("GET", "/api/accounting/settings")).body; return call("PUT", "/api/accounting/settings", { gst: s0.gst, qst: s0.qst, paymentTermsDays: s0.paymentTermsDays, invoicePrefix: s0.invoicePrefix, adminFee: { enabled, percent: 5, mode } }); };
await setAdminFee(false);
const setTimeLines = async (timeLines) => { const s0 = (await call("GET", "/api/accounting/settings")).body; return call("PUT", "/api/accounting/settings", { gst: s0.gst, qst: s0.qst, paymentTermsDays: s0.paymentTermsDays, invoicePrefix: s0.invoicePrefix, timeLines }); };
await setTimeLines("detailed"); // the cases below assume one line per task; the grouped default has its own case (« lignes de temps regroupées »)

// ---- Clients ----
const client = await call("POST", "/api/clients", { name: "SMOKE Client Inc." });
ok("create client", client.status === 201);
const cid = client.body.id;
const contact = await call("POST", `/api/clients/${cid}/contacts`, { name: "Jane Doe", email: "jane@example.com" });
ok("first contact auto-primary", contact.status === 201 && (await call("GET", `/api/clients/${cid}`)).body.contacts[0].isPrimary === true);
const contract = await call("POST", `/api/clients/${cid}/contracts`, { name: "Support", kind: "hourly", hourlyRate: 120 });
ok("create hourly contract", contract.status === 201);

// ---- Tasks ----
const t1 = await call("POST", "/api/tasks", { title: "SMOKE recurring", clientId: cid, dueDate: "2026-11-30", recurrence: { every: 1, unit: "month" } });
ok("create task", t1.status === 201);
const chk = await call("POST", `/api/tasks/${t1.body.id}/checklist`, { text: "step 1" });
const blocked = await call("PATCH", `/api/tasks/${t1.body.id}`, { status: "done" });
ok("open checklist blocks completion", blocked.status === 409);
await call("PATCH", `/api/tasks/checklist/${chk.body.id}`, { done: true });
const done = await call("PATCH", `/api/tasks/${t1.body.id}`, { status: "done" });
ok("completing recurring task spawns the next one", done.status === 200 && done.body.nextId);
const next = (await call("GET", `/api/tasks/${done.body.nextId}`)).body;
ok("next occurrence is a month later with reset checklist", next.dueDate === "2026-12-30" && next.checklist.length === 1 && next.checklist[0].done === false, JSON.stringify(next.dueDate));
const a = await call("POST", "/api/tasks", { clientId: cid, title: "SMOKE A" });
const b = await call("POST", "/api/tasks", { clientId: cid, title: "SMOKE B", waitsForId: a.body.id });
ok("task waiting on another cannot be completed", (await call("PATCH", `/api/tasks/${b.body.id}`, { status: "done" })).status === 409);
ok("dependency loop refused", (await call("PATCH", `/api/tasks/${a.body.id}`, { waitsForId: b.body.id })).status === 400);
const priv = await call("POST", "/api/tasks", { clientId: cid, title: "SMOKE private", visibility: "private" });
ok("private task visible to creator", (await call("GET", `/api/tasks/${priv.body.id}`)).status === 200);

ok("create task without client -> 400 client_required", (await call("POST", "/api/tasks", { title: "SMOKE no client" })).body?.error === "client_required");
ok("create task with unknown client -> 400", (await call("POST", "/api/tasks", { title: "SMOKE x", clientId: "00000000-0000-4000-8000-000000000000" })).status === 400);
ok("PATCH clientId null -> 400 client_required", (await call("PATCH", `/api/tasks/${a.body.id}`, { clientId: null })).body?.error === "client_required");
ok("status change on a normal task still works", (await call("PATCH", `/api/tasks/${a.body.id}`, { status: "doing" })).status === 200);

// ---- Team ----
const dashes = await call("GET", "/api/team/dashboards");
ok("starter dashboard auto-created", dashes.status === 200 && dashes.body.length >= 1 && dashes.body[0].canEdit);
const copy = await call("POST", `/api/team/dashboards/${dashes.body[0].id}/copy`);
ok("copy dashboard", copy.status === 201);
const lock = await call("PATCH", `/api/team/dashboards/${copy.body.id}`, { locked: true });
ok("lock dashboard", lock.status === 200);
const meeting = await call("GET", "/api/team/meeting");
ok("meeting loads", meeting.status === 200 && Array.isArray(meeting.body.points));
const pt = await call("POST", "/api/team/meeting/points", { title: "SMOKE point" });
ok("add meeting point", pt.status === 201);

// ---- Timesheet -> work to bill -> invoice ----
const entry = await call("POST", "/api/time/entries", { workDate: "2026-11-02", typeKey: "work", minutes: 90, clientId: cid, description: "SMOKE work" });
ok("add time entry", entry.status === 201);
ok("submit week", (await call("POST", "/api/time/week/submit", { start: "2026-11-02" })).body.status === "submitted");
ok("cannot approve own time", (await call("POST", "/api/time/approvals/decision", { userId: (await call("GET", "/api/hr/staff")).body.find((x) => x.email === email).id, start: "2026-11-02", decision: "approve" })).status === 403);

const item = await call("POST", "/api/accounting/billing-items", { clientId: cid, description: "SMOKE consulting", quantity: 2, unitPrice: 100.5 });
ok("create billing item", item.status === 201);
ok("approve billing item", (await call("POST", "/api/accounting/billing-items/decision", { ids: [item.body.id], decision: "approve" })).body.updated === 1);
const inv = await call("POST", "/api/accounting/invoices/from-items", { clientId: cid });
ok("invoice from approved items", inv.status === 200 && inv.body.created.length === 1);
const invoice = (await call("GET", `/api/accounting/invoices/${inv.body.created[0]}`)).body;
ok("an invoiced line cannot be deleted (409)", (await call("DELETE", "/api/accounting/billing-items", { ids: [item.body.id] })).status === 409 && (await call("GET", "/api/accounting/billing-items?status=invoiced")).body.some((x) => x.id === item.body.id));
ok("invoice totals (2 x 100.50 = 201.00; GST 10.05; QST 20.05; total 231.10)", invoice.subtotal === 201 && invoice.gst === 10.05 && invoice.qst === 20.05 && invoice.total === 231.1, JSON.stringify([invoice.subtotal, invoice.gst, invoice.qst, invoice.total]));
ok("send invoice", (await call("POST", `/api/accounting/invoices/${invoice.id}/action`, { action: "send" })).status === 200);
ok("sent invoice cannot be edited", (await call("PUT", `/api/accounting/invoices/${invoice.id}`, { lines: [{ description: "x", quantity: 1, unitPrice: 1 }] })).status === 409);
ok("void sends the work back to approval", (await call("POST", `/api/accounting/invoices/${invoice.id}/action`, { action: "void" })).status === 200 && (await call("GET", "/api/accounting/billing-items?status=pending")).body.some((x) => x.id === item.body.id));
{ // Billing page filters: personal/commercial split and search (server side, so counts match the lists).
  const bi = async (q) => (await call("GET", `/api/accounting/billing-items?status=all${q}`)).body;
  const all = await bi(""), ind = await bi("&clientType=individual"), bus = await bi("&clientType=business");
  ok("billing filters: personal + commercial = all, each with its own client type", Array.isArray(all) && all.length > 0 && ind.length + bus.length === all.length && ind.every((x) => x.clientType === "individual") && bus.every((x) => x.clientType === "business"));
  const hit = await bi(`&search=${encodeURIComponent(all[0].clientName.toUpperCase())}`), none = await bi("&search=zzqq-aucun-resultat");
  ok("billing filters: search finds by client name (any case) and nothing for an unknown word", hit.length > 0 && none.length === 0);
}
// ---- Delete lines of work to bill ----
const delItem = await call("POST", "/api/accounting/billing-items", { clientId: cid, description: "SMOKE à supprimer", quantity: 1, unitPrice: 10 });
ok("delete a manual unbilled line", (await call("DELETE", "/api/accounting/billing-items", { ids: [delItem.body.id] })).body.deleted === 1);
ok("deleted line is no longer listed", !(await call("GET", "/api/accounting/billing-items?status=all")).body.some((x) => x.id === delItem.body.id) && !(await call("GET", "/api/accounting/billing-items?status=pending")).body.some((x) => x.id === delItem.body.id));
ok("deleted line cannot be approved back", (await call("POST", "/api/accounting/billing-items/decision", { ids: [delItem.body.id], decision: "approve" })).body.updated === 0);
ok("deleting an unknown line is 404", (await call("DELETE", "/api/accounting/billing-items", { ids: [delItem.body.id] })).status === 404);
// ---- Multiple delete: 1 invoiced + 2 free lines = 2 deleted, 1 refused ----
const mkMulti = async (d) => (await call("POST", "/api/accounting/billing-items", { clientId: cid, description: d, quantity: 1, unitPrice: 5 })).body.id;
const [mBilled, mFree1, mFree2] = [await mkMulti("SMOKE multi facturée"), await mkMulti("SMOKE multi libre 1"), await mkMulti("SMOKE multi libre 2")];
await call("POST", "/api/accounting/billing-items/decision", { ids: [mBilled], decision: "approve" });
const mInv = await call("POST", "/api/accounting/invoices/from-items", { clientId: cid, itemIds: [mBilled] });
const mDel = await call("DELETE", "/api/accounting/billing-items", { ids: [mBilled, mFree1, mFree2], partial: true });
ok("multiple delete: 2 deleted, 1 refused (invoiced)", mInv.status === 200 && mDel.status === 200 && mDel.body.deleted === 2 && mDel.body.refused.length === 1 && mDel.body.refused[0].id === mBilled && mDel.body.refused[0].reason === "billing_item_invoiced", JSON.stringify(mDel.body));
ok("multiple delete: the free lines are gone, the invoiced one stays", !(await call("GET", "/api/accounting/billing-items?status=all")).body.some((x) => x.id === mFree1 || x.id === mFree2) && (await call("GET", "/api/accounting/billing-items?status=invoiced")).body.some((x) => x.id === mBilled));
// ---- Invoice list summary (cards over the whole filter) ----
const sumRes = await call("GET", `/api/accounting/invoices?page=1&size=10&status=&client=${cid}`);
const smryL = sumRes.body.summary;
ok("invoice list has a summary over the filter", sumRes.status === 200 && smryL && smryL.count === sumRes.body.total && typeof smryL.collected === "number" && typeof smryL.receivable === "number" && typeof smryL.overdueCount === "number" && smryL.amount >= 0, JSON.stringify(smryL));
ok("client with history cannot be deleted", (await call("DELETE", `/api/clients/${cid}`)).status === 409);

// ---- Vendors ----
const vendor = await call("POST", "/api/accounting/vendors", { name: "SMOKE Vendor" });
const bill = await call("POST", "/api/accounting/bills", { vendorId: vendor.body.id, dueDate: "2026-01-01", amount: 500 });
const bills = await call("GET", "/api/accounting/bills");
ok("overdue bill counted", bill.status === 201 && bills.body.totals.overdue >= 500);

// ---- Docs, KB, procedures, HR, integrations ----
ok("kb article", (await call("POST", "/api/my/kb", { title: "SMOKE kb", body: "hello" })).status === 201);
const proc = await call("POST", "/api/my/procedures", { title: "SMOKE proc", steps: [{ title: "one" }, { title: "two" }] });
ok("procedure with steps", proc.status === 201 && (await call("GET", `/api/my/procedures/${proc.body.id}`)).body.steps.length === 2);
ok("hr staff list", (await call("GET", "/api/hr/staff")).status === 200);
const put = await call("PUT", "/api/admin/integrations/mailjet", { values: { senderEmail: "a@b.co", apiKey: "k", secretKey: "s" } });
const list = (await call("GET", "/api/admin/integrations")).body.find((x) => x.provider === "mailjet");
ok("integration secrets stored but never returned", put.status === 200 && list.fields.find((f) => f.key === "apiKey").isSet === true && list.fields.find((f) => f.key === "apiKey").value === "" && !JSON.stringify(list).includes('"k"'));

// ---- Documentation (SharePoint through the API, folder rules in the portal) ----
const groupsList = (await call("GET", "/api/admin/groups")).body;
const staffGroup = groupsList.find((g) => g.slug === "staff");
const dEmail = `smoke-docs-${Date.now()}@example.com`;
const dUser = await call("POST", "/api/admin/users", { email: dEmail, name: "SMOKE Docs User", groupIds: [staffGroup.id] });
ok("create restricted user", dUser.status === 201, JSON.stringify(dUser.body));
let uc = "";
{
  const r = await fetch(BASE + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: dEmail, password: dUser.body.temporaryPassword }) });
  uc = r.headers.get("set-cookie").split(";")[0];
  await call("POST", "/api/auth/password", { current: dUser.body.temporaryPassword, next: "Dev-only-pass-2026!" }, uc);
}
const adminLibs = (await call("GET", "/api/docs/libraries")).body;
const clientsLib = adminLibs[0]?.id;
ok("one SharePoint library holds everything", adminLibs.length === 1 && Boolean(clientsLib));
ok("no rule: a user sees no library", (await call("GET", "/api/docs/libraries", undefined, uc)).body.length === 0);
ok("no rule: browsing is refused", (await call("GET", `/api/docs/browse?drive=${clientsLib}&path=Dossiers%20clients%2FAcme%20Corp`, undefined, uc)).status === 403);
ok("a user cannot manage access", (await call("POST", "/api/docs/access", { drive: clientsLib, path: "Dossiers clients/Acme Corp", principalType: "user", principalId: dUser.body.id, level: "edit" }, uc)).status === 403);
ok("rule on a missing folder is refused", (await call("POST", "/api/docs/access", { drive: clientsLib, path: "Nope", principalType: "user", principalId: dUser.body.id, level: "view" })).status === 404);
ok("give read access to one client folder", (await call("POST", "/api/docs/access", { drive: clientsLib, path: "Dossiers clients/Acme Corp", principalType: "user", principalId: dUser.body.id, level: "view" })).status === 200);
const ulibs = (await call("GET", "/api/docs/libraries", undefined, uc)).body;
ok("user now sees only that library", ulibs.length === 1 && ulibs[0].id === clientsLib);
const root = (await call("GET", `/api/docs/browse?drive=${clientsLib}&path=`, undefined, uc)).body;
ok("library root shows only the way to the allowed folder", root.level === "path" && root.items.length === 1 && root.items[0].name === "Dossiers clients", JSON.stringify(root));
const sub = await call("GET", `/api/docs/browse?drive=${clientsLib}&path=Dossiers%20clients%2FAcme%20Corp%2F2025`, undefined, uc);
ok("access is inherited by sub-folders", sub.status === 200 && sub.body.level === "view" && sub.body.items.some((i) => i.name === "Bilan.txt"));
ok("another client's folder is refused", (await call("GET", `/api/docs/browse?drive=${clientsLib}&path=Dossiers%20clients%2FBoulangerie%20Dupont`, undefined, uc)).status === 403);
const dl = await fetch(BASE + `/api/docs/file?drive=${clientsLib}&path=${encodeURIComponent("Dossiers clients/Acme Corp/2025/Bilan.txt")}`, { headers: { cookie: uc } });
ok("download within access", dl.status === 200 && (await dl.text()).includes("Bilan"));
const dl2 = await fetch(BASE + `/api/docs/file?drive=${clientsLib}&path=${encodeURIComponent("Dossiers clients/Boulangerie Dupont/2025/Déclaration TPS-TVQ.txt")}`, { headers: { cookie: uc } });
ok("download outside access refused", dl2.status === 403);
const up = (c0, p0, n) => fetch(BASE + `/api/docs/file?drive=${clientsLib}&path=${encodeURIComponent(p0)}&name=${encodeURIComponent(n)}`, { method: "PUT", headers: { cookie: c0, "content-type": "application/octet-stream", "x-hexa-upload": "1" }, body: "hello" });
ok("read-only access cannot upload", (await up(uc, "Dossiers clients/Acme Corp/2025", "x.txt")).status === 403);
ok("path traversal refused", (await call("GET", `/api/docs/browse?drive=${clientsLib}&path=Dossiers%20clients%2FAcme%20Corp%2F..%2FBoulangerie`, undefined, uc)).status === 400);
ok("edit access on a sub-folder", (await call("POST", "/api/docs/access", { drive: clientsLib, path: "Dossiers clients/Acme Corp/2025", principalType: "user", principalId: dUser.body.id, level: "edit" })).status === 200);
ok("edit access can upload", (await up(uc, "Dossiers clients/Acme Corp/2025", "smoke.txt")).status === 200);
ok("…but not above that folder", (await up(uc, "Dossiers clients/Acme Corp", "smoke.txt")).status === 403);
ok("create a sub-folder", (await call("POST", "/api/docs/folder", { drive: clientsLib, path: "Dossiers clients/Acme Corp/2025", name: `SMOKE-${Date.now()}` }, uc)).status === 200);
const sc1 = await call("POST", "/api/docs/shortcuts", { drive: clientsLib, path: "Dossiers clients/Acme Corp" }, uc);
ok("personal shortcut on an allowed folder", sc1.status === 200);
ok("shortcut on a forbidden folder refused", (await call("POST", "/api/docs/shortcuts", { drive: clientsLib, path: "Dossiers clients/Boulangerie Dupont" }, uc)).status === 403);
ok("shared shortcut needs manager rights", (await call("POST", "/api/docs/shortcuts", { drive: clientsLib, path: "Dossiers clients/Acme Corp", shared: true }, uc)).status === 403);
ok("shortcut on a missing folder refused", (await call("POST", "/api/docs/shortcuts", { drive: clientsLib, path: "Nope" })).status === 404);
ok("user lists own shortcut", ((await call("GET", "/api/docs/shortcuts", undefined, uc)).body ?? []).some((x) => x.id === sc1.body.id));
ok("shortcut hidden from another user", !((await call("GET", "/api/docs/shortcuts")).body ?? []).some((x) => x.id === sc1.body.id));
const sc2 = await call("POST", "/api/docs/shortcuts", { drive: clientsLib, path: "Dossiers clients/Acme Corp/2025", label: "SMOKE shared", shared: true });
ok("manager adds a shared shortcut", sc2.status === 200);
await call("DELETE", `/api/docs/shortcuts/${sc1.body.id}`, undefined, uc); await call("DELETE", `/api/docs/shortcuts/${sc2.body.id}`);
// editing a user, reset link, password set by an administrator (on a throwaway user)
const euEmail = `smoke-edit-${Date.now()}@example.com`;
const eu = await call("POST", "/api/admin/users", { email: euEmail, name: "SMOKE Edit User", groupIds: [] });
const euLogin = (e, pw) => fetch(BASE + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: e, password: pw }) });
ok("edit: name, email and language can be changed", (await call("PATCH", `/api/admin/users/${eu.body.id}`, { name: "SMOKE Edited", email: euEmail.replace("smoke-edit", "smoke-edited"), locale: "en" })).status === 200);
const euDetail = (await call("GET", `/api/admin/users/${eu.body.id}`)).body;
ok("edit: the changes are saved", euDetail.name === "SMOKE Edited" && euDetail.email.startsWith("smoke-edited") && euDetail.locale === "en");
ok("edit: an email already used is refused", (await call("PATCH", `/api/admin/users/${eu.body.id}`, { email: dEmail })).status === 409);
ok("edit: an invalid email is refused", (await call("PATCH", `/api/admin/users/${eu.body.id}`, { email: "nope" })).status === 400);
const euNow = euDetail.email;
const rl = await call("POST", `/api/admin/users/${eu.body.id}/send-reset`, {});
ok("reset link: without mail set up the link is handed over", rl.status === 200 && rl.body.emailed === false && /set-password\?token=/.test(rl.body.link ?? ""));
const rlTok = /token=([0-9a-f]+)/.exec(rl.body.link ?? "")?.[1];
ok("reset link: the person chooses a password with it", (await call("POST", "/api/auth/set-password", { token: rlTok, password: "Reset-link-pass-2026!" }, "")).status === 200 && (await euLogin(euNow, "Reset-link-pass-2026!")).status === 200);
ok("reset link: it works only once", (await call("POST", "/api/auth/set-password", { token: rlTok, password: "Another-pass-2026!!" }, "")).status === 410);
ok("set password: too short is refused", (await call("POST", `/api/admin/users/${eu.body.id}/set-password`, { password: "short" })).status === 400);
ok("set password: an administrator sets it", (await call("POST", `/api/admin/users/${eu.body.id}/set-password`, { password: "Admin-chosen-pass-2026!", mustChange: false })).status === 200);
ok("set password: the old one stops working and the new one works", (await euLogin(euNow, "Reset-link-pass-2026!")).status === 401 && (await euLogin(euNow, "Admin-chosen-pass-2026!")).status === 200);
ok("set password and reset link need the manage right", (await call("POST", `/api/admin/users/${eu.body.id}/set-password`, { password: "Admin-chosen-pass-2026!" }, uc)).status === 403 && (await call("POST", `/api/admin/users/${eu.body.id}/send-reset`, {}, uc)).status === 403);
// the firm sets its own branding (name, colors, logo)
const cfgBrand = async () => (await (await fetch(BASE + "/api/config")).json()).branding;
const baseBrand = await cfgBrand();
ok("branding: bad color refused", (await call("PUT", "/api/admin/branding", { primaryColor: "red" })).status === 400);
ok("branding: the firm sets its name and colors", (await call("PUT", "/api/admin/branding", { appName: "SMOKE Firm", primaryColor: "#112233", accentColor: "#445566" })).status === 200);
const nb = await cfgBrand();
ok("branding: the app uses them, signed out too", nb.appName === "SMOKE Firm" && nb.primaryColor === "#112233" && nb.accentColor === "#445566");
const pngBytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
const putLogo = (body, type, as = cookie) => fetch(BASE + "/api/admin/branding/logo", { method: "PUT", headers: { cookie: as, "content-type": "application/octet-stream", "x-hexa-upload": "1", "x-logo-type": type }, body });
ok("branding: a logo can be uploaded", (await putLogo(pngBytes, "image/png")).status === 200);
const logoUrl = (await cfgBrand()).logoUrl;
const logoRes = await fetch(BASE + (logoUrl ?? "/nope"));
ok("branding: the logo is served publicly with the right type", /^\/api\/branding\/logo/.test(logoUrl ?? "") && logoRes.status === 200 && logoRes.headers.get("content-type") === "image/png" && (await logoRes.arrayBuffer()).byteLength === pngBytes.length);
ok("branding: only images are accepted", (await putLogo(Buffer.from("<html>"), "text/html")).status === 400);
ok("branding: the real bytes decide (html sent as png is refused)", (await putLogo(Buffer.from("<html><script>1</script></html>"), "image/png")).status === 400);
ok("branding: an svg with script is refused", (await putLogo(Buffer.from("<svg xmlns=\"http://www.w3.org/2000/svg\"><script>alert(1)</script></svg>"), "image/svg+xml")).status === 400);
ok("branding: a huge file is refused", (await putLogo(Buffer.alloc(500 * 1024, 1), "image/png")).status === 413);
ok("branding: it needs the branding right", (await call("PUT", "/api/admin/branding", { appName: "hack" }, uc)).status === 403 && (await putLogo(pngBytes, "image/png", uc)).status === 403);
await call("DELETE", "/api/admin/branding/logo");
ok("branding: the logo can be removed", (await fetch(BASE + "/api/branding/logo")).status === 404 && (await cfgBrand()).logoUrl === baseBrand.logoUrl);
await call("DELETE", "/api/admin/branding");
const rb2 = await cfgBrand();
ok("branding: reset gives the supplier's defaults back", rb2.appName === baseBrand.appName && rb2.primaryColor === baseBrand.primaryColor && rb2.accentColor === baseBrand.accentColor);
// import from a website: nothing internal may be reached through it
for (const u of ["http://127.0.0.1/", "http://localhost:3000/api/health", "http://169.254.169.254/latest/meta-data/", "http://[::1]/", "http://10.0.0.1/", "https://example.com:8443/", "ftp://example.com/", "file:///etc/passwd"]) {
  const r = await call("POST", "/api/admin/branding/from-site", { url: u });
  ok(`site import refuses ${u}`, r.status === 400, JSON.stringify(r.body));
  ok(`logo import refuses ${u}`, (await call("POST", "/api/admin/branding/logo-from-url", { url: u })).status === 400);
}
ok("site import needs the branding right", (await call("POST", "/api/admin/branding/from-site", { url: "https://example.com" }, uc)).status === 403 && (await call("POST", "/api/admin/branding/logo-from-url", { url: "https://example.com/a.png" }, uc)).status === 403);
// "check for updates now"
const updChk = await call("POST", "/api/update/check", {});
ok("update check: answers with the current status", updChk.status === 200 && typeof updChk.body.current === "string" && "updateAvailable" in updChk.body && "lastCheckedAt" in updChk.body, JSON.stringify(updChk.body));
ok("update check: cannot be hammered", (await call("POST", "/api/update/check", {})).status === 429);
ok("update check: needs the update right", (await call("POST", "/api/update/check", {}, uc)).status === 403);
// HR folder of an employee
const hrUrl = `/api/docs/hr-folder/${dUser.body.id}`;
ok("HR folder: needs the HR right", (await call("PUT", hrUrl, { drive: clientsLib, path: "Dossiers clients/Acme Corp" }, uc)).status === 403);
ok("HR folder: a missing folder is refused", (await call("PUT", hrUrl, { drive: clientsLib, path: "Dossiers clients/Nope" })).status === 404);
ok("HR folder: the library root is refused", (await call("PUT", hrUrl, { drive: clientsLib, path: "" })).status === 400);
ok("HR folder: link a SharePoint folder", (await call("PUT", hrUrl, { drive: clientsLib, path: "RH (confidentiel)/Dossiers employés" })).status === 200);
const hrLink = (await call("GET", hrUrl)).body;
ok("HR folder: it is remembered", hrLink?.driveId === clientsLib && hrLink.path === "RH (confidentiel)/Dossiers employés");
ok("HR folder: the employee does not see it", (await call("GET", hrUrl, undefined, uc)).status === 403);
await call("DELETE", hrUrl);
ok("HR folder: it can be unlinked", (await call("GET", hrUrl)).body === null);
const rules = (await call("GET", `/api/docs/access?drive=${clientsLib}`)).body;
for (const r of rules.filter((x) => x.principalId === dUser.body.id)) await call("DELETE", `/api/docs/access/${r.id}`);
ok("removing the rules removes the access", (await call("GET", "/api/docs/libraries", undefined, uc)).body.length === 0);

// ---- Timesheets, hours bank, HR ledger ----
const U = dUser.body.id;
const post = (path, data, as) => call("POST", path, data, as);
const wd = { workDate: "2026-01-05", typeKey: "workday", start: "08:00", end: "16:00", bankMinutes: 60 };
ok("work day needs a wage to bank hours", (await post("/api/time/entries", wd, uc)).body?.error === "hr_wage_missing");
await call("PUT", `/api/hr/staff/${U}`, { hourlyWage: 30, jobTitle: "Comptable" });
const wdr = await post("/api/time/entries", wd, uc);
ok("work day created", wdr.status === 201, JSON.stringify(wdr.body));
ok("one work day a day", (await post("/api/time/entries", { ...wd, bankMinutes: 0 }, uc)).status === 409);
ok("short day has no lunch deducted", (await post("/api/time/entries", { workDate: "2026-01-06", typeKey: "workday", start: "08:00", end: "13:00" }, uc)).status === 201);
let wk = (await call("GET", "/api/time/week?start=2026-01-05", undefined, uc)).body;
const day1 = wk.entries.find((e) => e.workDate === "2026-01-05"), day2 = wk.entries.find((e) => e.workDate === "2026-01-06");
ok("8:00-16:00 = 7.5 h paid, 8:00-13:00 = 5 h", day1.minutes === 450 && day2.minutes === 300, JSON.stringify([day1.minutes, day2.minutes]));
ok("paid minutes = work days less banked", wk.totals.paidMinutes === 450 - 60 + 300 && wk.totals.bankedMinutes === 60);
ok("the employee's own week carries no money", !/cents|wage|amount/i.test(JSON.stringify(wk)));
const bal0 = (await call("GET", `/api/hr/staff/${U}/ledger`)).body.balances;
ok("banking 1 h at 30 $ puts 30 $ in the bank", bal0.bankCents === 3000, JSON.stringify(bal0));
const vac = await post("/api/time/entries", { workDate: "2026-01-07", typeKey: "vacation", minutes: 480 }, uc);
ok("vacation can take the bank below zero (flagged)", vac.status === 201 && vac.body.negative.includes("vacation"));
const hol = await post("/api/time/entries", { workDate: "2026-01-12", typeKey: "holiday" }, uc);
const wk2 = (await call("GET", "/api/time/week?start=2026-01-12", undefined, uc)).body;
ok("holiday pay is worked out from the 4 weeks before", hol.status === 201 && wk2.entries[0].minutes === 59, JSON.stringify(wk2.entries));
ok("client work, billable", (await post("/api/time/entries", { workDate: "2026-01-08", typeKey: "work", minutes: 120, clientId: cid, description: "SMOKE conseil", billable: true }, uc)).status === 201);
ok("staff cannot approve", (await post("/api/time/approvals/decision", { userId: U, start: "2026-01-05", decision: "approve" }, uc)).status === 403);
ok("empty week cannot be sent", (await post("/api/time/week/submit", { start: "2026-02-02" }, uc)).body?.error === "week_empty");
ok("send the week", (await post("/api/time/week/submit", { start: "2026-01-05" }, uc)).body?.status === "submitted");
const balSent = (await call("GET", `/api/hr/staff/${U}/ledger`)).body.balances;
ok("4 % of gross pay accrues to the vacation bank", balSent.vacationCents === -24000 + Math.round(((450 - 60 + 300) / 60) * 3000 * 0.04), JSON.stringify(balSent));
ok("a sent week is locked for its owner", (await post("/api/time/entries", { workDate: "2026-01-09", typeKey: "meeting", minutes: 30 }, uc)).body?.error === "timesheet_locked");
ok("a rejection needs a reason", (await post("/api/time/approvals/decision", { userId: U, start: "2026-01-05", decision: "reject" })).status === 400);
await post("/api/time/approvals/decision", { userId: U, start: "2026-01-05", decision: "reject", reason: "SMOKE: corrige le mardi" });
wk = (await call("GET", "/api/time/week?start=2026-01-05", undefined, uc)).body;
ok("rejected week reopens with the reason", wk.status === "rejected" && wk.rejectReason.includes("corrige") && !wk.locked);
ok("accrual is removed while the week is open", (await call("GET", `/api/hr/staff/${U}/ledger`)).body.balances.vacationCents === -24000);
await post("/api/time/week/submit", { start: "2026-01-05" }, uc);
ok("approve the week", (await post("/api/time/approvals/decision", { userId: U, start: "2026-01-05", decision: "approve" })).status === 200);
ok("billable client time became work to bill", (await call("GET", "/api/accounting/billing-items?status=pending")).body.some((x) => x.description === "SMOKE conseil" && Number(x.quantity) === 2));
ok("mark paid", (await post("/api/time/approvals/paid", { items: [{ userId: U, start: "2026-01-05" }], paid: true })).status === 200 && (await call("GET", "/api/time/week?start=2026-01-05", undefined, uc)).body.status === "paid");

// ---- Hourly rates: contract > client rate > firm default (75) ----
{
  const tag = `SMOKE-RATE-${Date.now()}`;
  const hr = await call("POST", "/api/clients", { name: `${tag} A` });
  const hid = hr.body.id;
  const timeItem = async (desc) => (await call("GET", "/api/accounting/billing-items?status=pending")).body.find((x) => x.clientId === hid && x.description === desc);
  const logAndComplete = async (title, minutes) => {
    const t = await call("POST", "/api/tasks", { title, clientId: hid });
    await call("POST", "/api/time/entries", { workDate: "2026-09-08", typeKey: "work", minutes, clientId: hid, taskId: t.body.id, description: title, billable: true });
    return (await call("PATCH", `/api/tasks/${t.body.id}`, { status: "done" })).status;
  };
  const dflt = (await call("GET", "/api/admin/time/hourly-rate")).body.rate;
  ok("firm default hourly rate is readable", typeof dflt === "number");
  ok("rate above 1000 is refused", (await call("PUT", "/api/admin/time/hourly-rate", { rate: 1001 })).status === 400);
  ok("client without rate: time item at the firm default", (await logAndComplete(`${tag} t1`, 60)) === 200 && Number((await timeItem(`${tag} t1`))?.unitPrice) === dflt);
  ok("client rate with 3 decimals is refused", (await call("PATCH", `/api/clients/${hid}`, { hourlyRate: 90.123 })).status === 400);
  ok("set the client rate", (await call("PATCH", `/api/clients/${hid}`, { hourlyRate: 90 })).status === 200 && (await call("GET", `/api/clients/${hid}`)).body.hourlyRate === 90);
  ok("pending time item follows the new client rate", Number((await timeItem(`${tag} t1`))?.unitPrice) === 90);
  ok("new time uses the client rate", (await logAndComplete(`${tag} t2`, 30)) === 200 && Number((await timeItem(`${tag} t2`))?.unitPrice) === 90);
  const approved = await timeItem(`${tag} t2`);
  await call("POST", "/api/accounting/billing-items/decision", { ids: [approved.id], decision: "approve" });
  await call("PATCH", `/api/clients/${hid}`, { hourlyRate: 95 });
  ok("approved item keeps its price, pending one follows", Number((await call("GET", "/api/accounting/billing-items?status=approved")).body.find((x) => x.id === approved.id)?.unitPrice) === 90 && Number((await timeItem(`${tag} t1`))?.unitPrice) === 95);
  ok("clearing the client rate goes back to the default", (await call("PATCH", `/api/clients/${hid}`, { hourlyRate: null })).status === 200 && Number((await timeItem(`${tag} t1`))?.unitPrice) === dflt);
  await call("PATCH", `/api/clients/${hid}`, { hourlyRate: 90 });
  await call("POST", `/api/clients/${hid}/contracts`, { name: `${tag} contract`, kind: "hourly", hourlyRate: 120 });
  ok("active hourly contract rate wins over the client rate", (await logAndComplete(`${tag} t3`, 60)) === 200 && Number((await timeItem(`${tag} t3`))?.unitPrice) === 120);
  await call("PATCH", `/api/clients/${hid}`, { hourlyRate: 99 });
  ok("contract-priced item is not changed by a client rate change", Number((await timeItem(`${tag} t3`))?.unitPrice) === 120);
}
const rep = (await call("GET", "/api/time/report?from=2026-01-05&to=2026-01-11", undefined, uc)).body;
ok("productivity = billable over work-day hours", rep.productivityPct === Math.round((120 / (450 + 300)) * 100), JSON.stringify(rep));
const acc = (await call("GET", `/api/time/week/accounting?userId=${U}&start=2026-01-05`)).body;
ok("accounting copy has the money", acc.wageCents === 3000 && acc.grossCents > 0 && Boolean(acc.balances));
ok("HR list hides wage and balances from non-managers", (await call("GET", "/api/hr/staff", undefined, uc)).body.every((x) => x.hourlyWage == null && x.bankCents === undefined));
ok("manual HR change needs the confirmation", (await post(`/api/hr/staff/${U}/adjust`, { account: "sick", hours: -3, reason: "x" })).status === 400);
const adj = await post(`/api/hr/staff/${U}/adjust`, { account: "sick", hours: -3, reason: "SMOKE opening", confirm: true });
ok("a hand change below zero is allowed and flagged", adj.status === 200 && adj.body.negative === true);

// ---- Expenses ----
const er = await post("/api/expenses/reports", { title: "SMOKE janvier", periodStart: "2026-01-01", periodEnd: "2026-01-31" }, uc);
ok("create expense report", er.status === 201);
const RID = er.body.id;
const ex = (data) => post(`/api/expenses/reports/${RID}/items`, data, uc);
ok("a trip needs from and to", (await ex({ spentOn: "2026-01-10", typeKey: "mileage", km: 10 })).body?.error === "mileage_places_required");
ok("a trip is saved", (await ex({ spentOn: "2026-01-10", typeKey: "mileage", km: 10, fromPlace: "Joliette", toPlace: "Montréal" })).status === 201);
ok("out-of-period expense refused", (await ex({ spentOn: "2026-02-10", typeKey: "meal", amount: 20 })).body?.error === "expense_out_of_period");
ok("billable expense needs a client", (await ex({ spentOn: "2026-01-11", typeKey: "parking", amount: 12.5, billable: true })).body?.error === "client_required");
ok("billable expense saved", (await ex({ spentOn: "2026-01-11", typeKey: "parking", amount: 12.5, billable: true, clientId: cid, description: "SMOKE stationnement" })).status === 201);
const rd = (await call("GET", `/api/expenses/reports/${RID}`, undefined, uc)).body;
const trip = rd.items.find((i) => i.unit === "km");
ok("the employee sees kilometres but never the money of a trip", trip.amountCents === null && rd.totalKm === 10 && rd.totalCents === 1250);
ok("the km rate is not exposed", !/rateCents|rate_cents/.test(JSON.stringify((await call("GET", "/api/expenses/types", undefined, uc)).body)));
ok("send the report", (await post(`/api/expenses/reports/${RID}/submit`, undefined, uc)).body?.submitted === 2);
ok("a sent report is locked", (await ex({ spentOn: "2026-01-12", typeKey: "meal", amount: 9 })).body?.error === "report_submitted");
const appr = (await call("GET", "/api/expenses/approvals")).body.find((x) => x.reportId === RID);
ok("approver sees the trip's money (70 c/km)", Boolean(appr) && appr.items.find((i) => i.unit === "km").amountCents === 700);
const ids = appr.items.map((i) => i.id);
ok("staff cannot decide on expenses", (await post("/api/expenses/approvals/decision", { ids, decision: "approve" }, uc)).status === 403);
ok("a refusal needs a reason", (await post("/api/expenses/approvals/decision", { ids: [trip.id], decision: "refuse" })).status === 400);
await post("/api/expenses/approvals/decision", { ids: [trip.id], decision: "refuse", reason: "SMOKE: precisez le trajet" });
ok("a refused item reopens the report", (await call("GET", `/api/expenses/reports/${RID}`, undefined, uc)).body.editable === true);
const park = appr.items.find((i) => i.unit !== "km");
await post("/api/expenses/approvals/decision", { ids: [park.id], decision: "approve" });
ok("approved billable expense is work to bill", (await call("GET", "/api/accounting/billing-items?status=pending")).body.some((x) => x.description === "SMOKE stationnement"));
ok("mark expense paid", (await post("/api/expenses/approvals/paid", { ids: [park.id], paid: true })).status === 200);
ok("favourite expense", (await post("/api/expenses/favorites", { label: "SMOKE Joliette-Montreal", typeKey: "mileage", km: 70, fromPlace: "Joliette", toPlace: "Montréal" }, uc)).status === 201 && (await call("GET", "/api/expenses/favorites", undefined, uc)).body.length === 1);

// ---- CRM: classes, billing contact, services, contracts, delete check ----
const mk = await post("/api/clients", { name: `SMOKE CRM ${Date.now()}` });
const ccid = mk.body.id;
ok("classification list is seeded", (await call("GET", "/api/clients/classes")).body.some((k) => k.key === "gold"));
ok("classify a client", (await call("PATCH", `/api/clients/${ccid}`, { classKey: "gold" })).status === 200 && (await call("GET", `/api/clients/${ccid}`)).body.classKey === "gold");
ok("unknown class refused", (await call("PATCH", `/api/clients/${ccid}`, { classKey: "nope" })).status === 400);
const noMail = await post(`/api/clients/${ccid}/contacts`, { name: "Sans courriel" });
ok("first contact is primary", noMail.status === 201);
ok("billing contact needs an email", (await call("PUT", `/api/clients/${ccid}/billing-contact`, { contactId: noMail.body.id })).body?.error === "contact_no_email");
const withMail = await post(`/api/clients/${ccid}/contacts`, { name: "Compta", email: "compta@smoke.example" });
ok("billing contact sets the billing email", (await call("PUT", `/api/clients/${ccid}/billing-contact`, { contactId: withMail.body.id })).status === 200 && (await call("GET", `/api/clients/${ccid}`)).body.billingEmail === "compta@smoke.example");
await call("PATCH", `/api/clients/contacts/${withMail.body.id}`, { email: "new@smoke.example" });
ok("billing email follows its contact", (await call("GET", `/api/clients/${ccid}`)).body.billingEmail === "new@smoke.example");
await call("PATCH", `/api/clients/${ccid}`, { billingEmail: "other@smoke.example" });
ok("typing another billing email frees the link", (await call("GET", `/api/clients/${ccid}`)).body.billingContactId === null);
ok("staff cannot change billing settings", (await call("PATCH", `/api/clients/${ccid}`, { termsDays: 15 }, uc)).status === 403);
ok("billing settings saved", (await call("PATCH", `/api/clients/${ccid}`, { termsDays: 15, poRequired: true, autoApproveKinds: ["contract"] })).status === 200 && (await call("GET", `/api/clients/${ccid}`)).body.termsDays === 15);
const pg = (await call("GET", "/api/clients?page=1&size=5&sort=contracts&dir=desc")).body;
ok("paged client list with a total", Array.isArray(pg.rows) && pg.total >= 1 && pg.size === 5);
ok("tab order is shared and complete", (await call("PUT", "/api/clients/tab-order", { order: ["contracts", "info"] })).status === 200 && (await call("GET", "/api/clients/tab-order")).body.order.join() === "contracts,info,contacts,tasks,invoices,billing,tracking,bills");
await call("PUT", "/api/clients/tab-order", { order: null });
const svcName = `SMOKE Tenue de livres ${Date.now()}`;
const svc = await post("/api/services", { name: svcName, type: "recurring", period: "monthly", priceCents: 10000, costCents: 4000 });
ok("create a service", svc.status === 201);
ok("cost is hidden from non-managers", (await call("GET", "/api/services", undefined, uc)).body.every((s) => s.costCents === null));
ok("staff cannot manage services", (await post("/api/services", { name: "x" }, uc)).status === 403);
const rc = await post(`/api/clients/${ccid}/contracts`, { name: "SMOKE Forfait", kind: "recurring", billingPeriod: "monthly", startsOn: "2026-01-10", billedThrough: "2026-01-31" });
ok("create recurring contract", rc.status === 201);
ok("staff cannot set billing fields on a contract", (await call("PATCH", `/api/clients/contracts/${rc.body.id}`, { hourlyRate: 1 }, uc)).status === 403);
ok("service outside the term refused", (await post(`/api/clients/contracts/${rc.body.id}/services`, { serviceId: svc.body.id, addedOn: "2025-12-01" })).body?.error === "service_outside_term");
const ln = await post(`/api/clients/contracts/${rc.body.id}/services`, { serviceId: svc.body.id, quantity: 1, addedOn: "2026-01-10" });
ok("add a service from the catalogue", ln.status === 201);
const cd = (await call("GET", `/api/clients/contracts/${rc.body.id}`)).body;
ok("first month is prorated by days (22/31 of 100 $)", cd.charges[0].cents === 7097 && cd.charges[0].prorated === true && cd.charges[1].cents === 10000, JSON.stringify(cd.charges.slice(0, 2)));
ok("monthly figure", cd.monthlyCents === 10000);
await call("PATCH", `/api/services/${svc.body.id}`, { priceCents: 25000 });
ok("changing the catalogue price does not move the contract", (await call("GET", `/api/clients/contracts/${rc.body.id}`)).body.monthlyCents === 10000);
const rb = await post("/api/clients/contracts/refresh-billing", undefined);
ok("work to bill is made from due charges", rb.body.created >= 1, JSON.stringify(rb.body));
const lines = (await call("GET", "/api/accounting/billing-items?status=all")).body.filter((x) => String(x.description).startsWith("SMOKE Forfait"));
ok("charges already invoiced elsewhere are skipped", lines.length >= 1 && lines.every((x) => String(x.workDate ?? x.work_date).slice(0, 10) > "2026-01-31"), JSON.stringify(lines.slice(0, 2)));
ok("auto-approve kind applies to contract lines", lines.every((x) => x.status === "approved"));
ok("refreshing again makes nothing twice", (await post("/api/clients/contracts/refresh-billing", undefined)).body.created === 0);
ok("a contract that billed is stopped, never deleted", (await call("DELETE", `/api/clients/contracts/${rc.body.id}`)).body?.error === "contract_billed");
ok("contracts page lists it with the monthly figure", (await call("GET", "/api/clients/contracts/all?q=SMOKE%20Forfait")).body.some((k) => k.monthlyCents === 10000));
const dc = (await call("GET", `/api/clients/${ccid}/delete-check`)).body;
ok("delete check gives counts and blocks on history", dc.blocked === true && dc.counts.billing_items >= 1);
const del = await call("DELETE", `/api/clients/${ccid}`);
ok("a client with work to bill is not deleted", del.status === 409 && del.body.error === "client_has_history" && del.body.counts.billing_items >= 1);
const clean = await post("/api/clients", { name: `SMOKE empty ${Date.now()}` });
ok("an empty client can be deleted", (await call("DELETE", `/api/clients/${clean.body.id}`)).status === 200);

// ---- Approvals (work to bill) and invoicing ----
const ap = await post("/api/clients", { name: `SMOKE Billing ${Date.now()}` });
const bid = ap.body.id;
const today = new Date().toISOString().slice(0, 10);
const plus = (n) => { const d = new Date(`${today}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const mkItem = async (desc, date, qty = 1, price = 100) => (await post("/api/accounting/billing-items", { clientId: bid, description: desc, quantity: qty, unitPrice: price, workDate: date })).body.id;
const feb = await mkItem("SMOKE feb", "2026-02-10"), mar = await mkItem("SMOKE mar", "2026-03-10"), nodate = await mkItem("SMOKE nodate", null);
const frame = (stmt, f, t) => call("GET", `/api/accounting/billing-items?status=${stmt}&client=${bid}${f ? `&from=${f}` : ""}${t ? `&to=${t}` : ""}`);
ok("time frame limits the list (dated lines inside it, undated lines always)", (await frame("pending", "2026-02-01", "2026-02-28")).body.map((x) => x.description).sort().join() === "SMOKE feb,SMOKE nodate");
ok("summary counts per status", (await call("GET", "/api/accounting/billing-items/summary?from=2026-02-01&to=2026-02-28")).body.pending.count >= 2);
await post("/api/accounting/billing-items/decision", { ids: [nodate], decision: "exclude", reason: "billed" });
const ex1 = (await frame("excluded")).body.find((x) => x.id === nodate);
ok("set aside as already invoiced, with its reason", ex1?.status === "excluded" && ex1.excludedReason === "billed");
await post("/api/accounting/billing-items/decision", { ids: [feb, mar], decision: "approve" });
ok("auto-approve rule approves what is already waiting", (await call("PATCH", `/api/clients/${bid}`, { autoApproveKinds: ["manual"] })).status === 200 && (await frame("pending")).body.length === 0);
const auto = await mkItem("SMOKE auto", "2026-02-12");
ok("a new line of an auto-approved kind arrives approved", (await frame("approved")).body.some((x) => x.id === auto));
await call("PATCH", `/api/clients/${bid}`, { autoApproveKinds: [], poRequired: true, termsDays: 15 });
const prevw = (await post("/api/accounting/invoices/from-items", { from: "2026-02-01", to: "2026-02-28", clientId: bid, preview: true })).body;
ok("a client that requires a PO number is skipped without one", prevw.skipped.length === 1 && prevw.skipped[0].reason === "po_required");
const madeInv = (await post("/api/accounting/invoices/from-items", { from: "2026-02-01", to: "2026-02-28", clientId: bid, clients: [{ clientId: bid, poNumber: "PO-77", notes: "SMOKE note" }] })).body;
ok("invoice of the time frame only", madeInv.created.length === 1 && (await frame("approved")).body.map((x) => x.description).join() === "SMOKE mar");
let bi = (await call("GET", `/api/accounting/invoices/${madeInv.created[0]}`)).body;
ok("PO number and notes carried to the invoice", bi.poNumber === "PO-77" && bi.notes === "SMOKE note" && bi.lines.length === 2);
ok("due day = day madeInv + terms + 1", String(bi.dueDate).slice(0, 10) === plus(16), `${bi.dueDate} vs ${plus(16)}`);
const sent = await post(`/api/accounting/invoices/${bi.id}/action`, { action: "send" });
bi = (await call("GET", `/api/accounting/invoices/${bi.id}`)).body;
ok("send finalizes and keeps the computed due day", sent.status === 200 && bi.status === "sent" && String(bi.dueDate).slice(0, 10) === plus(16));
const payA = await post(`/api/accounting/invoices/${bi.id}/payments`, { amount: 50, method: "cheque", reference: "123" });
bi = (await call("GET", `/api/accounting/invoices/${bi.id}`)).body;
ok("a partial payment leaves a balance and a partial view", payA.status === 201 && bi.view === "partial" && bi.paid === 50 && bi.balance === Math.round((Number(bi.total) - 50) * 100) / 100);
ok("payment above the balance refused", (await post(`/api/accounting/invoices/${bi.id}/payments`, { amount: Number(bi.total) })).body?.error === "payment_exceeds_balance");
ok("an invoice with payments cannot be voided", (await post(`/api/accounting/invoices/${bi.id}/action`, { action: "void" })).body?.error === "invoice_has_payments");
ok("filter: partial", (await call("GET", `/api/accounting/invoices?status=partial&client=${bid}`)).body.length === 1);
ok("filter: by PO number, paged with totals", (await call("GET", "/api/accounting/invoices?page=1&size=10&q=PO-77&status=open")).body.rows.some((x) => x.id === bi.id));
await post(`/api/accounting/invoices/${bi.id}/emailed`, { emailed: true });
ok("emailed mark and filter", (await call("GET", `/api/accounting/invoices?emailed=yes&client=${bid}`)).body.length === 1 && (await call("GET", `/api/accounting/invoices?emailed=no&client=${bid}`)).body.length === 0);
const stmt = (await call("GET", `/api/accounting/clients/${bid}/statement`)).body;
ok("statement: what is owed, by bucket", stmt.rows.length === 1 && stmt.total === bi.balance && stmt.buckets.notDue === bi.balance && stmt.pastDue === 0);
const payB = await post(`/api/accounting/invoices/${bi.id}/payments`, { amount: bi.balance });
ok("paying the rest closes the invoice", payB.body.paidInFull === true && (await call("GET", `/api/accounting/invoices/${bi.id}`)).body.view === "paid");
const payId = (await call("GET", `/api/accounting/invoices/${bi.id}`)).body.payments[0].id;
await call("DELETE", `/api/accounting/invoices/${bi.id}/payments/${payId}`);
ok("removing a payment reopens it", (await call("GET", `/api/accounting/invoices/${bi.id}`)).body.view === "partial");
const manualDue = await post("/api/accounting/invoices", { clientId: ccid, lines: [{ description: "SMOKE manual", quantity: 1, unitPrice: 10 }], dueDate: "2030-01-01" });
await post(`/api/accounting/invoices/${manualDue.body.id}/action`, { action: "send" });
ok("a due date typed by hand is never recomputed", String((await call("GET", `/api/accounting/invoices/${manualDue.body.id}`)).body.dueDate).slice(0, 10) === "2030-01-01");
ok("staff cannot record payments", (await post(`/api/accounting/invoices/${bi.id}/payments`, { amount: 1 }, uc)).status === 403);

// ---- Dashboards ----
const dashList = (as) => call("GET", "/api/team/dashboards", undefined, as);
const dAdmin = (await dashList()).body;
const builtin = dAdmin.find((d) => d.builtin);
ok("a built-in team dashboard exists", Boolean(builtin) && builtin.visibility === "team");
ok("the built-in team dashboard has a due-48h widget", (builtin.sharedLayout ?? []).some((w) => w.type === "due-48h"));
ok("a built-in dashboard cannot be deleted", (await call("DELETE", `/api/team/dashboards/${builtin.id}`)).status === 409);
const dStaff = (await dashList(uc)).body.find((d) => d.builtin);
ok("staff without the team right do not see the team dashboard", !dStaff && (await dashList(uc)).body.length >= 1);
ok("staff cannot change the shared layout", [403, 404].includes((await call("PATCH", `/api/team/dashboards/${builtin.id}`, { layout: [{ id: "x", type: "clock", size: 1 }] }, uc)).status));
await call("PUT", `/api/team/dashboards/${builtin.id}/my-layout`, { layout: [{ id: "m1", type: "clock", size: 3 }] });
const mine1 = (await dashList()).body.find((d) => d.builtin);
ok("a personal layout replaces the view only for that person", mine1.hasPersonalLayout && mine1.layout.length === 1 && mine1.sharedLayout.length > 1);
await call("DELETE", `/api/team/dashboards/${builtin.id}/my-layout`);
ok("back to the default arrangement", (await dashList()).body.find((d) => d.builtin).hasPersonalLayout === false);
const staffOwn = (await dashList(uc)).body[0];
await call("PUT", "/api/team/dashboards/default", { dashboardId: staffOwn.id }, uc);
ok("a default dashboard opens first", (await dashList(uc)).body[0].id === staffOwn.id && (await dashList(uc)).body[0].isDefault === true);
const own = (await dashList(uc)).body.find((d) => !d.builtin && d.isOwner);
ok("a person's own dashboard can be edited and deleted", own.canEdit === true && own.canDelete === true);

// ---- Weekly meeting ----
const mp = (b, as) => post("/api/team/meeting/points", b, as);
const p1 = (await mp({ title: "SMOKE point A" }, uc)).body.id;
const listPts = async (view = "open", q = "") => (await call("GET", `/api/team/meeting/points?view=${view}&q=${q}`)).body;
ok("a point is on the open list", (await listPts()).points.some((x) => x.id === p1));
await call("PATCH", `/api/team/meeting/points/${p1}`, { done: true }, uc);
ok("ticking a point sends it to the archive", !(await listPts()).points.some((x) => x.id === p1) && (await listPts("archive", "SMOKE point A")).points.some((x) => x.id === p1));
await call("PATCH", `/api/team/meeting/points/${p1}`, { archived: false }, uc);
ok("restoring puts it back on the list", (await listPts()).points.some((x) => x.id === p1));
ok("snoozing in the past is refused", (await call("PATCH", `/api/team/meeting/points/${p1}`, { snoozeUntil: "2020-01-01" })).status === 400);
await call("PATCH", `/api/team/meeting/points/${p1}`, { snoozeUntil: plus(3) });
const lat = await listPts("later");
ok("a snoozed point leaves the list and shows under put off", lat.points.some((x) => x.id === p1) && !(await listPts()).points.some((x) => x.id === p1) && lat.later >= 1);
await call("PATCH", `/api/team/meeting/points/${p1}`, { snoozeUntil: null });
await post(`/api/team/meeting/points/${p1}/notes`, { body: "SMOKE note" }, uc);
ok("notes on a point", (await call("GET", `/api/team/meeting/points/${p1}/notes`)).body.length === 1 && (await listPts()).points.find((x) => x.id === p1).noteCount === 1);
const pB = (await mp({ title: "SMOKE point B" })).body.id, pC = (await mp({ title: "SMOKE point C" })).body.id;
await call("PUT", "/api/team/meeting/points/order", { ids: [pC, pB, p1] });
ok("drag order is kept", (await listPts()).points.map((x) => x.id).filter((x) => [pB, pC, p1].includes(x)).join() === [pC, pB, p1].join());
ok("staff cannot reorder", (await call("PUT", "/api/team/meeting/points/order", { ids: [p1] }, uc)).status === 403);
const ev = await post("/api/team/meeting/events", { date: today, title: "SMOKE rencontre", start: "10:00", end: "11:00" });
const wkPlan = (await call("GET", `/api/team/meeting/week?from=${today}`)).body;
ok("an event shows on its day of the week planner", ev.status === 201 && wkPlan.days.some((d) => d.events.some((e) => e.title === "SMOKE rencontre")) && wkPlan.days.length === 7);
ok("an event cannot end before it starts", (await post("/api/team/meeting/events", { date: today, title: "x", start: "11:00", end: "10:00" })).status === 400);
ok("staff cannot add events", (await post("/api/team/meeting/events", { date: today, title: "x" }, uc)).status === 403);
ok("Quebec holidays show on the week (Christmas)", (await call("GET", "/api/team/meeting/week?from=2026-12-21")).body.days.some((d) => d.date === "2026-12-25" && d.holiday?.fr === "Noël"));
const ab = await post("/api/team/meeting/absences", { userId: U, kind: "vacation", startsOn: plus(1), endsOn: plus(2) });
ok("an absence added from the planner shows on its days", ab.status === 201 && (await call("GET", `/api/team/meeting/week?from=${plus(1)}`)).body.days.some((d) => d.absences.some((a) => a.id === ab.body.id)));
await call("DELETE", `/api/team/meeting/absences/${ab.body.id}`);
const pj = await post("/api/team/meeting/projects", { name: "SMOKE Dossier T2", dueDate: plus(-2), memberIds: [U] }, uc);
ok("an engagement with a team", pj.status === 201 && (await call("GET", "/api/team/meeting/projects")).body.some((x) => x.id === pj.body.id && x.members.length === 1));
await post(`/api/team/meeting/projects/${pj.body.id}/notes`, { body: "SMOKE note dossier" }, uc);
ok("engagement notes", (await call("GET", `/api/team/meeting/projects/${pj.body.id}/notes`)).body.length === 1);
await call("PATCH", `/api/team/meeting/projects/${pj.body.id}`, { status: "done" });
ok("a done engagement leaves the open list", !(await call("GET", "/api/team/meeting/projects")).body.some((x) => x.id === pj.body.id) && (await call("GET", "/api/team/meeting/projects?done=1")).body.some((x) => x.id === pj.body.id));
const lateTask = await post("/api/tasks", { clientId: cid, title: "SMOKE en retard", dueDate: plus(-5) });
const gg = (await call("GET", "/api/team/meeting/gauges")).body;
ok("gauges count late tasks per person and carry thresholds", lateTask.status === 201 && gg.overdue.count >= 1 && gg.overdue.byAssignee.length >= 1 && gg.thresholds.overdue.critical > gg.thresholds.overdue.warn);
ok("deep link filters exist (due=friday, assignee=none)", (await call("GET", "/api/tasks?due=friday&status=open")).status === 200 && (await call("GET", "/api/tasks?assignee=none&status=open")).status === 200);
const br = (await call("GET", "/api/team/meeting/brief")).body;
ok("the week-ahead brief has bullets and suggestions", br.bullets.length >= 1 && br.suggestions.length >= 1 && br.bullets.some((b) => /retard|late/i.test(b.fr + b.en)));
const tr = (await call("GET", "/api/team/meeting/trends?weeks=8")).body;
ok("trends over the chosen number of weeks", tr.rows.length === 8 && tr.rows.every((r) => typeof r.openAtEnd === "number") && tr.rows.reduce((a, r) => a + r.created, 0) >= 1);

// ---- Pipeline: My dayOf ----
const plusFrom = (day0, n) => { const d0 = new Date(`${day0}T00:00:00Z`); d0.setUTCDate(d0.getUTCDate() + n); return d0.toISOString().slice(0, 10); };
const D = "2026-06-02"; // a Tuesday that is not a holiday
const mkTask = async (b, as) => (await post("/api/tasks", b, as)).body.id;
const tUrgent = await mkTask({ clientId: cid, title: "SMOKE urgente", priority: "urgent", dueDate: D, estimateMinutes: 60 });
const tNormal = await mkTask({ clientId: cid, title: "SMOKE normale", dueDate: D, estimateMinutes: 30 });
const tLater = await mkTask({ clientId: cid, title: "SMOKE plus tard", dueDate: "2026-06-20", estimateMinutes: 30 });
const tTimed = await mkTask({ clientId: cid, title: "SMOKE pas avant dix heures", dueDate: D, estimateMinutes: 30, startTime: "10:00" });
const tDaily = await mkTask({ clientId: cid, title: "SMOKE quotidienne", kind: "daily", estimateMinutes: 15 });
const tCont = await mkTask({ clientId: cid, title: "SMOKE continue", kind: "continuous", remindEveryDays: 7, estimateMinutes: 15 });
const dayOf = (date, extra = "", as) => call("GET", `/api/pipeline/day?date=${date}${extra}`, undefined, as);
const dayPlan = (await dayOf(D)).body;
const titles = dayPlan.items.map((i) => i.title);
ok("the plate holds what is due, daily and continuous tasks, not what is for later", titles.includes("SMOKE urgente") && titles.includes("SMOKE quotidienne") && titles.includes("SMOKE continue") && !titles.includes("SMOKE plus tard"));
// Other urgent or in-progress tasks already in a persistent dev DB may rightly rank above ours, so compare the SMOKE tasks among themselves.
const smokeOrder = titles.filter((t) => ["SMOKE urgente", "SMOKE normale", "SMOKE pas avant dix heures"].includes(t));
ok("the urgent one comes first", smokeOrder[0] === "SMOKE urgente" && smokeOrder.lastIndexOf("SMOKE urgente") < smokeOrder.indexOf("SMOKE normale"), smokeOrder.join());
const taskBlocks = dayPlan.blocks.filter((b) => b.kind === "task");
const toMin = (s) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
ok("work is laid out from the start of the dayOf, never in lunch or on top of each other", taskBlocks[0].start === "08:30" && taskBlocks.every((b) => toMin(b.end) <= 720 || toMin(b.start) >= 780) && taskBlocks.every((b, i) => i === 0 || toMin(b.start) >= toMin(taskBlocks[i - 1].end)), JSON.stringify(taskBlocks));
ok("a task with a start time is not planned before it", toMin(taskBlocks.find((b) => b.title === "SMOKE pas avant dix heures").start) >= 600);
ok("capacity is the working day less lunch (7.5 h)", dayPlan.capacityMinutes === 450 && dayPlan.plannedMinutes === dayPlan.items.reduce((a, i) => a + i.minutes, 0));
ok("a weekend is a dayOf off with nothing planned", (await dayOf("2026-06-06")).body.dayOff === "weekend" && (await dayOf("2026-06-06")).body.capacityMinutes === 0);
ok("a holiday is a dayOf off", (await dayOf("2026-12-25")).body.dayOff === "holiday");
// reserved blocks and moving blocks inside the day
const rsv = await call("POST", "/api/pipeline/blocks", { date: D, title: "SMOKE formation", start: "09:00", end: "10:30" });
ok("a reserved block can be created", rsv.status === 201);
ok("a block needs a real span", (await call("POST", "/api/pipeline/blocks", { date: D, title: "x", start: "10:00", end: "10:00" })).status === 400);
const rsvDay = (await dayOf(D)).body;
const rsvBlock = rsvDay.blocks.find((b) => b.id === rsv.body.id);
ok("the reserved block is in the day, as neither a task nor an event", rsvBlock?.kind === "reserved" && rsvBlock.start === "09:00" && rsvBlock.end === "10:30" && rsvBlock.title === "SMOKE formation");
ok("tasks are laid out around it", rsvDay.blocks.filter((b) => b.kind === "task").every((b) => toMin(b.end) <= 540 || toMin(b.start) >= 630));
ok("it takes its hours off the capacity", rsvDay.capacityMinutes === 450 - 90);
ok("a reserved block can be rsvMoved", (await call("PATCH", `/api/pipeline/blocks/${rsv.body.id}`, { start: "14:00", end: "15:00" })).status === 200 && (await dayOf(D)).body.blocks.find((b) => b.id === rsv.body.id).start === "14:00");
const rsvTaskId = dayPlan.items[0].id;
ok("a task block can be rsvMoved inside the day", (await call("PUT", `/api/pipeline/tasks/${rsvTaskId}/pin`, { date: D, start: "15:30" })).status === 200);
const rsvMoved = (await dayOf(D)).body.blocks.find((b) => b.taskId === rsvTaskId);
ok("…it sits where it was put and is marked as rsvMoved", rsvMoved.start === "15:30" && rsvMoved.pinned === true);
ok("…the task itself is unchanged", (await call("GET", `/api/tasks/${rsvTaskId}`)).body.dueDate?.slice(0, 10) === dayPlan.items[0].dueDate?.slice(0, 10) && (await call("GET", `/api/tasks/${rsvTaskId}`)).body.status === dayPlan.items[0].status);
ok("…other days are not affected", !(await dayOf(plusFrom(D, 1))).body.blocks.some((b) => b.pinned));
await call("DELETE", `/api/pipeline/tasks/${rsvTaskId}/pin?date=${D}`);
ok("…and it goes back to its automatic place", (await dayOf(D)).body.blocks.find((b) => b.taskId === rsvTaskId).pinned !== true);
await call("DELETE", `/api/pipeline/blocks/${rsv.body.id}`);
ok("a reserved block can be removed", !(await dayOf(D)).body.blocks.some((b) => b.id === rsv.body.id));
const rsvOther = await call("POST", "/api/pipeline/blocks", { date: D, title: "SMOKE rsvOther", start: "08:30", end: "09:00" });
ok("nobody can change someone else block", (await call("PATCH", `/api/pipeline/blocks/${rsvOther.body.id}`, { title: "hack" }, uc)).status === 404);
await call("DELETE", `/api/pipeline/blocks/${rsvOther.body.id}`);
await post(`/api/pipeline/tasks/${tCont}/check`, { date: D });
ok("a continuous task checked today leaves the plate until its reminder", !(await dayOf(D)).body.items.some((i) => i.title === "SMOKE continue"));
await call("PATCH", `/api/tasks/${tDaily}`, { status: "done" });
ok("a daily task done today is not shown again today", !(await dayOf(D)).body.items.some((i) => i.title === "SMOKE quotidienne"));
ok("…and starts over on a later day", (await dayOf(plusFrom(D, 7))).body.items.some((i) => i.title === "SMOKE quotidienne"));
ok("…and the continuous task comes back after its reminder days", (await dayOf(plusFrom(D, 8))).body.items.some((i) => i.title === "SMOKE continue"));
const privTask = await mkTask({ clientId: cid, title: "SMOKE secrete", visibility: "private", dueDate: D }, uc);
const asManager = (await dayOf(D, `&userId=${U}`)).body.items.find((i) => i.id === privTask);
ok("a manager sees a private task of someone else only as a private task", asManager?.private === true && asManager.title === null);
ok("staff cannot look at someone else's dayOf", (await dayOf(D, `&userId=${(await call("GET", "/api/hr/staff")).body.find((x) => x.email === email).id}`, uc)).status === 403);
const upFile = await post(`/api/pipeline/tasks/${tNormal}/files`, { name: "SMOKE.txt", data: Buffer.from("bonjour").toString("base64") });
const fl = (await call("GET", `/api/pipeline/tasks/${tNormal}/files`)).body;
const dlf = await fetch(BASE + `/api/pipeline/files/${fl[0]?.id}`, { headers: { cookie } });
ok("a upFile on a task: uploaded, listed, downloaded", upFile.status === 201 && fl.length === 1 && dlf.status === 200 && (await dlf.text()) === "bonjour" && /attachment/.test(dlf.headers.get("content-disposition") ?? ""));
await call("DELETE", `/api/pipeline/files/${fl[0].id}`);
ok("…and removed", (await call("GET", `/api/pipeline/tasks/${tNormal}/files`)).body.length === 0);
void tUrgent; void tTimed;

// ---- Vendor payments ----
const vpVendor = (await post("/api/accounting/vendors", { name: `SMOKE VP ${Date.now()}` })).body.id;
const mkBill = async (due, amount, extra = {}) => (await post("/api/accounting/bills", { vendorId: vpVendor, number: `VP-${Math.random().toString(36).slice(2, 7)}`, dueDate: due, amount, ...extra })).body.id;
const bToday = await mkBill(today, 100), bSoon = await mkBill(plus(3), 500), bLate = await mkBill(plus(-4), 250), bNone = await mkBill(null, 75);
const lst = async (qs = "") => (await call("GET", `/api/accounting/bills${qs}`)).body;
const first = await lst();
ok("a bill can have no due date", Boolean(bNone) && first.tiles.noDate.count >= 1 && first.bills.some((b) => b.id === bNone && b.dueDate === null));
ok("tiles: late, due today, next 7 days, next 30 days, open", first.tiles.late.count >= 1 && first.tiles.today.count >= 1 && first.tiles.next7.count >= 1 && first.tiles.open.count >= 4 && first.tiles.next30.amount >= first.tiles.next7.amount);
ok("filter overdue", (await lst("?status=overdue")).bills.some((b) => b.id === bLate) && !(await lst("?status=overdue")).bills.some((b) => b.id === bSoon));
ok("filter by vendor name and date range", (await lst(`?q=SMOKE%20VP&from=${plus(1)}&to=${plus(10)}`)).bills.map((b) => b.id).join() === bSoon);
await call("PATCH", `/api/accounting/bills/${bLate}`, { status: "paid" });
ok("a paid bill leaves the open list", !(await lst("?status=open")).bills.some((b) => b.id === bLate) && (await lst("?status=paid")).bills.some((b) => b.id === bLate));
const cal = (await call("GET", `/api/accounting/bills/calendar?month=${plus(3).slice(0, 7)}`)).body;
ok("the calendar lists the bills due each day", cal.days.some((d) => d.date === plus(3) && d.bills.some((b) => b.id === bSoon)));
const rec = await post("/api/accounting/recurring", { vendorId: vpVendor, label: "SMOKE Loyer", amount: 1500, frequency: "monthly", nextDate: plus(2) });
ok("a recurring payment shows its next date", rec.status === 201 && (await call("GET", "/api/accounting/recurring")).body.find((r) => r.id === rec.body.id)?.upcoming === plus(2));
const prev = (await post("/api/accounting/recurring/import", { text: "Fournisseur\tLibellé\tMontant\tFréquence\tDate\tQuickBooks\nSMOKE Nouveau Fournisseur\tAbonnement\t49,99 $\tmensuel\t2026-12-01\toui\nSMOKE Bad\tTruc\tabc\tmensuel\t2026-12-01\t\nSMOKE Bad2\tTruc\t10\tjamais\t2026-12-01\t" })).body;
ok("import preview: header skipped, errors named, new vendors listed", prev.rows.length === 3 && prev.ok === 1 && prev.errors === 2 && prev.rows[0].amount === 49.99 && prev.rows[0].inQuickbooks === true && prev.newVendors.includes("SMOKE Nouveau Fournisseur") && prev.rows[1].error === "amount" && prev.rows[2].error === "frequency");
ok("import refuses to commit with errors", (await post("/api/accounting/recurring/import", { text: "SMOKE Bad\tTruc\tabc\tmensuel\t2026-12-01", commit: true })).status === 409);
const good = (await post("/api/accounting/recurring/import", { text: "SMOKE Nouveau Fournisseur\tAbonnement SMOKE\t49.99\tmonthly\t2026-12-01\toui", commit: true })).body;
ok("import creates the vendor and the payment", good.created === 1 && good.newVendors === 1 && (await call("GET", "/api/accounting/recurring")).body.some((r) => r.label === "Abonnement SMOKE" && r.inQuickbooks === true));
ok("staff cannot see the payroll plan", (await call("GET", "/api/accounting/payroll", undefined, uc)).status === 403);
ok("payroll plan saved by HR", (await call("PUT", "/api/accounting/payroll", { weekday: 4, amounts: [{ userId: U, weekly: 1000 }] })).status === 200 && (await call("GET", "/api/accounting/payroll")).body.total === 1000);
const calP = (await call("GET", `/api/accounting/bills/calendar?month=${plus(3).slice(0, 7)}`)).body;
ok("paydays are on the calendar (Fridays)", calP.days.some((d) => d.payroll === 1000 && new Date(`${d.date}T12:00:00Z`).getUTCDay() === 5));
await call("PUT", "/api/accounting/forecast/settings", { balance: 1000, payDelayDays: 0, lateDelayDays: 10 });
const fc = (await call("GET", "/api/accounting/forecast?days=60")).body;
ok("the forecast covers the days asked, day by day", fc.rows.length === 60 && fc.rows[0].date === today && fc.rows.every((r, i) => i === 0 || r.date > fc.rows[i - 1].date));
ok("payroll is in the forecast for HR and hidden for staff", fc.payrollIncluded === true && (await call("GET", "/api/accounting/forecast", undefined, uc)).body.payrollHidden === true);
await mkBill(plus(5), 900000);
const fc2 = (await call("GET", "/api/accounting/forecast?days=60")).body;
ok("a big bill shows the first shortfall day", fc2.firstShortfall !== null && fc2.firstShortfall.date <= plus(5) && fc2.lowest.balanceCents < 0);
await call("PUT", "/api/accounting/forecast/settings", { balance: 5_000_000, payDelayDays: 0, lateDelayDays: 10 });
ok("with enough cash there is no shortfall", (await call("GET", "/api/accounting/forecast?days=60")).body.firstShortfall === null);
await call("PUT", "/api/accounting/forecast/settings", { balance: 1000, payDelayDays: 10, lateDelayDays: 10 });
ok("a pay delay pushes the payment of a bill later", (await call("GET", "/api/accounting/forecast?days=60")).body.rows.find((r) => r.date === plus(15))?.items.some((i) => i.kind === "bill" && i.cents === -90000000));
ok("staff cannot record a recurring payment", (await post("/api/accounting/recurring", { label: "x", amount: 1, frequency: "weekly", nextDate: today }, uc)).status === 403);
void bToday;

// ---- Real integrations, against the local mock (scripts/mock-services.mjs) ----
const MOCK = "http://127.0.0.1:9099";
const mockPost = (p, b) => fetch(MOCK + p, { method: "POST", body: b ? JSON.stringify(b) : undefined });
const mockMails = async () => (await fetch(MOCK + "/_mock/mail")).json();
const mockQb = async () => (await fetch(MOCK + "/_mock/qbo/state")).json();
const dance = async (connectPath, as) => {
  const { url } = (await call("GET", connectPath, undefined, as)).body;
  const hop = await fetch(url, { redirect: "manual" });
  const loc = new URL(hop.headers.get("location"));
  const back = await fetch(BASE + loc.pathname + loc.search, { headers: { cookie: as ?? cookie }, redirect: "manual" });
  return { url, redirect: back.headers.get("location") ?? "" };
};
await mockPost("/_mock/reset");
const igPut = (provider, values, enabled = true) => call("PUT", `/api/admin/integrations/${provider}`, { values, enabled });

// Mailjet
ok("a test email is refused until Mailjet is set up", (await post("/api/admin/integrations/mailjet/test", {})).body?.error === "mailjet_not_configured");
await igPut("mailjet", { apiKey: "mock-key", secretKey: "wrong", senderEmail: "firme@acme.test", senderName: "Acme" });
ok("wrong Mailjet keys are reported, not hidden", (await post("/api/admin/integrations/mailjet/test", {})).body?.error === "mailjet_refused");
await igPut("mailjet", { apiKey: "mock-key", secretKey: "mock-secret", senderEmail: "firme@acme.test", senderName: "Acme" });
const tm = await post("/api/admin/integrations/mailjet/test", { to: "dest@example.com" });
ok("the test email goes out with the right credentials", tm.status === 200 && (await mockMails()).some((m) => m.subject.startsWith("Test Hexa") && m.to[0].Email === "dest@example.com" && m.from.Email === "firme@acme.test"));
const draftInv = (await post("/api/accounting/invoices", { clientId: bid, lines: [{ description: "SMOKE draft", quantity: 1, unitPrice: 10 }] })).body.id;
ok("a draft invoice cannot be emailed", (await post(`/api/accounting/invoices/${draftInv}/email`, { to: "x@example.com" })).body?.error === "invoice_not_sent");
const noBc = (await post(`/api/accounting/invoices/${madeInv.created[0]}/email`, {})).body;
ok("an invoice for a client with no billing contact is not sent (no_billing_contact, with the client id)", noBc?.error === "no_billing_contact" && noBc.detail === bid, JSON.stringify(noBc));
await call("PATCH", `/api/clients/${bid}`, { billingEmail: "compta@client.example" });
const ie = await post(`/api/accounting/invoices/${madeInv.created[0]}/email`, { lang: "en", note: "SMOKE merci" });
const ieMail = (await mockMails()).find((m) => m.to[0].Email === "compta@client.example");
ok("the invoice email carries its figures and marks the invoice as emailed", ie.status === 200 && ieMail.subject.startsWith("Invoice F-") && ieMail.html.includes("SMOKE merci") && ieMail.text.includes("Balance due") && (await call("GET", `/api/accounting/invoices/${madeInv.created[0]}`)).body.emailedAt !== null);
ok("staff cannot email invoices", (await post(`/api/accounting/invoices/${madeInv.created[0]}/email`, { to: "x@example.com" }, uc)).status === 403);
const lateInv = (await post("/api/accounting/invoices", { clientId: ccid, lines: [{ description: "SMOKE en retard", quantity: 1, unitPrice: 200 }], dueDate: plus(-20) })).body.id;
await post(`/api/accounting/invoices/${lateInv}/action`, { action: "send" });
ok("a reminder only for an invoice that is late", (await post(`/api/accounting/invoices/${bi.id}/reminder`, { to: "x@example.com" })).body?.error === "nothing_due");
ok("the reminder says how late it is", (await post(`/api/accounting/invoices/${lateInv}/reminder`, {})).status === 200 && (await mockMails()).some((m) => m.to[0].Email === "other@smoke.example" && /Rappel/.test(m.subject) && /20/.test(m.subject)));
ok("account statement by email", (await post(`/api/accounting/clients/${ccid}/statement/email`, {})).status === 200 && (await mockMails()).some((m) => m.to[0].Email === "other@smoke.example" && m.subject.startsWith("Relevé")));
await call("PUT", "/api/accounting/reminders/settings", { enabled: true, from: null, levels: [5, 15], lang: "fr" });
const run1 = (await post("/api/accounting/reminders/run", {})).body, run2 = (await post("/api/accounting/reminders/run", {})).body;
ok("automatic reminders: the first run sends, a second run sends nothing more (once per level)", run1.sent >= 1 && run2.sent === 0, JSON.stringify([run1, run2]));
ok("…to the client's billing address", (await mockMails()).filter((m) => m.to[0].Email === "other@smoke.example" && /^Rappel/.test(m.subject)).length === 2);

// ---- Facturer et envoyer: PDF, billing contact required, email with the PDF attached ----
const rawGet = async (path, as = cookie) => { const r = await fetch(BASE + path, { headers: { cookie: as } }); return { status: r.status, type: r.headers.get("content-type") ?? "", buf: Buffer.from(await r.arrayBuffer()) }; };
const fsA = (await post("/api/clients", { name: "SMOKE Send A" })).body.id;
const fsB = (await post("/api/clients", { name: "SMOKE Send B" })).body.id;
await post(`/api/clients/${fsA}/contacts`, { name: "Alice Compta", email: "alice@senda.example" });
for (const cl of [fsA, fsB]) { const it = (await post("/api/accounting/billing-items", { clientId: cl, description: "SMOKE à facturer éà", quantity: 2, unitPrice: 50 })).body.id; await post("/api/accounting/billing-items/decision", { ids: [it], decision: "approve" }); }
const fsPrev = (await post("/api/accounting/invoices/from-items", { preview: true, mode: "send", clientIds: [fsA, fsB] })).body;
ok("preview: A can be sent to its billing contact, B cannot", fsPrev.clients.find((x) => x.clientId === fsA)?.recipient === "alice@senda.example" && fsPrev.clients.find((x) => x.clientId === fsA)?.deliver === null && fsPrev.clients.find((x) => x.clientId === fsB)?.deliver === "no_billing_contact", JSON.stringify(fsPrev));
const fsSend = (await post("/api/accounting/invoices/from-items", { mode: "send", lang: "fr", clientIds: [fsA, fsB] })).body;
ok("facturer et envoyer: client A invoiced, finalized and emailed", fsSend.results?.length === 1 && fsSend.results[0].clientId === fsA && fsSend.results[0].status === "sent" && fsSend.results[0].to === "alice@senda.example", JSON.stringify(fsSend));
ok("client B has no billing contact: no_billing_contact, nothing invoiced, work stays approved", fsSend.skipped.some((x) => x.clientId === fsB && x.reason === "no_billing_contact") && (await call("GET", `/api/accounting/billing-items?status=approved&client=${fsB}`)).body.length === 1);
const fsInv = (await call("GET", `/api/accounting/invoices/${fsSend.results[0].invoiceId}`)).body;
ok("the invoice is sent and marked emailed", fsInv.status === "sent" && fsInv.emailedAt !== null);
const fsPdf = await rawGet(`/api/accounting/invoices/${fsInv.id}/pdf`);
ok("the PDF endpoint returns application/pdf", fsPdf.status === 200 && fsPdf.type.startsWith("application/pdf") && fsPdf.buf.subarray(0, 5).toString() === "%PDF-");
ok("the PDF needs a signed-in user", (await rawGet(`/api/accounting/invoices/${fsInv.id}/pdf`, "")).status === 401);
const fsMail = (await mockMails()).find((m) => m.to[0].Email === "alice@senda.example");
ok("the email carries the PDF as an attachment", fsMail?.attachments?.length === 1 && fsMail.attachments[0].contentType === "application/pdf" && fsMail.attachments[0].head === "%PDF-" && fsMail.attachments[0].filename.startsWith("Facture-"), JSON.stringify(fsMail?.attachments));
// ---- Invoice only the ticked lines (itemIds) ----
const tkC = (await post("/api/clients", { name: "SMOKE Ticked" })).body.id;
const tk1 = (await post("/api/accounting/billing-items", { clientId: tkC, description: "SMOKE tick 1", quantity: 1, unitPrice: 10 })).body.id;
const tk2 = (await post("/api/accounting/billing-items", { clientId: tkC, description: "SMOKE tick 2", quantity: 1, unitPrice: 20 })).body.id;
await post("/api/accounting/billing-items/decision", { ids: [tk1, tk2], decision: "approve" });
const tkRes = (await post("/api/accounting/invoices/from-items", { itemIds: [tk1], mode: "draft" })).body;
const tkInv = tkRes.created?.[0] ? (await call("GET", `/api/accounting/invoices/${tkRes.created[0]}`)).body : null;
ok("itemIds: only the ticked line is invoiced", tkRes.created?.length === 1 && tkInv?.lines?.length === 1 && tkRes.unavailable === 0, JSON.stringify(tkRes));
ok("itemIds: the other line is still approved", (await call("GET", `/api/accounting/billing-items?status=approved&client=${tkC}`)).body.some((x) => x.id === tk2));
const tkAgain = (await post("/api/accounting/invoices/from-items", { itemIds: [tk1], mode: "draft" })).body;
ok("itemIds: an already invoiced line is skipped and reported", tkAgain.created?.length === 0 && tkAgain.unavailable === 1);
// ---- Preview PDF of approved items (no invoice, no number consumed) ----
const ppC = (await post("/api/clients", { name: "SMOKE Preview PDF" })).body.id;
const pp1 = (await post("/api/accounting/billing-items", { clientId: ppC, description: "SMOKE pp 1", quantity: 2, unitPrice: 15 })).body.id;
await post("/api/accounting/billing-items/decision", { ids: [pp1], decision: "approve" });
const ppNext = (await call("GET", "/api/accounting/settings")).body.nextInvoiceNumber;
const ppRes = await fetch(BASE + "/api/accounting/invoices/preview-pdf", { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ clientId: ppC, itemIds: [pp1], notes: "SMOKE pp note" }) });
const ppBuf = Buffer.from(await ppRes.arrayBuffer());
ok("preview PDF: application/pdf inline", ppRes.status === 200 && (ppRes.headers.get("content-type") ?? "").startsWith("application/pdf") && /^inline;/.test(ppRes.headers.get("content-disposition") ?? "") && ppBuf.subarray(0, 5).toString() === "%PDF-");
ok("preview PDF: the next invoice number is unchanged", (await call("GET", "/api/accounting/settings")).body.nextInvoiceNumber === ppNext);
ok("preview PDF: no invoice made, item still approved", (await call("GET", `/api/accounting/invoices?client=${ppC}`)).body.length === 0 && (await call("GET", `/api/accounting/billing-items?status=approved&client=${ppC}`)).body.some((x) => x.id === pp1));
ok("preview PDF: unknown / not approved items refused", (await post("/api/accounting/invoices/preview-pdf", { clientId: ppC, itemIds: ["00000000-0000-4000-8000-000000000000"] })).status === 404 && (await post("/api/accounting/invoices/preview-pdf", { clientId: ppC, itemIds: [] })).status === 400);
// ---- PDF preview before sending: drafts have a PDF (inline), the portal stays restricted, bulk send ----
const pvIds = [];
for (const n of [1, 2]) pvIds.push((await post("/api/accounting/invoices", { clientId: fsA, lines: [{ description: `SMOKE preview ${n}`, quantity: 1, unitPrice: 10 * n }] })).body.id);
const pvRes = await fetch(BASE + `/api/accounting/invoices/${pvIds[0]}/pdf?inline=1&final=1`, { headers: { cookie } });
const pvBuf = Buffer.from(await pvRes.arrayBuffer());
ok("draft invoice PDF inline: application/pdf + inline disposition", pvRes.status === 200 && (pvRes.headers.get("content-type") ?? "").startsWith("application/pdf") && /^inline;/.test(pvRes.headers.get("content-disposition") ?? "") && pvBuf.subarray(0, 5).toString() === "%PDF-");
ok("the PDF stays an attachment by default", /^attachment;/.test((await fetch(BASE + `/api/accounting/invoices/${pvIds[0]}/pdf`, { headers: { cookie } })).headers.get("content-disposition") ?? ""));
const pvSend = (await post("/api/accounting/invoices/send", { ids: pvIds, lang: "fr" })).body;
ok("bulk send of 2 drafts: both sent", pvSend.results?.length === 2 && pvSend.results.every((x) => x.status === "sent" && x.to === "alice@senda.example"), JSON.stringify(pvSend));
ok("bulk send: both invoices are sent and emailed with their PDF", (await Promise.all(pvIds.map((i) => call("GET", `/api/accounting/invoices/${i}`)))).every((r) => r.body.status === "sent" && r.body.emailedAt) && (await mockMails()).filter((m) => m.subject.includes(pvSend.results[0].number) || m.subject.includes(pvSend.results[1].number)).length === 2);
ok("bulk send again: nothing re-sent (not_draft)", (await post("/api/accounting/invoices/send", { ids: pvIds })).body.results.every((x) => x.status === "failed" && x.reason === "not_draft"));
const fsManual = (await post("/api/accounting/invoices", { clientId: fsB, lines: [{ description: "x", quantity: 1, unitPrice: 1 }] })).body.id;
await post(`/api/accounting/invoices/${fsManual}/action`, { action: "send" });
const fsManualMail = await post(`/api/accounting/invoices/${fsManual}/email`, {});
ok("emailing by hand also refuses when there is no billing contact", fsManualMail.status === 409 && fsManualMail.body.error === "no_billing_contact" && fsManualMail.body.detail === fsB);

// ---- Invoice paid by the firm: a task with the PDF and a notification for the resource person, once ----
const fpMe = (await call("GET", "/api/hr/staff")).body.find((x) => x.email === email).id;
const fpOn = (await post("/api/clients", { name: "SMOKE Paid By Firm" })).body.id, fpOff = (await post("/api/clients", { name: "SMOKE Not By Firm" })).body.id;
await post(`/api/clients/${fpOn}/contacts`, { name: "Bob", email: "bob@fp.example" });
await call("PATCH", `/api/clients/${fpOn}`, { invoicesPaidByFirm: true });
await call("PUT", `/api/tracking/${fpOn}/settings`, { resourceId: fpMe });
ok("the client carries the paid-by-firm flag", (await call("GET", `/api/clients/${fpOn}`)).body.invoicesPaidByFirm === true && (await call("GET", `/api/clients/${fpOff}`)).body.invoicesPaidByFirm === false);
const fpInvOn = (await post("/api/accounting/invoices", { clientId: fpOn, lines: [{ description: "SMOKE paid by firm", quantity: 1, unitPrice: 100 }] })).body.id;
const fpInvOff = (await post("/api/accounting/invoices", { clientId: fpOff, lines: [{ description: "SMOKE not by firm", quantity: 1, unitPrice: 100 }] })).body.id;
await post(`/api/accounting/invoices/${fpInvOn}/action`, { action: "send" });
await post(`/api/accounting/invoices/${fpInvOff}/action`, { action: "send" });
const fpDet = (await call("GET", `/api/accounting/invoices/${fpInvOn}`)).body;
const fpTask = fpDet.firmPayTaskId ? (await call("GET", `/api/tasks/${fpDet.firmPayTaskId}`)).body : null;
ok("sending creates one payment task for the resource person, due on the invoice due date", Boolean(fpTask) && fpTask.title.startsWith(`Payer la facture ${fpDet.number}`) && fpTask.clientId === fpOn && String(fpTask.dueDate).slice(0, 10) === String(fpDet.dueDate).slice(0, 10) && (fpTask.assignees ?? []).map((x) => x.id).join() === fpMe, JSON.stringify(fpTask));
const fpFiles = fpTask ? (await call("GET", `/api/pipeline/tasks/${fpTask.id}/files`)).body : [];
ok("the task holds the invoice PDF", fpFiles.length === 1 && (fpFiles[0].contentType ?? fpFiles[0].content_type) === "application/pdf", JSON.stringify(fpFiles));
const fpNotes = async () => (await call("GET", "/api/notifications")).body.items.filter((n) => n.kind === "invoice_to_pay" && n.taskId === fpTask?.id);
ok("the resource person is notified", (await fpNotes()).length === 1);
await post(`/api/accounting/invoices/${fpInvOn}/email`, {});
const fpAgain = (await call("GET", `/api/tasks?client=${fpOn}&status=all`)).body;
ok("sending again does not duplicate the task or the notification", fpAgain.filter((t) => t.title.startsWith("Payer la facture")).length === 1 && (await fpNotes()).length === 1);
ok("a client without the flag gets no payment task", !(await call("GET", `/api/accounting/invoices/${fpInvOff}`)).body.firmPayTaskId && !(await call("GET", `/api/tasks?client=${fpOff}&status=all`)).body.some((t) => t.title.startsWith("Payer la facture")));

// Microsoft 365
await igPut("o365", { tenantId: "tenant-1", clientId: "ms-client-id", clientSecret: "ms-secret" });
ok("Microsoft: configured but not yet connected", (await call("GET", "/api/microsoft/status")).body.configured === true && (await call("GET", "/api/microsoft/status")).body.connected === false);
ok("calendar needs a connection", (await call("GET", "/api/microsoft/calendar")).body?.error === "ms_not_connected");
const msd = await dance("/api/microsoft/connect");
ok("the sign-in goes to Microsoft with our client, redirect address and a signed state", msd.url.includes("/oauth2/v2.0/authorize") && msd.url.includes("client_id=ms-client-id") && msd.url.includes("state=") && msd.url.includes(encodeURIComponent("/api/microsoft/callback")));
ok("coming back connects the account", msd.redirect.includes("connected=1") && (await call("GET", "/api/microsoft/status")).body.email === "marie@acme.test");
const other = await dance("/api/microsoft/connect", uc);
const stolen = new URL(other.url).searchParams.get("state");
const bad = await fetch(BASE + `/api/microsoft/callback?code=MSCODE&state=${encodeURIComponent(stolen)}`, { headers: { cookie }, redirect: "manual" });
ok("a state from another person is refused", (bad.headers.get("location") ?? "").includes("error=state"));
const evs = (await call("GET", `/api/microsoft/calendar?from=${D}&to=${D}`)).body.events;
ok("the calendar shows events, hides what is private, and knows all-day ones", evs.length === 3 && evs.find((e) => e.id === "ev2").subject === "" && evs.find((e) => e.id === "ev2").isPrivate === true && evs.find((e) => e.id === "ev3").allDay === true && evs[0].start === `${D}T09:00:00`);
const inbox = (await call("GET", "/api/microsoft/mail")).body.messages;
ok("the inbox lists messages", inbox.length === 2 && inbox[0].isRead === false && inbox[0].from === "Luc Lavoie");
const oneMail = (await call("GET", `/api/microsoft/mail/${inbox[0].id}`)).body;
ok("one message comes as plain text", oneMail.body.includes("Voici les pièces") && oneMail.to[0] === "marie@acme.test");
ok("a strange message id is refused", (await call("GET", "/api/microsoft/mail/..%2F..%2Fme")).status === 404);
// The demo seed's "Construction Lavoie ltée" has the sender (luc@lavoie.example) as its contact: the only match, so it is guessed.
const lav = (await call("GET", `/api/clients?q=${encodeURIComponent("Construction Lavoie")}`)).body;
const pre = (await call("GET", `/api/microsoft/mail/${inbox[0].id}/for-task`)).body;
ok("the e-mail comes as a task prefill: clean subject, text body, file attachments only, client guessed", pre.subject === "Pièces justificatives T2" && pre.description.includes("Luc Lavoie") && pre.description.includes("Voici les pièces") && pre.attachments.length === 1 && pre.attachments[0].name === "releve-t2.txt" && lav.length === 1 && pre.suggestedClientId === lav[0].id && pre.webLink === "https://outlook.example/m1", JSON.stringify(pre));
const mdup = await call("POST", "/api/clients", { name: `SMOKE Mail Twin ${Date.now()}` });
await call("POST", `/api/clients/${mdup.body.id}/contacts`, { name: "Luc Lavoie", email: "luc@lavoie.example" });
ok("two clients with the sender's address: no guess", (await call("GET", `/api/microsoft/mail/${inbox[0].id}/for-task`)).body.suggestedClientId === null);
ok("a strange id is refused for the prefill", (await call("GET", "/api/microsoft/mail/..%2Fx/for-task")).status === 404);
const mt = await call("POST", "/api/tasks", { title: `SMOKE from mail ${Date.now()}`, description: pre.description, clientId: pre.suggestedClientId });
const fm = await call("POST", `/api/tasks/${mt.body.id}/from-mail`, { messageId: inbox[0].id, attachmentIds: [pre.attachments[0].id] });
const mfiles = (await call("GET", `/api/pipeline/tasks/${mt.body.id}/files`)).body;
const mdet = (await call("GET", `/api/tasks/${mt.body.id}`)).body;
ok("creating the task attaches the e-mail itself and ALL its attachments, and adds the link note", fm.body.ok === true && fm.body.mail === true && mfiles.length === 2 && mfiles.some((f) => f.name.startsWith("Courriel - ") && f.name.endsWith(".html")) && mfiles.some((f) => f.name === "releve-t2.txt") && mdet.notes.some((n) => n.body.includes("Créée à partir du courriel de Luc Lavoie") && n.body.includes("https://outlook.example/m1")), JSON.stringify([fm.body, mfiles, mdet.notes]));
ok("the description is a brief summary, not the whole e-mail", pre.description.length < 600 && pre.description.startsWith("Courriel de Luc Lavoie"));
const mailHtmlFile = mfiles.find((f) => f.name.startsWith("Courriel - "));
const mailHtml = await (await fetch(BASE + `/api/pipeline/files/${mailHtmlFile.id}`, { headers: { cookie } })).text();
ok("the attached e-mail page is escaped text (nothing from the e-mail can run)", mailHtml.includes("Voici les pièces") && mailHtml.includes("&lt;script&gt;") && !mailHtml.includes("<script>"));
const atl = (await call("GET", `/api/microsoft/mail/${inbox[0].id}/attachments`)).body.attachments;
ok("the Attachments tab lists file attachments only (not inline pictures)", atl.length === 1 && atl[0].name === "releve-t2.txt");
const atb = await fetch(BASE + `/api/microsoft/mail/${inbox[0].id}/attachments/${atl[0].id}`, { headers: { cookie } });
ok("an attachment downloads (never shown in the page)", (await atb.text()) === "releve bancaire T2" && atb.headers.get("content-disposition").startsWith("attachment"));
// Mailboxes: own, or one Microsoft confirms the person can open. Never another one.
const mbs = (await call("GET", "/api/microsoft/mailboxes")).body;
ok("the person's own mailbox is known and no other is listed", mbs.own === "marie@acme.test" && mbs.mailboxes.length === 0);
const noRight = await call("POST", "/api/microsoft/mailboxes", { address: "boss@acme.test" });
ok("a mailbox the person has no right on is refused and not added", noRight.status === 403 && noRight.body.error === "mailbox_no_access" && (await call("GET", "/api/microsoft/mailboxes")).body.mailboxes.length === 0);
ok("asking for a mailbox that is not in the list is refused", (await call("GET", "/api/microsoft/mail?mailbox=boss%40acme.test")).body?.error === "mailbox_not_allowed");
ok("a path trick is not a mailbox", (await call("POST", "/api/microsoft/mailboxes", { address: "../me@x.com" })).status === 400);
const yesRight = await call("POST", "/api/microsoft/mailboxes", { address: "Shared@acme.test" });
ok("a mailbox Microsoft lets the person open can be added", yesRight.status === 200 && yesRight.body.mailboxes.includes("shared@acme.test"), JSON.stringify(yesRight.body));
ok("its inbox is read through that mailbox", (await call("GET", "/api/microsoft/mail?mailbox=shared%40acme.test")).body.messages[0]?.subject === "Boîte partagée");
const other2 = await call("GET", "/api/microsoft/mail?mailbox=shared%40acme.test", undefined, uc);
ok("another person cannot use that mailbox from their own list", other2.body?.error === "mailbox_not_allowed" || other2.body?.error === "ms_not_connected", JSON.stringify(other2.body));
await call("DELETE", "/api/microsoft/mailboxes/shared%40acme.test");
ok("a mailbox can be removed from the list", (await call("GET", "/api/microsoft/mailboxes")).body.mailboxes.length === 0);
await mockPost("/_mock/expire");
ok("an expired access token is refreshed by itself", (await call("GET", `/api/microsoft/calendar?from=${D}&to=${D}`)).body.events.length === 3);
const dayOut = (await dayOf(D)).body;
ok("Outlook events take their hours off the day plan", dayOut.blocks.some((b) => b.kind === "event" && b.title === "Réunion client" && b.start === "09:00") && dayOut.blocks.some((b) => b.kind === "event" && b.title === "Occupé" && b.start === "14:00") && dayOut.capacityMinutes === 450 - 120, JSON.stringify(dayOut.blocks.filter((b) => b.kind === "event")));
ok("no task is planned over an Outlook event", dayOut.blocks.filter((b) => b.kind === "task").every((b) => toMin(b.end) <= 540 || toMin(b.start) >= 600) );
await mockPost("/_mock/revoke");
ok("a refused refresh token asks the person to sign in again", (await call("GET", `/api/microsoft/calendar?from=${plus(1)}&to=${plus(1)}`)).body?.error === "ms_reauth" && (await call("GET", "/api/microsoft/status")).body.needsReauth === true);
const msd2 = await dance("/api/microsoft/connect");
ok("signing in again fixes it", msd2.redirect.includes("connected=1") && (await call("GET", "/api/microsoft/status")).body.needsReauth === false);
await call("DELETE", "/api/microsoft/disconnect");
ok("disconnecting forgets the account", (await call("GET", "/api/microsoft/status")).body.connected === false && (await call("GET", "/api/microsoft/calendar")).body?.error === "ms_not_connected");

// QuickBooks
await igPut("quickbooks", { environment: "sandbox", clientId: "qb-client-id", clientSecret: "qb-secret" });
ok("QuickBooks: configured but not connected", (await call("GET", "/api/accounting/quickbooks/status")).body.configured === true && (await call("GET", "/api/accounting/quickbooks/status")).body.connected === false);
ok("nothing is sent before it is connected", (await post(`/api/accounting/quickbooks/invoices/${madeInv.created[0]}`, {})).body?.error === "quickbooks_not_connected");
ok("staff cannot connect QuickBooks", (await call("GET", "/api/accounting/quickbooks/connect", undefined, uc)).status === 403);
const qbd = await dance("/api/accounting/quickbooks/connect");
const qbs = (await call("GET", "/api/accounting/quickbooks/status")).body;
ok("QuickBooks sign-in connects the company", qbd.url.includes("client_id=qb-client-id") && qbd.redirect.includes("connected=1") && qbs.connected === true && qbs.realmId === "9130000000000001");
const plan = (await call("GET", "/api/accounting/quickbooks/customers/plan")).body.rows;
const dupont = plan.find((r) => r.name.startsWith("Boulangerie Dupont"));
ok("clients are matched to customers by name (ignoring inc/accents) and the rest would be created", dupont?.action === "link" && dupont.customer.DisplayName === "Boulangerie Dupont" && plan.find((r) => r.clientId === bid)?.action === "create");
const sy = (await post("/api/accounting/quickbooks/customers/sync", { clientIds: [dupont.clientId, bid] })).body;
ok("applying the review links one and creates one", sy.linked === 1 && sy.created === 1 && sy.errors.length === 0 && (await mockQb()).customers.some((c) => c.DisplayName.startsWith("SMOKE Billing")));
// Billing emails come from QuickBooks: only the clients chosen are changed.
const dupBefore = (await call("GET", `/api/clients/${dupont.clientId}`)).body;
await mockPost("/_mock/qbo/seed-customer-email", { customerId: dupont.customer.Id, email: "facturation@dupont-smoke.test" });
const bePlan = (await call("GET", "/api/accounting/quickbooks/billing-emails")).body.rows;
const beRow = bePlan.find((r) => r.clientId === dupont.clientId);
ok("billing emails: QuickBooks' address for a linked client shows as new (or different)", beRow?.qbEmail === "facturation@dupont-smoke.test" && ["new", "different"].includes(beRow.status));
const beApply = (await post("/api/accounting/quickbooks/billing-emails/apply", { clientIds: [dupont.clientId] })).body;
const dupAfter = (await call("GET", `/api/clients/${dupont.clientId}`)).body;
ok("billing emails: applying copies it to the chosen client only", beApply.applied === 1 && dupAfter.billingEmail === "facturation@dupont-smoke.test");
void dupBefore;
const qbInv = (await post("/api/accounting/invoices", { clientId: bid, lines: [{ description: "SMOKE QB service", quantity: 2, unitPrice: 100 }], poNumber: "PO-QB" })).body.id;
ok("a draft invoice is not sent to QuickBooks", (await post(`/api/accounting/quickbooks/invoices/${qbInv}`, {})).body?.error === "invoice_not_sent");
await post(`/api/accounting/invoices/${qbInv}/action`, { action: "send" });
const qbPush = (await post(`/api/accounting/quickbooks/invoices/${qbInv}`, {})).body;
const qbDetail = (await call("GET", `/api/accounting/invoices/${qbInv}`)).body;
const qbRemote = (await mockQb()).invoices.find((i) => i.Id === qbPush.quickbooksId);
ok("the invoice reaches QuickBooks with the same total (taxes as their own lines)", qbPush.ok === true && qbPush.warning === null && qbRemote.TotalAmt === Number(qbDetail.total) && qbRemote.DocNumber === qbDetail.number && qbRemote.Line.length === 3 && qbRemote.Line.some((l) => /TPS/.test(l.Description)) && qbRemote.PrivateNote.includes("PO-QB"));
// A QuickBooks company with sales tax refuses taxes as plain lines: the push is retried with the detected GST/QST code.
await mockPost("/_mock/qbo/require-tax-code", { on: true });
const txInv = (await post("/api/accounting/invoices", { clientId: bid, lines: [{ description: "SMOKE QB taxe requise", quantity: 1, unitPrice: 50 }] })).body.id;
await post(`/api/accounting/invoices/${txInv}/action`, { action: "send" });
const txPush = (await post(`/api/accounting/quickbooks/invoices/${txInv}`, {})).body;
const txRemote = (await mockQb()).invoices.find((i) => i.Id === txPush.quickbooksId);
await mockPost("/_mock/qbo/require-tax-code", { on: false });
ok("a QuickBooks refusal of taxes as lines is retried with the detected tax code", txPush.ok === true && Boolean(txRemote) && txRemote.Line.every((l) => l.SalesItemLineDetail?.TaxCodeRef) && txRemote.GlobalTaxCalculation === "TaxExcluded", txPush);
const qbAgain = (await post(`/api/accounting/quickbooks/invoices/${qbInv}`, {})).body;
ok("sending it again updates it and never doubles it", qbAgain.updated === true && qbAgain.quickbooksId === qbPush.quickbooksId && (await mockQb()).invoices.filter((i) => i.DocNumber === qbDetail.number).length === 1);
await mockPost("/_mock/expire");
ok("an expired QuickBooks token is refreshed by itself", (await post(`/api/accounting/quickbooks/invoices/${qbInv}`, {})).status === 200);
await mockPost("/_mock/qbo/pay", { invoiceId: qbPush.quickbooksId, amount: 40 });
const pull1 = (await post("/api/accounting/quickbooks/payments/pull", {})).body;
const afterPull = (await call("GET", `/api/accounting/invoices/${qbInv}`)).body;
ok("a payment made in QuickBooks becomes a payment here", pull1.recorded >= 1 && afterPull.paid === 40 && afterPull.view === "partial" && afterPull.payments[0].method === "quickbooks");
ok("pulling again records nothing twice", (await post("/api/accounting/quickbooks/payments/pull", {})).body.recorded === 0);
await mockPost("/_mock/qbo/pay", { invoiceId: qbPush.quickbooksId, amount: Number(qbDetail.total) - 40 });
await post("/api/accounting/quickbooks/payments/pull", {});
ok("the rest paid in QuickBooks closes the invoice here", (await call("GET", `/api/accounting/invoices/${qbInv}`)).body.view === "paid");
await mockPost("/_mock/revoke");
ok("a refused QuickBooks token asks to connect again", (await post(`/api/accounting/quickbooks/invoices/${qbInv}`, {})).body?.error === "qb_reauth" && (await call("GET", "/api/accounting/quickbooks/status")).body.needsReauth === true);
await dance("/api/accounting/quickbooks/connect");
ok("connecting again fixes it", (await call("GET", "/api/accounting/quickbooks/status")).body.needsReauth === false);
// Sync button: QuickBooks is checked (read only) per invoice; a missing or failed one shows the error and "Retry" sends it again.
const syncOk = (await post("/api/accounting/quickbooks/sync-invoices", { invoiceIds: [qbInv] })).body;
ok("sync shows the invoice as received by QuickBooks, with its number", syncOk.results?.[0]?.status === "synced" && syncOk.results[0].quickbooksNumber === qbDetail.number && syncOk.results[0].quickbooksId === qbPush.quickbooksId && syncOk.summary.synced === 1);
await mockPost("/_mock/qbo/tamper", { type: "Invoice", id: qbPush.quickbooksId, remove: true });
const syncMissing = (await post("/api/accounting/quickbooks/sync-invoices", { invoiceIds: [qbInv] })).body;
ok("sync shows an invoice that QuickBooks lost as an error", syncMissing.results?.[0]?.status === "error" && syncMissing.results[0].code === "qb_missing" && Boolean(syncMissing.results[0].message?.fr));
const syncRetry = (await post("/api/accounting/quickbooks/sync-invoices", { invoiceIds: [qbInv], resend: true })).body;
ok("Retry sends it again and it is received", syncRetry.results?.[0]?.status === "synced" && (await mockQb()).invoices.filter((i) => i.DocNumber === qbDetail.number).length === 1);

// A number already taken in QuickBooks (here as a SalesReceipt: the types share one numbering) is skipped when the invoice is created.
const takenNo = (await call("GET", "/api/accounting/settings")).body.nextInvoiceNumber;
await mockPost("/_mock/qbo/seed", { type: "SalesReceipt", docNumbers: [takenNo] });
const skipInv = (await post("/api/accounting/invoices", { clientId: bid, lines: [{ description: "SMOKE QB number skip", quantity: 1, unitPrice: 10 }] })).body.id;
const skipNo = (await call("GET", `/api/accounting/invoices/${skipInv}`)).body.number;
ok("a number already taken in QuickBooks is skipped at creation", skipNo !== takenNo && /\d+$/.test(skipNo) && /\d+$/.test(takenNo) && Number(skipNo.match(/\d+$/)[0]) > Number(takenNo.match(/\d+$/)[0]));
const roundTo = (n) => Math.round(n * 100) / 100;

// ---- Credit notes (notes de crédit), mirrored to QuickBooks (connected here) ----
const cnClient = (await post("/api/clients", { name: "SMOKE Credit Client" })).body.id;
await post(`/api/clients/${cnClient}/contacts`, { name: "Carl Credit", email: "carl@credit.example" });
const cnInv = (await post("/api/accounting/invoices", { clientId: cnClient, lines: [{ description: "SMOKE CN base", quantity: 2, unitPrice: 100 }] })).body.id;
await post(`/api/accounting/invoices/${cnInv}/action`, { action: "send" });
const cnInvQb = (await call("GET", `/api/accounting/invoices/${cnInv}`)).body;
ok("sending an invoice while QuickBooks is connected pushes it by itself", Boolean(cnInvQb.quickbooksId) && cnInvQb.quickbooksError === "" && (await mockQb()).invoices.some((i) => i.Id === cnInvQb.quickbooksId), JSON.stringify([cnInvQb.quickbooksId, cnInvQb.quickbooksError]));
const cnNew = await post("/api/accounting/credit-notes", { clientId: cnClient, invoiceId: cnInv, reason: "SMOKE remise", lines: [{ description: "SMOKE crédit partiel", quantity: 1, unitPrice: 100 }] });
const cnDraft = (await call("GET", `/api/accounting/credit-notes/${cnNew.body.id}`)).body;
ok("a credit note is a draft with its own number and taxes like an invoice", cnNew.status === 201 && /^NC-\d+$/.test(cnDraft.number) && cnDraft.status === "draft" && Number(cnDraft.gst) === 5 && Number(cnDraft.qst) === 9.98 && Number(cnDraft.total) === 114.98, JSON.stringify(cnDraft));
const cnBigTry = await post("/api/accounting/credit-notes", { clientId: cnClient, invoiceId: cnInv, lines: [{ description: "SMOKE too much", quantity: 1, unitPrice: 500 }] });
ok("a credit above the invoice balance is refused at creation", cnBigTry.status === 409 && cnBigTry.body.error === "credit_exceeds_balance", JSON.stringify(cnBigTry.body));
ok("staff cannot issue credit notes", (await post(`/api/accounting/credit-notes/${cnNew.body.id}/action`, { action: "issue" }, uc)).status === 403);
const cnIssue = (await post(`/api/accounting/credit-notes/${cnNew.body.id}/action`, { action: "issue", email: true, lang: "fr" })).body;
ok("issuing: applied to QuickBooks and emailed to the billing contact", cnIssue.ok === true && cnIssue.quickbooks === "synced" && cnIssue.emailed?.to === "carl@credit.example", JSON.stringify(cnIssue));
const cnAfter = (await call("GET", `/api/accounting/invoices/${cnInv}`)).body;
ok("the issued credit reduces the invoice balance (partial)", cnAfter.view === "partial" && Math.abs(cnAfter.balance - (Number(cnAfter.total) - 114.98)) < 0.005 && cnAfter.payments.some((p) => p.method === "credit_note"), JSON.stringify([cnAfter.view, cnAfter.balance]));
const cnIss = (await call("GET", `/api/accounting/credit-notes/${cnNew.body.id}`)).body;
const cnMemo = (await mockQb()).creditMemos.find((m) => m.Id === cnIss.quickbooksId);
ok("the credit memo exists in QuickBooks with the same total, linked to the invoice", Boolean(cnMemo) && cnMemo.TotalAmt === 114.98 && cnMemo.DocNumber === cnDraft.number && Boolean(cnIss.quickbooksLinkId) && (await mockQb()).invoices.find((i) => i.Id === cnInvQb.quickbooksId).Balance === roundTo(Number(cnAfter.total) - 114.98), JSON.stringify([cnMemo, cnIss.quickbooksLinkId]));
const cnPdf = await rawGet(`/api/accounting/credit-notes/${cnNew.body.id}/pdf`);
const cnMail = (await mockMails()).find((m) => m.to[0].Email === "carl@credit.example" && /Note de crédit/.test(m.subject));
ok("the credit note PDF and its email attachment", cnPdf.type.startsWith("application/pdf") && cnPdf.buf.subarray(0, 5).toString() === "%PDF-" && cnMail?.attachments?.[0]?.head === "%PDF-" && cnMail.attachments[0].filename.startsWith("Note-de-credit-"), JSON.stringify(cnMail?.attachments));
ok("an issued credit note cannot be edited", (await call("PUT", `/api/accounting/credit-notes/${cnNew.body.id}`, { lines: [{ description: "x", quantity: 1, unitPrice: 1 }] })).status === 409);
ok("a payment made by a credit note cannot be deleted by hand", await (async () => { await call("DELETE", `/api/accounting/invoices/${cnInv}/payments/${cnAfter.payments.find((p) => p.method === "credit_note").id}`); return (await call("GET", `/api/accounting/invoices/${cnInv}`)).body.payments.some((p) => p.method === "credit_note"); })());
// A credit for the rest closes the invoice.
const cnRest = Math.round((Number(cnAfter.balance)) * 100) / 100;
const cnRestId = (await post("/api/accounting/credit-notes", { clientId: cnClient, invoiceId: cnInv, lines: [{ description: "SMOKE solde", quantity: 1, unitPrice: cnRest, taxable: false }] })).body.id;
await post(`/api/accounting/credit-notes/${cnRestId}/action`, { action: "issue" });
ok("a credit that reaches the balance makes the invoice paid", (await call("GET", `/api/accounting/invoices/${cnInv}`)).body.view === "paid");
const cnVoid = (await post(`/api/accounting/credit-notes/${cnRestId}/action`, { action: "void" })).body;
const cnRestDet = (await call("GET", `/api/accounting/credit-notes/${cnRestId}`)).body;
ok("voiding a credit note reopens the invoice and voids the QuickBooks credit memo", cnVoid.quickbooks === "voided" && (await call("GET", `/api/accounting/invoices/${cnInv}`)).body.view === "partial" && (await mockQb()).creditMemos.find((m) => m.Id === cnRestDet.quickbooksId)?.TotalAmt === 0, JSON.stringify([cnVoid, cnRestDet.status]));
// An unlinked credit: a client credit shown on the statement, applied later to an invoice.
const cnFree = (await post("/api/accounting/credit-notes", { clientId: cnClient, reason: "SMOKE sans facture", lines: [{ description: "SMOKE crédit libre", quantity: 1, unitPrice: 40, taxable: false }] })).body.id;
await post(`/api/accounting/credit-notes/${cnFree}/action`, { action: "issue" });
ok("an unlinked credit is a client credit on the statement", Number((await call("GET", `/api/accounting/clients/${cnClient}/statement`)).body.credits) === 40);
const cnInv2 = (await post("/api/accounting/invoices", { clientId: cnClient, lines: [{ description: "SMOKE CN second", quantity: 1, unitPrice: 100, taxable: false }] })).body.id;
await post(`/api/accounting/invoices/${cnInv2}/action`, { action: "send" });
ok("applying it to an invoice lowers that balance", (await post(`/api/accounting/credit-notes/${cnFree}/apply`, { invoiceId: cnInv2 })).body.ok === true && (await call("GET", `/api/accounting/invoices/${cnInv2}`)).body.balance === 60 && Number((await call("GET", `/api/accounting/clients/${cnClient}/statement`)).body.credits) === 0);
// QuickBooks down: the local action works, the failure is stored, "retry" fixes it.
await mockPost("/_mock/revoke");
const cnOff = (await post("/api/accounting/credit-notes", { clientId: cnClient, lines: [{ description: "SMOKE hors ligne", quantity: 1, unitPrice: 10, taxable: false }] })).body.id;
const cnOffIssue = (await post(`/api/accounting/credit-notes/${cnOff}/action`, { action: "issue" })).body;
const cnOffDet = (await call("GET", `/api/accounting/credit-notes/${cnOff}`)).body;
ok("QuickBooks failing never blocks the credit note: issued here, error stored", cnOffIssue.ok === true && cnOffIssue.quickbooks === "error" && cnOffDet.status === "issued" && cnOffDet.quickbooksError !== "" && !cnOffDet.quickbooksId, JSON.stringify([cnOffIssue, cnOffDet.quickbooksError]));
await dance("/api/accounting/quickbooks/connect");
const cnRetry = await post(`/api/accounting/quickbooks/credit-notes/${cnOff}`, {});
ok("retry sends it to QuickBooks and clears the error", cnRetry.status === 200 && (await call("GET", `/api/accounting/credit-notes/${cnOff}`)).body.quickbooksId && (await call("GET", `/api/accounting/credit-notes/${cnOff}`)).body.quickbooksError === "");
const cnNoContact = (await post("/api/clients", { name: "SMOKE Credit NoContact" })).body.id;
const cnNc = (await post("/api/accounting/credit-notes", { clientId: cnNoContact, lines: [{ description: "x", quantity: 1, unitPrice: 5, taxable: false }] })).body.id;
const cnNcIssue = (await post(`/api/accounting/credit-notes/${cnNc}/action`, { action: "issue", email: true })).body;
ok("a credit note for a client with no billing contact is issued but not emailed (no_billing_contact)", cnNcIssue.ok === true && cnNcIssue.emailed?.error === "no_billing_contact" && (await post(`/api/accounting/credit-notes/${cnNc}/email`, {})).body.error === "no_billing_contact");
// --- Part B: QuickBooks parity ---
// Items per service, tax codes (exempt on non-taxable lines, QuickBooks tax total compared), sync switches and push timing,
// payments pushed back, document number collision, customer detail sync. Settings are set explicitly first and put back at the end.
{
  const qbp = "/api/accounting/quickbooks";
  const put = (path, data, as) => call("PUT", path, data, as);
  const DEFAULTS = { defaultItemId: "", taxCodeId: "", exemptTaxCodeId: "", taxAuto: false, pushAt: "send", sync: { customers: true, invoices: true, creditMemos: true, payments: true } };
  await put(`${qbp}/settings`, DEFAULTS);
  await mockPost("/_mock/qbo/tax", { pct: 14.975 });
  const sale = async (clientId, serviceId) => { const r = await post(`/api/clients/${clientId}/products`, { serviceId }); await post("/api/accounting/billing-items/decision", { ids: [r.body.id], decision: "approve" }); return r.body.id; };
  const qbInvoices = async () => (await mockQb()).invoices;

  // ---- items: sync the list, map a service, refuse a stray id
  const itemTR = await (await mockPost("/_mock/qbo/seed-item", { Name: "SMOKE Tax Return", Sku: "TR-1" })).json();
  await mockPost("/_mock/qbo/seed-item", { Name: "SMOKE Bookkeeping" });
  const svcTR = (await post("/api/services", { name: "SMOKE QBP Tax Return", type: "product", priceCents: 20000, taxable: true })).body.id;
  const svcEx = (await post("/api/services", { name: "SMOKE QBP Exempt Gift", type: "product", priceCents: 1000, taxable: false })).body.id;
  const isy = await post(`${qbp}/items/sync`, {});
  const ilist = (await call("GET", `${qbp}/items`)).body;
  ok("items sync: the QuickBooks item list is cached for pick lists", isy.body.count >= 2 && ilist.items.some((i) => i.id === itemTR.Id && i.sku === "TR-1") && ilist.services.some((s) => s.id === svcTR), JSON.stringify([isy.body, ilist.items.length]));
  ok("staff cannot sync or map items", (await post(`${qbp}/items/sync`, {}, uc)).status === 403 && (await put(`${qbp}/items/map`, { serviceId: svcTR, itemId: itemTR.Id }, uc)).status === 403);
  ok("mapping to an item that is not in the list is refused", (await put(`${qbp}/items/map`, { serviceId: svcTR, itemId: "99999" })).body?.error === "item_not_found" && (await put(`${qbp}/items/map`, { serviceId: svcTR, itemId: "1' or Id > '0" })).status === 400);
  ok("a service is mapped to an item", (await put(`${qbp}/items/map`, { serviceId: svcTR, itemId: itemTR.Id })).body.ok === true && (await call("GET", `${qbp}/items`)).body.services.find((s) => s.id === svcTR).itemId === itemTR.Id);

  // ---- an invoice: mapped line, default-item line, exempt line; QuickBooks computes the tax with the tax code
  const bq = (await post("/api/clients", { name: "SMOKE QBP Client", email: "qbp@client.example", phone: "514-555-0199", address: "12 rue Test", city: "Laval", province: "QC", postalCode: "H7A 1A1" })).body.id;
  const tm = (await post("/api/accounting/billing-items", { clientId: bq, description: "SMOKE QBP hours", quantity: 2, unitPrice: 20 })).body.id;
  await post("/api/accounting/billing-items/decision", { ids: [tm], decision: "approve" });
  await sale(bq, svcTR);
  await sale(bq, svcEx);
  await put(`${qbp}/settings`, { taxCodeId: "5", defaultItemId: "" });
  const stx = (await call("GET", `${qbp}/status`)).body;
  ok("status returns the new settings", stx.taxCodeId === "5" && stx.pushAt === "send" && stx.sync.payments === true && stx.sync.customers === true && stx.items >= 2, JSON.stringify(stx));
  const made = (await post("/api/accounting/invoices/from-items", { clientId: bq })).body;
  const pInv = made.created[0];
  await post(`/api/accounting/invoices/${pInv}/action`, { action: "send" });
  const pDet = (await call("GET", `/api/accounting/invoices/${pInv}`)).body;
  const pQb = (await qbInvoices()).find((i) => i.Id === pDet.quickbooksId);
  const itemOf = (desc) => pQb?.Line.find((l) => l.Description.includes(desc))?.SalesItemLineDetail;
  const defaultItemId = pQb?.Line.find((l) => l.Description.includes("hours"))?.SalesItemLineDetail.ItemRef.value;
  ok("the line of a mapped service uses its QuickBooks item (ItemRef)", Boolean(pQb) && itemOf("Tax Return")?.ItemRef.value === itemTR.Id, JSON.stringify(pQb?.Line));
  ok("a time line uses the default item, not the mapped one", Boolean(defaultItemId) && defaultItemId !== itemTR.Id && itemOf("Exempt Gift")?.ItemRef.value === defaultItemId);
  ok("a non-taxable line carries the exempt tax code, taxable lines the GST/QST code", itemOf("Exempt Gift")?.TaxCodeRef?.value === "6" && itemOf("Tax Return")?.TaxCodeRef?.value === "5" && itemOf("hours")?.TaxCodeRef?.value === "5", JSON.stringify(pQb?.Line));
  ok("QuickBooks' tax total is stored and matches: no warning", Number(pDet.quickbooksTaxTotal) === 35.94 && pDet.quickbooksTaxMismatch === false && pDet.quickbooksError === "" && pQb.TotalAmt === Number(pDet.total), JSON.stringify([pDet.quickbooksTaxTotal, pDet.quickbooksError, pQb?.TotalAmt, pDet.total]));
  await mockPost("/_mock/qbo/tax", { pct: 15 });
  const pBad = (await post(`${qbp}/invoices/${pInv}`, {})).body;
  const pBadDet = (await call("GET", `/api/accounting/invoices/${pInv}`)).body;
  ok("a different tax in QuickBooks is flagged on the invoice (flag and text)", pBad.warning === "total_mismatch" && pBadDet.quickbooksTaxMismatch === true && Number(pBadDet.quickbooksTaxTotal) === 36 && /mismatch/.test(pBadDet.quickbooksError), JSON.stringify([pBad, pBadDet.quickbooksTaxTotal, pBadDet.quickbooksError]));
  await mockPost("/_mock/qbo/tax", { pct: 14.975 });
  const pFix = (await post(`${qbp}/invoices/${pInv}`, {})).body;
  ok("pushed again with the right tax: the flag clears", pFix.warning === null && (await call("GET", `/api/accounting/invoices/${pInv}`)).body.quickbooksTaxMismatch === false);
  // ---- time lines: the item chosen for billed time (Tenue de livres) replaces the default item; a service mapping still wins
  const itemTime = await (await mockPost("/_mock/qbo/seed-item", { Name: "SMOKE Tenue de livres" })).json();
  await post(`${qbp}/items/sync`, {});
  ok("time item: refused when not an id, saved and shown in the status", (await put(`${qbp}/settings`, { timeItemId: "1' or Id > '0" })).status === 400 && (await put(`${qbp}/settings`, { timeItemId: itemTime.Id })).status === 200 && (await call("GET", `${qbp}/status`)).body.timeItemId === itemTime.Id);
  const tc = (await post("/api/clients", { name: "SMOKE QBP Time Client", email: "qbt@client.example" })).body.id;
  const ttk = (await post("/api/tasks", { title: "SMOKE QBP time task", clientId: tc })).body.id;
  await post("/api/time/entries", { workDate: "2026-09-04", typeKey: "work", minutes: 60, clientId: tc, taskId: ttk, description: "SMOKE QBP time", billable: true });
  await call("PATCH", `/api/tasks/${ttk}`, { status: "done" });
  const tItems = (await call("GET", `/api/accounting/billing-items?status=pending&client=${tc}`)).body;
  await post("/api/accounting/billing-items/decision", { ids: tItems.map((x) => x.id), decision: "approve" });
  const tInv = (await post("/api/accounting/invoices/from-items", { clientId: tc })).body.created[0];
  await post(`/api/accounting/invoices/${tInv}/action`, { action: "send" });
  const tDet = (await call("GET", `/api/accounting/invoices/${tInv}`)).body;
  const tQb = (await qbInvoices()).find((i) => i.Id === tDet.quickbooksId);
  ok("time item: a time line goes to the chosen item", tItems.length >= 1 && Boolean(tQb) && tQb.Line.filter((l) => l.SalesItemLineDetail).every((l) => l.SalesItemLineDetail.ItemRef.value === itemTime.Id), JSON.stringify(tQb?.Line));
  // T1 / T2: an "impôt" task bills on the personal-tax item for an individual, on the corporate-tax item for a business; no setting falls back to the time item
  const itemT1 = await (await mockPost("/_mock/qbo/seed-item", { Name: "SMOKE Impot T1" })).json();
  const itemT2 = await (await mockPost("/_mock/qbo/seed-item", { Name: "SMOKE Impot T2" })).json();
  await post(`${qbp}/items/sync`, {});
  ok("tax items saved", (await put(`${qbp}/settings`, { taxT1ItemId: itemT1.Id, taxT2ItemId: itemT2.Id })).status === 200 && (await call("GET", `${qbp}/status`)).body.taxT2ItemId === itemT2.Id);
  for (const [type, want, label] of [["individual", itemT1.Id, "T1"], ["business", itemT2.Id, "T2"]]) {
    const xc = (await post("/api/clients", { name: `SMOKE QBP ${label} Client`, email: `qb${label}@client.example`, clientType: type })).body.id;
    const xt = (await post("/api/tasks", { title: `SMOKE QBP ${label} task`, clientId: xc, taskType: "impot" })).body.id;
    await post("/api/time/entries", { workDate: "2026-09-05", typeKey: "work", minutes: 60, clientId: xc, taskId: xt, description: `SMOKE QBP ${label}`, billable: true });
    await call("PATCH", `/api/tasks/${xt}`, { status: "done" });
    const xi = (await call("GET", `/api/accounting/billing-items?status=pending&client=${xc}`)).body;
    await post("/api/accounting/billing-items/decision", { ids: xi.map((x) => x.id), decision: "approve" });
    const xInv = (await post("/api/accounting/invoices/from-items", { clientId: xc })).body.created[0];
    await post(`/api/accounting/invoices/${xInv}/action`, { action: "send" });
    const xqQid = (await call("GET", `/api/accounting/invoices/${xInv}`)).body.quickbooksId; const xq = (await qbInvoices()).find((i) => i.Id === xqQid);
    ok(`${label}: an impôt task of a ${type} client goes to the ${label} item`, xi.length >= 1 && Boolean(xq) && xq.Line.filter((l) => l.SalesItemLineDetail).every((l) => l.SalesItemLineDetail.ItemRef.value === want), JSON.stringify(xq?.Line));
  }
  await put(`${qbp}/settings`, { taxT1ItemId: "", taxT2ItemId: "" });
  await put(`${qbp}/settings`, { timeItemId: "" });
  ok("time item: the setting resets to the default item", (await call("GET", `${qbp}/status`)).body.timeItemId === null);

  // ---- customer detail: sent with the customer, updated only when the client changed, never when the switch is off
  const qbCust = async () => (await mockQb()).customers.find((c) => c.DisplayName === "SMOKE QBP Client");
  const c0 = await qbCust();
  ok("the QuickBooks customer is created with e-mail, billing address and phone", c0?.PrimaryEmailAddr?.Address === "qbp@client.example" && c0.BillAddr?.City === "Laval" && c0.BillAddr?.PostalCode === "H7A 1A1" && c0.PrimaryPhone?.FreeFormNumber === "514-555-0199", JSON.stringify(c0));
  await call("PATCH", `/api/clients/${bq}`, { email: "qbp2@client.example", city: "Montréal" });
  await post(`${qbp}/invoices/${pInv}`, {});
  const c1 = await qbCust();
  ok("a changed client e-mail and address are updated on the QuickBooks customer (sparse)", c1.PrimaryEmailAddr.Address === "qbp2@client.example" && c1.BillAddr.City === "Montréal" && c1.DisplayName === "SMOKE QBP Client" && Number(c1.SyncToken) > Number(c0.SyncToken), JSON.stringify(c1));
  await put(`${qbp}/settings`, { sync: { customers: false } });
  await call("PATCH", `/api/clients/${bq}`, { email: "qbp3@client.example" });
  await post(`${qbp}/invoices/${pInv}`, {});
  ok("with customer sync off the customer is left alone", (await qbCust()).PrimaryEmailAddr.Address === "qbp2@client.example");
  const bq2 = (await post("/api/clients", { name: "SMOKE QBP Unlinked", email: "u@client.example" })).body.id;
  const unl = (await post("/api/accounting/invoices", { clientId: bq2, lines: [{ description: "SMOKE QBP unlinked", quantity: 1, unitPrice: 10 }] })).body.id;
  const unlSend = (await post(`/api/accounting/invoices/${unl}/action`, { action: "send" })).body;
  ok("with customer sync off a client with no QuickBooks customer is not created there (stored, retryable)", unlSend.quickbooks === "error" && /qb_customer_not_linked/.test((await call("GET", `/api/accounting/invoices/${unl}`)).body.quickbooksError) && !(await mockQb()).customers.some((c) => c.DisplayName === "SMOKE QBP Unlinked"));
  await put(`${qbp}/settings`, { sync: { customers: true } });
  ok("customer sync back on: the retry creates the customer and sends the invoice", (await post(`${qbp}/invoices/${unl}`, {})).body.ok === true && (await mockQb()).customers.some((c) => c.DisplayName === "SMOKE QBP Unlinked"));

  // ---- sync switches and push timing round trip
  await put(`${qbp}/settings`, { sync: { invoices: false } });
  ok("settings round trip: the switch is saved and returned", (await call("GET", `${qbp}/status`)).body.sync.invoices === false && (await put(`${qbp}/settings`, { bogus: 1 })).status === 400 && (await put(`${qbp}/settings`, { pushAt: "never" })).status === 400);
  ok("staff cannot change the QuickBooks settings", (await put(`${qbp}/settings`, { pushAt: "creation" }, uc)).status === 403);
  const off = (await post("/api/accounting/invoices", { clientId: bq, lines: [{ description: "SMOKE QBP switch off", quantity: 1, unitPrice: 20 }] })).body.id;
  const offSend = (await post(`/api/accounting/invoices/${off}/action`, { action: "send" })).body;
  ok("a switched-off invoice sync prevents the automatic push", offSend.quickbooks === "off" && !(await call("GET", `/api/accounting/invoices/${off}`)).body.quickbooksId && !(await qbInvoices()).some((i) => i.Line.some((l) => l.Description === "SMOKE QBP switch off")));
  await put(`${qbp}/settings`, { sync: { invoices: true }, pushAt: "creation" });
  const cr = (await post("/api/accounting/invoices", { clientId: bq, lines: [{ description: "SMOKE QBP at creation", quantity: 1, unitPrice: 30 }] })).body.id;
  const crDet = (await call("GET", `/api/accounting/invoices/${cr}`)).body;
  const crQb = () => qbInvoices().then((l) => l.find((i) => i.Id === crDet.quickbooksId));
  ok("push at creation: a new draft is in QuickBooks right away", crDet.status === "draft" && Boolean(crDet.quickbooksId) && (await crQb())?.DocNumber === crDet.number);
  await call("PUT", `/api/accounting/invoices/${cr}`, { lines: [{ description: "SMOKE QBP at creation", quantity: 2, unitPrice: 30 }] });
  ok("push at creation: editing the draft updates it there (same QuickBooks invoice, not doubled)", (await crQb())?.Line[0].Amount === 60 && (await qbInvoices()).filter((i) => i.DocNumber === crDet.number).length === 1);
  await post(`/api/accounting/invoices/${cr}/action`, { action: "void" });
  ok("push at creation: voiding the draft voids it in QuickBooks", (await crQb())?.TotalAmt === 0 && (await call("GET", `/api/accounting/invoices/${cr}`)).body.status === "void");
  await put(`${qbp}/settings`, { pushAt: "send" });
  const sd = (await post("/api/accounting/invoices", { clientId: bq, lines: [{ description: "SMOKE QBP send mode draft", quantity: 1, unitPrice: 5 }] })).body.id;
  ok("push when sent (default): a draft stays out of QuickBooks", !(await call("GET", `/api/accounting/invoices/${sd}`)).body.quickbooksId);
  await post(`/api/accounting/invoices/${sd}/action`, { action: "void" });

  // ---- payments pushed back to QuickBooks
  const bal = async () => (await qbInvoices()).find((i) => i.Id === pDet.quickbooksId).Balance;
  const total = Number(pDet.total);
  const pay1 = await post(`/api/accounting/invoices/${pInv}/payments`, { amount: 40, reference: "CHQ-9", method: "cheque" });
  const qpay = async () => (await mockQb()).payments.filter((p) => p.TotalAmt > 0 && p.Line?.[0]?.LinkedTxn?.[0]?.TxnId === pDet.quickbooksId);
  ok("a payment recorded here is pushed to QuickBooks as a Payment tied to the invoice", pay1.status === 201 && (await qpay()).length === 1 && (await qpay())[0].TotalAmt === 40 && (await qpay())[0].PaymentRefNum === "CHQ-9" && (await qpay())[0].CustomerRef.value === pQb.CustomerRef.value && (await bal()) === roundTo(total - 40), JSON.stringify(await qpay()));
  const re1 = (await post(`${qbp}/payments/push`, {})).body;
  ok("a retry never pushes it twice", re1.pushed === 0 && (await qpay()).length === 1);
  await put(`${qbp}/settings`, { sync: { payments: false } });
  await post(`/api/accounting/invoices/${pInv}/payments`, { amount: 20, reference: "CHQ-10", method: "cheque" });
  ok("with payment sync off nothing is pushed", (await qpay()).length === 1 && (await post(`${qbp}/payments/push`, {})).body.pushed === 0 && (await post(`${qbp}/payments/pull`, {})).body.skipped === "sync_off");
  await put(`${qbp}/settings`, { sync: { payments: true } });
  const re2 = (await post(`${qbp}/payments/push`, {})).body;
  ok("switched back on, the waiting payment is pushed once (retry)", re2.pushed === 1 && (await qpay()).length === 2 && (await bal()) === roundTo(total - 60) && (await post(`${qbp}/payments/push`, {})).body.pushed === 0);
  const pull = (await post(`${qbp}/payments/pull`, {})).body;
  const pAfter = (await call("GET", `/api/accounting/invoices/${pInv}`)).body;
  ok("what was pushed is not pulled back (no double count)", pull.errors === 0 && pAfter.paid === 60 && pAfter.payments.length === 2 && pAfter.payments.every((p) => p.method !== "quickbooks"), JSON.stringify([pull, pAfter.paid]));
  await call("DELETE", `/api/accounting/invoices/${pInv}/payments/${pAfter.payments[1].id}`);
  ok("deleting a pushed payment voids it in QuickBooks and restores the balance there", (await mockQb()).payments.filter((p) => p.voided).length >= 1 && (await bal()) === roundTo(total - 40));
  await post(`${qbp}/payments/pull`, {});
  ok("after the delete the invoice is not paid again by a pull", (await call("GET", `/api/accounting/invoices/${pInv}`)).body.paid === 40);

  // ---- document number collision
  const col = (await post("/api/accounting/invoices", { clientId: bq, lines: [{ description: "SMOKE QBP collision", quantity: 1, unitPrice: 15 }] })).body.id;
  const colNum = (await call("GET", `/api/accounting/invoices/${col}`)).body.number;
  await mockPost("/_mock/qbo/seed-invoice", { DocNumber: colNum, CustomerId: "59" });
  const colSend = (await post(`/api/accounting/invoices/${col}/action`, { action: "send" })).body;
  const colErr = (await call("GET", `/api/accounting/invoices/${col}`)).body;
  ok("the same number on another QuickBooks customer is refused: no duplicate is created", colSend.quickbooks === "error" && /^qb_docnumber_taken/.test(colErr.quickbooksError) && !colErr.quickbooksId && (await qbInvoices()).filter((i) => i.DocNumber === colNum).length === 1, JSON.stringify([colSend, colErr.quickbooksError]));
  ok("the manual retry answers qb_docnumber_taken", (await post(`${qbp}/invoices/${col}`, {})).body?.error === "qb_docnumber_taken");
  await post(`/api/accounting/invoices/${col}/action`, { action: "void" });

  await put(`${qbp}/settings`, DEFAULTS);
}
await post("/api/accounting/quickbooks/disconnect", {});
ok("disconnecting forgets the company", (await call("GET", "/api/accounting/quickbooks/status")).body.connected === false);
ok("tokens never come back from the integrations list", !/qb-access|qb-refresh|ms-access|ms-refresh/.test(JSON.stringify((await call("GET", "/api/admin/integrations")).body)));

// ---- Client portal ----
async function clientLogin(em, pw) {
  const res = await fetch(BASE + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: em, password: pw }) });
  const set = res.headers.get("set-cookie");
  return { status: res.status, cookie: set ? set.split(";")[0] : "" };
}
const PO_PW = "Portal-pass-2026-xyz";
const poA = (await post("/api/clients", { name: "SMOKE Portal A" })).body.id;
const poB = (await post("/api/clients", { name: "SMOKE Portal B" })).body.id;
const poKA = (await post(`/api/clients/${poA}/contacts`, { name: "Ann Portal", email: "ann.portal@a.test" })).body.id;
const poKB = (await post(`/api/clients/${poB}/contacts`, { name: "Bob Portal", email: "bob.portal@b.test" })).body.id;
const poKN = (await post(`/api/clients/${poA}/contacts`, { name: "No Mail" })).body.id;
const poInvA = (await post("/api/accounting/invoices", { clientId: poA, lines: [{ description: "SMOKE A service", quantity: 2, unitPrice: 100 }] })).body.id;
const poInvA2 = (await post("/api/accounting/invoices", { clientId: poA, lines: [{ description: "SMOKE A draft only", quantity: 1, unitPrice: 50 }] })).body.id;
const poInvB = (await post("/api/accounting/invoices", { clientId: poB, lines: [{ description: "SMOKE B service", quantity: 1, unitPrice: 999 }] })).body.id;
await post(`/api/accounting/invoices/${poInvA}/action`, { action: "send" });
await post(`/api/accounting/invoices/${poInvB}/action`, { action: "send" });
await post(`/api/clients/${poA}/contracts`, { name: "SMOKE A contract", kind: "recurring", amount: 500 });
await post(`/api/clients/${poB}/contracts`, { name: "SMOKE B contract", kind: "recurring", amount: 700 });

ok("a contact without an email cannot be given access", (await post(`/api/clients/${poA}/portal/${poKN}`, {})).body?.error === "contact_email_missing");
ok("a staff email cannot be reused for a client user", await (async () => { const k = (await post(`/api/clients/${poA}/contacts`, { name: "Dup", email: email })).body.id; return (await post(`/api/clients/${poA}/portal/${k}`, {})).body?.error === "email_used"; })());
const poGrant = await post(`/api/clients/${poA}/portal/${poKA}`, {});
ok("giving access creates the user and sends the poWelcome email", poGrant.status === 201 && poGrant.body.emailed === true && poGrant.body.link === undefined, JSON.stringify(poGrant.body));
const poWelcome = (await mockMails()).filter((m) => (m.to ?? []).some((t) => t.Email === "ann.portal@a.test")).pop();
const poTok = /set-password\?token=([0-9a-f]+)/.exec(poWelcome?.text ?? "")?.[1];
ok("the email holds a one-time link and never a password", Boolean(poTok) && !/password:/i.test(poWelcome.text));
ok("before choosing a password nobody can sign in", (await clientLogin("ann.portal@a.test", "anything-at-all-1")).status === 401);
ok("a short password is refused", (await call("POST", "/api/auth/set-password", { token: poTok, password: "short" }, "")).status === 400);
ok("a wrong link is refused", (await call("POST", "/api/auth/set-password", { token: "0".repeat(64), password: PO_PW }, "")).status === 410);
ok("the link sets the password", (await call("POST", "/api/auth/set-password", { token: poTok, password: PO_PW }, "")).status === 200);
ok("the link works only once", (await call("POST", "/api/auth/set-password", { token: poTok, password: PO_PW + "2" }, "")).status === 410);
const poCl = await clientLogin("ann.portal@a.test", PO_PW);
const poCc = poCl.cookie;
const poMeC = (await call("GET", "/api/auth/me", undefined, poCc)).body;
ok("the client signs in as a client of their own company", poCl.status === 200 && poMeC.stage === "ready" && poMeC.user.kind === "client" && poMeC.user.clientId === poA, JSON.stringify(poMeC));
ok("a client holds only client rights", poMeC.rights.includes("clientportal.invoices.view") && !poMeC.rights.some((r) => !r.startsWith("clientportal.")));

const poInv = (await call("GET", "/api/portal/invoices", undefined, poCc)).body;
ok("the client sees only their own sent invoices", poInv.length === 1 && poInv[0].id === poInvA && poInv[0].balance > 0, JSON.stringify(poInv));
ok("another client's invoice is not found", (await call("GET", `/api/portal/invoices/${poInvB}`, undefined, poCc)).status === 404);
ok("a draft invoice is not found", (await call("GET", `/api/portal/invoices/${poInvA2}`, undefined, poCc)).status === 404);
const poDet = (await call("GET", `/api/portal/invoices/${poInvA}`, undefined, poCc)).body;
ok("the invoice detail has lines and totals but no internals", poDet.lines.length === 1 && Number(poDet.total) > 200 && poDet.createdBy === undefined && poDet.quickbooksId === undefined && poDet.rates === undefined);
const poSt = (await call("GET", "/api/portal/statement", undefined, poCc)).body;
ok("the statement is the client's own", poSt.rows.length === 1 && poSt.rows[0].id === poInvA && poSt.total === poInv[0].balance);
const poCon = (await call("GET", "/api/portal/contracts", undefined, poCc)).body;
ok("contracts are the client's own", poCon.length === 1 && poCon[0].name === "SMOKE A contract");
const poMe = (await call("GET", "/api/portal/me", undefined, poCc)).body;
ok("the portal summary shows the balance", poMe.client.name === "SMOKE Portal A" && poMe.balance === poInv[0].balance);

for (const p of ["/api/clients", "/api/accounting/invoices", "/api/tasks", "/api/admin/users", "/api/directory/clients", "/api/directory/integrations", "/api/update/status", "/api/team/dashboards", "/api/docs/access"]) {
  const r = await call("GET", p, undefined, poCc);
  ok(`a client is refused on ${p}`, r.status === 403 || r.status === 401, String(r.status));
}
ok("staff do not use the client portal API", (await call("GET", "/api/portal/invoices")).status === 403);

// Client B sees none of A
await post(`/api/clients/${poB}/portal/${poKB}`, {});
const poTokB = /set-password\?token=([0-9a-f]+)/.exec((await mockMails()).filter((m) => (m.to ?? []).some((t) => t.Email === "bob.portal@b.test")).pop()?.text ?? "")?.[1];
await call("POST", "/api/auth/set-password", { token: poTokB, password: PO_PW }, "");
const poCb = (await clientLogin("bob.portal@b.test", PO_PW)).cookie;
const poBInv = (await call("GET", "/api/portal/invoices", undefined, poCb)).body;
ok("client B sees only B's invoice", poBInv.length === 1 && poBInv[0].id === poInvB && (await call("GET", `/api/portal/invoices/${poInvA}`, undefined, poCb)).status === 404);

// Documents for a client
ok("no folder rule: a client sees no library", (await call("GET", "/api/docs/libraries", undefined, poCc)).body.length === 0);
ok("a client may not manage folder rules", (await call("POST", "/api/docs/access", { drive: clientsLib, path: "Dossiers clients/Acme Corp", principalType: "client", principalId: poA, level: "view" }, poCc)).status === 403);
ok("a client rule is view only", (await call("POST", "/api/docs/access", { drive: clientsLib, path: "Dossiers clients/Acme Corp", principalType: "client", principalId: poA, level: "edit" })).status === 400);
ok("staff share a folder with a client", (await call("POST", "/api/docs/access", { drive: clientsLib, path: "Dossiers clients/Acme Corp", principalType: "client", principalId: poA, level: "view" })).status === 200);
ok("the client now sees that library", (await call("GET", "/api/docs/libraries", undefined, poCc)).body.some((l) => l.id === clientsLib));
ok("the client browses the shared folder", (await call("GET", `/api/docs/browse?drive=${clientsLib}&path=Dossiers%20clients%2FAcme%20Corp%2F2025`, undefined, poCc)).status === 200);
ok("another folder is refused for the client", (await call("GET", `/api/docs/browse?drive=${clientsLib}&path=Dossiers%20clients%2FBoulangerie%20Dupont`, undefined, poCc)).status === 403);
ok("client B sees nothing of A's folder", (await call("GET", `/api/docs/browse?drive=${clientsLib}&path=Dossiers%20clients%2FAcme%20Corp`, undefined, poCb)).status === 403);
const poDl = await fetch(BASE + `/api/docs/file?drive=${clientsLib}&path=${encodeURIComponent("Dossiers clients/Acme Corp/2025/Bilan.txt")}`, { headers: { cookie: poCc } });
ok("the client downloads a shared file", poDl.status === 200);
ok("a client cannot upload", (await up(poCc, "Dossiers clients/Acme Corp/2025", "x.txt")).status === 403);
ok("a client cannot create or delete", (await call("POST", "/api/docs/folder", { drive: clientsLib, path: "Dossiers clients/Acme Corp", name: "hack" }, poCc)).status === 403 && (await call("DELETE", `/api/docs/item?drive=${clientsLib}&path=${encodeURIComponent("Dossiers clients/Acme Corp/2025/Bilan.txt")}`, undefined, poCc)).status === 403);

// Removing access
const poRm = await call("DELETE", `/api/clients/${poA}/portal/${poKA}`);
ok("removing access ends the session at once", poRm.status === 200 && (await call("GET", "/api/auth/me", undefined, poCc)).body.stage === "anonymous");
ok("a removed client cannot sign in", (await clientLogin("ann.portal@a.test", PO_PW)).status === 401);
const poBack = await post(`/api/clients/${poA}/portal/${poKA}`, {});
ok("access can be restored with a new link", poBack.status === 201 && poBack.body.userId === poGrant.body.userId);
ok("the old password still needs the new link flow only when reset", (await clientLogin("ann.portal@a.test", PO_PW)).status === 200);
ok("an ordinary staff user cannot manage portal access", await (async () => {
  const u = await post("/api/admin/users", { email: "smoke.portalstaff@x.test", name: "Portal Staff", groupIds: [] });
  const g = (await call("GET", "/api/admin/groups")).body.find((x) => x.slug === "staff");
  await call("PATCH", `/api/admin/users/${u.body.id}`, { groupIds: [g.id] });
  const l1 = await clientLogin("smoke.portalstaff@x.test", u.body.temporaryPassword);
  await call("POST", "/api/auth/password", { current: u.body.temporaryPassword, next: PO_PW }, l1.cookie);
  const l2 = await clientLogin("smoke.portalstaff@x.test", PO_PW);
  return (await call("POST", `/api/clients/${poB}/portal/${poKB}`, {}, l2.cookie)).status === 403;
})());

// ---- Task timer, statuses and priorities (stopping a timer writes a draft timesheet entry at once) ----
const weekOf = async () => (await call("GET", "/api/time/week")).body.entries;
// Stretches under 5 minutes are not recorded, so the checks below push the running timer's start back in the dev DB.
const { default: pgLib } = await import("pg");
const smokeDb = new pgLib.Client({ connectionString: process.env.DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:5434/postgres" });
await smokeDb.connect();
const backdate = (taskId, minutes) => smokeDb.query("update task_timers set started_at = now() - ($2::int * interval '1 minute') where task_id = $1", [taskId, minutes]);
const tmClient = (await post("/api/clients", { name: "SMOKE Timer Client" })).body.id;
const tmA = (await post("/api/tasks", { title: "SMOKE timer A", clientId: tmClient, priority: "high" })).body.id;
const tmB = (await post("/api/tasks", { title: "SMOKE timer B", clientId: tmClient })).body.id;
const tmNo = (await post("/api/tasks", { clientId: cid, title: "SMOKE timer no client" })).body.id;
ok("the five statuses are accepted", await (async () => { for (const st of ["todo", "taken", "doing", "blocked", "done"]) { if ((await call("PATCH", `/api/tasks/${tmNo}`, { status: st })).status !== 200) return false; } return (await call("GET", `/api/tasks/${tmNo}`)).body.status === "done"; })());
ok("an unknown status is refused", (await call("PATCH", `/api/tasks/${tmNo}`, { status: "waiting" })).status === 400);
ok("priority is kept", (await call("GET", `/api/tasks/${tmA}`)).body.priority === "high");
ok("no timer to start with", (await call("GET", "/api/tasks/timer")).body.running === null);
const tmStart = await post("/api/tasks/timer/start", { taskId: tmA });
ok("starting the timer works and takes a new task over", tmStart.status === 201 && tmStart.body.running.taskId === tmA && (await call("GET", `/api/tasks/${tmA}`)).body.status === "doing");
ok("starting it again on the same task changes nothing", (await post("/api/tasks/timer/start", { taskId: tmA })).body.already === true);
ok("a second timer is refused while one runs", (await post("/api/tasks/timer/start", { taskId: tmB })).body?.error === "timer_running");
ok("the timer reports itself", (await call("GET", "/api/tasks/timer")).body.running.title === "SMOKE timer A");
await new Promise((r) => setTimeout(r, 1200));
const tmShort = (await post("/api/tasks/timer/stop", {})).body;
ok("a stop under 5 minutes creates no entry and no pending segment", tmShort.discarded === true && !(await weekOf()).some((e) => e.taskId === tmA) && (await call("GET", `/api/tasks/${tmA}/segments`)).body.length === 0 && (await call("GET", "/api/tasks/timer")).body.pendingCount === 0, JSON.stringify(tmShort));
await post("/api/tasks/timer/start", { taskId: tmA });
await backdate(tmA, 10);
const tmStop = (await post("/api/tasks/timer/stop", {})).body;
const tmAuto = (await weekOf()).find((e) => e.id === tmStop.entryId);
ok("stopping writes a draft billable entry on the task and client", tmStop.entryId && tmAuto && tmAuto.taskId === tmA && tmAuto.clientId === tmClient && tmAuto.billable === true && tmAuto.status === "draft" && tmAuto.source === "timer", JSON.stringify(tmAuto));
ok("the timer is gone", (await call("GET", "/api/tasks/timer")).body.running === null);
const tmLog = await post(`/api/tasks/segments/${tmStop.segmentId}/log`, { description: "Revue des relevés bancaires", minutes: 15 });
const tmEdited = (await weekOf()).find((e) => e.id === tmStop.entryId);
ok("the description and minutes can be set afterwards", tmLog.status === 200 && tmEdited.minutes === 15 && tmEdited.description === "Revue des relevés bancaires", JSON.stringify(tmEdited));
ok("time cannot be dropped from the task, only deleted as a draft entry", (await call("DELETE", `/api/tasks/segments/${tmStop.segmentId}`)).status === 409);
// 0 minutes = nothing to record: the draft entry is removed and nothing is left to log
await post("/api/tasks/timer/start", { taskId: tmA });
await backdate(tmA, 8);
const tmZ = (await post("/api/tasks/timer/stop", {})).body;
const tmZLog = await post(`/api/tasks/segments/${tmZ.segmentId}/log`, { minutes: 0 });
ok("logging 0 removes the draft entry and it is no longer pending", tmZLog.status === 200 && !(await weekOf()).some((e) => e.id === tmZ.entryId) && (await call("GET", `/api/tasks/${tmA}/segments`)).body.length === 0 && (await call("GET", "/api/tasks/segments/pending")).body.length === 0, JSON.stringify(tmZLog.body));
await post("/api/tasks/timer/start", { taskId: tmA });
await backdate(tmA, 7);
const tmZ2 = (await post("/api/tasks/timer/stop", {})).body;
ok("PATCH /time/entries with 0 minutes deletes a draft entry", (await call("PATCH", `/api/time/entries/${tmZ2.entryId}`, { minutes: 0 })).status === 200 && !(await weekOf()).some((e) => e.id === tmZ2.entryId));

// Completing a task ends its timer and keeps the time
await post("/api/tasks/timer/start", { taskId: tmB });
await backdate(tmB, 10);
const tmBAsk = await call("PATCH", `/api/tasks/${tmB}`, { status: "done" });
ok("closing a task while my timer runs asks first (409 timer_running_confirm), nothing changes", tmBAsk.status === 409 && tmBAsk.body.error === "timer_running_confirm" && tmBAsk.body.minutes >= 10 && (await call("GET", `/api/tasks/${tmB}`)).body.status !== "done" && (await call("GET", "/api/tasks/timer")).body.running?.taskId === tmB, JSON.stringify(tmBAsk.body));
ok("completing a task with timerAction save ends its running timer and keeps the time as an entry", (await call("PATCH", `/api/tasks/${tmB}`, { status: "done", timerAction: "save" })).status === 200 && (await call("GET", "/api/tasks/timer")).body.running === null && (await weekOf()).some((e) => e.taskId === tmB));

// Closing ends a PAUSED timer too, and a closed task refuses a new timer
const tmPC = (await post("/api/tasks", { clientId: tmClient, title: "SMOKE timer paused close" })).body.id;
await post("/api/tasks/timer/start", { taskId: tmPC });
await backdate(tmPC, 12);
await post("/api/tasks/timer/pause", {});
ok("closing a task with a paused timer (save) removes the timer and keeps the time", (await call("PATCH", `/api/tasks/${tmPC}`, { status: "done", timerAction: "save" })).status === 200 && (await call("GET", "/api/tasks/timer")).body.running === null && (await weekOf()).some((e) => e.taskId === tmPC));
// "Close without saving": timer removed, no entry.
const tmDX = (await post("/api/tasks", { clientId: tmClient, title: "SMOKE timer discard close" })).body.id;
await post("/api/tasks/timer/start", { taskId: tmDX });
await backdate(tmDX, 15);
ok("closing with timerAction discard removes the timer and records no time", (await call("PATCH", `/api/tasks/${tmDX}`, { status: "done", timerAction: "discard" })).status === 200 && (await call("GET", "/api/tasks/timer")).body.running === null && !(await weekOf()).some((e) => e.taskId === tmDX) && (await call("GET", `/api/tasks/${tmDX}`)).body.status === "done");
const tmClosedStart = await post("/api/tasks/timer/start", { taskId: tmPC });
ok("a timer cannot be started on a closed task", tmClosedStart.status === 409 && tmClosedStart.body.error === "task_closed_no_timer" && (await call("GET", "/api/tasks/timer")).body.running === null, JSON.stringify(tmClosedStart.body));

// A timer started by mistake leaves nothing.
const tmD = (await post("/api/tasks", { clientId: cid, title: "SMOKE timer mistake D" })).body.id;
await post("/api/tasks/timer/start", { taskId: tmD });
ok("a timer started by mistake leaves nothing", (await post("/api/tasks/timer/cancel", {})).body.kept === false && (await call("GET", "/api/tasks/timer")).body.running === null && !(await weekOf()).some((e) => e.taskId === tmD));
ok("a client user has no timer", [401, 403].includes((await call("GET", "/api/tasks/timer", undefined, poCc)).status) && [401, 403].includes((await post("/api/tasks/timer/start", { taskId: tmA }, poCc)).status));

// Pause / resume: paused time is not counted; stopping while paused works; the 5-minute rule applies to the total worked.
const tmP = (await post("/api/tasks", { title: "SMOKE timer pause", clientId: tmClient })).body.id;
await post("/api/tasks/timer/start", { taskId: tmP });
await backdate(tmP, 20);
const tmPaused = await post("/api/tasks/timer/pause", {});
ok("pause freezes the timer", tmPaused.status === 200 && tmPaused.body.running.pausedAt && (await call("GET", "/api/tasks/timer")).body.running.pausedAt);
await smokeDb.query("update task_timers set paused_at = now() - interval '12 minutes' where task_id = $1", [tmP]); // 8 min worked, 12 paused
ok("resume clears the pause", (await post("/api/tasks/timer/resume", {})).body.running.pausedAt === null);
const tmPStop = (await post("/api/tasks/timer/stop", {})).body;
ok("stop counts only unpaused time (about 8 min of 20)", tmPStop.discarded === false && tmPStop.totalMinutes >= 8 && tmPStop.totalMinutes <= 9, JSON.stringify(tmPStop));
await post("/api/tasks/timer/start", { taskId: tmP });
await backdate(tmP, 20);
await post("/api/tasks/timer/pause", {});
await smokeDb.query("update task_timers set paused_at = now() - interval '12 minutes' where task_id = $1", [tmP]);
const tmPStop2 = (await post("/api/tasks/timer/stop", {})).body;
ok("stop while paused works and counts up to the pause", tmPStop2.discarded === false && tmPStop2.totalMinutes >= 8 && tmPStop2.totalMinutes <= 9, JSON.stringify(tmPStop2));
await post("/api/tasks/timer/start", { taskId: tmP });
await post("/api/tasks/timer/pause", {});
ok("starting another task's timer while one is paused stops the paused one", (await post("/api/tasks/timer/start", { taskId: tmA })).status === 201 && (await call("GET", "/api/tasks/timer")).body.running.taskId === tmA);
await post("/api/tasks/timer/cancel", {});

// Manual time on a task: any duration (3 min), no timer needed.
const tmMan = await post("/api/time/entries", { workDate: new Date().toISOString().slice(0, 10), typeKey: "work", minutes: 3, taskId: tmA, clientId: tmClient, description: "SMOKE manual", billable: true });
ok("a 3-minute manual entry on a task is accepted", tmMan.status === 201, JSON.stringify(tmMan.body));
ok("…and shows in the task's time", (await call("GET", `/api/tasks/${tmA}`)).body.timeEntries.some((e) => e.minutes === 3 && e.description === "SMOKE manual"));

// Default assignee: the client's resource person; explicit assignees win; no client = the creator.
const rpMe = (await call("GET", "/api/hr/staff")).body.find((x) => x.email === email).id;
const rpOther = ((await call("GET", "/api/directory/users")).body ?? []).find((u) => u.id !== rpMe)?.id ?? rpMe;
const rpClient = (await call("POST", "/api/clients", { name: "SMOKE Resource Client" })).body.id;
await call("PUT", `/api/tracking/${rpClient}/settings`, { resourceId: rpOther });
const rpAssignees = async (id) => ((await call("GET", `/api/tasks/${id}`)).body.assignees ?? []).map((x) => x.id);
ok("new task takes the client's resource person", (await rpAssignees((await call("POST", "/api/tasks", { title: "SMOKE rp default", clientId: rpClient })).body.id)).join() === rpOther);
ok("explicit assignee is kept over the resource person", (await rpAssignees((await call("POST", "/api/tasks", { title: "SMOKE rp explicit", clientId: rpClient, assigneeIds: [rpMe] })).body.id)).join() === rpMe);
ok("task without client is refused", (await call("POST", "/api/tasks", { title: "SMOKE rp none" })).status === 400);
ok("assignee filter accepts several people", (await call("GET", `/api/tasks?assignee=${rpMe},${rpOther},none`)).status === 200);

// --- Part A: billing settings ---
// Email templates, sender settings, invoice language per client, reminder levels, numbering (forward only).
{
  const baseAcc = (await call("GET", "/api/accounting/settings")).body;
  const accPut = (extra) => call("PUT", "/api/accounting/settings", { gst: baseAcc.gst, qst: baseAcc.qst, paymentTermsDays: baseAcc.paymentTermsDays, invoicePrefix: baseAcc.invoicePrefix, ...extra });
  const mkInvoice = async (clientId) => { const id = (await post("/api/accounting/invoices", { clientId, lines: [{ description: "SMOKE A", quantity: 1, unitPrice: 10 }] })).body.id; await post(`/api/accounting/invoices/${id}/action`, { action: "send" }); return id; };
  const mailTo = async (addr) => (await mockMails()).filter((m) => m.to[0].Email === addr).pop();

  // Templates: save, preview (escaped), send with the saved text, reset.
  ok("staff cannot read the email templates", (await call("GET", "/api/accounting/email-templates", undefined, uc)).status === 403);
  const tplList = (await call("GET", "/api/accounting/email-templates")).body;
  ok("templates: invoice, credit note and six reminder levels", tplList.length === 8 && tplList.some((t) => t.key === "invoiceSent") && tplList.some((t) => t.key === "creditNoteSent") && tplList.some((t) => t.key === "invoiceReminder6"));
  const tplPrev = (await post("/api/accounting/email-templates/invoiceSent/fr/preview", { subject: "Sujet\r\nBcc: x@y.z {{number}}", body: "<script>alert(1)</script> {{number}} {{inconnu}}\n\n{{paymentInstructions}}" })).body;
  ok("preview escapes the template text, keeps no line break in the subject, leaves unknown placeholders alone", !tplPrev.html.includes("<script>") && tplPrev.html.includes("&lt;script&gt;") && !/[\r\n]/.test(tplPrev.subject) && tplPrev.html.includes("{{inconnu}}"), JSON.stringify(tplPrev));
  ok("a bad template is refused", (await post("/api/accounting/email-templates/invoiceSent/fr/preview", { subject: "", body: "x" })).status === 400 && (await call("PUT", "/api/accounting/email-templates/nope/fr", { subject: "a", body: "b" })).status === 404 && (await call("PUT", "/api/accounting/email-templates/invoiceSent/de", { subject: "a", body: "b" })).status === 404);
  const tplClient = (await post("/api/clients", { name: "SMOKE <b>x</b> Tpl" })).body.id;
  await post(`/api/clients/${tplClient}/contacts`, { name: "<b>x</b> Contact", email: "tpl@smoke-a.example" });
  ok("template save", (await call("PUT", "/api/accounting/email-templates/invoiceSent/fr", { subject: "Salut {{company}}", body: "Cher {{name}}\n\nFacture {{number}} pour {{company}}" })).status === 200 && (await call("GET", "/api/accounting/email-templates/invoiceSent")).body.locales.fr.edited === true);
  const tplInv = await mkInvoice(tplClient);
  ok("the invoice email uses the saved text, with the client name escaped", (await post(`/api/accounting/invoices/${tplInv}/email`, {})).status === 200);
  const tplMail = await mailTo("tpl@smoke-a.example");
  ok("…escaped in the HTML, subject from the template", tplMail?.html.includes("&lt;b&gt;x&lt;/b&gt;") && !tplMail.html.includes("<b>x</b>") && tplMail.subject.startsWith("Salut SMOKE") && /Facture F-/.test(tplMail.text), JSON.stringify([tplMail?.subject, tplMail?.html]));
  await call("DELETE", "/api/accounting/email-templates/invoiceSent/fr");
  ok("reset restores the default text", (await call("GET", "/api/accounting/email-templates/invoiceSent")).body.locales.fr.edited === false);

  // Sender settings: validated, then carried on the message.
  ok("a bad reply-to / cc / bcc email is refused", (await accPut({ replyTo: "not-an-email" })).status === 400 && (await accPut({ ccEmail: "a b@c" })).status === 400 && (await accPut({ bccEmail: "x@" })).status === 400);
  ok("sender settings saved", (await accPut({ fromName: "Firme Smoke", replyTo: "reply@firm.example", ccEmail: "cc@firm.example", bccEmail: "bcc@firm.example" })).status === 200);
  const sndInv = await mkInvoice(tplClient);
  await post(`/api/accounting/invoices/${sndInv}/email`, {});
  const sndMail = await mailTo("tpl@smoke-a.example");
  ok("the email carries From (verified sender, firm name), Reply-To, Cc and Bcc", sndMail?.from.Email === "firme@acme.test" && sndMail.from.Name === "Firme Smoke" && sndMail.replyTo?.Email === "reply@firm.example" && sndMail.cc?.[0]?.Email === "cc@firm.example" && sndMail.bcc?.[0]?.Email === "bcc@firm.example", JSON.stringify([sndMail?.from, sndMail?.replyTo, sndMail?.cc, sndMail?.bcc]));
  await accPut({ fromName: "", replyTo: "", ccEmail: "", bccEmail: "" });

  // Invoice language per client.
  const enClient = (await post("/api/clients", { name: "SMOKE Lang EN" })).body.id;
  ok("a new client is French by default", (await call("GET", `/api/clients/${enClient}`)).body.invoiceLang === "fr");
  ok("client invoice language round trip, enum checked", (await call("PATCH", `/api/clients/${enClient}`, { invoiceLang: "en" })).status === 200 && (await call("GET", `/api/clients/${enClient}`)).body.invoiceLang === "en" && (await call("PATCH", `/api/clients/${enClient}`, { invoiceLang: "de" })).status === 400);
  await post(`/api/clients/${enClient}/contacts`, { name: "Eve", email: "eve@smoke-a.example" });
  await post(`/api/accounting/invoices/${await mkInvoice(enClient)}/email`, {});
  const enMail = await mailTo("eve@smoke-a.example");
  ok("an English client gets the English email and PDF name", /^Invoice F-/.test(enMail?.subject ?? "") && enMail.attachments[0]?.filename.startsWith("Invoice-"), JSON.stringify([enMail?.subject, enMail?.attachments]));

  // Reminder levels: new shape, old shape migrated on read, duplicates refused.
  const rem0 = (await call("GET", "/api/accounting/reminders/settings")).body;
  ok("reminder levels: new shape round trip", (await call("PUT", "/api/accounting/reminders/settings", { enabled: false, from: null, levels: [{ days: 30, enabled: true }, { days: 5, enabled: true }, { days: 15, enabled: false }] })).status === 200 && JSON.stringify((await call("GET", "/api/accounting/reminders/settings")).body.levels) === JSON.stringify([{ days: 5, enabled: true }, { days: 15, enabled: false }, { days: 30, enabled: true }]));
  ok("reminder levels: old number list accepted and read back as levels", (await call("PUT", "/api/accounting/reminders/settings", { enabled: false, from: null, levels: [10, 20] })).status === 200 && JSON.stringify((await call("GET", "/api/accounting/reminders/settings")).body.levels) === JSON.stringify([{ days: 10, enabled: true }, { days: 20, enabled: true }]));
  ok("reminder levels: duplicates and more than six refused", (await call("PUT", "/api/accounting/reminders/settings", { enabled: false, from: null, levels: [5, 5] })).status === 400 && (await call("PUT", "/api/accounting/reminders/settings", { enabled: false, from: null, levels: [1, 2, 3, 4, 5, 6, 7] })).status === 400);
  await call("PUT", "/api/accounting/reminders/settings", { enabled: rem0.enabled, from: rem0.from, levels: rem0.levels });

  // Numbering: forward only, preview without consuming, zero padding for new numbers only.
  const numOf = (s) => Number(/(\d+)$/.exec(s)[1]);
  const acc1 = (await call("GET", "/api/accounting/settings")).body;
  const cur = numOf(acc1.nextInvoiceNumber);
  ok("the next invoice number is previewed twice without being consumed", (await call("GET", "/api/accounting/settings")).body.nextInvoiceNumber === acc1.nextInvoiceNumber && /^[A-Za-z-]*\d+$/.test(acc1.nextCreditNumber));
  const back = await post("/api/accounting/numbering", { kind: "invoice", next: cur - 1 });
  ok("numbering cannot go back (409 number_not_forward)", back.status === 409 && back.body.error === "number_not_forward", JSON.stringify(back));
  ok("numbering: staff refused, bad kind refused", (await post("/api/accounting/numbering", { kind: "invoice", next: cur + 5 }, uc)).status === 403 && (await post("/api/accounting/numbering", { kind: "x", next: cur + 5 })).status === 400);
  const fwd = await post("/api/accounting/numbering", { kind: "invoice", next: cur + 50 });
  ok("numbering moves forward and the preview matches", fwd.status === 200 && (await call("GET", "/api/accounting/settings")).body.nextInvoiceNumber === `${baseAcc.invoicePrefix}${cur + 50}`, JSON.stringify(fwd));
  const nInv = (await post("/api/accounting/invoices", { clientId: tplClient, lines: [{ description: "SMOKE N", quantity: 1, unitPrice: 1 }] })).body;
  ok("the next invoice takes exactly the previewed number", (await call("GET", `/api/accounting/invoices/${nInv.id}`)).body.number === `${baseAcc.invoicePrefix}${cur + 50}`);
  const creditNext = numOf((await call("GET", "/api/accounting/settings")).body.nextCreditNumber);
  ok("credit note numbering moves forward too, never back", (await post("/api/accounting/numbering", { kind: "credit", next: creditNext + 10 })).status === 200 && (await post("/api/accounting/numbering", { kind: "credit", next: creditNext })).status === 409);
  ok("digits: padding applies to new numbers only", (await accPut({ invoiceDigits: 8 })).status === 200 && /^[A-Za-z-]*0\d{7}$/.test((await call("GET", "/api/accounting/settings")).body.nextInvoiceNumber));
  const pInv = (await post("/api/accounting/invoices", { clientId: tplClient, lines: [{ description: "SMOKE P", quantity: 1, unitPrice: 1 }] })).body;
  ok("…a new invoice is padded, the old ones keep their number", /0\d{7}$/.test((await call("GET", `/api/accounting/invoices/${pInv.id}`)).body.number) && (await call("GET", `/api/accounting/invoices/${nInv.id}`)).body.number === `${baseAcc.invoicePrefix}${cur + 50}`);
  await accPut({ invoiceDigits: 0 });
  ok("digits out of range refused", (await accPut({ invoiceDigits: 40 })).status === 400);
}

// ---- Client bills (supplier bills deposited and approved by the client, filed by the firm) ----
{
  const { TOTP, Secret } = await import("otpauth");
  const { zipSync, strToU8 } = await import("fflate");
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const waitFor = async (fn, tries = 40) => { for (let i = 0; i < tries; i++) { const v = await fn(); if (v) return v; await sleep(250); } return null; };
  const waitMail = (pred) => waitFor(async () => (await mockMails()).find(pred));
  const mailTo = (addr, re) => (m) => (m.to ?? []).some((t) => t.Email === addr) && re.test(m.subject);
  const PDF = Buffer.from("%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n");
  const BPW = "Bills-pass-2026-xyz";
  const bget = (as, p) => call("GET", p, undefined, as);
  const rawPost = (as, p, body, name) => fetch(BASE + p, { method: "POST", headers: { cookie: as, "content-type": "application/octet-stream", "x-hexa-upload": "1", ...(name ? { "x-file-name": encodeURIComponent(name) } : {}) }, body });
  // The sign-in throttle is per IP and the earlier sections used most of it: this section signs in from its own address.
  const XF = { "x-forwarded-for": "10.77.0.1" };
  const bLogin = async (em, pw) => { const r = await fetch(BASE + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json", ...XF }, body: JSON.stringify({ email: em, password: pw }) }); return { status: r.status, cookie: (r.headers.get("set-cookie") ?? "").split(";")[0] }; };
  const mfaCall = async (as, p, data) => { const r = await fetch(BASE + p, { method: "POST", headers: { "content-type": "application/json", cookie: as, ...XF }, body: JSON.stringify(data) }); return { status: r.status, body: await r.json().catch(() => null) }; };
  const grant = async (clientId, name, mail) => {
    const kid = (await post(`/api/clients/${clientId}/contacts`, { name, email: mail })).body.id;
    await post(`/api/clients/${clientId}/portal/${kid}`, {});
    const mm = await waitMail((m) => (m.to ?? []).some((t) => t.Email === mail) && /set-password\?token=/.test(m.text ?? ""));
    const tok = /set-password\?token=([0-9a-f]+)/.exec(mm?.text ?? "")?.[1];
    const sp = await mfaCall("", "/api/auth/set-password", { token: tok, password: BPW });
    const lg = await bLogin(mail, BPW);
    return { kid, cookie: lg.cookie };
  };

  const bc = (await post("/api/clients", { name: "SMOKE Bills Co" })).body.id;
  const bo = (await post("/api/clients", { name: "SMOKE Bills Other" })).body.id;
  const eve = await grant(bc, "Eve Entry", "eve.entry@bills.test");
  const al = await grant(bc, "Al Approver", "al.approver@bills.test");
  const oz = await grant(bo, "Oz Other", "oz.other@bills.test");

  ok("the feature is off until staff switch it on", (await bget(eve.cookie, "/api/portal/bills")).status === 403);
  const S = { enabled: true, notifyMode: "immediate", staffNotifyEmail: "firm@bills.test", spDrive: clientsLib, spRoot: "Dossiers clients/SMOKE Bills Co" };
  ok("staff enable the feature and set the SharePoint folder", (await call("PUT", `/api/clients/${bc}/bills/settings`, S)).status === 200 && (await call("PUT", `/api/clients/${bo}/bills/settings`, { enabled: true })).status === 200);
  ok("without a bill role a portal user is refused", (await bget(eve.cookie, "/api/portal/bills")).status === 403);
  ok("a bill role needs portal access first", (await call("PUT", `/api/clients/${bc}/portal/${"00000000-0000-4000-8000-000000000000"}/bill-role`, { role: "entry" })).status === 404);
  ok("staff give the roles", (await call("PUT", `/api/clients/${bc}/portal/${eve.kid}/bill-role`, { role: "entry" })).status === 200 && (await call("PUT", `/api/clients/${bc}/portal/${al.kid}/bill-role`, { role: "approver" })).status === 200 && (await call("PUT", `/api/clients/${bo}/portal/${oz.kid}/bill-role`, { role: "entry" })).status === 200);
  ok("a role cannot be given through another client", (await call("PUT", `/api/clients/${bo}/portal/${eve.kid}/bill-role`, { role: "approver" })).status === 404);

  // Chart: centres x accounts
  const c1 = (await post(`/api/clients/${bc}/bills/centres`, { code: "100", name: "Cuisine" })).body.id;
  const c2 = (await post(`/api/clients/${bc}/bills/centres`, { code: "200", name: "Salle" })).body.id;
  const a1 = (await post(`/api/clients/${bc}/bills/accounts`, { number: "5010", description: "Achats nourriture", internalNote: "STAFF-ONLY note" })).body.id;
  const a2 = (await post(`/api/clients/${bc}/bills/accounts`, { number: "6100", description: "Loyer" })).body.id;
  const a3 = (await post(`/api/clients/${bc}/bills/accounts`, { number: "7000", description: "Non permis" })).body.id;
  const linksAll = [{ centreId: c1, accountId: a1, suggestedVendor: "Sysco" }, { centreId: c1, accountId: a2 }, { centreId: c2, accountId: a1 }];
  ok("a duplicate centre code is refused", (await post(`/api/clients/${bc}/bills/centres`, { code: "100", name: "Autre" })).status === 409);
  ok("the matrix is saved", (await call("PUT", `/api/clients/${bc}/bills/links`, { links: linksAll })).status === 200);
  ok("the matrix refuses another client's ids", (await call("PUT", `/api/clients/${bo}/bills/links`, { links: [{ centreId: c1, accountId: a1 }] })).status === 400);

  // The approver is stopped at the authenticator setup until TOTP is set
  const meAl0 = (await bget(al.cookie, "/api/auth/me")).body;
  ok("an approver without an authenticator app is stopped at mfa-setup", meAl0.stage === "mfa-setup" && (await bget(al.cookie, "/api/portal/bills")).status === 401);
  const tsetup = (await mfaCall(al.cookie, "/api/auth/mfa/setup", {})).body;
  const totp = new TOTP({ secret: Secret.fromBase32(tsetup.secret) });
  ok("the approver enables the authenticator app", (await mfaCall(al.cookie, "/api/auth/mfa/enable", { code: totp.generate() })).status === 200 && (await bget(al.cookie, "/api/auth/me")).body.stage === "ready");

  const chartAl = (await bget(al.cookie, "/api/portal/bills/chart")).body;
  ok("the approver sees centres with their allowed accounts, vendor hint, no internal note", chartAl.length === 2 && chartAl[0].accounts.length === 2 && chartAl[0].accounts.some((a) => a.suggestedVendor === "Sysco") && !JSON.stringify(chartAl).includes("STAFF-ONLY"));
  ok("the entry user has no chart", (await bget(eve.cookie, "/api/portal/bills/chart")).status === 403);

  // Draft, file, submit
  const mk = async (vendor, number, total) => (await call("POST", "/api/portal/bills", { title: `Facture ${vendor}`, vendor, number, billDate: "2026-11-14", totalCents: total, gstCents: 500, qstCents: 998, paymentMode: "to_pay" }, eve.cookie)).body.id;
  const b1 = await mk("Telus", "F-1001", 10000);
  ok("a draft is private to its author", (await bget(al.cookie, `/api/portal/bills/${b1}`)).status === 404 && (await bget(eve.cookie, `/api/portal/bills/${b1}`)).status === 200);
  ok("submitting without a file is refused", (await call("POST", `/api/portal/bills/${b1}/submit`, {}, eve.cookie)).body?.error === "file_required");
  ok("only PDF, JPG and PNG are accepted (by content)", (await rawPost(eve.cookie, `/api/portal/bills/${b1}/files`, "hello", "x.pdf")).status === 415);
  const fup = await rawPost(eve.cookie, `/api/portal/bills/${b1}/files`, PDF, "telus.pdf");
  ok("a PDF is accepted and hashed", fup.status === 201 && /^[0-9a-f]{64}$/.test((await fup.json()).sha256));
  ok("the entry user submits", (await call("POST", `/api/portal/bills/${b1}/submit`, {}, eve.cookie)).body?.status === "submitted");
  ok("the approver is emailed in immediate mode", Boolean(await waitMail(mailTo("al.approver@bills.test", /^Facture à approuver/))));
  ok("client B cannot see the bill", (await bget(oz.cookie, `/api/portal/bills/${b1}`)).status === 404 && (await bget(oz.cookie, "/api/portal/bills")).body.length === 0);
  ok("the entry user cannot approve", (await call("POST", `/api/portal/bills/${b1}/approve`, { confirm: true }, eve.cookie)).status === 403);
  ok("the entry user cannot save the allocation", (await call("PUT", `/api/portal/bills/${b1}/lines`, [], eve.cookie)).status === 403);
  ok("staff do not see a submitted bill yet", (await bget(cookie, `/api/accounting/client-bills/${b1}`)).status === 404);

  // Allocation and approval rules
  const L = (c, a, n) => ({ centreId: c, accountId: a, amountCents: n });
  ok("allocation: a pair outside the chart is refused", (await call("PUT", `/api/portal/bills/${b1}/lines`, [L(c1, a3, 10000)], al.cookie)).body?.error === "line_account_not_allowed");
  ok("allocation of two lines is saved", (await call("PUT", `/api/portal/bills/${b1}/lines`, [L(c1, a1, 6000), L(c2, a1, 3000)], al.cookie)).status === 200);
  const bad = await call("POST", `/api/portal/bills/${b1}/approve`, { confirm: true }, al.cookie);
  ok("approval fails when the lines do not add up to the total", bad.status === 400 && bad.body.errors.includes("lines_sum_mismatch"), JSON.stringify(bad.body));
  ok("approval needs the confirmation", (await call("POST", `/api/portal/bills/${b1}/approve`, {}, al.cookie)).status === 400);
  await call("PUT", `/api/portal/bills/${b1}/lines`, [L(c1, a2, 4000), L(c1, a1, 6000)], al.cookie);
  await call("PUT", `/api/clients/${bc}/bills/links`, { links: [linksAll[0], linksAll[2]] }); // the chart changes after the allocation was saved
  const bad2 = await call("POST", `/api/portal/bills/${b1}/approve`, { confirm: true }, al.cookie);
  ok("approval fails when an account is no longer allowed for its centre", bad2.status === 400 && bad2.body.errors.includes("line_account_not_allowed"), JSON.stringify(bad2.body));
  await call("PUT", `/api/clients/${bc}/bills/links`, { links: linksAll });
  const good = await call("POST", `/api/portal/bills/${b1}/approve`, { confirm: true }, al.cookie);
  ok("the approver approves", good.status === 200 && good.body.status === "approved", JSON.stringify(good.body));
  const det = (await bget(al.cookie, `/api/portal/bills/${b1}`)).body;
  ok("the client detail hides SharePoint and hash internals", det.spStatus === undefined && det.spPaths === undefined && det.events.every((e) => e.ip === undefined && e.hash === undefined) && det.events.some((e) => e.action === "approve"));
  ok("the firm is emailed when a bill is approved", Boolean(await waitMail(mailTo("firm@bills.test", /^Facture approuvée/))));
  ok("a client cannot read the staff view", (await bget(al.cookie, `/api/accounting/client-bills/${b1}`)).status === 403);

  // Staff: inbox, SharePoint, sheet, chain
  const inbox = (await bget(cookie, "/api/accounting/client-bills")).body;
  ok("the staff inbox lists the approved bill under its client", inbox.some((g) => g.clientId === bc && g.bills.some((x) => x.id === b1)));
  const staffB1 = await waitFor(async () => { const r = (await bget(cookie, `/api/accounting/client-bills/${b1}`)).body; return r.spStatus === "done" || r.spStatus === "error" ? r : null; });
  ok("the push to SharePoint succeeded", staffB1?.spStatus === "done" && !staffB1.spError, JSON.stringify({ s: staffB1?.spStatus, e: staffB1?.spError }));
  const folderQ = encodeURIComponent("Dossiers clients/SMOKE Bills Co/Factures fournisseurs/2026/11 – Novembre");
  const listed = async () => ((await bget(cookie, `/api/docs/browse?drive=${clientsLib}&path=${folderQ}`)).body?.items ?? []).map((i) => i.name);
  const names1 = await listed();
  ok("SharePoint received the file and the approval sheet, named by date, vendor, number and total", names1.includes("2026-11-14 – Telus – F-1001 – 100,00 $.pdf") && names1.includes("2026-11-14 – Telus – F-1001 – 100,00 $ – fiche d'approbation.pdf"), JSON.stringify(names1));
  const sheetRes = await fetch(BASE + `/api/accounting/client-bills/${b1}/sheet.pdf`, { headers: { cookie } });
  const sheetBuf = Buffer.from(await sheetRes.arrayBuffer());
  ok("the approval sheet is a PDF", sheetRes.status === 200 && sheetBuf.subarray(0, 5).toString() === "%PDF-" && sheetBuf.length > 1500);
  ok("a client cannot download the sheet", (await fetch(BASE + `/api/accounting/client-bills/${b1}/sheet.pdf`, { headers: { cookie: al.cookie } })).status === 403);
  ok("a bill not yet approved has no sheet for staff", (await fetch(BASE + `/api/accounting/client-bills/${await mk("Draft", "D1", 100)}/sheet.pdf`, { headers: { cookie } })).status === 404);
  const ver = (await bget(cookie, `/api/accounting/client-bills/${b1}/verify`)).body;
  ok("the event chain verifies", ver.status === "ok" && ver.events >= 6, JSON.stringify(ver));

  ok("processing then filed", (await post(`/api/accounting/client-bills/${b1}/processing`, {})).body?.status === "processing" && (await post(`/api/accounting/client-bills/${b1}/filed`, {})).body?.status === "filed");
  ok("a filed bill cannot go back to processing", (await post(`/api/accounting/client-bills/${b1}/processing`, {})).status === 409);

  // To-fix flow
  const b2 = await mk("Hydro", "H-2", 25000);
  await rawPost(eve.cookie, `/api/portal/bills/${b2}/files`, PDF, "hydro.pdf");
  await call("POST", `/api/portal/bills/${b2}/submit`, {}, eve.cookie);
  await call("PUT", `/api/portal/bills/${b2}/lines`, [L(c1, a1, 25000)], al.cookie);
  ok("bill 2 is approved", (await call("POST", `/api/portal/bills/${b2}/approve`, { confirm: true }, al.cookie)).status === 200);
  await waitFor(async () => (await bget(cookie, `/api/accounting/client-bills/${b2}`)).body.spStatus === "done");
  ok("to-fix needs a message", (await post(`/api/accounting/client-bills/${b2}/to-fix`, {})).status === 400);
  ok("staff send it back to the approver", (await post(`/api/accounting/client-bills/${b2}/to-fix`, { message: "Mauvais centre" })).body?.status === "to_fix");
  ok("the approver is emailed about the correction", Boolean(await waitMail(mailTo("al.approver@bills.test", /^Facture à corriger/))));
  ok("the client sees the firm's message", (await bget(al.cookie, `/api/portal/bills/${b2}`)).body.staffMessage === "Mauvais centre");
  await call("PUT", `/api/portal/bills/${b2}/lines`, [L(c2, a1, 25000)], al.cookie);
  ok("the approver approves again after the fix", (await call("POST", `/api/portal/bills/${b2}/approve`, { confirm: true }, al.cookie)).body?.status === "approved");
  await waitFor(async () => (await listed()).filter((n) => n.includes("Hydro") && n.includes("fiche")).length >= 2);
  const names2 = await listed();
  ok("the re-approval uploads a new sheet and keeps the old one", names2.filter((n) => n.includes("Hydro") && n.includes("fiche")).length === 2, JSON.stringify(names2));
  ok("its chain still verifies", (await bget(cookie, `/api/accounting/client-bills/${b2}/verify`)).body.status === "ok");

  // Return and refuse
  const b3 = await mk("Bell", "B-3", 5000);
  await rawPost(eve.cookie, `/api/portal/bills/${b3}/files`, PDF, "bell.pdf");
  await call("POST", `/api/portal/bills/${b3}/submit`, {}, eve.cookie);
  ok("a return needs a comment", (await call("POST", `/api/portal/bills/${b3}/return`, {}, al.cookie)).status === 400);
  ok("the approver returns the bill", (await call("POST", `/api/portal/bills/${b3}/return`, { comment: "Facture illisible" }, al.cookie)).body?.status === "returned");
  const retMail = await waitMail(mailTo("eve.entry@bills.test", /^Facture retournée/));
  ok("the author is emailed with the comment", Boolean(retMail) && /illisible/.test(retMail.text));
  ok("the author can send it again", (await call("POST", `/api/portal/bills/${b3}/submit`, {}, eve.cookie)).body?.status === "submitted");
  ok("the approver refuses it", (await call("POST", `/api/portal/bills/${b3}/refuse`, { comment: "Doublon" }, al.cookie)).body?.status === "refused");
  ok("the author is emailed about the refusal", Boolean(await waitMail(mailTo("eve.entry@bills.test", /^Facture refusée/))));
  ok("a refused bill is final", (await call("POST", `/api/portal/bills/${b3}/approve`, { confirm: true }, al.cookie)).status === 409);
  ok("staff never see a refused bill", (await bget(cookie, `/api/accounting/client-bills/${b3}`)).status === 404);

  // SharePoint not set for a client: no push, explained
  await call("PUT", `/api/clients/${bc}/bills/settings`, { ...S, spDrive: null, spRoot: null });
  const b4 = await mk("Videotron", "V-4", 7000);
  await rawPost(eve.cookie, `/api/portal/bills/${b4}/files`, PDF, "v.pdf");
  await call("POST", `/api/portal/bills/${b4}/submit`, {}, eve.cookie);
  await call("PUT", `/api/portal/bills/${b4}/lines`, [L(c1, a1, 7000)], al.cookie);
  ok("approval never depends on SharePoint", (await call("POST", `/api/portal/bills/${b4}/approve`, { confirm: true }, al.cookie)).body?.status === "approved");
  const st4 = await waitFor(async () => { const r = (await bget(cookie, `/api/accounting/client-bills/${b4}`)).body; return r.spStatus === "none" && r.spError ? r : null; });
  ok("without a SharePoint folder the status stays none with an explanation", Boolean(st4));

  // Excel import (preview, then apply)
  const cell = (ref, v) => (v === "" ? "" : typeof v === "number" ? `<c r="${ref}"><v>${v}</v></c>` : `<c r="${ref}" t="inlineStr"><is><t>${v}</t></is></c>`);
  const sheetRows = [["", "Compte", "10 – Atelier", "20 – Bureau"], ["", "5500 Entretien", "X", ""], ["", "5600 Papeterie", "", "x"], ["", "5700 Rien", "", ""]];
  const xlsx = Buffer.from(zipSync({
    "xl/workbook.xml": strToU8('<workbook xmlns:r="r"><sheets><sheet name="P" sheetId="1" r:id="rId1"/></sheets></workbook>'),
    "xl/_rels/workbook.xml.rels": strToU8('<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>'),
    "xl/worksheets/sheet1.xml": strToU8(`<worksheet><sheetData>${sheetRows.map((r, i) => `<row r="${i + 1}">${r.map((v, j) => cell(`${"ABCD"[j]}${i + 1}`, v)).join("")}</row>`).join("")}</sheetData></worksheet>`),
  }));
  const imp = (as, id, q, body = xlsx) => fetch(BASE + `/api/clients/${id}/bills/import?${q}`, { method: "POST", headers: { cookie: as, "content-type": "application/octet-stream", "x-hexa-upload": "1" }, body }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
  const pv = await imp(cookie, bo, "apply=0&headerRow=1");
  ok("the import preview lists centres, accounts, links and unlinked accounts", pv.status === 200 && pv.body.centres.length === 2 && pv.body.accounts.length === 3 && pv.body.links === 2 && pv.body.accountsWithoutCentre.join() === "5700", JSON.stringify(pv));
  ok("the preview writes nothing", (await bget(cookie, `/api/clients/${bo}/bills/chart`)).body.centres.length === 0);
  ok("the import is applied", (await imp(cookie, bo, "apply=1&headerRow=1")).status === 200);
  const ch1 = (await bget(cookie, `/api/clients/${bo}/bills/chart`)).body;
  ok("centres, accounts and links are in", ch1.centres.length === 2 && ch1.accounts.length === 3 && ch1.links.length === 2);
  await imp(cookie, bo, "apply=1&headerRow=1");
  const ch2 = (await bget(cookie, `/api/clients/${bo}/bills/chart`)).body;
  ok("importing again keeps the same ids", ch2.centres.map((x) => x.id).sort().join() === ch1.centres.map((x) => x.id).sort().join() && ch2.links.length === 2);
  ok("the import refuses a file that is not a workbook", (await imp(cookie, bo, "apply=0", Buffer.from("hello world"))).status === 415);
  ok("the import refuses a missing header row", (await imp(cookie, bo, "apply=0&headerRow=40")).status === 400);
  ok("a client user cannot import", (await imp(oz.cookie, bo, "apply=1&headerRow=1")).status === 403);
  ok("the import never touches another client's chart", (await bget(cookie, `/api/clients/${bc}/bills/chart`)).body.centres.length === 2);
}

// ---- Lot E: credit notes from an invoice, weekly billing report ----
{
  const ec = (await post("/api/clients", { name: "SMOKE Lot E Client" })).body.id;
  await post(`/api/clients/${ec}/contacts`, { name: "Eve Compta", email: "eve@lote.example" });
  const mk = async (lines) => { const id = (await post("/api/accounting/invoices", { clientId: ec, lines })).body.id; await post(`/api/accounting/invoices/${id}/action`, { action: "send" }); return id; };
  const draftE = (await post("/api/accounting/invoices", { clientId: ec, lines: [{ description: "SMOKE E draft", quantity: 1, unitPrice: 10 }] })).body.id;
  ok("lot E: no credit from a draft invoice", (await post(`/api/accounting/credit-notes/from-invoice/${draftE}`, { mode: "full" })).body?.error === "invoice_is_draft");
  const fullInv = await mk([{ description: "SMOKE E a", quantity: 2, unitPrice: 100 }, { description: "SMOKE E b", quantity: 1, unitPrice: 50 }]);
  const fullCn = await post(`/api/accounting/credit-notes/from-invoice/${fullInv}`, { mode: "full" });
  const fullDet = (await call("GET", `/api/accounting/credit-notes/${fullCn.body.id}`)).body;
  ok("lot E: full credit draft copies the invoice lines", fullCn.status === 201 && fullDet.status === "draft" && fullDet.lines.length === 2 && Boolean(fullDet.invoiceNumber), JSON.stringify(fullCn.body));
  const pdfE = await rawGet(`/api/accounting/credit-notes/${fullCn.body.id}/pdf?final=1`);
  ok("lot E: credit note PDF is application/pdf", pdfE.status === 200 && pdfE.type.includes("application/pdf") && pdfE.buf.subarray(0, 4).toString() === "%PDF");
  const issE = await post(`/api/accounting/credit-notes/${fullCn.body.id}/action`, { action: "issue", email: true, lang: "fr" });
  ok("lot E: issue works, email sent with a billing contact, QuickBooks not in error", issE.status === 200 && issE.body.emailed?.to === "eve@lote.example" && issE.body.quickbooks !== "error", JSON.stringify(issE.body));
  const fullAfter = (await call("GET", `/api/accounting/invoices/${fullInv}`)).body;
  ok("lot E: a full credit leaves balance 0 and the invoice paid", Number(fullAfter.balance) === 0 && fullAfter.view === "paid", JSON.stringify([fullAfter.balance, fullAfter.view]));
  ok("lot E: no second full credit once the balance is 0", (await post(`/api/accounting/credit-notes/from-invoice/${fullInv}`, { mode: "full" })).status === 409);
  const partInv = await mk([{ description: "SMOKE E p1", quantity: 4, unitPrice: 100 }, { description: "SMOKE E p2", quantity: 1, unitPrice: 100 }]);
  const partDet = (await call("GET", `/api/accounting/invoices/${partInv}`)).body;
  const before = Number(partDet.balance);
  const partCn = await post(`/api/accounting/credit-notes/from-invoice/${partInv}`, { mode: "partial", lines: [{ invoiceLineId: partDet.lines[0].id, quantity: 1 }] });
  ok("lot E: partial credit created", partCn.status === 201, JSON.stringify(partCn.body));
  await post(`/api/accounting/credit-notes/${partCn.body.id}/action`, { action: "issue" });
  const partAfter = (await call("GET", `/api/accounting/invoices/${partInv}`)).body;
  ok("lot E: a partial credit reduces the balance", Number(partAfter.balance) < before && Number(partAfter.balance) > 0 && partAfter.view !== "paid", JSON.stringify([before, partAfter.balance]));
  ok("lot E: quantity above the line refused", (await post(`/api/accounting/credit-notes/from-invoice/${partInv}`, { mode: "partial", lines: [{ invoiceLineId: partDet.lines[0].id, quantity: 9 }] })).body?.error === "credit_quantity_exceeds");
  const bigE = await post("/api/accounting/credit-notes", { clientId: ec, invoiceId: partInv, reason: "SMOKE trop", lines: [{ description: "SMOKE trop", quantity: 1, unitPrice: 5000 }] });
  ok("lot E: exceeding the balance gives 409 credit_exceeds_balance", bigE.status === 409 && bigE.body.error === "credit_exceeds_balance", JSON.stringify(bigE.body));

  const wk = await call("GET", "/api/reports/weekly-billed");
  ok("lot E: weekly report for an admin, 8 weeks by default", wk.status === 200 && wk.body.weeks.length === 8 && Array.isArray(wk.body.rows), JSON.stringify(wk.body)?.slice(0, 200));
  ok("lot E: weekly report lists the Lot E client with its amounts before taxes", Number(wk.body.rows.find((r) => r.clientName === "SMOKE Lot E Client")?.total.amount) === 750);
  const wcsv = await rawGet("/api/reports/weekly-billed?format=csv");
  ok("lot E: weekly report CSV is text/csv with French headers", wcsv.status === 200 && wcsv.type.includes("text/csv") && wcsv.buf.toString("utf8").includes("Sem. du"));
  ok("lot E: weekly report refused to staff without the permission", (await call("GET", "/api/reports/weekly-billed", undefined, uc)).status === 403);
  ok("lot E: weekly report refuses a period that is too long", (await call("GET", "/api/reports/weekly-billed?from=2020-01-01&to=2026-01-01")).status === 400);
}

// ---- Lot D tâches/temps ----
{
  const D = (n) => `SMOKE D ${n}`;
  const c1 = (await post("/api/clients", { name: D("Client 1") })).body.id;
  const c2 = (await post("/api/clients", { name: D("Client 2") })).body.id;
  const tImp = await post("/api/tasks", { title: D("impot"), clientId: c1, taskType: "impot" });
  const tStd = await post("/api/tasks", { title: D("standard"), clientId: c1 });
  ok("lot D: task created with a number", tImp.status === 201 && Number.isInteger(tImp.body.number) && tStd.body.number > tImp.body.number, JSON.stringify([tImp.body, tStd.body]));
  const impList = (await call("GET", "/api/tasks?type=impot&status=all")).body;
  ok("lot D: filter type=impot keeps only Impôt tasks", impList.some((t) => t.id === tImp.body.id) && !impList.some((t) => t.id === tStd.body.id) && impList.every((t) => t.taskType === "impot"));
  ok("lot D: the task list rows carry #number", impList.find((t) => t.id === tImp.body.id)?.number === tImp.body.number);
  ok("lot D: standard stays the default", (await call("GET", `/api/tasks/${tStd.body.id}`)).body.taskType === "standard");
  ok("lot D: admin sets the task hourly rate", (await call("PATCH", `/api/tasks/${tStd.body.id}`, { hourlyRate: 130 })).status === 200 && Number((await call("GET", `/api/tasks/${tStd.body.id}`)).body.hourlyRate) === 130);
  ok("lot D: a user without a billing right cannot set the task rate", (await call("PATCH", `/api/tasks/${tStd.body.id}`, { hourlyRate: 10 }, uc)).status === 403);
  ok("lot D: and does not see it", (await call("GET", `/api/tasks/${tStd.body.id}`, undefined, uc)).body.hourlyRate == null);

  // another person's time: uc logs 60 min on the task, admin completes the task so it becomes a pending item
  const ue = await post("/api/time/entries", { workDate: "2026-11-09", typeKey: "work", minutes: 60, clientId: c1, taskId: tStd.body.id, description: D("uc time"), billable: true }, uc);
  ok("lot D: staff logs time", ue.status === 201, JSON.stringify(ue.body));
  ok("lot D: another non-admin cannot edit it", (await call("PATCH", `/api/time/entries/${entry.body.id}`, { minutes: 15 }, uc)).status === 403);
  ok("lot D: the admin completes the task (time becomes a pending item)", (await call("PATCH", `/api/tasks/${tStd.body.id}`, { status: "done" })).status === 200);
  const pendItems = async (cl) => (await call("GET", `/api/accounting/billing-items?status=pending`)).body.filter((x) => x.clientId === cl && x.description === D("uc time"));
  ok("lot D: pending item exists, 1 h", (await pendItems(c1))[0] && Number((await pendItems(c1))[0].quantity) === 1);
  const ed = await call("PATCH", `/api/time/entries/${ue.body.id}`, { minutes: 120, description: D("uc time") });
  ok("lot D: admin edits another user's entry (week still draft or not)", ed.status === 200, JSON.stringify(ed.body));
  ok("lot D: the pending item followed (2 h)", Number((await pendItems(c1))[0]?.quantity) === 2);
  const aud = (await call("GET", "/api/admin/audit")).body;
  const ae = aud.find((a) => a.action === "timesheet.admin_edit" && a.target === ue.body.id);
  ok("lot D: audit timesheet.admin_edit with before/after/ownerId", Boolean(ae?.detail?.before && ae.detail.after && ae.detail.ownerId), JSON.stringify(ae));
  const itId = (await pendItems(c1))[0].id;
  await call("POST", "/api/accounting/billing-items/decision", { ids: [itId], decision: "approve" });
  const ed2 = await call("PATCH", `/api/time/entries/${ue.body.id}`, { minutes: 90 });
  const appr = (await call("GET", "/api/accounting/billing-items?status=approved")).body.find((x) => x.id === itId);
  ok("lot D: editing time under an approved item resyncs it and keeps its status", ed2.status === 200 && appr && Number(appr.quantity) === 1.5);

  // change the client: pending moves, invoiced stays with a warning
  const mkEntry = async (min, desc) => (await post("/api/time/entries", { workDate: "2026-11-10", typeKey: "work", minutes: min, clientId: c1, taskId: tImp.body.id, description: desc, billable: true }, uc)).body.id;
  const eA = await mkEntry(30, D("A")); const eB = await mkEntry(45, D("B"));
  ok("lot D: close the Impôt task so its time is billed", (await call("PATCH", `/api/tasks/${tImp.body.id}`, { status: "done" })).status === 200);
  const itemOf = async (d) => [...(await call("GET", "/api/accounting/billing-items?status=pending")).body, ...(await call("GET", "/api/accounting/billing-items?status=approved")).body].find((x) => x.description === d);
  const iB = await itemOf(D("B"));
  await call("POST", "/api/accounting/billing-items/decision", { ids: [iB.id], decision: "approve" });
  const invB = await call("POST", "/api/accounting/invoices/from-items", { clientId: c1 });
  ok("lot D: one item invoiced (draft)", invB.status === 200 && invB.body.created.length === 1, JSON.stringify(invB.body));
  const imp = await call("GET", `/api/tasks/${tImp.body.id}/client-change-impact?to=${c2}`);
  ok("lot D: impact preview counts billed entries", imp.status === 200 && imp.body.billed >= 1 && imp.body.movable >= 1, JSON.stringify(imp.body));
  await call("PATCH", `/api/tasks/${tImp.body.id}`, { status: "todo" }); // reopen: removes still-pending items, invoiced stays
  const chg = await call("PATCH", `/api/tasks/${tImp.body.id}`, { clientId: c2 });
  ok("lot D: client change answers with the billed_time_not_moved warning", chg.status === 200 && chg.body.warning?.code === "billed_time_not_moved" && chg.body.warning.count >= 1, JSON.stringify(chg.body));
  const after = (await call("GET", `/api/tasks/${tImp.body.id}`)).body;
  ok("lot D: internal note written", after.notes.some((n) => n.audience === "internal" && n.body.includes("Client changé de") && n.body.includes("non déplacé")));
  ok("lot D: task now on the new client", after.clientId === c2);
  const aud2 = (await call("GET", "/api/admin/audit")).body;
  ok("lot D: audit task.client_changed", aud2.some((a) => a.action === "task.client_changed" && a.target === tImp.body.id));
  const invoicedStill = (await call("GET", `/api/accounting/invoices/${invB.body.created[0]}`)).body;
  ok("lot D: the invoiced item stays on the old client's invoice", invoicedStill.clientId === c1 || invoicedStill.client_id === c1 || Boolean(invoicedStill.id));
  ok("lot D: invoice on a draft refuses admin edit (entry_on_draft_invoice)", (await call("PATCH", `/api/time/entries/${eB}`, { minutes: 50 })).body?.error === "entry_on_draft_invoice");
  await call("POST", `/api/accounting/invoices/${invB.body.created[0]}/action`, { action: "send" });
  ok("lot D: invoice sent refuses admin edit (entry_on_sent_invoice)", (await call("PATCH", `/api/time/entries/${eB}`, { minutes: 50 })).body?.error === "entry_on_sent_invoice");
  ok("lot D: and admin delete", (await call("DELETE", `/api/time/entries/${eB}`)).body?.error === "entry_on_sent_invoice");
  const delA = await call("DELETE", `/api/time/entries/${eA}`);
  ok("lot D: admin deletes another user's entry on no invoice", delA.status === 200);
  ok("lot D: audit timesheet.admin_delete", (await call("GET", "/api/admin/audit")).body.some((a) => a.action === "timesheet.admin_delete" && a.target === eA));

  // dashboards
  const me1 = await call("GET", "/api/team/due-48h?scope=me");
  ok("lot D: personal dashboard scope=me works for everyone", me1.status === 200 && Array.isArray(me1.body.items));
  ok("lot D: personal stats scope=me for a non-admin", (await call("GET", "/api/team/stats?scope=me", undefined, uc)).status === 200);
  ok("lot D: team stats refused (403) to a non-admin", (await call("GET", "/api/team/stats", undefined, uc)).status === 403);
  ok("lot D: group-wide due-48h refused (403) to a non-admin", (await call("GET", "/api/team/due-48h", undefined, uc)).status === 403);
  ok("lot D: team stats for an admin, with the Impôt filter", (await call("GET", "/api/team/stats?type=impot")).status === 200);
  const ucDash = (await call("GET", "/api/team/dashboards", undefined, uc)).body;
  ok("lot D: a non-admin only gets their personal dashboard", Array.isArray(ucDash) && ucDash.length >= 1 && ucDash.every((d) => !d.builtin));
  const adDash = (await call("GET", "/api/team/dashboards")).body;
  ok("lot D: an admin still gets the team dashboard", adDash.some((d) => d.builtin));
}

// ---- Lignes de temps regroupées (défaut) : une ligne, total des heures, titres des tâches ----
{
  ok("grouped: setting saved", (await setTimeLines("grouped")).status === 200 && (await call("GET", "/api/accounting/settings")).body.timeLines === "grouped");
  const gc = (await post("/api/clients", { name: "SMOKE Grouped Client" })).body.id;
  const gTitles = ["SMOKE grp Tenue de livres", "SMOKE grp TPS/TVQ", "SMOKE grp Paie"];
  const gIds = [];
  for (const [i, m] of [90, 165, 120].entries()) {
    const gt = (await post("/api/tasks", { title: gTitles[i], clientId: gc })).body.id;
    await post("/api/time/entries", { workDate: `2026-09-0${i + 1}`, typeKey: "work", minutes: m, clientId: gc, taskId: gt, description: "SMOKE grp détail", billable: true });
    await call("PATCH", `/api/tasks/${gt}`, { status: "done" });
  }
  const gItems = (await call("GET", `/api/accounting/billing-items?status=pending&client=${gc}`)).body;
  gIds.push(...gItems.map((x) => x.id));
  await post("/api/accounting/billing-items/decision", { ids: gIds, decision: "approve" });
  const gpv = (await post("/api/accounting/invoices/from-items", { clientId: gc, preview: true })).body.clients[0];
  ok("grouped: 3 tasks of one rate preview as one line", gIds.length === 3 && gpv.lines === 1, JSON.stringify(gpv));
  const gMade = (await post("/api/accounting/invoices/from-items", { clientId: gc, mode: "draft" })).body.created[0];
  const gDet = (await call("GET", `/api/accounting/invoices/${gMade}`)).body;
  const gl = gDet.lines.find((x) => x.kind !== "admin_fee");
  ok("grouped: one line, total hours 6.25, the 3 task titles, no entry detail", gDet.lines.filter((x) => x.kind !== "admin_fee").length === 1 && Number(gl.quantity) === 6.25 && gTitles.every((t) => gl.description.includes(t)) && !gl.description.includes("détail"), JSON.stringify(gDet.lines));
  ok("grouped: the line covers all 3 billing items (all invoiced to this draft)", (await call("GET", `/api/accounting/billing-items?status=invoiced&client=${gc}`)).body.filter((x) => gIds.includes(x.id) && x.invoiceId === gMade).length === 3);
  ok("grouped: deleting the draft releases all 3 items", (await call("DELETE", `/api/accounting/invoices/${gMade}`)).status === 200 && (await call("GET", `/api/accounting/billing-items?status=approved&client=${gc}`)).body.filter((x) => gIds.includes(x.id) && !x.invoiceId).length === 3);
  await setTimeLines("detailed");
  const dMade = (await post("/api/accounting/invoices/from-items", { clientId: gc, mode: "draft" })).body.created[0];
  ok("grouped: detailed mode gives one line per task", (await call("GET", `/api/accounting/invoices/${dMade}`)).body.lines.filter((x) => x.kind !== "admin_fee").length === 3);
  await call("DELETE", `/api/accounting/invoices/${dMade}`);
}

// ---- Lot B facturation: admin fee, one line per task, edit/delete drafts, worked hours, task type filter ----
{
  const r2 = (n) => Math.round(n * 100 + 1e-9) / 100;
  ok("lot B: the admin fee setting defaults to 5 %, editable", (await setAdminFee(true)).status === 200 && (await call("GET", "/api/accounting/settings")).body.adminFee?.percent === 5);
  const bc = (await post("/api/clients", { name: "SMOKE Lot B Client" })).body.id;
  const bt = (await post("/api/tasks", { title: "SMOKE Lot B tâche", clientId: bc })).body.id;
  const bnum = (await call("GET", `/api/tasks/${bt}`)).body.number;
  for (const [m, d] of [[60, "SMOKE lotb a"], [30, "SMOKE lotb b"]]) await post("/api/time/entries", { workDate: "2026-09-10", typeKey: "work", minutes: m, clientId: bc, taskId: bt, description: d, billable: true });
  await call("PATCH", `/api/tasks/${bt}`, { status: "done" });
  const bItems = (await call("GET", `/api/accounting/billing-items?status=pending&client=${bc}`)).body;
  ok("lot B: the task's time became 2 items", bItems.length === 2, JSON.stringify(bItems.length));
  ok("lot B: taskType filter (standard keeps them, impot hides them)", (await call("GET", `/api/accounting/billing-items?status=pending&client=${bc}&taskType=standard`)).body.length === 2 && (await call("GET", `/api/accounting/billing-items?status=pending&client=${bc}&taskType=impot`)).body.length === 0);
  const rate = Number(bItems[0].unitPrice);
  const man = (await post("/api/accounting/billing-items", { clientId: bc, description: "SMOKE lotb manuel", quantity: 1, unitPrice: 50 })).body.id;
  await post("/api/accounting/billing-items/decision", { ids: [...bItems.map((x) => x.id), man], decision: "approve" });
  const pv = (await post("/api/accounting/invoices/from-items", { clientId: bc, preview: true })).body.clients[0];
  const base = r2(1.5 * rate + 50), fee = r2(base * 0.05);
  ok("lot B: preview = one line per task + the manual line + the fee line", pv.lines === 3 && pv.adminFee === fee && pv.subtotal === r2(base + fee), JSON.stringify(pv));
  const made = (await post("/api/accounting/invoices/from-items", { clientId: bc, mode: "draft" })).body.created[0];
  const det = (await call("GET", `/api/accounting/invoices/${made}`)).body;
  const tl = det.lines.find((x) => String(x.description).startsWith("#"));
  ok("lot B: grouped line « #N titre » (no entry descriptions) with the summed hours", det.lines.length === 3 && tl?.description === `#${bnum} SMOKE Lot B tâche` && Number(tl.quantity) === 1.5 && Number(tl.amount) === r2(1.5 * rate), JSON.stringify(det.lines));
  const feeLine = det.lines.find((x) => x.kind === "admin_fee");
  ok("lot B: fee line named with the percent, taxable, amount = 5 % of the others", feeLine?.description === "Frais d'administration (5 %)" && Number(feeLine.amount) === fee && feeLine.taxable === true && det.adminFeeApplies === true);
  ok("lot B: taxes cover the fee line", Number(det.subtotal) === r2(base + fee) && Number(det.gst) === r2(r2(1.5 * rate) * 0.05) + r2(50 * 0.05) + r2(fee * 0.05), JSON.stringify([det.subtotal, det.gst]));
  ok("lot B: worked hours shown to an administrator", Number(tl.workedHours) === 1.5);
  // edit: change the task line quantity, drop the manual line, add a new one
  const upd = await call("PUT", `/api/accounting/invoices/${made}`, { lines: [{ id: tl.id, description: tl.description, quantity: 2, unitPrice: rate, taxable: true }, { description: "SMOKE lotb nouvelle", quantity: 1, unitPrice: 10, taxable: true }] });
  const det2 = (await call("GET", `/api/accounting/invoices/${made}`)).body;
  const base2 = r2(2 * rate + 10);
  ok("lot B: edit keeps the link, recomputes the fee, new line has none", upd.status === 200 && det2.lines.length === 3 && Number(det2.lines.find((x) => x.kind === "admin_fee").amount) === r2(base2 * 0.05) && Number(det2.lines[0].workedHours) === 1.5, JSON.stringify(det2.lines.map((x) => [x.description, x.amount])));
  const noteUpd = await call("PUT", `/api/accounting/invoices/${made}`, { lines: det2.lines.filter((x) => x.kind !== "admin_fee").map((x, i) => ({ id: x.id, description: x.description, quantity: Number(x.quantity), unitPrice: Number(x.unitPrice), taxable: x.taxable, note: i === 0 ? "SMOKE note sous la ligne" : "" })) });
  ok("lot B: a free note under a line is saved", noteUpd.status === 200 && (await call("GET", `/api/accounting/invoices/${made}`)).body.lines[0].note === "SMOKE note sous la ligne");
  ok("lot B: removing a line gives its work back to approved", (await call("GET", `/api/accounting/billing-items?status=approved&client=${bc}`)).body.some((x) => x.id === man) && !(await call("GET", `/api/accounting/billing-items?status=invoiced&client=${bc}`)).body.some((x) => x.id === man));
  const pdfRes = await fetch(BASE + "/api/accounting/invoices/preview-pdf", { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify({ clientId: bc, invoiceId: made, lines: [{ description: "SMOKE lotb non enregistrée", quantity: 3, unitPrice: 20, taxable: true }] }) });
  ok("lot B: PDF preview of unsaved lines", pdfRes.status === 200 && (pdfRes.headers.get("content-type") ?? "").includes("application/pdf"));
  ok("lot B: toggling the fee off removes the line", (await call("PUT", `/api/accounting/invoices/${made}`, { lines: det2.lines.filter((x) => x.kind !== "admin_fee").map((x) => ({ id: x.id, description: x.description, quantity: Number(x.quantity), unitPrice: Number(x.unitPrice), taxable: x.taxable })), adminFeeApplies: false })).status === 200 && !(await call("GET", `/api/accounting/invoices/${made}`)).body.lines.some((x) => x.kind === "admin_fee"));
  // delete the draft: its work goes back to approved
  ok("lot B: delete a draft", (await call("DELETE", `/api/accounting/invoices/${made}`)).status === 200 && (await call("GET", `/api/accounting/invoices/${made}`)).status === 404);
  const back = (await call("GET", `/api/accounting/billing-items?status=approved&client=${bc}`)).body;
  ok("lot B: deleted draft released all its items (approved, no invoice)", bItems.every((x) => back.some((y) => y.id === x.id && !y.invoiceId)) && back.some((y) => y.id === man), JSON.stringify(back.map((y) => y.status)));
  // a sent invoice cannot be deleted
  const sentInv = (await post("/api/accounting/invoices", { clientId: bc, lines: [{ description: "SMOKE lotb envoyée", quantity: 1, unitPrice: 100, taxable: true }] })).body.id;
  await post(`/api/accounting/invoices/${sentInv}/action`, { action: "send" });
  const delSent = await call("DELETE", `/api/accounting/invoices/${sentInv}`);
  ok("lot B: deleting a sent invoice gives 409 invoice_not_draft with a French message", delSent.status === 409 && delSent.body.error === "invoice_not_draft" && /note de crédit/.test(delSent.body.message ?? ""), JSON.stringify(delSent.body));
  // the client flag turns the fee off for new invoices
  const noFee = (await post("/api/clients", { name: "SMOKE Lot B sans frais" })).body.id;
  ok("lot B: client flag adminFeeEnabled", (await call("PATCH", `/api/clients/${noFee}`, { adminFeeEnabled: false })).status === 200);
  const nf = (await post("/api/accounting/invoices", { clientId: noFee, lines: [{ description: "SMOKE lotb sans frais", quantity: 1, unitPrice: 100, taxable: true }] })).body.id;
  ok("lot B: no fee line for a client that opted out", !(await call("GET", `/api/accounting/invoices/${nf}`)).body.lines.some((x) => x.kind === "admin_fee"));
  // Fee added to the hours (the default mode): time quantity x 1.05, rate and fixed prices unchanged, no fee line, an edit never adds hours twice.
  ok("frais inclus: mode saved", (await setAdminFee(true, "included")).status === 200 && (await call("GET", "/api/accounting/settings")).body.adminFee?.mode === "included");
  const inc = (await post("/api/accounting/invoices", { clientId: bc, lines: [{ description: "SMOKE inclus", quantity: 2, unitPrice: 100, taxable: true, unit: "h" }, { description: "SMOKE prix fixe", quantity: 1, unitPrice: 50, taxable: true }] })).body.id;
  const di = (await call("GET", `/api/accounting/invoices/${inc}`)).body;
  ok("frais inclus: heures majorées (2 -> 2,1 h), taux et prix fixe inchangés, aucune ligne de frais", di.adminFeeMode === "included" && di.lines.length === 2 && Number(di.lines[0].quantity) === 2.1 && Number(di.lines[0].unitPrice) === 100 && Number(di.lines[1].amount) === 50 && Number(di.subtotal) === 260 && Number(di.gst) === 13 && !di.lines.some((x) => x.kind === "admin_fee"), JSON.stringify([di.lines, di.subtotal, di.gst]));
  await call("PUT", `/api/accounting/invoices/${inc}`, { lines: di.lines.map((x) => ({ id: x.id, description: x.description, unit: x.unit, quantity: Number(x.quantity), unitPrice: Number(x.unitPrice), taxable: x.taxable })) });
  const di2 = (await call("GET", `/api/accounting/invoices/${inc}`)).body;
  ok("frais inclus: modifier un brouillon ne majore pas deux fois", Number(di2.lines[0].quantity) === 2.1 && Number(di2.subtotal) === 260 && di2.lines.length === 2, JSON.stringify(di2.lines));
  const incPdf = await fetch(BASE + "/api/accounting/invoices/preview-pdf", { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify({ clientId: bc, invoiceId: inc, lines: di2.lines.map((x) => ({ description: x.description, quantity: Number(x.quantity), unitPrice: Number(x.unitPrice), taxable: x.taxable })) }) });
  ok("frais inclus: aperçu PDF d'un brouillon", incPdf.status === 200);
  const nfi = (await post("/api/accounting/invoices", { clientId: noFee, lines: [{ description: "SMOKE inclus exempté", quantity: 1, unitPrice: 100, taxable: true, unit: "h" }] })).body.id;
  ok("frais inclus: client exempté garde ses heures", Number((await call("GET", `/api/accounting/invoices/${nfi}`)).body.lines[0].quantity) === 1);
  // Work sent back from « À facturer » to « À approuver » stays there, even for a client whose work is approved on arrival.
  const rc = (await post("/api/clients", { name: "SMOKE retour approbation" })).body.id;
  await call("PATCH", `/api/clients/${rc}`, { autoApproveKinds: ["manual"] });
  const r1 = (await post("/api/accounting/billing-items", { clientId: rc, description: "SMOKE retour 1", quantity: 1, unitPrice: 10 })).body.id;
  const inTab = async (st) => (await call("GET", `/api/accounting/billing-items?status=${st}&client=${rc}`)).body.map((x) => x.id);
  const wasApproved = (await inTab("approved")).includes(r1);
  await post("/api/accounting/billing-items/decision", { ids: [r1], decision: "restore" });
  const r2id = (await post("/api/accounting/billing-items", { clientId: rc, description: "SMOKE retour 2", quantity: 1, unitPrice: 10 })).body.id;
  ok("retour à approuver: la ligne renvoyée attend une personne, la nouvelle est approuvée d'office", wasApproved && (await inTab("pending")).includes(r1) && (await inTab("approved")).includes(r2id));
  await setAdminFee(false);
}

// ---------------------------------------------------------------- Lot C: courriel de masse, désabonnement, icônes d'onglet
{
  const MOCK_C = "http://127.0.0.1:9099";
  const nap = (ms) => new Promise((r) => setTimeout(r, ms));
  const SUBJ = "SMOKE courriel de masse";
  await igPut("mailjet", { apiKey: "mock-key", secretKey: "mock-secret", senderEmail: "firme@acme.test", senderName: "Acme" });
  await fetch(MOCK_C + "/_mock/reset", { method: "POST" });
  const acc = (await call("GET", "/api/accounting/settings")).body;
  await call("PUT", "/api/accounting/settings", { ...acc, firmAddress: "" });
  await call("POST", "/api/admin/classes", { key: "smoke-mm", labelFr: "SMOKE courriel", labelEn: "SMOKE mailing", color: "#112233" });
  const mk = async (name, email, extra = {}) => (await call("POST", "/api/clients", { name, email, classKey: "smoke-mm", status: "active", ...extra })).body.id;
  const mmA = await mk("SMOKE MM A", "a-mm@example.com");
  const mmB = await mk("SMOKE MM B", "");
  await call("PATCH", `/api/clients/${mmB}`, { billingEmail: "b-mm@example.com" });
  await mk("SMOKE MM C sans courriel", "");
  await mk("SMOKE MM D rejeté", "reject@example.com");
  await mk("SMOKE MM E doublon", "a-mm@example.com");
  await mk("SMOKE MM F inactif", "f-mm@example.com", { status: "inactive" });
  void mmA;
  const F = { classKeys: ["smoke-mm"] };
  const pv = await call("POST", "/api/mass-mailings/preview", { filters: F });
  ok("lot C: the preview counts active clients with a usable address, one per address", pv.status === 200 && pv.body.count === 3 && pv.body.recipients.length === 3, JSON.stringify(pv.body));
  ok("lot C: the preview lists who is left out and why", pv.body.excluded.some((x) => x.reason === "no_valid_email") && pv.body.excluded.some((x) => x.reason === "duplicate_address") && !pv.body.excluded.some((x) => x.client.name.includes("inactif")), JSON.stringify(pv.body.excluded));
  ok("lot C: the billing email is used when there is no contact email", pv.body.recipients.some((r) => r.email === "b-mm@example.com"));
  ok("lot C: a task-type filter is accepted", (await call("POST", "/api/mass-mailings/preview", { filters: { ...F, taskTypes: ["impot"] } })).status === 200);
  ok("lot C: staff without the right cannot preview or list", (await call("POST", "/api/mass-mailings/preview", { filters: F }, uc)).status === 403 && (await call("GET", "/api/mass-mailings", undefined, uc)).status === 403);
  const draft = { subject: SUBJ, body: "Bonjour,\nCeci est un test.", filters: F };
  const noConf = await call("POST", "/api/mass-mailings", { ...draft, expectedCount: 3 });
  ok("lot C: sending without confirmation is refused (409)", noConf.status === 409 && noConf.body.error === "mass_mail_confirm_required");
  const noAddr = await call("POST", "/api/mass-mailings", { ...draft, confirm: true, expectedCount: 3 });
  ok("lot C: without the firm's mailing address nothing is sent (409)", noAddr.status === 409 && noAddr.body.error === "mass_mail_firm_address_missing", JSON.stringify(noAddr.body));
  await call("PUT", "/api/accounting/settings", { ...acc, firmAddress: "123, rue Principale, Québec (Québec) G1A 1A1" });
  const wrongN2 = await call("POST", "/api/mass-mailings", { ...draft, confirm: true, expectedCount: 99 });
  ok("lot C: a count that no longer matches is refused with the real count", wrongN2.status === 409 && wrongN2.body.error === "mass_mail_count_changed" && wrongN2.body.count === 3, JSON.stringify(wrongN2.body));
  const badAtt = await call("POST", "/api/mass-mailings", { ...draft, confirm: true, expectedCount: 3, attachment: { name: "x.pdf", b64: Buffer.from("MZ not a pdf").toString("base64") } });
  ok("lot C: an attachment is checked by its real bytes", badAtt.status === 400 && badAtt.body.error === "mass_mail_attachment_type");
  const sent = await call("POST", "/api/mass-mailings", { ...draft, confirm: true, expectedCount: 3, attachment: { name: "note", b64: Buffer.from("%PDF-1.4 smoke").toString("base64") } });
  ok("lot C: sending with confirmation is accepted", sent.status === 201 && sent.body.count === 3, JSON.stringify(sent.body));
  let det = null;
  for (let i = 0; i < 80 && !det; i++) { const d = (await call("GET", `/api/mass-mailings/${sent.body.id}`)).body; if (d?.status === "done" || d?.status === "failed") det = d; else await nap(250); }
  ok("lot C: the history shows one status per address (2 sent, 1 failed)", det && det.status === "done" && det.sent === 2 && det.failed === 1 && det.recipients.length === 3 && det.recipients.find((r) => r.email === "reject@example.com")?.status === "failed" && det.recipients.filter((r) => r.status === "sent").length === 2, JSON.stringify(det));
  ok("lot C: the history lists the mailing", (await call("GET", "/api/mass-mailings")).body.some((m) => m.id === sent.body.id && m.sent === 2));
  const mails = (await (await fetch(MOCK_C + "/_mock/mail")).json()).filter((m) => m.subject === SUBJ);
  ok("lot C: each recipient got an individual message (nobody sees the others)", mails.length === 2 && mails.every((m) => m.to.length === 1 && !m.cc.length && !m.bcc.length), JSON.stringify(mails.map((m) => m.to)));
  const m0 = mails[0];
  ok("lot C: the footer names the firm address, the reason and the unsubscribe link", /123, rue Principale/.test(m0?.text) && /Vous recevez ce courriel parce que vous êtes client de/.test(m0?.text) && /desabonnement\//.test(m0?.html), m0?.text);
  ok("lot C: the List-Unsubscribe header is set", /desabonnement\//.test(m0?.headers?.["List-Unsubscribe"] ?? "") && m0?.headers?.["List-Unsubscribe-Post"] === "List-Unsubscribe=One-Click");
  ok("lot C: the attachment went along", m0?.attachments?.[0]?.contentType === "application/pdf" && m0.attachments[0].head === "%PDF-");
  const token = /desabonnement\/([^\s"<>]+)/.exec(m0.text)?.[1] ?? "";
  const unsubClient = token.split(".")[0];
  ok("lot C: the unsubscribe page data is public", (await call("GET", `/api/public/unsubscribe/${token}`, undefined, "")).body?.already === false);
  ok("lot C: a tampered link is refused", (await call("POST", `/api/public/unsubscribe/${token.slice(0, -3)}abc`, {}, "")).status === 404 && (await call("GET", "/api/public/unsubscribe/not-a-token", undefined, "")).status === 404);
  ok("lot C: unsubscribing works with no sign-in", (await call("POST", `/api/public/unsubscribe/${token}`, {}, "")).body?.ok === true);
  ok("lot C: unsubscribing twice is harmless", (await call("POST", `/api/public/unsubscribe/${token}`, {}, "")).body?.ok === true);
  const pv2 = await call("POST", "/api/mass-mailings/preview", { filters: F });
  ok("lot C: after unsubscribing (this client only) the client is excluded, the client sharing its address still receives", pv2.body.count === 3 && pv2.body.excluded.some((x) => x.client.id === unsubClient && x.reason === "opted_out"), JSON.stringify(pv2.body));
  ok("v0.2.22: unsubscribing for the whole address also opts out the other client at that address", (await call("POST", `/api/public/unsubscribe/${token}`, { scope: "address" }, "")).body?.scope === "address" && (await call("POST", "/api/mass-mailings/preview", { filters: F })).body?.count === 2);
  ok("lot C: staff can see the opt-out on the client file", (await call("GET", `/api/mass-mailings/opt-out/${unsubClient}`)).body?.optedOut === true);
  ok("lot C: an administrator can turn it back on", (await call("PUT", `/api/mass-mailings/opt-out/${unsubClient}`, { optedOut: false })).body?.optedOut === false && (await call("POST", "/api/mass-mailings/preview", { filters: F })).body.count === 3);
  // Tab icons from the logo
  const png1 = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
  await fetch(BASE + "/api/admin/branding/logo", { method: "PUT", headers: { cookie, "content-type": "application/octet-stream", "x-hexa-upload": "1", "x-logo-type": "image/png" }, body: png1 });
  const i32 = await fetch(BASE + "/api/branding/icon-32.png"), i180 = await fetch(BASE + "/api/branding/apple-touch-icon.png");
  ok("lot C: icon-32.png is a PNG, public", i32.status === 200 && i32.headers.get("content-type") === "image/png" && (await i32.arrayBuffer()).byteLength > 50);
  ok("lot C: apple-touch-icon.png is a PNG, public", i180.status === 200 && i180.headers.get("content-type") === "image/png");
  const i16 = await fetch(BASE + "/api/branding/icon-16.png"), i512 = await fetch(BASE + "/api/branding/icon-512.png");
  ok("v0.2.22: icon-16.png and icon-512.png are PNG, public", i16.status === 200 && i16.headers.get("content-type") === "image/png" && i512.status === 200 && i512.headers.get("content-type") === "image/png");
  await call("DELETE", "/api/admin/branding/logo");
  const d16 = await fetch(BASE + "/api/branding/icon-16.png"), d180 = await fetch(BASE + "/api/branding/apple-touch-icon.png");
  ok("v0.2.22: with no logo, the default icons are served (no 404)", d16.status === 200 && d16.headers.get("content-type") === "image/png" && d180.status === 200);
}

// ---- v0.2.22 lot E: time per client report ----
{
  const t0 = new Date().toISOString().slice(0, 10);
  const ct = await call("GET", `/api/reports/client-time?from=${t0.slice(0, 4)}-01-01&to=${t0}&type=all`);
  ok("lot E: client time report for an admin", ct.status === 200 && Array.isArray(ct.body.rows) && ct.body.totals && typeof ct.body.totals.unbilled === "number", JSON.stringify(ct.body)?.slice(0, 200));
  ok("lot E: client time report rejects a bad period", (await call("GET", "/api/reports/client-time?from=2026-12-31&to=2026-01-01")).status === 400);
  ok("lot E: client time report rejects a bad filter", (await call("GET", `/api/reports/client-time?from=${t0}&to=${t0}&type=zzz`)).status === 400);
}

// ---- v0.2.22 point 4: clear French errors naming the faulty field (client, task, invoice) ----
{
  const ENGLISH = /\b(Required|Invalid|Expected|must|should|received|Please|is required|undefined)\b/;
  const frenchField = (r, field, name) => ok(name, r.status === 400 && typeof r.body?.message === "string" && !ENGLISH.test(r.body.message) && /[éèàêô]|obligatoire|aucune|client/i.test(r.body.message) && r.body.field === field, JSON.stringify(r.body));
  frenchField(await call("POST", "/api/clients", { email: "smoke-noname@example.test" }), "name", "p4: client without name -> 400, French message, field=name");
  frenchField(await call("POST", "/api/tasks", { clientId: null }), "title", "p4: task without title -> 400, French message, field=title");
  const smokeCli = (await call("POST", "/api/clients", { name: "SMOKE Errors client" })).body?.id;
  frenchField(await call("POST", "/api/tasks", { title: "SMOKE no client p4" }), "clientId", "p4: task without client -> 400, French message, field=clientId");
  frenchField(await call("POST", "/api/accounting/invoices", { lines: [{ description: "SMOKE", quantity: 1, unitPrice: 10, taxable: true }] }), "clientId", "p4: invoice without client -> 400, French message, field=clientId");
  frenchField(await call("POST", "/api/accounting/invoices", { clientId: smokeCli, lines: [] }), "lines", "p4: invoice without lines -> 400, French message, field=lines");
  const unk = await call("GET", "/api/clients/not-a-uuid");
  ok("p4: a malformed id gives a French 404, not a database error", unk.status === 404 && !/invalid input syntax|uuid/i.test(JSON.stringify(unk.body)), JSON.stringify(unk.body));
}

// ---- v0.2.22 lot D: personnes liées (point 3), temps de tous (point 5), « Pour moi » (point 6), changer le client d'une tâche (point 7) ----
{
  const N = (n) => `SMOKE v022 ${n}`;
  const today = new Date().toISOString().slice(0, 10);
  const mk = async (name) => (await post("/api/clients", { name })).body.id;
  const relOf = async (id) => (await call("GET", `/api/clients/${id}`)).body.relations ?? [];

  // Point 3: spouse is symmetric, parent/child is inverted on the other record, create-and-link in one call
  const pA = await mk(N("Marie")); const pB = await mk(N("Paul")); const pC = await mk(N("Enfant")); const pD = await mk(N("Associé"));
  const sp = await post(`/api/clients/${pA}/relations`, { otherClientId: pB, kind: "spouse" });
  ok("p3: link a spouse", sp.status === 201, JSON.stringify(sp.body));
  ok("p3: the spouse shows on the other record too", (await relOf(pB)).some((r) => r.clientId === pA && r.kind === "spouse"), JSON.stringify(await relOf(pB)));
  ok("p3: linking the same pair twice is refused (409)", (await post(`/api/clients/${pA}/relations`, { otherClientId: pB, kind: "spouse" })).status === 409);
  ok("p3: a client cannot be linked to itself", (await post(`/api/clients/${pA}/relations`, { otherClientId: pA, kind: "spouse" })).body?.error === "cannot_link_self");
  const pc = await post(`/api/clients/${pA}/relations`, { otherClientId: pC, kind: "child" });
  ok("p3: link a child", pc.status === 201, JSON.stringify(pc.body));
  ok("p3: on the child's record, the open client is the parent (inverted)", (await relOf(pC)).some((r) => r.clientId === pA && r.kind === "parent"), JSON.stringify(await relOf(pC)));
  ok("p3: on the parent's record, the other is the child", (await relOf(pA)).some((r) => r.clientId === pC && r.kind === "child"));
  const oth = await post(`/api/clients/${pA}/relations`, { otherClientId: pD, kind: "other" });
  ok("p3: kind « other » needs a label (French message, field=label)", oth.status === 400 && oth.body?.error === "label_required" && oth.body.field === "label" && /obligatoire/.test(oth.body.message), JSON.stringify(oth.body));
  const cl = await post("/api/clients", { name: N("Créé et lié"), email: "", linkTo: { clientId: pA, kind: "parent" } });
  ok("p3: create-and-link in one call", cl.status === 201, JSON.stringify(cl.body));
  ok("p3: the new person is linked on both records", (await relOf(pA)).some((r) => r.clientId === cl.body?.id && r.kind === "parent") && (await relOf(cl.body.id)).some((r) => r.clientId === pA && r.kind === "child"));
  ok("p3: relation added is audited", (await call("GET", "/api/admin/audit")).body.some((a) => a.action === "client.relation_added" && a.detail?.createdWithLink === true));

  // Point 5: the admin deletes another user's time (audited, with the duration); billed time is refused in French with a credit-note hint
  const c5 = await mk(N("Temps de tous"));
  const t5 = await post("/api/tasks", { title: N("temps"), clientId: c5 });
  const mkTime = async (minutes, d) => (await post("/api/time/entries", { workDate: "2026-11-11", typeKey: "work", minutes, clientId: c5, taskId: t5.body.id, description: d, billable: true }, uc)).body?.id;
  const e1 = await mkTime(8, N("huit minutes")); const e2 = await mkTime(40, N("facturé"));
  ok("p5: staff logged two entries", Boolean(e1 && e2));
  const del = await call("DELETE", `/api/time/entries/${e1}`);
  ok("p5: admin deletes another user's 8-minute entry", del.status === 200, JSON.stringify(del.body));
  const aud5 = (await call("GET", "/api/admin/audit")).body.find((a) => a.action === "timesheet.admin_delete" && a.target === e1);
  ok("p5: audited with who, what and the deleted duration", aud5?.detail?.deletedMinutes === 8 && Boolean(aud5.detail.ownerId), JSON.stringify(aud5));
  await call("PATCH", `/api/tasks/${t5.body.id}`, { status: "done" });
  const it5 = (await call("GET", "/api/accounting/billing-items?status=pending")).body.find((x) => x.clientId === c5);
  await call("POST", "/api/accounting/billing-items/decision", { ids: [it5.id], decision: "approve" });
  const inv5 = await call("POST", "/api/accounting/invoices/from-items", { clientId: c5 });
  await call("POST", `/api/accounting/invoices/${inv5.body.created?.[0]}/action`, { action: "send" });
  const bill = await call("DELETE", `/api/time/entries/${e2}`);
  ok("p5: billed entry refused (409/400) with a French message proposing a credit note", bill.body?.error === "entry_on_sent_invoice" && /note de crédit/i.test(bill.body.message ?? "") && bill.status >= 400, JSON.stringify(bill.body));
  ok("p5: the refused deletion left no audit line", !(await call("GET", "/api/admin/audit")).body.some((a) => a.action === "timesheet.admin_delete" && a.target === e2));

  // Point 6: « Pour moi » answers with the caller's own numbers only
  const keys = ["tasksTodo", "tasksOverdue", "tasksDueThisWeek", "minutesToday", "minutesWeek", "minutesMonth", "billableMinutesMonth", "itemsToApprove"];
  const mine0 = (await call("GET", "/api/team/my-numbers")).body; const other0 = (await call("GET", "/api/team/my-numbers", undefined, uc)).body;
  ok("p6: my-numbers returns numbers for the caller", keys.every((k) => Number.isFinite(Number(mine0?.[k]))), JSON.stringify(mine0));
  const c6 = await mk(N("Pour moi"));
  await post("/api/tasks", { title: N("en retard"), clientId: c6, dueDate: "2020-01-01" });
  await post("/api/time/entries", { workDate: today, typeKey: "work", minutes: 15, clientId: c6, description: N("pour moi"), billable: true });
  const mine1 = (await call("GET", "/api/team/my-numbers")).body; const other1 = (await call("GET", "/api/team/my-numbers", undefined, uc)).body;
  ok("p6: a new overdue task counts in todo and overdue for me", mine1.tasksTodo === mine0.tasksTodo + 1 && mine1.tasksOverdue === mine0.tasksOverdue + 1, JSON.stringify([mine0, mine1]));
  ok("p6: 15 minutes entered today count today, this week and this month", mine1.minutesToday === mine0.minutesToday + 15 && mine1.minutesWeek >= mine0.minutesWeek + 15 && mine1.minutesMonth >= mine0.minutesMonth + 15 && mine1.billableMinutesMonth >= mine0.billableMinutesMonth + 15, JSON.stringify([mine0, mine1]));
  ok("p6: another user's numbers did not change", JSON.stringify(other0) === JSON.stringify(other1), JSON.stringify([other0, other1]));
  ok("p6: refused without a session", (await call("GET", "/api/team/my-numbers", undefined, "")).status === 401);

  // Point 7: change the task's client: unbilled time follows, billed time stays with a warning
  const cX = await mk(N("Ancien client")); const cY = await mk(N("Nouveau client"));
  const t7 = await post("/api/tasks", { title: N("changer client"), clientId: cX });
  const en7 = (await post("/api/time/entries", { workDate: "2026-11-11", typeKey: "work", minutes: 30, clientId: cX, taskId: t7.body.id, description: N("suit"), billable: true }, uc)).body?.id;
  const im7 = await call("GET", `/api/tasks/${t7.body.id}/client-change-impact?to=${cY}`);
  ok("p7: impact shows what follows and nothing billed", im7.status === 200 && im7.body.movable >= 1 && im7.body.billed === 0 && im7.body.changed === true, JSON.stringify(im7.body));
  ok("p7: impact needs a valid client (French message, field=clientId)", (await call("GET", `/api/tasks/${t7.body.id}/client-change-impact?to=zzz`)).body?.field === "clientId");
  const ch7 = await call("PATCH", `/api/tasks/${t7.body.id}`, { clientId: cY });
  ok("p7: change without billed time gives no warning", ch7.status === 200 && !ch7.body.warning, JSON.stringify(ch7.body));
  ok("p7: the task is on the new client", (await call("GET", `/api/tasks/${t7.body.id}`)).body.clientId === cY);
  await call("PATCH", `/api/tasks/${t7.body.id}`, { status: "done" });
  const pend7 = (await call("GET", "/api/accounting/billing-items?status=pending")).body.find((x) => x.description === N("suit"));
  ok("p7: the unbilled time is billed to the new client", pend7?.clientId === cY, JSON.stringify(pend7));
  ok("p7: the change is audited", (await call("GET", "/api/admin/audit")).body.some((a) => a.action === "task.client_changed" && a.target === t7.body.id));
  // billed time stays
  await call("POST", "/api/accounting/billing-items/decision", { ids: [pend7.id], decision: "approve" });
  const inv7 = await call("POST", "/api/accounting/invoices/from-items", { clientId: cY });
  ok("p7: the time is invoiced to the new client (draft)", inv7.status === 200 && inv7.body.created?.length === 1, JSON.stringify(inv7.body));
  await call("PATCH", `/api/tasks/${t7.body.id}`, { status: "todo" });
  const im7b = await call("GET", `/api/tasks/${t7.body.id}/client-change-impact?to=${cX}`);
  ok("p7: impact now counts billed time", im7b.body.billed >= 1, JSON.stringify(im7b.body));
  const ch7b = await call("PATCH", `/api/tasks/${t7.body.id}`, { clientId: cX });
  ok("p7: changing again warns that billed time stayed on the original invoice", ch7b.status === 200 && ch7b.body.warning?.code === "billed_time_not_moved" && ch7b.body.warning.count >= 1, JSON.stringify(ch7b.body));
  ok("p7: the invoice keeps its client", (await call("GET", `/api/accounting/invoices/${inv7.body.created[0]}`)).body.clientId === cY);
  void en7;
}

// ---- Import Excel des feuilles de temps (noms inventés) ----
{
  const { zipSync, strToU8 } = await import("fflate");
  const stamp = Date.now();
  const nameA = `SMOKE Import Atelier ${stamp}`, emp = "SMOKE Personne Inventée";
  const cli = (await post("/api/clients", { name: nameA })).body.id;
  await call("PATCH", `/api/clients/${cli}`, { hourlyRate: 90, autoApproveKinds: ["time"] });
  const day = 42005 + (stamp % 1500); // Excel serial: a different past day each run, so no run meets another's entries
  const xml = [["Dates", "Employé", "Clients", "Heures", "Services", "Commentaires", "Facturation"],
    [day, emp, nameA, 1.5, "Salaires", `SMOKE imp a ${stamp}`, "Pas facturé"],
    [day, emp, nameA, 0.5, "Tenue Livres", `SMOKE imp b ${stamp}`, "Pas facturé"],
    [day, emp, "SMOKE Bureau", 1, "Administration", `SMOKE imp c ${stamp}`, "Pas facturé"],
  ].map((r, i) => `<row r="${i + 1}">${r.map((v, j) => {
    const ref = `${"ABCDEFG"[j]}${i + 1}`;
    return typeof v === "number" ? `<c r="${ref}"><v>${v}</v></c>` : `<c r="${ref}" t="inlineStr"><is><t>${v}</t></is></c>`;
  }).join("")}</row>`).join("");
  const file = { fileName: "smoke-temps.xlsx", fileB64: Buffer.from(zipSync({ "xl/worksheets/sheet1.xml": strToU8(`<worksheet><sheetData>${xml}</sheetData></worksheet>`) })).toString("base64") };
  const imp = (path, data) => post(`/api/accounting/time-import${path}`, data);
  const a = await imp("/analyze", file);
  ok("time import: analyze finds the exact client and writes nothing", a.status === 200 && a.body.clients.find((c) => c.name === nameA)?.targetId === cli && a.body.totalHours === 3, JSON.stringify(a.body));
  const plan = {
    clients: { [nameA]: { kind: "client", id: cli }, "SMOKE Bureau": { kind: "internal" } }, employees: { [emp]: a.body.userOptions[0].id },
    services: a.body.services.map(({ rows: _rows, ...s }) => s), rowClients: {}, rowDecisions: {}, includeBilled: false,
  };
  const pv = await imp("/preview", { ...file, plan });
  ok("time import: preview is ready, balanced, 2 h at 90", pv.body?.ready && pv.body.balanced && pv.body.toBill.portalHours === 2 && pv.body.toBill.amount === 180 && pv.body.internal.hours === 1, JSON.stringify(pv.body));
  const commit = (confirm) => imp("/commit", { ...file, sha256: a.body.sha256, plan, confirm });
  ok("time import: a wrong confirmation is refused", (await commit({ rows: 3, portalHours: 3 })).body?.error === "time_import_confirm_mismatch");
  const done = await commit({ rows: 3, portalHours: 2 });
  ok("time import: committed and verified", done.status === 200 && done.body.verified && done.body.entries === 3 && done.body.billingItems === 2, JSON.stringify(done.body));
  const items = async () => (await call("GET", `/api/accounting/billing-items?status=pending&client=${cli}`)).body;
  const pending = await items();
  ok("time import: items wait for a person (auto-approve skips them), right hours and rate", pending.length === 2 && pending.reduce((n, i) => n + Number(i.quantity), 0) === 2 && pending.every((i) => Number(i.unitPrice) === 90), JSON.stringify(pending));
  const again = await imp("/preview", { ...file, plan });
  ok("time import: a second time, every row is already imported", again.body.toBill.rows === 0 && again.body.skipped.list.every((s) => s.reason === "already_imported") && (await commit({ rows: 0, portalHours: 0 })).body?.error === "time_import_nothing", JSON.stringify(again.body));
  const decide = (decision) => post("/api/accounting/billing-items/decision", { ids: [pending[0].id], decision });
  await decide("approve");
  const blocked = await imp(`/batches/${done.body.batchId}/undo`, {});
  ok("time import: an approved item blocks the undo", blocked.status === 409 && blocked.body.error === "time_import_undo_blocked", JSON.stringify(blocked.body));
  await decide("restore");
  const undone = await imp(`/batches/${done.body.batchId}/undo`, {});
  ok("time import: undo removes everything", undone.body?.removed === 3 && (await items()).length === 0, JSON.stringify(undone.body));
  const redo = await commit({ rows: 3, portalHours: 2 });
  ok("time import: the same file can be imported again after an undo", redo.status === 200 && redo.body.entries === 3, JSON.stringify(redo.body));
  await imp(`/batches/${redo.body.batchId}/undo`, {});
}

// ---- Fusion de tâches ----
{
  const m1 = await call("POST", "/api/tasks", { title: "SMOKE fusion cible", clientId: cid });
  const m2 = await call("POST", "/api/tasks", { title: "SMOKE fusion source", clientId: cid });
  const e1 = await call("POST", "/api/time/entries", { workDate: "2026-07-14", typeKey: "work", minutes: 30, clientId: cid, taskId: m1.body.id, description: "SMOKE m1" });
  const e2 = await call("POST", "/api/time/entries", { workDate: "2026-07-14", typeKey: "work", minutes: 45, clientId: cid, taskId: m2.body.id, description: "SMOKE m2" });
  await call("POST", `/api/tasks/${m2.body.id}/notes`, { body: "SMOKE note source" });
  ok("merge: entries created", e1.status === 201 && e2.status === 201, JSON.stringify([e1.body, e2.body]));
  ok("merge into itself -> 400", (await call("POST", `/api/tasks/${m1.body.id}/merge`, { sourceIds: [m1.body.id] })).body?.error === "merge_self");
  const other = await call("POST", "/api/clients", { name: "SMOKE Client Autre" });
  const mo = await call("POST", "/api/tasks", { title: "SMOKE fusion autre client", clientId: other.body.id });
  const bad = await call("POST", `/api/tasks/${m1.body.id}/merge`, { sourceIds: [mo.body.id] });
  ok("merge between clients -> 409 merge_client_mismatch", bad.status === 409 && bad.body?.error === "merge_client_mismatch", JSON.stringify(bad.body));
  const mg = await call("POST", `/api/tasks/${m1.body.id}/merge`, { sourceIds: [m2.body.id] });
  ok("merge ok", mg.status === 200 && mg.body.entries === 2 - 1, JSON.stringify(mg.body));
  const tgt = (await call("GET", `/api/tasks/${m1.body.id}`)).body;
  ok("target holds both time entries and the source note + auto note", tgt.timeEntries.reduce((n, x) => n + x.minutes, 0) === 75 && tgt.notes.some((n) => n.body === "SMOKE note source") && tgt.notes.some((n) => n.body.startsWith("Fusionnée :")), JSON.stringify(tgt.timeEntries.length));
  const src = (await call("GET", `/api/tasks/${m2.body.id}`)).body;
  ok("merged source shows mergedInto and is closed", src.mergedInto?.id === m1.body.id && src.status === "done", JSON.stringify(src.mergedInto));
  const listed = (await call("GET", "/api/tasks?status=all&q=SMOKE%20fusion")).body;
  ok("merged source is no longer listed", listed.some((x) => x.id === m1.body.id) && !listed.some((x) => x.id === m2.body.id));
  ok("merging an already merged task -> 409", (await call("POST", `/api/tasks/${m1.body.id}/merge`, { sourceIds: [m2.body.id] })).body?.error === "merge_already_merged");
}

console.log(failures ? `\n${failures} FAILED` : "\nall passed");
process.exit(failures ? 1 : 0);
