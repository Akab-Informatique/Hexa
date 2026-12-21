import { Hono } from "hono";
import { z } from "zod";
import { addRecurrence, todayISO, addDays, fridayOf, mondayOf } from "@hexa/shared/billing";
import { pool } from "../db.ts";
import { requirePermission, type Env } from "../auth/session.ts";
import { autoApproveClients, billTimeEntries, unbillTaskTime } from "../lib/timeBilling.ts";
import { myTimerMinutesOn, stopTimersForTask, type TimerStopWarning } from "./taskTimer.ts";
import { audit } from "../auth/access.ts";
import { ASSIGNEES_JSON, MAX_ASSIGNEES, invalidAssignees, isAssigneeSql, normalizeAssignees, parseAssigneeFilter, setAssignees, taskVisibleSql } from "../lib/taskAssignees.ts";
import { attachMail, copyAttachments, mailForTask, MAIL_ID } from "../lib/mailTask.ts";
import { mailboxBase } from "../lib/microsoft.ts";
import { ServiceError } from "../lib/services.ts";
import { clientChangeImpact, clientChangeNote, moveTaskClient } from "../lib/taskClientChange.ts";
import { repriceTaskItems, validRate } from "../lib/hourlyRate.ts";
import { MergeError, mergeTasks } from "../lib/taskMerge.ts";
import { OrderError, assignChecklistItem, mentionableUsers, myChecklistPoints, recordMentions, reorderChecklist } from "../lib/taskMentions.ts";
import { relationView, type RelationKind } from "@hexa/shared/clientRelations";
import { auth, body, buildUpdate, camel, camelRows, can, fail, isUuid } from "./util.ts";

export const taskRoutes = new Hono<Env>();

// Tasks and the Pipeline share one task table, so either family of rights opens the API.
const VIEW = ["tasks.view", "command.pipeline.view"];
const EDIT = ["tasks.edit", "command.pipeline.edit", "tasks.manage", "command.pipeline.manage"];
const isManager = (c: Parameters<typeof can>[0]) => can(c, "tasks.manage", "command.pipeline.manage");
/** The task hourly rate is billing information: only people who handle billing see or set it (enforced here, not only in the UI). */
export const canTaskRate = (c: Parameters<typeof can>[0]) => can(c, "clients.billing.manage", "accounting.approvals.manage", "accounting.invoices.manage");
const hideRate = <T extends { hourlyRate?: unknown }>(c: Parameters<typeof can>[0], t: T): T => (canTaskRate(c) ? t : { ...t, hourlyRate: null });
export const TASK_TYPES = ["standard", "impot"] as const;

/** Reference rule: private tasks are hidden even from managers; "selected" only to chosen viewers. */
const VISIBLE = taskVisibleSql("$1");

const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable();
export const TaskInput = z.object({
  title: z.string().min(1).max(300), description: z.string().max(20000).optional(),
  status: z.enum(["todo", "taken", "doing", "blocked", "done"]).optional(), priority: z.enum(["low", "normal", "high", "urgent"]).optional(),
  assigneeId: z.string().uuid().nullable().optional(), assigneeIds: z.array(z.string().uuid()).max(MAX_ASSIGNEES).optional(), clientId: z.string().uuid().nullable().optional(),
  startDate: Day.optional(), dueDate: Day.optional(), estimateMinutes: z.number().int().min(0).max(100000).nullable().optional(),
  visibility: z.enum(["team", "private", "selected"]).optional(), parentId: z.string().uuid().nullable().optional(),
  waitsForId: z.string().uuid().nullable().optional(),
  recurrence: z.object({ every: z.number().int().min(1).max(365), unit: z.enum(["day", "week", "month", "year"]), until: Day.optional() }).nullable().optional(),
  tags: z.array(z.string().max(40)).max(20).optional(), viewerIds: z.array(z.string().uuid()).optional(),
  kind: z.enum(["normal", "continuous", "daily"]).optional(), startTime: z.string().regex(/^\d{1,2}:\d{2}$/).nullable().optional(), dueTime: z.string().regex(/^\d{1,2}:\d{2}$/).nullable().optional(),
  remindEveryDays: z.number().int().min(1).max(365).nullable().optional(),
  checklist: z.array(z.string().trim().min(1).max(500)).max(100).optional(), // bullet points given when the task is created
  taskType: z.enum(TASK_TYPES).optional(),
  hourlyRate: z.number().refine(validRate, "Taux invalide").nullable().optional(),
});
const COLS: Record<string, string> = {
  title: "title", description: "description", status: "status", priority: "priority", assigneeId: "assignee_id", clientId: "client_id",
  startDate: "start_date", dueDate: "due_date", estimateMinutes: "estimate_minutes", visibility: "visibility", parentId: "parent_id",
  waitsForId: "waits_for_id", tags: "tags", kind: "kind", startTime: "start_time", dueTime: "due_time", remindEveryDays: "remind_every_days",
  taskType: "task_type", hourlyRate: "hourly_rate",
};

