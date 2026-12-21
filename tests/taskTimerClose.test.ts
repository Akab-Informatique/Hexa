import { beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";

// Closing a task stops every timer on it like "Stop" (entry created), whoever owns it, running or paused.
const U1 = "00000000-0000-0000-0000-0000000000e1", U2 = "00000000-0000-0000-0000-0000000000e2", C1 = "00000000-0000-0000-0000-0000000000a1";
const h = vi.hoisted(() => ({ p: null as unknown as import("@electric-sql/pglite").PGlite, audit: [] as { action: string; o: any }[] }));

vi.mock("../apps/instance/src/db.ts", () => {
  const q = async (sql: string, params?: unknown[]) => { const r = await h.p.query(sql, params as never[]); return { rows: r.rows as any[], rowCount: r.affectedRows ?? r.rows.length }; };
  return { pool: { query: q, connect: async () => ({ query: q, release: () => undefined }) } };
});
vi.mock("../apps/instance/src/auth/access.ts", () => ({ audit: async (action: string, o: unknown) => { h.audit.push({ action, o }); } }));
vi.mock("../apps/instance/src/auth/session.ts", () => ({ requirePermission: () => async (_c: unknown, n: () => Promise<void>) => n() }));
vi.mock("../apps/instance/src/lib/timeBilling.ts", () => ({ entryBillingLock: async () => null, resyncEntryBilling: async () => undefined }));
vi.mock("../apps/instance/src/lib/taskAssignees.ts", () => ({ isAssigneeSql: () => "true" }));
vi.mock("../apps/instance/src/routes/time.ts", () => ({
  Fail: class Fail extends Error { constructor(public status: number, public code: string) { super(code); } },
  assertDayCap: async () => undefined, recordEntry: async () => undefined, removeEntry: async () => undefined, snap: (x: unknown) => x,
}));

async function setup() {
  h.p = new PGlite();
  await h.p.exec(`
    create table tasks (id uuid primary key default gen_random_uuid(), title text, client_id uuid, status text default 'todo', visibility text default 'team', created_by uuid);
    create table clients (id uuid primary key, name text);
    create table task_viewers (task_id uuid, user_id uuid);
    create table task_timers (user_id uuid primary key, task_id uuid, started_at timestamptz default clock_timestamp(), paused_at timestamptz);
    create table timesheet_weeks (user_id uuid, week_start date, status text);
    create table timesheet_entries (id uuid primary key default gen_random_uuid(), user_id uuid, work_date date, type_key text, minutes int, client_id uuid, task_id uuid, description text,
      billable boolean, status text, source text, measured_minutes int, origin_date date);
    create table task_time_segments (id uuid primary key default gen_random_uuid(), task_id uuid, user_id uuid, started_at timestamptz, stopped_at timestamptz, minutes int, status text, entry_id uuid);
    create table timesheet_entry_history (id uuid primary key default gen_random_uuid(), entry_id uuid, user_id uuid, actor_id uuid, action text, after jsonb);
    insert into clients values ('${C1}', 'Client');`);
  const task = async (status = "doing") => (await h.p.query("insert into tasks (title, client_id, status) values ('T', $1, $2) returning id", [C1, status])).rows[0] as { id: string };
  return { task };
}

describe("closing a task stops its timers", () => {
  beforeEach(() => { vi.resetModules(); h.audit.length = 0; });

  it("a running timer is stopped and its time becomes an entry", async () => {
    const { task } = await setup();
    const t = (await task()).id;
    await h.p.query("insert into task_timers (user_id, task_id, started_at) values ($1, $2, now() - interval '10 minutes')", [U1, t]);
    const { stopTimersForTask } = await import("../apps/instance/src/routes/taskTimer.ts");
    expect(await stopTimersForTask(t)).toBeNull();
    expect((await h.p.query("select count(*)::int as n from task_timers")).rows[0]).toEqual({ n: 0 });
    const e = (await h.p.query("select user_id, minutes, source, status from timesheet_entries where task_id = $1", [t])).rows as any[];
    expect(e).toHaveLength(1);
    expect(e[0]).toMatchObject({ user_id: U1, source: "timer", status: "draft" });
    expect(e[0].minutes).toBeGreaterThanOrEqual(10);
  });

  it("a paused timer (and another user's) is stopped too; short ones leave no entry", async () => {
    const { task } = await setup();
    const t = (await task()).id;
    await h.p.query("insert into task_timers (user_id, task_id, started_at, paused_at) values ($1, $2, now() - interval '30 minutes', now() - interval '20 minutes')", [U1, t]);
    await h.p.query("insert into task_timers (user_id, task_id, started_at) values ($1, $2, now() - interval '1 minute')", [U2, t]);
    const { stopTimersForTask } = await import("../apps/instance/src/routes/taskTimer.ts");
    await stopTimersForTask(t);
    expect((await h.p.query("select count(*)::int as n from task_timers")).rows[0]).toEqual({ n: 0 });
    const e = (await h.p.query("select user_id, minutes from timesheet_entries where task_id = $1", [t])).rows as any[];
    expect(e).toHaveLength(1);
    expect(e[0]).toMatchObject({ user_id: U1, minutes: 10 }); // paused time is not counted
  });

  it("when the entry cannot be written the timer is still removed and a warning comes back", async () => {
    const { task } = await setup();
    const t = (await task()).id;
    await h.p.query("insert into task_timers (user_id, task_id, started_at) values ($1, $2, now() - interval '25 minutes')", [U1, t]);
    await h.p.exec("alter table timesheet_entries add constraint nope check (false)");
    const { stopTimersForTask } = await import("../apps/instance/src/routes/taskTimer.ts");
    const w = await stopTimersForTask(t);
    expect(w).toMatchObject({ code: "timer_stopped_not_saved" });
    expect(w!.minutes).toBeGreaterThanOrEqual(25);
    expect((await h.p.query("select count(*)::int as n from task_timers")).rows[0]).toEqual({ n: 0 });
  });

  it("starting a timer on a closed task is refused (409 task_closed_no_timer)", async () => {
    const { task } = await setup();
    const t = (await task("done")).id;
    const { taskTimerRoutes } = await import("../apps/instance/src/routes/taskTimer.ts");
    const { Hono } = await import("hono");
    const app = new Hono();
    app.use("*", async (c, n) => { (c as any).set("auth", { user: { id: U1 } }); await n(); });
    app.route("/", taskTimerRoutes);
    const r = await app.request("/timer/start", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ taskId: t }) });
    expect(r.status).toBe(409);
    expect(await r.json()).toEqual({ error: "task_closed_no_timer" });
    expect((await h.p.query("select count(*)::int as n from task_timers")).rows[0]).toEqual({ n: 0 });
  });

  it("myTimerMinutesOn: minutes of my timer (pause excluded), null when none or under 5 min", async () => {
    const { task } = await setup();
    const t = (await task()).id;
    const { myTimerMinutesOn } = await import("../apps/instance/src/routes/taskTimer.ts");
    expect(await myTimerMinutesOn(U1, t)).toBeNull();
    await h.p.query("insert into task_timers (user_id, task_id, started_at, paused_at) values ($1, $2, now() - interval '30 minutes', now() - interval '20 minutes')", [U1, t]);
    expect(await myTimerMinutesOn(U1, t)).toBe(10);
    await h.p.query("insert into task_timers (user_id, task_id, started_at) values ($1, $2, now() - interval '1 minute')", [U2, t]);
    expect(await myTimerMinutesOn(U2, t)).toBeNull();
  });

  it("discardFor: my timer is thrown away (no entry, audited with the minutes), another user's is saved without a question", async () => {
    const { task } = await setup();
    const t = (await task()).id;
    await h.p.query("insert into task_timers (user_id, task_id, started_at) values ($1, $2, now() - interval '12 minutes')", [U1, t]);
    await h.p.query("insert into task_timers (user_id, task_id, started_at) values ($1, $2, now() - interval '20 minutes')", [U2, t]);
    const { stopTimersForTask } = await import("../apps/instance/src/routes/taskTimer.ts");
    expect(await stopTimersForTask(t, { discardFor: U1 })).toBeNull();
    expect((await h.p.query("select count(*)::int as n from task_timers")).rows[0]).toEqual({ n: 0 });
    const e = (await h.p.query("select user_id, minutes from timesheet_entries where task_id = $1", [t])).rows as any[];
    expect(e).toHaveLength(1);
    expect(e[0].user_id).toBe(U2);
    const a = h.audit.find((x) => x.action === "task.timer_discarded_on_close")!;
    expect(a.o).toMatchObject({ userId: U1, target: t });
    expect(a.o.detail.minutes).toBeGreaterThanOrEqual(12);
  });

  it("default (save): my own timer is saved as an entry", async () => {
    const { task } = await setup();
    const t = (await task()).id;
    await h.p.query("insert into task_timers (user_id, task_id, started_at) values ($1, $2, now() - interval '12 minutes')", [U1, t]);
    const { stopTimersForTask } = await import("../apps/instance/src/routes/taskTimer.ts");
    await stopTimersForTask(t);
    expect((await h.p.query("select count(*)::int as n from timesheet_entries where user_id = $1", [U1])).rows[0]).toEqual({ n: 1 });
    expect(h.audit.some((x) => x.action === "task.timer_discarded_on_close")).toBe(false);
  });
});
