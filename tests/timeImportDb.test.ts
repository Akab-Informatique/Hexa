// The import routes on a real database engine (PGlite) with every core migration: commit, verification, approval protection and undo.
import { beforeAll, describe, expect, test, vi } from "vitest";
import fs from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { strToU8, zipSync } from "fflate";

const h = vi.hoisted(() => ({ p: null as any, me: "11111111-1111-4111-8111-111111111111" }));
const query = async (sql: string, params?: unknown[]) => { const r = await h.p.query(sql, params); return { rows: r.rows, rowCount: r.rows.length || r.affectedRows || 0 }; };
vi.mock("../apps/instance/src/db.ts", () => ({ pool: { query: (s: string, p?: unknown[]) => query(s, p), connect: async () => ({ query, release: () => undefined }) }, getSetting: async () => null, setSetting: async () => undefined }));
vi.mock("../apps/instance/src/auth/session.ts", () => ({ requirePermission: () => async (c: any, next: any) => { c.set("auth", { user: { id: h.me }, rights: new Set() }); await next(); } }));
vi.mock("../apps/instance/src/auth/access.ts", () => ({ audit: async () => undefined }));

import { timeImportRoutes } from "../apps/instance/src/routes/timeImport.ts";
import { applyAutoApprove } from "../apps/instance/src/lib/autoApprove.ts";

type Cell = string | number | null;
const HEAD: Cell[] = ["Dates", "Employé", "Clients", "Heures", "Services", "Commentaires", "Facturation"];
function xlsx(rows: Cell[][], head: Cell[] = HEAD, date1904 = false): Uint8Array {
  const xml = [head, ...rows].map((r, ri) => `<row r="${ri + 1}">${r.map((v, ci) => {
    if (v === null || v === "") return "";
    const ref = `${String.fromCharCode(65 + ci)}${ri + 1}`;
    return typeof v === "number" ? `<c r="${ref}"><v>${v}</v></c>` : `<c r="${ref}" t="inlineStr"><is><t>${v.replace(/&/g, "&amp;")}</t></is></c>`;
  }).join("")}</row>`).join("");
  return zipSync({
    "xl/workbook.xml": strToU8(`<workbook>${date1904 ? '<workbookPr date1904="1"/>' : ""}<sheets/></workbook>`),
    "xl/worksheets/sheet1.xml": strToU8(`<worksheet><sheetData>${xml}</sheetData></worksheet>`),
  });
}

const D = 45663; // 2025-01-06
const row = (o: { date?: Cell; emp?: Cell; client?: Cell; h?: Cell; service?: Cell; comment?: Cell; status?: Cell } = {}): Cell[] =>
  [o.date ?? D, o.emp === undefined ? "Zoé Test" : o.emp, o.client === undefined ? "Atelier Fictif inc." : o.client, o.h === undefined ? 1 : o.h, o.service ?? "Salaires", o.comment ?? null, o.status === undefined ? "Pas facturé" : o.status];

const call = async (method: string, path: string, data?: unknown) => {
  const r = await timeImportRoutes.request(path, { method, headers: { "content-type": "application/json" }, body: data === undefined ? undefined : JSON.stringify(data) });
  return { status: r.status, body: (await r.json()) as any };
};
const rows = async (sql: string) => (await query(sql)).rows;

let client = "", other = "";
beforeAll(async () => {
  h.p = new PGlite({ parsers: { 1082: (v: string) => v, 1700: Number, 20: Number } });
  const dir = "apps/instance/migrations";
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".sql")).sort()) await h.p.exec(fs.readFileSync(`${dir}/${f}`, "utf8"));
  await query("insert into users (id, email, name, kind, password_hash) values ($1, 'zoe@example.test', 'Zoé Test', 'staff', 'x')", [h.me]);
  client = (await rows("insert into clients (name, hourly_rate, auto_approve_kinds) values ('Atelier Fictif inc.', 90, array['time']) returning id"))[0].id;
  other = (await rows("insert into clients (name, client_type) values ('Personne Inventée', 'individual') returning id"))[0].id;
}, 60_000);

