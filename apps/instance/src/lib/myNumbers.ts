import { addDays, mondayOf } from "@hexa/shared/billing";

type Q = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount: number | null }> };

/** The "Pour moi" figures of one user. Minutes are raw (the screen formats them); counts are whole numbers. Nothing here ever looks at anyone else's data. */
export interface MyNumbers {
  tasksTodo: number;       // my open tasks (assigned to me, not done)
  tasksOverdue: number;    // of those, due before today
  tasksDueThisWeek: number;// of those, due from today to Sunday (overdue ones are counted above, not twice)
  minutesToday: number;    // time I logged (work and travel entries), today / Monday..Sunday / calendar month
  minutesWeek: number;
  minutesMonth: number;
  billableMinutesMonth: number; // this month, billable entries only (billable minutes when set, else all minutes)
  itemsToApprove: number;  // my time waiting in the items to approve (billing items still pending)
  today: string; weekStart: string; monthStart: string;
}

const TIME_KINDS = ["work", "travel"]; // the kinds that are real working time (same as billing); days off and bank pay are not hours worked

/**
 * Computes the figures for `userId` on `today` (YYYY-MM-DD, Québec day). Plain SQL over tasks, task_assignees, timesheet_entries, time_types and
 * billing_items, so it runs the same on the real database and on pglite in tests.
 */
export async function myNumbers(db: Q, userId: string, today: string): Promise<MyNumbers> {
  const weekStart = mondayOf(today), weekEnd = addDays(weekStart, 6), monthStart = `${today.slice(0, 7)}-01`;
  const t = (await db.query(
    `select count(*)::int as todo,
            count(*) filter (where t.due_date < $2::date)::int as overdue,
            count(*) filter (where t.due_date >= $2::date and t.due_date <= $3::date)::int as due_week
       from tasks t where t.status <> 'done' and exists (select 1 from task_assignees ta where ta.task_id = t.id and ta.user_id = $1)`,
    [userId, today, weekEnd])).rows[0];
  const e = (await db.query(
    `select coalesce(sum(e.minutes) filter (where e.work_date = $2::date), 0)::int as today,
            coalesce(sum(e.minutes) filter (where e.work_date between $3::date and $4::date), 0)::int as week,
            coalesce(sum(e.minutes) filter (where e.work_date between $5::date and ($5::date + interval '1 month' - interval '1 day')::date), 0)::int as month,
            coalesce(sum(coalesce(e.billable_minutes, e.minutes)) filter (where e.billable and e.work_date between $5::date and ($5::date + interval '1 month' - interval '1 day')::date), 0)::int as billable_month
       from timesheet_entries e join time_types k on k.key = e.type_key
      where e.user_id = $1 and k.kind = any($6::text[])`,
    [userId, today, weekStart, weekEnd, monthStart, TIME_KINDS])).rows[0];
  const a = (await db.query(
    `select count(*)::int as n from billing_items b join timesheet_entries e on e.id = b.source_id
      where b.source = 'time' and b.status = 'pending' and e.user_id = $1`, [userId])).rows[0];
  return {
    tasksTodo: t.todo, tasksOverdue: t.overdue, tasksDueThisWeek: t.due_week,
    minutesToday: e.today, minutesWeek: e.week, minutesMonth: e.month, billableMinutesMonth: e.billable_month,
    itemsToApprove: a.n, today, weekStart, monthStart,
  };
}
