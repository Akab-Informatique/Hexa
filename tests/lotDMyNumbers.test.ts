import { describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { myNumbers } from "../apps/instance/src/lib/myNumbers.ts";

const db = (p: PGlite) => ({ query: async (sql: string, params?: unknown[]) => { const r = await p.query(sql, params as never[]); return { rows: r.rows as any[], rowCount: r.affectedRows ?? r.rows.length }; } });
const ME = "00000000-0000-0000-0000-0000000000a1", OTHER = "00000000-0000-0000-0000-0000000000b2";
// Today = Wednesday 2026-12-09: week = Mon 12-07 .. Sun 12-13, month = December.
const TODAY = "2026-12-09";

describe("Pour moi: exact numbers on known data", () => {
  it("counts only my tasks, my hours and my items", async () => {
    const p = new PGlite();
    await p.exec(`create table tasks (id uuid primary key default gen_random_uuid(), status text, due_date date);
      create table task_assignees (task_id uuid, user_id uuid);
      create table time_types (key text primary key, kind text);
      create table timesheet_entries (id uuid primary key default gen_random_uuid(), user_id uuid, type_key text, work_date date, minutes int, billable boolean default false, billable_minutes int);
      create table billing_items (id uuid primary key default gen_random_uuid(), source text, source_id uuid, status text);
      insert into time_types values ('work','work'), ('vac','vacation');`);
    const task = async (user: string, status: string, due: string | null) => {
      const id = ((await p.query("insert into tasks (status, due_date) values ($1,$2) returning id", [status, due])).rows[0] as any).id;
      await p.query("insert into task_assignees values ($1,$2)", [id, user]);
    };
    // mine: 2 overdue, 1 due today, 1 due Sunday, 1 next week, 1 no date, 1 done (ignored)
    await task(ME, "todo", "2026-12-01"); await task(ME, "doing", "2026-12-08"); await task(ME, "todo", "2026-12-09"); await task(ME, "taken", "2026-12-13");
    await task(ME, "todo", "2026-12-14"); await task(ME, "blocked", null); await task(ME, "done", "2026-12-02");
    await task(OTHER, "todo", "2026-12-01"); // someone else's: never counted
    const entry = async (user: string, type: string, day: string, minutes: number, billable: boolean, billableMinutes: number | null = null) =>
      ((await p.query("insert into timesheet_entries (user_id, type_key, work_date, minutes, billable, billable_minutes) values ($1,$2,$3,$4,$5,$6) returning id", [user, type, day, minutes, billable, billableMinutes])).rows[0] as any).id as string;
    await entry(ME, "work", "2026-12-09", 90, true);            // today
    await entry(ME, "work", "2026-12-07", 60, true, 45);        // Monday: billable minutes 45
    await entry(ME, "work", "2026-12-02", 120, false);          // earlier this month, not billable
    await entry(ME, "work", "2026-11-30", 600, true);           // last month: out of every window
    await entry(ME, "vac", "2026-12-09", 480, false);           // not working time
    await entry(OTHER, "work", "2026-12-09", 300, true);        // someone else's
    const pending = await entry(ME, "work", "2026-12-08", 30, true);
    const items = [[pending, "pending"], [await entry(ME, "work", "2026-12-03", 15, true), "approved"], [await entry(OTHER, "work", "2026-12-03", 15, true), "pending"]] as const;
    for (const [id, st] of items) await p.query("insert into billing_items (source, source_id, status) values ('time',$1,$2)", [id, st]);
    await p.query("insert into billing_items (source, source_id, status) values ('time',$1,'pending')", [await entry(ME, "work", "2026-12-04", 10, false)]); // second pending item of mine

    const n = await myNumbers(db(p), ME, TODAY);
    expect(n).toMatchObject({ tasksTodo: 6, tasksOverdue: 2, tasksDueThisWeek: 2 });
    // today: 90; week (Mon 7 .. Sun 13): 90 + 60 + 30 (Tue 8) = 180 (the 3 and 4 Dec entries are in the week before)
    expect(n.minutesToday).toBe(90);
    expect(n.minutesWeek).toBe(180);
    // month (December): 90 + 60 + 120 + 30 + 15 + 10 = 325
    expect(n.minutesMonth).toBe(325);
    // billable in December: 90 + 45 (billable minutes) + 30 + 15 = 180 (the 10 min and 120 min entries are not billable)
    expect(n.billableMinutesMonth).toBe(180);
    expect(n.itemsToApprove).toBe(2);
    const o = await myNumbers(db(p), OTHER, TODAY);
    expect(o).toMatchObject({ tasksTodo: 1, tasksOverdue: 1, tasksDueThisWeek: 0, minutesToday: 300, minutesWeek: 300, itemsToApprove: 1 });
  });
});