const SELECT = `select t.*, a.name as assignee_name, ${ASSIGNEES_JSON}, cl.name as client_name,
                (select count(*)::int from task_checklist k where k.task_id = t.id) as checklist_total,
                (select count(*)::int from task_checklist k where k.task_id = t.id and k.done) as checklist_done,
                (select count(*)::int from tasks s where s.parent_id = t.id and s.merged_into_id is null) as subtask_total,
                (select json_build_object('id', m.id, 'number', m.number, 'title', m.title) from tasks m where m.id = t.merged_into_id) as merged_into,
                (w.id is not null and w.status <> 'done') as is_waiting, w.title as waits_for_title
           from tasks t left join users a on a.id = t.assignee_id left join clients cl on cl.id = t.client_id left join tasks w on w.id = t.waits_for_id`;

taskRoutes.get("/", requirePermission(...VIEW), async (c) => {
  const me = auth(c).user.id;
  const q = c.req.query();
  const where: string[] = [VISIBLE, "t.merged_into_id is null"]; // merged tasks are closed copies: never listed
  const args: unknown[] = [me];
  const arg = (v: unknown) => { args.push(v); return `$${args.length}`; };

  const af = parseAssigneeFilter(q.assignee, me);
  if (af) {
    const parts: string[] = [];
    if (af.ids.length) parts.push(`exists (select 1 from task_assignees ta where ta.task_id = t.id and ta.user_id = any(${arg(af.ids)}::uuid[]))`);
    if (af.none) parts.push("not exists (select 1 from task_assignees x where x.task_id = t.id)");
    where.push(`(${parts.join(" or ")})`);
  }
  if (q.status === "open") where.push("t.status <> 'done'");
  else if (q.status && ["todo", "taken", "doing", "blocked", "done"].includes(q.status)) where.push(`t.status = ${arg(q.status)}`);
  if (q.client && isUuid(q.client)) where.push(`t.client_id = ${arg(q.client)}`);
  else if (q.client === "none") where.push("t.client_id is null");
  if (q.priority && ["low", "normal", "high", "urgent"].includes(q.priority)) where.push(`t.priority = ${arg(q.priority)}`);
  if (q.type && (TASK_TYPES as readonly string[]).includes(q.type)) where.push(`t.task_type = ${arg(q.type)}`);
  if (q.parent === "none") where.push("t.parent_id is null");
  else if (q.parent && isUuid(q.parent)) where.push(`t.parent_id = ${arg(q.parent)}`);
  const today = todayISO();
  if (q.due === "overdue") where.push(`t.due_date < ${arg(today)} and t.status <> 'done'`);
  else if (q.due === "today") where.push(`t.due_date = ${arg(today)}`);
  else if (q.due === "friday") where.push(`t.due_date between ${arg(today)} and ${arg(fridayOf(today))} and t.status <> 'done'`);
  else if (q.due === "week") where.push(`t.due_date between ${arg(mondayOf(today))} and ${arg(addDays(mondayOf(today), 6))}`);
  else if (q.due === "month") { const first = `${today.slice(0, 7)}-01`; where.push(`t.due_date between ${arg(first)} and (${arg(first)}::date + interval '1 month' - interval '1 day')::date`); } // the calendar month
  if (q.q?.trim()) { const s = arg(q.q.trim()); where.push(`(t.title ilike '%' || ${s} || '%' or t.description ilike '%' || ${s} || '%' or cl.name ilike '%' || ${s} || '%')`); } // the client's name matches too

  // Time logged per task, one aggregated join (no N+1); same visibility rule as the task detail's time list:
  // own entries in any status, others' only when submitted/approved, unless the viewer approves/manages timesheets.
  args.push(can(c, "mytools.timesheet.approve", "mytools.timesheet.manage"));
  const seeAll = `$${args.length}`;
  const r = await pool.query(
    `select x.*, coalesce(lt.minutes, 0)::int as logged_minutes from (${SELECT} where ${where.join(" and ")}) x
       left join (select e.task_id, sum(e.minutes) as minutes from timesheet_entries e
                   where e.task_id is not null and (${seeAll}::boolean or e.user_id = $1 or e.status in ('submitted','approved'))
                   group by e.task_id) lt on lt.task_id = x.id
      order by (x.status = 'done'), x.due_date nulls last, array_position(array['urgent','high','normal','low'], x.priority), x.created_at desc limit 500`,
    args,
  );
  // Lists never show the description (the task window loads the full task): up to 20 000 characters x 500 rows is dead weight.
  return c.json(camelRows<{ description?: string; hourlyRate?: unknown }>(r).map((t) => hideRate(c, { ...t, description: (t.description ?? "").slice(0, 160) })));
});

/** Counters for the two sections of the Tasks page: per task type, open / overdue / due this week (top-level tasks the viewer may see). */
taskRoutes.get("/counts", requirePermission(...VIEW), async (c) => {
  const today = todayISO(), mon = mondayOf(today);
  const r = await pool.query(
    `select t.task_type, count(*)::int as open, count(*) filter (where t.due_date < $2)::int as overdue,
            count(*) filter (where t.due_date between $2 and $3)::int as due_week
       from tasks t where t.status <> 'done' and t.merged_into_id is null and t.parent_id is null and ${VISIBLE} group by t.task_type`,
    [auth(c).user.id, today, addDays(mon, 6)]);
  const out: Record<string, { open: number; overdue: number; dueWeek: number }> = { standard: { open: 0, overdue: 0, dueWeek: 0 }, impot: { open: 0, overdue: 0, dueWeek: 0 } };
  for (const x of r.rows) out[x.task_type as string] = { open: x.open, overdue: x.overdue, dueWeek: x.due_week };
  return c.json(out);
});

