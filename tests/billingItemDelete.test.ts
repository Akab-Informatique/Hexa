import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { deleteBillingItems } from "../apps/instance/src/lib/billingItemDelete.ts";
import { ERRORS } from "../packages/shared/src/errors.ts";

const db = (p: PGlite) => ({ query: async (sql: string, params?: unknown[]) => { const r = await p.query(sql, params as never[]); return { rows: r.rows as any[], rowCount: r.affectedRows ?? r.rows.length }; } });
const U = "11111111-1111-1111-1111-111111111111";

async function setup() {
  const p = new PGlite();
  await p.exec(`
    create table clients (id uuid primary key default gen_random_uuid(), name text);
    create table invoices (id uuid primary key default gen_random_uuid(), status text);
    create table billing_items (id uuid primary key default gen_random_uuid(), client_id uuid, source text not null default 'manual', source_id uuid, description text not null default 'x',
      quantity numeric not null default 1, unit_price numeric not null default 0, status text not null default 'pending', invoice_id uuid, deleted_at timestamptz, deleted_by uuid);
    create unique index billing_items_source_idx on billing_items (source, source_id) where source_id is not null;
    create table invoice_lines (id uuid primary key default gen_random_uuid(), invoice_id uuid);
    create table invoice_line_items (line_id uuid references invoice_lines(id) on delete cascade, billing_item_id uuid references billing_items(id), primary key (line_id, billing_item_id));
  `);
  const cl = ((await p.query("insert into clients (name) values ('C') returning id")).rows[0] as any).id as string;
  const mk = async (status: string) => ((await p.query("insert into billing_items (client_id, status) values ($1, $2) returning id", [cl, status])).rows[0] as any).id as string;
  const status = async (id: string) => ((await p.query("select status from billing_items where id = $1", [id])).rows[0] as any).status as string;
  return { p, mk, status, cl };
}

describe("deleting lines of work to bill", () => {
  it("deletes an unbilled manual line (logically) and a pending one with it", async () => {
    const { p, mk, status } = await setup();
    const a = await mk("pending"); const b = await mk("approved");
    const r = await deleteBillingItems(db(p), [a, b], U);
    expect(r.ok).toBe(true);
    expect(await status(a)).toBe("deleted"); expect(await status(b)).toBe("deleted");
    expect(((await p.query("select deleted_by from billing_items where id = $1", [a])).rows[0] as any).deleted_by).toBe(U);
  });
  it("refuses an invoiced line, and one linked to a draft invoice, with nothing deleted (all or nothing)", async () => {
    const { p, mk, status } = await setup();
    const free = await mk("pending"); const billed = await mk("invoiced");
    expect(await deleteBillingItems(db(p), [free, billed], U)).toMatchObject({ ok: false, status: 409, error: "billing_item_invoiced" });
    expect(await status(free)).toBe("pending");
    const inv = ((await p.query("insert into invoices (status) values ('draft') returning id")).rows[0] as any).id;
    const linked = await mk("approved");
    const line = ((await p.query("insert into invoice_lines (invoice_id) values ($1) returning id", [inv])).rows[0] as any).id;
    await p.query("insert into invoice_line_items values ($1,$2)", [line, linked]);
    expect(await deleteBillingItems(db(p), [linked], U)).toMatchObject({ ok: false, status: 409 });
    expect(await status(linked)).toBe("approved");
  });
  it("an unknown or already deleted line is not found", async () => {
    const { p, mk } = await setup();
    const a = await mk("pending");
    expect((await deleteBillingItems(db(p), [a], U)).ok).toBe(true);
    expect(await deleteBillingItems(db(p), [a], U)).toMatchObject({ ok: false, status: 404 });
  });
  it("a deleted line is kept, so a time/contract resync cannot recreate it", async () => {
    const { p, cl } = await setup();
    const src = "22222222-2222-2222-2222-222222222222";
    await p.query("insert into billing_items (client_id, source, source_id) values ($1,'time',$2)", [cl, src]);
    const row = ((await p.query("select id from billing_items where source_id = $1", [src])).rows[0] as any).id;
    await deleteBillingItems(db(p), [row], U);
    const r = await p.query("insert into billing_items (client_id, source, source_id) values ($1,'time',$2) on conflict do nothing returning id", [cl, src]);
    expect(r.rows).toHaveLength(0);
    expect((await p.query("select count(*)::int as n from billing_items where source_id = $1 and status = 'deleted'", [src])).rows[0]).toEqual({ n: 1 });
  });
  it("has a bilingual error and the route requires accounting.approvals.manage", () => {
    expect(ERRORS.billing_item_invoiced).toMatchObject({ fr: expect.any(String), en: expect.any(String) });
    const src = readFileSync("apps/instance/src/routes/invoicing.ts", "utf8");
    expect(src).toMatch(/invoicingRoutes\.delete\("\/billing-items", requirePermission\("accounting\.approvals\.manage"\)/);
  });
});
