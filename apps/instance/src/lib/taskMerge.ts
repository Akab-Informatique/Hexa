type Q = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount: number | null }> };

export class MergeError extends Error { constructor(public code: string, public status = 409) { super(code); } }

export interface MergeResult { sources: { id: string; number: number | null; title: string }[]; entries: number; notes: number; files: number; subtasks: number; checklist: number }

/** The automatic note written on the target (internal, like the client-change note). */
export function mergeNote(sources: { number: number | null; title: string }[], by: string): string {
  return `Fusionnée : ${sources.map((s) => `${s.number != null ? `#${s.number} ` : ""}${s.title}`).join(", ")} — par ${by}`;
}

/**
 * Merges the source tasks into the target, inside the caller's transaction (all or nothing, rows locked).
 * Everything attached to a source follows to the target; the sources are closed with merged_into_id (never deleted).
 * Time already invoiced stays invoiced: only the task it belongs to changes.
 * Throws MergeError: merge_self, merge_nothing, merge_client_mismatch, merge_already_merged, merge_into_subtask, dependency_loop.
 */
export async function mergeTasks(db: Q, targetId: string, sourceIds: string[], actorId: string, actorName: string): Promise<MergeResult> {
  const ids = [...new Set(sourceIds)];
  if (!ids.length) throw new MergeError("merge_nothing", 400);
  if (ids.includes(targetId)) throw new MergeError("merge_self", 400);
  const all = [targetId, ...ids];
  // Lock in a stable order so two merges on overlapping tasks cannot deadlock.
  const rows = (await db.query("select id, number, title, client_id, merged_into_id from tasks where id = any($1::uuid[]) order by id for update", [all])).rows;
  if (rows.length !== all.length) throw new MergeError("not_found", 404);
  if (rows.some((r) => r.merged_into_id)) throw new MergeError("merge_already_merged");
  const target = rows.find((r) => r.id === targetId)!;
  if (!target.client_id || rows.some((r) => r.client_id !== target.client_id)) throw new MergeError("merge_client_mismatch");
  // The target may not sit under one of the sources (merging a task into its own sub-task).
  let cursor: string | null = (await db.query("select parent_id from tasks where id = $1", [targetId])).rows[0]?.parent_id ?? null;
  for (let i = 0; cursor && i < 50; i++) {
    if (ids.includes(cursor)) throw new MergeError("merge_into_subtask");
    cursor = (await db.query("select parent_id from tasks where id = $1", [cursor])).rows[0]?.parent_id ?? null;
  }
  const sources = ids.map((id) => rows.find((r) => r.id === id)!).sort((a, b) => (a.number ?? 0) - (b.number ?? 0));

  const move = async (sql: string) => (await db.query(sql, [targetId, ids])).rowCount ?? 0;
  const entries = await move("update timesheet_entries set task_id = $1, updated_at = now() where task_id = any($2::uuid[])");
  const notes = await move("update task_notes set task_id = $1 where task_id = any($2::uuid[])");
  const files = await move("update task_files set task_id = $1 where task_id = any($2::uuid[])");
  await move("update task_time_segments set task_id = $1 where task_id = any($2::uuid[])");
  await move("update task_timers set task_id = $1 where task_id = any($2::uuid[])");
  await move("update notifications set task_id = $1 where task_id = any($2::uuid[])");
  await move("update invoices set firm_pay_task_id = $1 where firm_pay_task_id = any($2::uuid[])");
  // Pins of the day plan: one per person, day and task; a pin the target already has wins.
  await move("delete from day_task_pins p where p.task_id = any($2::uuid[]) and exists (select 1 from day_task_pins q where q.user_id = p.user_id and q.day = p.day and q.task_id = $1)");
  await move("update day_task_pins set task_id = $1 where task_id = any($2::uuid[])");
  // Task-level billing lines (a unique source index: skip when the target already has one).
  await move("update billing_items b set source_id = $1 where b.source = 'task' and b.source_id = any($2::uuid[]) and not exists (select 1 from billing_items x where x.source = 'task' and x.source_id = $1)");
  // Checklist items go after the target's own.
  const checklist = (await db.query(
    `update task_checklist set task_id = $1, position = position + (select coalesce(max(position), -1) + 1 from task_checklist where task_id = $1) where task_id = any($2::uuid[])`, [targetId, ids])).rowCount ?? 0;
  // Sub-tasks of the sources become sub-tasks of the target (except the sources themselves, which are closed anyway).
  const subtasks = (await db.query("update tasks set parent_id = $1 where parent_id = any($2::uuid[]) and id <> all($2::uuid[]) and id <> $1", [targetId, ids])).rowCount ?? 0;
  // Waiting links: whoever waited for a source now waits for the target; the target no longer waits for its own sources.
  await db.query("update tasks set waits_for_id = $1 where waits_for_id = any($2::uuid[]) and id <> all($2::uuid[]) and id <> $1", [targetId, ids]);
  await db.query("update tasks set waits_for_id = null where id = $1 and waits_for_id = any($2::uuid[])", [targetId, ids]);
  let w: string | null = targetId;
  for (let i = 0; w && i < 50; i++) {
    w = (await db.query("select waits_for_id from tasks where id = $1", [w])).rows[0]?.waits_for_id ?? null;
    if (w === targetId) throw new MergeError("dependency_loop");
  }
  // Close the sources (never delete); a closed source must not come back through its recurrence.
  await db.query(
    `update tasks set status = 'done', completed_at = coalesce(completed_at, now()), merged_into_id = $1, merged_at = now(), merged_by = $3, recurrence = null, waits_for_id = null, updated_at = now()
      where id = any($2::uuid[])`, [targetId, ids, actorId]);
  await db.query("insert into task_notes (task_id, user_id, body, audience) values ($1, $2, $3, 'internal')", [targetId, actorId, mergeNote(sources, actorName)]);
  await db.query("update tasks set updated_at = now() where id = $1", [targetId]);
  return { sources: sources.map((s) => ({ id: s.id, number: s.number, title: s.title })), entries, notes, files, subtasks, checklist };
}