/** Clients linked to a client (spouse, parent, child...), seen from that client: for the task window's "switch to a linked client" chips. */
taskRoutes.get("/client-links/:clientId", requirePermission(...VIEW), async (c) => {
  const id = c.req.param("clientId");
  if (!isUuid(id)) return c.json([]);
  const r = await pool.query(
    `select r.id, r.client_a, r.client_b, r.kind, r.label, o.id as other_id, o.name as other_name
       from client_relations r join clients o on o.id = case when r.client_a = $1 then r.client_b else r.client_a end
      where r.client_a = $1 or r.client_b = $1 order by lower(o.name)`, [id]);
  return c.json(r.rows.flatMap((x) => {
    const v = relationView({ a: x.client_a, b: x.client_b, kind: x.kind as RelationKind }, id);
    return v ? [{ id: x.id, clientId: x.other_id, name: x.other_name, kind: v.kind, label: x.label }] : [];
  }));
});

/** Open checklist points tagged to me (the "Points qui me sont assignés" section of my to-do list). */
taskRoutes.get("/my-points", requirePermission(...VIEW), async (c) => c.json(camelRows({ rows: await myChecklistPoints(pool, auth(c).user.id) } as never)));

/** The Pipeline's "my day": everything that needs me today, in order of urgency. */
taskRoutes.get("/day", requirePermission(...VIEW), async (c) => {
  const me = auth(c).user.id;
  const today = todayISO();
  const r = await pool.query(
    `${SELECT} where ${VISIBLE} and ${isAssigneeSql("$1")} and t.status <> 'done' and (t.due_date <= $2 or t.status = 'doing')
      order by t.due_date nulls last, array_position(array['urgent','high','normal','low'], t.priority)`,
    [me, today],
  );
  const rows = camelRows<{ dueDate: string | null; status: string }>(r);
  return c.json({
    today,
    overdue: rows.filter((t) => t.dueDate && t.dueDate < today),
    dueToday: rows.filter((t) => t.dueDate === today),
    doing: rows.filter((t) => t.status === "doing" && !(t.dueDate && t.dueDate <= today)),
  });
});

/** A task always belongs to a client: an existing one (not archived as inactive is allowed; only a missing row is refused). */
async function clientExists(id: string | null | undefined): Promise<boolean> {
  return !!id && (await pool.query("select 1 from clients where id = $1", [id])).rowCount! > 0;
}
/** PATCH fields that stay allowed on a legacy task with no client (completing, reopening). Everything else needs a client. */
const NO_CLIENT_EXEMPT = new Set(["status", "timerAction"]);

taskRoutes.post("/", requirePermission(...EDIT), async (c) => {
  const d = await body(c, TaskInput);
  const me = auth(c).user.id;
  if (!(await clientExists(d.clientId))) return c.json({ error: "client_required" }, 400);
  let people = normalizeAssignees(d.assigneeIds, d.assigneeId);
  if (!people) {
    // Nobody given: the client's resource person (active staff), else the creator.
    const rp = d.clientId ? (await pool.query("select u.id from client_tracking ct join users u on u.id = ct.resource_id and u.kind = 'staff' and u.active where ct.client_id = $1", [d.clientId])).rows[0] : undefined;
    people = [rp?.id ?? me];
  }
  const bad = await invalidAssignees(pool, people);
  if (bad.length) return c.json({ error: "invalid_assignee" }, 400);
  if (d.hourlyRate !== undefined && d.hourlyRate !== null && !canTaskRate(c)) return fail(c, 403, "task_rate_forbidden");
  const r = await pool.query(
    `insert into tasks (title, description, status, priority, assignee_id, created_by, client_id, start_date, due_date, estimate_minutes, visibility, parent_id, waits_for_id, recurrence, tags, task_type, hourly_rate)
     values ($1, coalesce($2,''), coalesce($3,'todo'), coalesce($4,'normal'), $5, $6, $7, $8, $9, $10, coalesce($11,'team'), $12, $13, $14::jsonb, coalesce($15::text[], '{}'), coalesce($16, 'standard'), $17) returning id, number`,
    [d.title, d.description, d.status, d.priority, people[0] ?? null, me, d.clientId ?? null, d.startDate ?? null, d.dueDate ?? null,
     d.estimateMinutes ?? null, d.visibility, d.parentId ?? null, d.waitsForId ?? null, d.recurrence ? JSON.stringify(d.recurrence) : null, d.tags, d.taskType ?? null, d.hourlyRate ?? null],
  );
  const id = r.rows[0].id as string;
  await setAssignees(pool, id, people);
  if (people.length > 1) await audit("task.assignees", { userId: me, target: id, detail: { assigneeIds: people } });
  if (d.checklist?.length) await pool.query("insert into task_checklist (task_id, text, position) select $1, t, i - 1 from unnest($2::text[]) with ordinality as u(t, i)", [id, d.checklist]);
  if (d.viewerIds?.length) for (const v of d.viewerIds) await pool.query("insert into task_viewers values ($1, $2) on conflict do nothing", [id, v]);
  if (d.kind || d.startTime || d.dueTime || d.remindEveryDays) {
    // A continuous task comes back every n days (a week by default); a daily one never has a due day.
    await pool.query("update tasks set kind = coalesce($2, kind), start_time = $3, due_time = $4, remind_every_days = case when coalesce($2, kind) = 'continuous' then coalesce($5, 7) else null end where id = $1", [id, d.kind ?? null, d.startTime ?? null, d.dueTime ?? null, d.remindEveryDays ?? null]);
  }
  return c.json({ id, number: r.rows[0].number }, 201);
});

