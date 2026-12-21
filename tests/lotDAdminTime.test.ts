import { describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { adminDeleteEntry } from "../apps/instance/src/lib/adminTimeEdit.ts";
import { ERRORS } from "../packages/shared/src/errors.ts";

const db = (p: PGlite) => ({ query: async (sql: string, params?: unknown[]) => { const r = await p.query(sql, params as never[]); return { rows: r.rows as any[], rowCount: r.affectedRows ?? r.rows.length }; } });
const OWNER = "00000000-0000-0000-0000-0000000000e1", ADMIN = "00000000-0000-0000-0000-0000000000a1";

async function setup() {
  const p = new PGlite();
  await p.exec(`create table invoices (id uuid primary key default gen_random_uuid(), status text);
    create table timesheet_entries (id uuid primary key default gen_random_uuid(), user_id uuid, work_date date, minutes int, task_id uuid, client_id uuid, description text, billable boolean default true);
    create table billing_items (id uuid primary key default gen_random_uuid(), source text, source_id uuid, status text, invoice_id uuid);`);
  const entry = async (status: string | null, invoiceStatus: string | null) => {
    const e = (await p.query("insert into timesheet_entries (user_id, work_date, minutes, description) values ($1,'2026-12-08',8,'Appel') returning *", [OWNER])).rows[0] as any;
    let inv: string | null = null;
    if (invoiceStatus) inv = ((await p.query("insert into invoices (status) values ($1) returning id", [invoiceStatus])).rows[0] as any).id;
    if (status) await p.query("insert into billing_items (source, source_id, status, invoice_id) values ('time',$1,$2,$3)", [e.id, status, inv]);
    return e;
  };
  const audits: { action: string; opts: any }[] = [];
  const audit = async (action: string, opts: any) => { audits.push({ action, opts }); };
  const run = async (e: any) => {
    let removed = false;
    const r = await adminDeleteEntry(db(p), e, ADMIN, { minutes: e.minutes }, async () => { removed = true; await p.query("delete from timesheet_entries where id = $1", [e.id]); }, audit);
    return { r, removed };
  };
  return { p, entry, audits, run };
}

describe("admin deletes anyone's time", () => {
  it("allowed on approved time of another employee, item goes with it, audited with who / what / duration", async () => {
    const { p, entry, audits, run } = await setup();
    const e = await entry("approved", null);
    const { r, removed } = await run(e);
    expect(r).toEqual({ ok: true }); expect(removed).toBe(true);
    expect((await p.query("select count(*)::int as n from billing_items")).rows[0]).toEqual({ n: 0 });
    expect(audits).toHaveLength(1);
    expect(audits[0]!.action).toBe("timesheet.admin_delete");
    expect(audits[0]!.opts.userId).toBe(ADMIN); // who
    expect(audits[0]!.opts.target).toBe(e.id);
    expect(audits[0]!.opts.detail).toMatchObject({ ownerId: OWNER, deletedMinutes: 8, workDate: "2026-12-08", description: "Appel", after: null }); // what, duration
  });
  it("allowed when there is no billing item at all", async () => {
    const { entry, run } = await setup();
    expect((await run(await entry(null, null))).r).toEqual({ ok: true });
  });
  it("refused when invoiced (sent or draft): nothing deleted, nothing audited, French message points to a credit note", async () => {
    const { p, entry, audits, run } = await setup();
    for (const [st, code] of [["sent", "entry_on_sent_invoice"], ["paid", "entry_on_sent_invoice"], ["draft", "entry_on_draft_invoice"]] as const) {
      const e = await entry("invoiced", st);
      const { r, removed } = await run(e);
      expect(r).toEqual({ ok: false, code }); expect(removed).toBe(false);
      expect((await p.query("select 1 from timesheet_entries where id = $1", [e.id])).rowCount).toBe(1);
    }
    expect(audits).toHaveLength(0);
    expect(ERRORS.entry_on_sent_invoice!.fr).toMatch(/note de crédit/);
    expect(ERRORS.entry_on_draft_invoice!.fr).toMatch(/brouillon/);
  });
});
