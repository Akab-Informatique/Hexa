import { describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { relationRow, relationView } from "../packages/shared/src/clientRelations.ts";
import { MODULES, permissionsFor } from "../packages/shared/src/permissions.ts";
import { adminEntryLock, itemAfterEdit } from "../apps/instance/src/lib/adminTimeEdit.ts";
import { clientChangeNote, moveTaskClient } from "../apps/instance/src/lib/taskClientChange.ts";
import { taskTypeOf } from "../apps/instance/src/lib/autoTasksPlan.ts";

const db = (p: PGlite) => ({ query: async (sql: string, params?: unknown[]) => { const r = await p.query(sql, params as never[]); return { rows: r.rows as any[], rowCount: r.affectedRows ?? r.rows.length }; } });

describe("linked clients, both directions", () => {
  it("A parent of B: B sees A as Parent, A sees B as Child", () => {
    const row = relationRow("B", "A", "parent"); // A is B's parent, opened from B
    expect(relationView(row, "B")).toEqual({ other: "A", kind: "parent" });
    expect(relationView(row, "A")).toEqual({ other: "B", kind: "child" });
    const row2 = relationRow("A", "B", "child"); // B is A's child, opened from A: same stored row
    expect(row2).toEqual(row);
  });
  it("spouse and other are symmetric", () => {
    for (const k of ["spouse", "other"] as const) { const r = relationRow("A", "B", k); expect(relationView(r, "A")!.kind).toBe(k); expect(relationView(r, "B")!.kind).toBe(k); }
  });
});

describe("task type", () => {
  it("built-in tax follow-up rules make Impôt tasks; custom rules stay standard", () => {
    expect(taskTypeOf(undefined)).toBe("impot");
    expect(taskTypeOf(["auto", "suivi-fiscal"])).toBe("impot");
    expect(taskTypeOf(["auto", "automatisation"])).toBe("standard");
  });
});

describe("permissions", () => {
  it("new keys exist and belong to administrators (staff gets all staff keys)", () => {
    const keys = MODULES.flatMap((m) => m.permissions.map((p) => p.key));
    expect(keys).toContain("mytools.timesheet.adminedit");
    expect(keys).toContain("team.dashboard.team");
    expect(permissionsFor("staff")).toContain("team.dashboard.team");
  });
});

describe("admin time edit rules", () => {
  it("lock decision by billing item", () => {
    expect(adminEntryLock(null)).toBeNull();
    for (const status of ["pending", "approved", "excluded"]) expect(adminEntryLock({ id: "i", status, invoice_id: null, invoice_status: null })).toBeNull();
    expect(adminEntryLock({ id: "i", status: "invoiced", invoice_id: "x", invoice_status: "draft" })).toBe("entry_on_draft_invoice");
    expect(adminEntryLock({ id: "i", status: "invoiced", invoice_id: "x", invoice_status: "sent" })).toBe("entry_on_sent_invoice");
    expect(adminEntryLock({ id: "i", status: "invoiced", invoice_id: "x", invoice_status: "paid" })).toBe("entry_on_sent_invoice");
  });
  it("item quantity follows the entry", () => {
    expect(itemAfterEdit({ billable: true, minutes: 90, billable_minutes: null })).toEqual({ quantity: 1.5 });
    expect(itemAfterEdit({ billable: true, minutes: 90, billable_minutes: 60 })).toEqual({ quantity: 1 });
    expect(itemAfterEdit({ billable: false, minutes: 90, billable_minutes: null })).toBeNull();
  });
});

describe("client change (pglite)", () => {
  it("note text", () => {
    expect(clientChangeNote("A", "B", "Zoé", 3, 1)).toBe("Client changé de A à B par Zoé — 3 éléments déplacés, 1 déjà facturé non déplacé");
  });
  it("migration numbers existing tasks in creation order and new ones continue", async () => {
    const p = new PGlite();
    await p.exec("create table tasks (id uuid primary key default gen_random_uuid(), created_at timestamptz not null default now())");
    await p.exec("insert into tasks (created_at) values ('2026-01-03'), ('2026-01-01'), ('2026-01-02')");
    const sql = readFileSync("apps/instance/migrations/0054_task_type_number_rate.sql", "utf8");
    await p.exec(sql);
    const r = await p.query("select number from tasks order by created_at");
    expect(r.rows.map((x: any) => x.number)).toEqual([1, 2, 3]);
    await p.exec("insert into tasks default values");
    expect((await p.query("select max(number)::int as m from tasks")).rows[0]).toEqual({ m: 4 });
    expect((await p.query("select task_type from tasks limit 1")).rows[0]).toEqual({ task_type: "standard" });
  });
  it("moves free time, reprices pending, keeps approved price, leaves invoiced", async () => {
    const p = new PGlite();
    await p.exec(`
      create table clients (id uuid primary key, name text, hourly_rate numeric);
      create table client_contracts (id uuid primary key default gen_random_uuid(), client_id uuid, kind text, status text, hourly_rate numeric, created_at timestamptz default now());
      create table settings (key text primary key, value jsonb);
      create table timesheet_entries (id uuid primary key default gen_random_uuid(), user_id uuid, task_id uuid, client_id uuid, updated_at timestamptz default now(), billable boolean default true, minutes int default 60, billable_minutes int, type_key text, work_date date, description text);
      create table billing_items (id uuid primary key default gen_random_uuid(), client_id uuid, source text, source_id uuid, status text, invoice_id uuid, unit_price numeric, rate_source text);
      create table timesheet_entry_history (id bigserial primary key, entry_id uuid, user_id uuid, actor_id uuid, action text, before jsonb, after jsonb);
      insert into clients values ('00000000-0000-0000-0000-00000000000a','Old', 50), ('00000000-0000-0000-0000-00000000000b','New', 120);`);
    const A = "00000000-0000-0000-0000-00000000000a", B = "00000000-0000-0000-0000-00000000000b", T = "00000000-0000-0000-0000-0000000000f1", U = "00000000-0000-0000-0000-0000000000e1", INV = "00000000-0000-0000-0000-0000000000c1";
    const mk = async (status: string, invoice: string | null, price: number, src: string) => {
      const e = (await p.query("insert into timesheet_entries (user_id, task_id, client_id) values ($1,$2,$3) returning id", [U, T, A])).rows[0] as any;
      await p.query("insert into billing_items (client_id, source, source_id, status, invoice_id, unit_price, rate_source) values ($1,'time',$2,$3,$4,$5,$6)", [A, e.id, status, invoice, price, src]);
      return e.id as string;
    };
    const pend = await mk("pending", null, 50, "client"); const appr = await mk("approved", null, 50, "client");
    const manual = await mk("pending", null, 99, "manual"); const inv = await mk("invoiced", INV, 50, "client");
    const r = await moveTaskClient(db(p), T, B, U, false);
    expect(r).toMatchObject({ moved: 3, notMoved: 1, items: 3 });
    const items = Object.fromEntries((await p.query("select source_id, client_id, unit_price::float as price from billing_items")).rows.map((x: any) => [x.source_id, x]));
    expect(items[pend].client_id).toBe(B); expect(items[pend].price).toBe(120);
    expect(items[appr].client_id).toBe(B); expect(items[appr].price).toBe(50);
    expect(items[manual].client_id).toBe(B); expect(items[manual].price).toBe(99);
    expect(items[inv].client_id).toBe(A);
    const ent = Object.fromEntries((await p.query("select id, client_id from timesheet_entries")).rows.map((x: any) => [x.id, x.client_id]));
    expect(ent[inv]).toBe(A); expect(ent[pend]).toBe(B);
    expect((await p.query("select count(*)::int as n from timesheet_entry_history")).rows[0]).toEqual({ n: 3 });
  });
});