taskRoutes.get("/:id", requirePermission(...VIEW), async (c) => {
  const id = c.req.param("id");
  if (!isUuid(id)) return c.json({ error: "not_found" }, 404);
  const r = await pool.query(`${SELECT} where t.id = $2 and ${VISIBLE}`, [auth(c).user.id, id]);
  if (!r.rows[0]) return c.json({ error: "not_found" }, 404);
  const [checklist, notes, subtasks, viewers, time] = await Promise.all([
    pool.query("select k.*, a.name as assignee_name from task_checklist k left join users a on a.id = k.assignee_user_id where k.task_id = $1 order by k.position, k.id", [id]),
    pool.query(`select n.*, u.name as user_name, coalesce((select json_agg(json_build_object('id', mu.id, 'name', mu.name)) from task_note_mentions m join users mu on mu.id = m.user_id where m.note_id = n.id), '[]'::json) as mentions
                  from task_notes n left join users u on u.id = n.user_id where n.task_id = $1 order by n.created_at`, [id]),
    pool.query("select id, title, status, assignee_id, due_date from tasks s where s.parent_id = $2 and s.merged_into_id is null and (s.visibility = 'team' or s.created_by = $1 or exists (select 1 from task_assignees x where x.task_id = s.id and x.user_id = $1)) order by s.created_at", [auth(c).user.id, id]),
    pool.query("select u.id, u.name from task_viewers v join users u on u.id = v.user_id where v.task_id = $1", [id]),
    // Deliberate rule, narrower than time.ts (which keeps timesheets private to their owner and approvers): any viewer of a task
    // sees who logged how much and when, but only for the viewer's own entries or submitted/approved ones; drafts/rejected entries
    // of others stay hidden. The free-text description is only returned for the viewer's own entries (or to approvers/managers).
    // Billable flag only for the viewer's own entries; `editable` mirrors what PATCH/DELETE /api/time/entries/:id accept
    // (owner, entry and week still draft/rejected, not invoiced) so the pencil and trash only show where they will work.
    pool.query(
      `select e.id, e.work_date, e.minutes, case when $3 or e.user_id = $2 then e.description else '' end as description, u.name as user_name,
              e.user_id = $2 as mine, case when e.user_id = $2 or $4 then e.billable end as billable, e.client_id is not null as has_client,
              exists (select 1 from billing_items bi where bi.source = 'time' and bi.source_id = e.id and (bi.invoice_id is not null or bi.status = 'invoiced')) as invoiced,
              ($4 or (e.user_id = $2 and e.status in ('draft','rejected')
                and coalesce((select w.status from timesheet_weeks w where w.user_id = e.user_id and w.week_start = date_trunc('week', e.work_date)::date), 'draft') in ('draft','rejected')
                and not exists (select 1 from billing_items b where b.source = 'time' and b.source_id = e.id and b.status not in ('pending', 'deleted')))) as editable
         from timesheet_entries e join users u on u.id = e.user_id
        where e.task_id = $1 and ($3 or e.user_id = $2 or e.status in ('submitted','approved'))
        order by e.work_date desc, e.created_at desc`,
      [id, auth(c).user.id, can(c, "mytools.timesheet.approve", "mytools.timesheet.manage"), can(c, "mytools.timesheet.adminedit")]),
  ]);
  return c.json({ ...hideRate(c, camel<{ hourlyRate?: unknown }>(r.rows[0])), checklist: camelRows(checklist), notes: camelRows(notes), subtasks: camelRows(subtasks), viewers: viewers.rows, timeEntries: camelRows(time) });
});

async function loadForEdit(c: Parameters<typeof can>[0], id: string) {
  const r = await pool.query("select t.*, " + isAssigneeSql("$1") + " as is_assignee from tasks t where t.id = $2 and " + VISIBLE, [auth(c).user.id, id]);
  const t = r.rows[0];
  if (!t) return null;
  const me = auth(c).user.id;
  // tasks.edit = my own tasks (created or assigned); tasks.manage = anyone's.
  return isManager(c) || t.created_by === me || t.is_assignee ? t : "forbidden";
}

