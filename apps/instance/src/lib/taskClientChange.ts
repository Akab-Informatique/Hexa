import { timeRateSql } from "./hourlyRate.ts";
import { billTimeEntries } from "./timeBilling.ts";

type Q = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount: number | null }> };

/** What a client change would do to a task's time: counted in time entries (the unit people see). */
export interface ClientChangeImpact { total: number; movable: number; billed: number }

/** Entries whose billing item sits on an invoice (draft or sent) never move: the invoice would no longer match the client. */
const BILLED = `exists (select 1 from billing_items b where b.source = 'time' and b.source_id = e.id and (b.invoice_id is not null or b.status = 'invoiced'))`;

export async function clientChangeImpact(db: Q, taskId: string): Promise<ClientChangeImpact> {
  const r = (await db.query(
    `select count(*)::int as total, count(*) filter (where ${BILLED})::int as billed from timesheet_entries e where e.task_id = $1`, [taskId])).rows[0];
  return { total: r.total, billed: r.billed, movable: r.total - r.billed };
}

/** The internal note written on the task after a client change (French, like the rest of the app). */
export function clientChangeNote(from: string, to: string, by: string, moved: number, notMoved: number): string {
  return `Client changé de ${from} à ${to} par ${by} — ${moved} ${moved > 1 ? "éléments déplacés" : "élément déplacé"}, ${notMoved} ${notMoved > 1 ? "déjà facturés non déplacés" : "déjà facturé non déplacé"}`;
}

/** Rates that follow the client (so they are recomputed for the new one). Anything else (manual, future sources) is kept. */
export const REPRICE_SOURCES = ["contract", "client", "default"] as const;

/**
 * Moves a task's time to another client, inside the caller's transaction:
 *  - entries not on an invoice get the new client_id (a history row is written for each);
 *  - their billing items (pending, approved or excluded, no invoice) follow; pending ones priced by rule are repriced for the new client
 *    (approved ones keep the price that was approved);
 *  - items on an invoice stay where they are.
 * `taskDone`: entries that had no item and now qualify get one (same as completing the task).
 */
export async function moveTaskClient(db: Q, taskId: string, toClientId: string, actorId: string, taskDone: boolean): Promise<{ moved: number; notMoved: number; items: number; newClients: string[] }> {
  const movedRows = (await db.query(
    `update timesheet_entries e set client_id = $2, updated_at = now()
      where e.task_id = $1 and not ${BILLED} and e.client_id is distinct from $2
      returning e.id, e.user_id`, [taskId, toClientId])).rows as { id: string; user_id: string }[];
  const impact = await clientChangeImpact(db, taskId);
  if (movedRows.length) {
    await db.query(
      `insert into timesheet_entry_history (entry_id, user_id, actor_id, action, before, after)
       select x.id, x.user_id, $3, 'update', jsonb_build_object('taskId', $1::text, 'reason', 'task_client_changed'), jsonb_build_object('clientId', $2::text, 'reason', 'task_client_changed')
         from unnest($4::uuid[], $5::uuid[]) as x(id, user_id)`, [taskId, toClientId, actorId, movedRows.map((x) => x.id), movedRows.map((x) => x.user_id)]);
  }
  const ids = movedRows.map((x) => x.id);
  const items = ids.length ? (await db.query(
    `update billing_items set client_id = $1 where source = 'time' and source_id = any($2::uuid[]) and status in ('pending', 'approved', 'excluded') and invoice_id is null returning id`, [toClientId, ids])).rows.map((x) => x.id as string) : [];
  if (items.length) {
    const rate = timeRateSql("$2::uuid");
    await db.query(
      `update billing_items set unit_price = ${rate.rate}, rate_source = ${rate.source}
        where id = any($1::uuid[]) and status = 'pending' and rate_source = any($3::text[])`, [items, toClientId, [...REPRICE_SOURCES]]);
  }
  const newClients = taskDone && ids.length ? await billTimeEntries(db, { entryIds: ids }) : [];
  return { moved: movedRows.length, notMoved: impact.billed, items: items.length, newClients };
}
