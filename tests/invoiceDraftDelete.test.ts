import { describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { deleteDraftInvoice } from "../apps/instance/src/lib/invoiceDraft.ts";

const db = (p: PGlite) => ({ query: async (sql: string, params?: unknown[]) => { const r = await p.query(sql, params as never[]); return { rows: r.rows as any[], rowCount: r.affectedRows ?? r.rows.length }; } });

async function setup() {
  const p = new PGlite();
  await p.exec(`
    create table clients (id uuid primary key default gen_random_uuid(), name text);
    create table invoices (id uuid primary key default gen_random_uuid(), client_id uuid references clients(id), number text, status text);
    create table billing_items (id uuid primary key default gen_random_uuid(), status text, invoice_id uuid references invoices(id));
    create table invoice_lines (id uuid primary key default gen_random_uuid(), invoice_id uuid references invoices(id), description text);
    create table invoice_line_items (line_id uuid references invoice_lines(id) on delete cascade, billing_item_id uuid references billing_items(id), primary key (line_id, billing_item_id));
  `);
  const cl = (await p.query("insert into clients (name) values ('SMOKE') returning id")).rows[0] as any;
  const mk = async (status: string) => {
    const inv = (await p.query("insert into invoices (client_id, number, status) values ($1,'F-1',$2) returning id", [cl.id, status])).rows[0] as any;
    const items = [] as string[];
    for (let i = 0; i < 2; i++) items.push(((await p.query("insert into billing_items (status, invoice_id) values ('invoiced',$1) returning id", [inv.id])).rows[0] as any).id);
    const line = (await p.query("insert into invoice_lines (invoice_id, description) values ($1,'#1 Tâche') returning id", [inv.id])).rows[0] as any;
    for (const it of items) await p.query("insert into invoice_line_items values ($1,$2)", [line.id, it]);
    return { id: inv.id as string, items };
  };
  return { p, mk };
}

describe("deleting a draft invoice (lot B #12)", () => {
  it("returns the time to « À facturer » and removes the draft with its lines", async () => {
    const { p, mk } = await setup();
    const d = await mk("draft");
    const r = await deleteDraftInvoice(db(p), d.id, async () => [{ description: "#1 Tâche" }]);
    expect(r.ok).toBe(true);
    if (r.ok) { expect(r.releasedItems.sort()).toEqual([...d.items].sort()); expect(r.lines).toHaveLength(1); }
    expect((await p.query("select count(*)::int as n from invoices")).rows[0]).toEqual({ n: 0 });
    expect((await p.query("select count(*)::int as n from invoice_lines")).rows[0]).toEqual({ n: 0 });
    const items = (await p.query("select status, invoice_id from billing_items")).rows as any[];
    expect(items).toHaveLength(2);
    expect(items.every((i) => i.status === "approved" && i.invoice_id === null)).toBe(true);
  });
  it("refuses a sent invoice and changes nothing", async () => {
    const { p, mk } = await setup();
    const s = await mk("sent");
    const r = await deleteDraftInvoice(db(p), s.id, async () => []);
    expect(r).toMatchObject({ ok: false, reason: "invoice_not_draft", status: "sent" });
    expect((await p.query("select count(*)::int as n from invoices")).rows[0]).toEqual({ n: 1 });
    expect(((await p.query("select status from billing_items limit 1")).rows[0] as any).status).toBe("invoiced");
  });
  it("an unknown invoice is not found", async () => {
    const { p } = await setup();
    expect(await deleteDraftInvoice(db(p), "00000000-0000-0000-0000-000000000000", async () => [])).toMatchObject({ ok: false, reason: "not_found" });
  });
});