taskRoutes.patch("/:id", requirePermission(...EDIT), async (c) => {
  const id = c.req.param("id");
  const t = await loadForEdit(c, id);
  if (!t) return c.json({ error: "not_found" }, 404);
  if (t === "forbidden") return c.json({ error: "forbidden" }, 403);
  if (t.merged_into_id) return fail(c, 409, "task_merged");
  const d = await body(c, TaskInput.partial().extend({ timerAction: z.enum(["save", "discard"]).optional() }));
  // Mandatory client: it cannot be removed; a task without one (legacy) only accepts the exempt fields until one is chosen.
  if (d.clientId !== undefined && !(await clientExists(d.clientId))) return c.json({ error: "client_required" }, 400);
  if (d.clientId === undefined && !t.client_id && Object.entries(d).some(([k, v]) => v !== undefined && !NO_CLIENT_EXEMPT.has(k))) return c.json({ error: "client_required" }, 400);
  // The task rate is billing data: refuse a change from anyone without a billing right (an unchanged value is simply ignored).
  if (d.hourlyRate !== undefined && !canTaskRate(c)) {
    if ((d.hourlyRate ?? null) !== (t.hourly_rate == null ? null : Number(t.hourly_rate))) return fail(c, 403, "task_rate_forbidden");
    d.hourlyRate = undefined;
  }
  const people = normalizeAssignees(d.assigneeIds, d.assigneeId);
  if (people && (await invalidAssignees(pool, people)).length) return c.json({ error: "invalid_assignee" }, 400);
  if (d.parentId === id || d.waitsForId === id) return c.json({ error: "task_depends_self" }, 400);

  // Dependency loop check: following "waits for" from the new target must never come back to this task.
  if (d.waitsForId) {
    let cursor: string | null = d.waitsForId;
    for (let i = 0; cursor && i < 50; i++) {
      if (cursor === id) return c.json({ error: "dependency_loop" }, 400);
      cursor = (await pool.query("select waits_for_id from tasks where id = $1", [cursor])).rows[0]?.waits_for_id ?? null;
    }
  }

  const closing = d.status === "done" && t.status !== "done";
  if (closing) {
    const wait = (await pool.query("select 1 from tasks w where w.id = $1 and w.status <> 'done'", [d.waitsForId === undefined ? t.waits_for_id : d.waitsForId])).rowCount;
    if (wait) return c.json({ error: "task_waiting" }, 409);
    const open = (await pool.query("select 1 from task_checklist where task_id = $1 and not done limit 1", [id])).rowCount;
    if (open) return c.json({ error: "checklist_incomplete" }, 409);
    // My own timer on this task: ask whether to save its time before closing (nothing is closed or stopped until answered).
    const mine = await myTimerMinutesOn(auth(c).user.id, id);
    if (mine != null && !d.timerAction) return fail(c, 409, "timer_running_confirm", { minutes: mine });
  }

  // Completing a task ends any timer still running on it, like Stop: the time becomes a draft timesheet entry (nothing is lost) and is billed below.
  let timerWarning: TimerStopWarning | null = null;
  if (closing) timerWarning = await stopTimersForTask(id, d.timerAction === "discard" ? { discardFor: auth(c).user.id } : {});

  const { sets, values } = buildUpdate({ ...d, assigneeId: undefined }, COLS, 2);
  if (d.recurrence !== undefined) { values.push(d.recurrence ? JSON.stringify(d.recurrence) : null); sets.push(`recurrence = $${values.length + 1}::jsonb`); }
  if (d.status !== undefined) sets.push(d.status === "done" ? "completed_at = coalesce(completed_at, now())" : "completed_at = null");
  // Done = its billable time goes to the items waiting for approval, in the same transaction (never twice: unique source index).
  let billed: string[] = [];
  // Undo: done back to not done removes the time items still waiting for approval (same transaction).
  const reopening = d.status !== undefined && d.status !== "done" && t.status === "done";
  let unbilled = 0;
  // Changing the client moves the task's time with it (same transaction), except what is already on an invoice.
  const clientChanged = d.clientId !== undefined && d.clientId !== null && d.clientId !== t.client_id;
  const names = clientChanged ? await pool.query("select id, name from clients where id = any($1::uuid[])", [[t.client_id, d.clientId].filter(Boolean)]) : null;
  const nameOf = (x: string | null) => names?.rows.find((r) => r.id === x)?.name ?? "—";
  let moved: { moved: number; notMoved: number; items: number; newClients: string[] } | null = null;
  const db = await pool.connect();
  try {
    await db.query("begin");
    if (sets.length) await db.query(`update tasks set ${sets.join(", ")}, updated_at = now() where id = $1`, [id, ...values]);
    if (clientChanged) {
      moved = await moveTaskClient(db, id, d.clientId!, auth(c).user.id, (d.status ?? t.status) === "done");
      await db.query("insert into task_notes (task_id, user_id, body, audience) values ($1, $2, $3, 'internal')",
        [id, auth(c).user.id, clientChangeNote(nameOf(t.client_id), nameOf(d.clientId!), auth(c).user.name ?? "—", moved.moved, moved.notMoved)]);
    }
    if (closing) billed = await billTimeEntries(db, { taskId: id });
    if (reopening) unbilled = await unbillTaskTime(db, id);
    // A new task rate re-prices this task's pending time items (approved and invoiced ones keep their price).
    if (d.hourlyRate !== undefined) await repriceTaskItems(db, id);
    await db.query("commit");
  } catch (e) { await db.query("rollback").catch(() => undefined); throw e; } finally { db.release(); }
  if (people) {
    await setAssignees(pool, id, people);
    await audit("task.assignees", { userId: auth(c).user.id, target: id, detail: { assigneeIds: people } });
  }
  if (d.viewerIds) {
    await pool.query("delete from task_viewers where task_id = $1", [id]);
    for (const v of d.viewerIds) await pool.query("insert into task_viewers values ($1, $2) on conflict do nothing", [id, v]);
  }

  if (moved) {
    await audit("task.client_changed", { userId: auth(c).user.id, target: id, detail: { from: t.client_id, to: d.clientId, moved: moved.moved, notMoved: moved.notMoved, items: moved.items } });
    if (moved.newClients.length) await autoApproveClients(moved.newClients);
  }
  if (billed.length) {
    await autoApproveClients(billed);
    await audit("task.time_billed", { userId: auth(c).user.id, target: id, detail: { clients: billed.length } });
  }

  if (unbilled) await audit("task.time_unbilled", { userId: auth(c).user.id, target: id, detail: { items: unbilled } });

  // Recurring task: completing it creates the next occurrence (checklist reset, same assignee).
  let next: string | null = null;
  const rec = (d.recurrence === undefined ? t.recurrence : d.recurrence) as { every: number; unit: "day" | "week" | "month" | "year"; until?: string | null } | null;
  if (closing && rec) {
    const base = (d.dueDate === undefined ? t.due_date : d.dueDate) ?? todayISO();
    const nextDue = addRecurrence(base, rec);
    if (!rec.until || nextDue <= rec.until) {
      const nextStart = t.start_date ? addRecurrence(t.start_date, rec) : null;
      const n = await pool.query(
        `insert into tasks (title, description, priority, assignee_id, created_by, client_id, start_date, due_date, estimate_minutes, visibility, parent_id, recurrence, tags, task_type, hourly_rate)
         select title, description, priority, assignee_id, created_by, client_id, $2, $3, estimate_minutes, visibility, parent_id, recurrence, tags, task_type, hourly_rate from tasks where id = $1 returning id`,
        [id, nextStart, nextDue],
      );
      next = n.rows[0].id as string;
      await pool.query("insert into task_assignees (task_id, user_id) select $2, user_id from task_assignees where task_id = $1 on conflict do nothing", [id, next]);
      await pool.query("insert into task_checklist (task_id, text, position) select $2, text, position from task_checklist where task_id = $1", [id, next]);
    }
  }
  return c.json({ ok: true, nextId: next, ...(moved && moved.notMoved ? { warning: { code: "billed_time_not_moved", count: moved.notMoved } } : timerWarning ? { warning: timerWarning } : {}) });
});

