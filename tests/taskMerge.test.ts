import { describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { MergeError, mergeNote, mergeTasks } from "../apps/instance/src/lib/taskMerge.ts";

const db = (p: PGlite) => ({ query: async (sql: string, params?: unknown[]) => { const r = await p.query(sql, params as never[]); return { rows: r.rows as any[], rowCount: r.affectedRows ?? r.rows.length }; } });
const C1 = "00000000-0000-0000-0000-0000000000a1", C2 = "00000000-0000-0000-0000-0000000000a2", U = "00000000-0000-0000-0000-0000000000e1";

async function setup() {
  const p = new PGlite();
  await p.exec(`
    create table users (id uuid primary key);
    create table tasks (id uuid primary key default gen_random_uuid(), number serial, title text, client_id uuid, parent_id uuid, waits_for_id uuid, status text default 'todo',
      completed_at timestamptz, recurrence jsonb, updated_at timestamptz default now(), created_at timestamptz default now(), merged_into_id uuid, merged_at timestamptz, merged_by uuid);
    create table timesheet_entries (id uuid primary key default gen_random_uuid(), task_id uuid, minutes int, updated_at timestamptz default now());
    create table task_notes (id uuid primary key default gen_random_uuid(), task_id uuid, user_id uuid, body text, audience text default 'internal');
    create table task_files (id uuid primary key default gen_random_uuid(), task_id uuid);
    create table task_time_segments (id uuid primary key default gen_random_uuid(), task_id uuid);
    create table task_timers (user_id uuid primary key, task_id uuid);
    create table notifications (id uuid primary key default gen_random_uuid(), task_id uuid);
    create table invoices (id uuid primary key default gen_random_uuid(), firm_pay_task_id uuid);
    create table day_task_pins (user_id uuid, day date, task_id uuid, primary key (user_id, day, task_id));
    create table billing_items (id uuid primary key default gen_random_uuid(), source text, source_id uuid, status text, invoice_id uuid);
    create table task_checklist (id uuid primary key default gen_random_uuid(), task_id uuid, text text, position int default 0);
    insert into users values ('${U}');`);
  const mk = async (title: string, client = C1, extra = "") => (await p.query(`insert into tasks (title, client_id) values ($1, $2) returning id`, [title, client])).rows[0] as { id: string };
  return { p, mk };
}

describe("task merge (pglite)", () => {
  it("migration 0059 is additive", () => {
    const sql = readFileSync("apps/instance/migrations/0059_task_merge.sql", "utf8").toLowerCase();
    expect(sql).not.toMatch(/drop (table|column|constraint)|delete from|truncate/);
    expect(sql).toContain("merged_into_id");
  });
  it("moves time, notes, sub-tasks, waits and invoiced time stays invoiced; source closed not deleted", async () => {
    const { p, mk } = await setup();
    const T = (await mk("Cible")).id, S = (await mk("Source")).id, child = (await mk("Enfant")).id, waiter = (await mk("Attend")).id;
    await p.query("update tasks set parent_id = $1 where id = $2", [S, child]);
    await p.query("update tasks set waits_for_id = $1 where id = $2", [S, waiter]);
    await p.query("update tasks set waits_for_id = $1 where id = $2", [S, T]); // the target waited for its own source
    const e1 = (await p.query("insert into timesheet_entries (task_id, minutes) values ($1, 30) returning id", [T])).rows[0] as any;
    const e2 = (await p.query("insert into timesheet_entries (task_id, minutes) values ($1, 45) returning id", [S])).rows[0] as any;
    await p.query("insert into billing_items (source, source_id, status, invoice_id) values ('time', $1, 'invoiced', gen_random_uuid())", [e2.id]);
    await p.query("insert into task_notes (task_id, body) values ($1, 'note source')", [S]);
    await p.query("insert into task_files (task_id) values ($1)", [S]);
    await p.query("insert into task_timers values ($1, $2)", [U, S]);
    const r = await mergeTasks(db(p), T, [S], U, "Zoé");
    expect(r).toMatchObject({ entries: 1, notes: 1, files: 1, subtasks: 1 });
    expect((await p.query("select sum(minutes)::int as m from timesheet_entries where task_id = $1", [T])).rows[0]).toEqual({ m: 75 });
    expect((await p.query("select count(*)::int as n from billing_items where status = 'invoiced' and invoice_id is not null and source_id = $1", [e2.id])).rows[0]).toEqual({ n: 1 });
    const notes = (await p.query("select body from task_notes where task_id = $1 order by body", [T])).rows.map((x: any) => x.body);
    expect(notes).toContain("note source"); expect(notes.some((b: string) => b.startsWith("Fusionnée : #") && b.includes("Source"))).toBe(true);
    expect((await p.query("select parent_id from tasks where id = $1", [child])).rows[0]).toEqual({ parent_id: T });
    expect((await p.query("select waits_for_id from tasks where id = $1", [waiter])).rows[0]).toEqual({ waits_for_id: T });
    expect((await p.query("select waits_for_id from tasks where id = $1", [T])).rows[0]).toEqual({ waits_for_id: null });
    expect((await p.query("select task_id from task_timers")).rows[0]).toEqual({ task_id: T });
    const s = (await p.query("select status, merged_into_id from tasks where id = $1", [S])).rows[0] as any;
    expect(s).toEqual({ status: "done", merged_into_id: T });
    void e1;
  });
  it("refuses another client, itself, a sub-task target, an already merged task", async () => {
    const { p, mk } = await setup();
    const A = (await mk("A")).id, B = (await mk("B")).id, X = (await mk("X", C2)).id;
    const code = async (t: string, s: string[]) => { try { await mergeTasks(db(p), t, s, U, "Z"); return "ok"; } catch (e) { return e instanceof MergeError ? e.code : "other"; } };
    expect(await code(A, [X])).toBe("merge_client_mismatch");
    expect(await code(A, [A])).toBe("merge_self");
    await p.query("update tasks set parent_id = $1 where id = $2", [A, B]); // B is a sub-task of A
    expect(await code(B, [A])).toBe("merge_into_subtask");
    expect(await code(A, [B])).toBe("ok");
    expect(await code(A, [B])).toBe("merge_already_merged");
    expect((await p.query("select count(*)::int as n from tasks where merged_into_id is null")).rows[0]).toEqual({ n: 2 });
  });
  it("a loop created by re-pointing waits is refused", async () => {
    const { p, mk } = await setup();
    const T = (await mk("T")).id, S = (await mk("S")).id, X = (await mk("X")).id;
    await p.query("update tasks set waits_for_id = $1 where id = $2", [X, S]); // S waits for X
    await p.query("update tasks set waits_for_id = $1 where id = $2", [S, X]); // X waits for S -> after merge X waits T; T not waiting: fine
    await p.query("update tasks set waits_for_id = $1 where id = $2", [X, T]); // T waits for X, X waits for S(->T): loop
    await expect(mergeTasks(db(p), T, [S], U, "Z")).rejects.toMatchObject({ code: "dependency_loop" });
  });
  it("note format and permission wiring", () => {
    expect(mergeNote([{ number: 12, title: "TPS" }, { number: 15, title: "TVQ" }], "Zoé")).toBe("Fusionnée : #12 TPS, #15 TVQ — par Zoé");
    const src = readFileSync("apps/instance/src/routes/tasks.ts", "utf8");
    expect(src).toMatch(/taskRoutes\.post\("\/:id\/merge", requirePermission\(\.\.\.EDIT\)/);
    expect(src).toContain("merged_into_id is null"); // lists hide merged tasks
  });
});