describe("time import on a database", () => {
  test("analyze, preview, commit, re-import, undo", async () => {
    const fileB64 = Buffer.from(xlsx([
      [45663, "Zoé Test", "Atelier Fictif", 1.5, "Salaires", "paie", "Pas facturé"],
      [45663, "Zoé Test", "Atelier Fictif", 0.083, "Salaires", "autre", "Pas facturé"],
      [45664, "Zoé Test", "Bureau", 2, "Administration", null, "Pas facturé"],
      [45664, "Zoé Test", "Personne Inventée", 1, "Impôts Particulier", null, "Fait"],
      [45665, "Zoé Test", "Personne Inventée", 0.5, "Impôts Particulier", null, "Pas facturé"],
    ])).toString("base64");
    const file = { fileName: "temps.xlsx", fileB64 };
    const a = await call("POST", "/analyze", file);
    expect(a.status).toBe(200);
    expect(a.body.clients.find((c: any) => c.name === "Atelier Fictif")).toMatchObject({ match: "exact", targetId: client });
    const plan = {
      clients: { "Atelier Fictif": { kind: "client", id: client }, Bureau: { kind: "internal" }, "Personne Inventée": { kind: "client", id: other } },
      employees: { "Zoé Test": h.me }, services: a.body.services.map(({ rows: _n, ...s }: any) => s), rowClients: {}, rowDecisions: {}, includeBilled: true,
    };
    const p = await call("POST", "/preview", { ...file, plan });
    expect(p.body).toMatchObject({ ready: true, balanced: true, toBill: { rows: 3, portalHours: 2.08, amount: 179.7 }, history: { rows: 1 }, internal: { rows: 1 } });
    expect(await rows("select 1 from timesheet_entries")).toHaveLength(0);

    const commit = (confirm: object) => call("POST", "/commit", { ...file, sha256: a.body.sha256, plan, confirm });
    expect((await commit({ rows: 5, portalHours: 2 })).body.error).toBe("time_import_confirm_mismatch");
    const c = await commit({ rows: 5, portalHours: 2.08 });
    expect(c.body).toMatchObject({ verified: true, entries: 5, billingItems: 3, hoursToBill: 2.08 });
    expect(await rows("select 1 from tasks where status = 'done'")).toHaveLength(2);
    // Auto-approval never takes imported time, even for a client that auto-approves time.
    expect(await applyAutoApprove(client)).toBe(0);
    expect((await rows("select status, unit_price from billing_items order by unit_price")).map((r: any) => [r.status, r.unit_price])).toEqual([["pending", 75], ["pending", 90], ["pending", 90]]);
    expect((await call("POST", "/preview", { ...file, plan })).body.skipped.list.map((s: any) => s.reason)).toEqual(Array(5).fill("already_imported"));
    expect((await commit({ rows: 0, portalHours: 0 })).body.error).toBe("time_import_nothing");
    expect((await call("POST", "/analyze", file)).body.previousImport).toMatchObject({ id: c.body.batchId });

    const id = c.body.batchId;
    await query("update billing_items set status = 'approved' where client_id = $1", [client]);
    expect((await call("GET", "/batches")).body[0]).toMatchObject({ id, entries: 5, billedHours: 2.08, canUndo: false, blocked: 2 });
    expect((await call("POST", `/batches/${id}/undo`)).body.error).toBe("time_import_undo_blocked");
    expect(await rows("select 1 from timesheet_entries")).toHaveLength(5);
    await query("update billing_items set status = 'pending' where client_id = $1", [client]);
    expect((await call("POST", `/batches/${id}/undo`)).body).toEqual({ removed: 5 });
    for (const t of ["timesheet_entries", "billing_items", "tasks", "time_import_aliases"]) expect(await rows(`select 1 from ${t}`), t).toHaveLength(0);
    expect((await commit({ rows: 5, portalHours: 2.08 })).body).toMatchObject({ entries: 5 });
  }, 60_000);
});