/** Merge tasks of the same client into this one (the target). Needs the right to edit every task involved (own tasks, or tasks.manage for anyone's). */
taskRoutes.post("/:id/merge", requirePermission(...EDIT), async (c) => {
  const id = c.req.param("id");
  if (!isUuid(id)) return c.json({ error: "not_found" }, 404);
  const { sourceIds } = await body(c, z.object({ sourceIds: z.array(z.string().uuid()).min(1).max(50) }));
  if (sourceIds.includes(id)) return fail(c, 400, "merge_self");
  for (const tid of [id, ...new Set(sourceIds)]) {
    const t = await loadForEdit(c, tid);
    if (!t) return c.json({ error: "not_found" }, 404);
    if (t === "forbidden") return c.json({ error: "forbidden" }, 403);
  }
  const me = auth(c).user;
  const db = await pool.connect();
  try {
    await db.query("begin");
    const res = await mergeTasks(db, id, sourceIds, me.id, me.name ?? "—");
    await repriceTaskItems(db, id); // the target's rate now applies to its pending time items
    await db.query("commit");
    await audit("task.merged", { userId: me.id, target: id, detail: { sourceIds: res.sources.map((s) => s.id), entries: res.entries, notes: res.notes, files: res.files, subtasks: res.subtasks } });
    return c.json({ ok: true, ...res });
  } catch (e) {
    await db.query("rollback").catch(() => undefined);
    if (e instanceof MergeError) return fail(c, e.status as 400, e.code);
    throw e;
  } finally { db.release(); }
});

/** Before saving a client change: how much of the task's time would follow, and how much is already on an invoice and stays. */
taskRoutes.get("/:id/client-change-impact", requirePermission(...EDIT), async (c) => {
  const id = c.req.param("id");
  if (!isUuid(id)) return c.json({ error: "not_found" }, 404);
  const t = await loadForEdit(c, id);
  if (!t) return c.json({ error: "not_found" }, 404);
  if (t === "forbidden") return c.json({ error: "forbidden" }, 403);
  const to = c.req.query("to") ?? "";
  if (!isUuid(to) || !(await clientExists(to))) return fail(c, 400, "client_required");
  const impact = await clientChangeImpact(pool, id);
  return c.json({ ...impact, from: t.client_id, to, changed: to !== t.client_id });
});

