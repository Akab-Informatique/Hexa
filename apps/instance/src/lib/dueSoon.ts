import { pool } from "../db.ts";
import { quebecMidnight } from "./timesheetPayroll.ts";

export const DUE_WINDOW_HOURS = 48;

const MONTHS = ["janv.", "févr.", "mars", "avr.", "mai", "juin", "juil.", "août", "sept.", "oct.", "nov.", "déc."];
/** "2026-12-02" → "2 déc. 2026" (what people read in a notification). */
export const frDay = (iso: string): string => { const [y, m, d] = iso.split("-").map(Number); return y && m && d ? `${d} ${MONTHS[m - 1]} ${y}` : iso; };

/** Instant (ms) a task is due: Quebec date + due_time ("HH:MM"), or the end of that Quebec day when there is no time. */
export function dueInstant(dueDate: string, dueTime?: string | null): number {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(dueTime ?? "");
  const start = quebecMidnight(dueDate);
  return m ? start + (Number(m[1]) * 60 + Number(m[2])) * 60_000 : quebecMidnight(addOneDay(dueDate));
}
const addOneDay = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/** True when the task is not yet late and falls due within the next 48 hours (upper bound included). */
export function isDueWithin48h(dueDate: string, dueTime: string | null | undefined, now: Date = new Date()): boolean {
  const due = dueInstant(dueDate, dueTime);
  return due > now.getTime() && due <= now.getTime() + DUE_WINDOW_HOURS * 3_600_000;
}

export interface NotifyInput { userId: string; kind: string; title: string; body: string; link: string; taskId?: string | null; clientId?: string | null; dedupeKey?: string | null }
/** Insert one notification; the same (user, dedupeKey) is never created twice. Returns true when created. */
export async function notify(n: NotifyInput): Promise<boolean> {
  const r = await pool.query(
    `insert into notifications (user_id, kind, title, body, link, task_id, client_id, dedupe_key) values ($1,$2,$3,$4,$5,$6,$7,$8)
     on conflict (user_id, dedupe_key) where dedupe_key is not null do nothing`,
    [n.userId, n.kind, n.title, n.body, n.link, n.taskId ?? null, n.clientId ?? null, n.dedupeKey ?? null]);
  return (r.rowCount ?? 0) > 0;
}

/**
 * Tasks (not done) falling due within 48 h notify the client's resource person (a portal user); with no client or no
 * resource person, the task's assignees. One notification per recipient per task per due date.
 */
export async function dueSoonTick(now: Date = new Date()): Promise<number> {
  const rows = (await pool.query(
    `select t.id, t.title, t.client_id, t.due_date::text as due_date, t.due_time, c.name as client_name,
            coalesce(
              (select array[ct.resource_id] from client_tracking ct join users ru on ru.id = ct.resource_id and ru.kind = 'staff' and ru.active
                where ct.client_id = t.client_id),
              (select array_agg(ta.user_id) from task_assignees ta join users au on au.id = ta.user_id and au.kind = 'staff' and au.active where ta.task_id = t.id),
              '{}') as recipients
       from tasks t left join clients c on c.id = t.client_id
      where t.status <> 'done' and t.due_date is not null
        and t.due_date between (($1::timestamptz at time zone 'America/Toronto')::date - 1) and (($1::timestamptz at time zone 'America/Toronto')::date + 3)`,
    [now.toISOString()])).rows;
  let made = 0;
  for (const t of rows) {
    if (!isDueWithin48h(t.due_date, t.due_time, now)) continue;
    for (const userId of t.recipients as string[]) {
      if (await notify({
        userId, kind: "due48", taskId: t.id, clientId: t.client_id, dedupeKey: `due48:${t.id}:${t.due_date}`,
        title: `Échéance dans 48 h : ${t.title}`,
        body: `${t.client_name ? t.client_name + " · " : ""}échéance ${frDay(t.due_date)}${t.due_time ? " à " + t.due_time : ""}`,
        link: `/tasks?open=${t.id}`,
      })) made++;
    }
  }
  return made;
}