taskRoutes.delete("/:id", requirePermission(...EDIT), async (c) => {
  const id = c.req.param("id");
  const t = await loadForEdit(c, id);
  if (!t) return c.json({ error: "not_found" }, 404);
  if (t === "forbidden") return c.json({ error: "forbidden" }, 403);
  await pool.query("delete from tasks where id = $1", [id]);
  return c.json({ ok: true });
});

// ---- Checklist and notes ----
taskRoutes.post("/:id/checklist", requirePermission(...EDIT), async (c) => {
  const id = c.req.param("id");
  const t = await loadForEdit(c, id);
  if (!t || t === "forbidden") return c.json({ error: t ? "forbidden" : "not_found" }, t ? 403 : 404);
  const { text } = await body(c, z.object({ text: z.string().min(1).max(300) }));
  const pos = (await pool.query("select coalesce(max(position), -1) + 1 as p from task_checklist where task_id = $1", [id])).rows[0].p;
  const r = await pool.query("insert into task_checklist (task_id, text, position) values ($1, $2, $3) returning id", [id, text, pos]);
  return c.json({ id: r.rows[0].id }, 201);
});

taskRoutes.patch("/checklist/:cid", requirePermission(...EDIT), async (c) => {
  const row = (await pool.query("select task_id from task_checklist where id = $1", [c.req.param("cid")])).rows[0];
  if (!row) return c.json({ error: "not_found" }, 404);
  const t = await loadForEdit(c, row.task_id);
  if (!t || t === "forbidden") return c.json({ error: "forbidden" }, 403);
  const d = await body(c, z.object({ done: z.boolean().optional(), text: z.string().min(1).max(300).optional() }));
  const { sets, values } = buildUpdate(d, { done: "done", text: "text" }, 2);
  if (sets.length) await pool.query(`update task_checklist set ${sets.join(", ")} where id = $1`, [c.req.param("cid"), ...values]);
  return c.json({ ok: true });
});

taskRoutes.delete("/checklist/:cid", requirePermission(...EDIT), async (c) => {
  const row = (await pool.query("select task_id from task_checklist where id = $1", [c.req.param("cid")])).rows[0];
  if (!row) return c.json({ ok: true });
  const t = await loadForEdit(c, row.task_id);
  if (!t || t === "forbidden") return c.json({ error: "forbidden" }, 403);
  await pool.query("delete from task_checklist where id = $1", [c.req.param("cid")]);
  return c.json({ ok: true });
});

const orderFail = (c: { json: (b: unknown, s?: 400) => Response }, e: unknown) => {
  if (e instanceof OrderError) return c.json({ error: e.code }, 400);
  throw e;
};

taskRoutes.put("/:id/checklist/order", requirePermission(...EDIT), async (c) => {
  const id = c.req.param("id");
  if (!isUuid(id)) return c.json({ error: "not_found" }, 404);
  const t = await loadForEdit(c, id);
  if (!t || t === "forbidden") return c.json({ error: t ? "forbidden" : "not_found" }, t ? 403 : 404);
  const { ids } = await body(c, z.object({ ids: z.array(z.string().uuid()).max(100) }));
  try { await reorderChecklist(pool, id, ids); } catch (e) { return orderFail(c, e); }
  await audit("task.checklist_reorder", { userId: auth(c).user.id, target: id });
  return c.json({ ok: true });
});

/** Colleagues who can be @mentioned or tagged on this task: active staff who can already see it (a tag never widens access). Staff only. */
taskRoutes.get("/:id/mentionable", requirePermission(...VIEW), async (c) => {
  const id = c.req.param("id");
  if (!isUuid(id)) return c.json([]);
  if (!(await pool.query("select 1 from tasks t where t.id = $2 and " + VISIBLE, [auth(c).user.id, id])).rowCount) return c.json({ error: "not_found" }, 404);
  return c.json((await mentionableUsers(pool, id)).filter((u) => u.id !== auth(c).user.id));
});

/** Tag a colleague on a checklist point (null removes the tag): notifies them and the point joins their to-do list. */
taskRoutes.put("/checklist/:cid/assignee", requirePermission(...EDIT), async (c) => {
  const cid = c.req.param("cid");
  if (!isUuid(cid)) return c.json({ error: "not_found" }, 404);
  const row = (await pool.query("select k.task_id, t.title from task_checklist k join tasks t on t.id = k.task_id where k.id = $1", [cid])).rows[0];
  if (!row) return c.json({ error: "not_found" }, 404);
  const t = await loadForEdit(c, row.task_id);
  if (!t || t === "forbidden") return c.json({ error: "forbidden" }, 403);
  const { userId } = await body(c, z.object({ userId: z.string().uuid().nullable() }));
  const me = auth(c).user;
  try { await assignChecklistItem(pool, { itemId: cid, taskId: row.task_id, taskTitle: row.title, actorId: me.id, actorName: me.name, userId }); } catch (e) { return orderFail(c, e); }
  await audit("task.checklist_assign", { userId: me.id, target: row.task_id, detail: { item: cid, assignee: userId } });
  return c.json({ ok: true });
});

/** The tagged colleague ticks their own point (they may not hold task edit rights). */
taskRoutes.put("/checklist/:cid/done", requirePermission(...VIEW), async (c) => {
  const cid = c.req.param("cid");
  if (!isUuid(cid)) return c.json({ error: "not_found" }, 404);
  const { done } = await body(c, z.object({ done: z.boolean() }));
  const r = await pool.query(`update task_checklist k set done = $3 from tasks t where k.id = $2 and k.assignee_user_id = $1 and t.id = k.task_id and ${VISIBLE} returning k.id`, [auth(c).user.id, cid, done]);
  return r.rowCount ? c.json({ ok: true }) : c.json({ error: "not_found" }, 404);
});

taskRoutes.post("/:id/notes", requirePermission(...VIEW), async (c) => {
  const id = c.req.param("id");
  if (!isUuid(id)) return c.json({ error: "not_found" }, 404);
  const visible = await pool.query("select 1 from tasks t where t.id = $2 and " + VISIBLE, [auth(c).user.id, id]);
  if (!visible.rowCount) return c.json({ error: "not_found" }, 404);
  if ((await pool.query("select 1 from tasks where id = $1 and merged_into_id is not null", [id])).rowCount) return fail(c, 409, "task_merged");
  const { body: text, audience, mentions } = await body(c, z.object({ body: z.string().min(1).max(5000), audience: z.enum(["internal", "client"]).default("internal"), mentions: z.array(z.string().uuid()).max(20).default([]) }));
  if (audience === "client" && !can(c, ...EDIT)) return c.json({ error: "forbidden" }, 403);
  const note = (await pool.query("insert into task_notes (task_id, user_id, body, audience) values ($1, $2, $3, $4) returning id", [id, auth(c).user.id, text, audience])).rows[0];
  const me = auth(c).user;
  // Mentions: staff only, internal notes only; ids that are not active staff who already see the task are ignored.
  if (mentions.length) await recordMentions(pool, { noteId: note.id, taskId: id, taskTitle: (await pool.query("select title from tasks where id = $1", [id])).rows[0].title, authorId: me.id, authorName: me.name, authorIsStaff: me.kind === "staff", audience, ids: mentions });
  if (audience === "client") await audit("task.note_to_client", { userId: auth(c).user.id, target: id });
  return c.json({ ok: true }, 201);
});

/** After a task is made from an e-mail: the e-mail itself and all its attachments become files of the task, plus a first note with the link to the original. Own mailbox or one the person was given access to. */
taskRoutes.post("/:id/from-mail", requirePermission("mytools.mail.use"), requirePermission(...EDIT), async (c) => {
  const id = c.req.param("id");
  const me = auth(c).user.id;
  if (!isUuid(id)) return c.json({ error: "not_found" }, 404);
  const t = (await pool.query(`select created_by, exists (select 1 from task_assignees ta where ta.task_id = tasks.id and ta.user_id = $1) as is_assignee from tasks where id = $2 and ${taskVisibleSql("$1", "tasks")}`, [me, id])).rows[0];
  if (!t) return c.json({ error: "not_found" }, 404);
  if (!(isManager(c) || t.created_by === me || t.is_assignee)) return c.json({ error: "forbidden" }, 403);
  const d = await body(c, z.object({ messageId: z.string().regex(MAIL_ID), mailbox: z.string().max(320).optional(), attachmentIds: z.array(z.string().regex(MAIL_ID)).max(20).optional() }));
  try {
    const base = await mailboxBase(me, d.mailbox);
    const m = await mailForTask(me, base, d.messageId);
    const mailFile = await attachMail(me, base, id, d.messageId);
    const files = await copyAttachments(me, base, id, d.messageId, d.attachmentIds);
    const when = m.receivedAt ? m.receivedAt.slice(0, 10) : "";
    const note = `Créée à partir du courriel de ${m.from}${when ? ` du ${when}` : ""}${m.webLink ? `\nOuvrir le courriel dans Outlook : ${m.webLink}` : ""}\nJoint à la tâche : le courriel${files.stored.length ? ` et ${files.stored.length} pièce(s) jointe(s)` : ""}.${files.skipped.length ? `\nPièces jointes non copiées (trop grosses ou limite de 20 fichiers) : ${files.skipped.length}` : ""}`;
    await pool.query("insert into task_notes (task_id, user_id, body, audience) values ($1, $2, $3, 'internal')", [id, me, note.slice(0, 5000)]);
    await audit("task.from_mail", { userId: me, target: id, detail: { mail: Boolean(mailFile), files: files.stored.length, skipped: files.skipped.length } });
    return c.json({ ok: true, mail: Boolean(mailFile), files: files.stored.length, skipped: files.skipped.length, webLink: m.webLink });
  } catch (e) {
    if (e instanceof ServiceError) return c.json({ error: e.code, detail: e.detail }, e.status as 400);
    throw e;
  }
});
