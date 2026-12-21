import { taskVisibleSql } from "./taskAssignees.ts";

export interface Db { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount?: number | null }> }

export class OrderError extends Error { constructor(public code: "checklist_order_mismatch" | "invalid_tag") { super(code); } }

/** Set the order of a task's checklist. `ids` must be exactly the task's items (no foreign id, no duplicate, none missing). */
export async function reorderChecklist(db: Db, taskId: string, ids: string[]): Promise<void> {
  const cur = (await db.query("select id from task_checklist where task_id = $1", [taskId])).rows.map((r) => r.id as string);
  if (new Set(ids).size !== ids.length || ids.length !== cur.length || !ids.every((i) => cur.includes(i))) throw new OrderError("checklist_order_mismatch");
  if (!ids.length) return;
  await db.query("update task_checklist k set position = u.i - 1 from unnest($2::uuid[]) with ordinality as u(id, i) where k.id = u.id and k.task_id = $1", [taskId, ids]);
}

/** Active staff who can already see the task (so a mention or a tag never widens read access). */
export async function mentionableUsers(db: Db, taskId: string): Promise<{ id: string; name: string }[]> {
  const r = await db.query(
    `select u.id, u.name from users u join tasks t on t.id = $1
      where u.kind = 'staff' and u.active and ${taskVisibleSql("u.id")} order by lower(u.name)`, [taskId]);
  return r.rows;
}

/**
 * Store the mentions of an internal note and notify each mentioned colleague (bell). Only staff authors may mention, only in
 * internal notes; ids that are not active staff who can already see the task are ignored. Returns the user ids mentioned.
 */
export async function recordMentions(db: Db, o: { noteId: string; taskId: string; taskTitle: string; authorId: string; authorName: string; authorIsStaff: boolean; audience: string; ids: string[] }): Promise<string[]> {
  if (!o.authorIsStaff || o.audience !== "internal" || !o.ids.length) return [];
  const ok = new Set((await mentionableUsers(db, o.taskId)).map((u) => u.id));
  const ids = [...new Set(o.ids)].filter((i) => ok.has(i) && i !== o.authorId);
  for (const uid of ids) {
    await db.query("insert into task_note_mentions (note_id, user_id) values ($1, $2) on conflict do nothing", [o.noteId, uid]);
    await db.query(
      `insert into notifications (user_id, kind, title, body, link, task_id, dedupe_key) values ($1, 'mention', $2, '', $3, $4, $5)
       on conflict (user_id, dedupe_key) where dedupe_key is not null do nothing`,
      [uid, `${o.authorName} vous a mentionné : ${o.taskTitle}`.slice(0, 300), `/tasks?open=${o.taskId}`, o.taskId, `mention:${o.noteId}`]);
  }
  return ids;
}

/** Tag (or untag with null) a colleague on a checklist point. Refused unless active staff who can already see the task. Notifies the new assignee. */
export async function assignChecklistItem(db: Db, o: { itemId: string; taskId: string; taskTitle: string; actorId: string; actorName: string; userId: string | null }): Promise<void> {
  if (o.userId) {
    if (!(await mentionableUsers(db, o.taskId)).some((u) => u.id === o.userId)) throw new OrderError("invalid_tag");
  }
  const prev = (await db.query("select assignee_user_id, text from task_checklist where id = $1 and task_id = $2", [o.itemId, o.taskId])).rows[0];
  if (!prev) throw new OrderError("invalid_tag");
  await db.query("update task_checklist set assignee_user_id = $2 where id = $1", [o.itemId, o.userId]);
  if (o.userId && o.userId !== prev.assignee_user_id && o.userId !== o.actorId) {
    await db.query(
      `insert into notifications (user_id, kind, title, body, link, task_id, dedupe_key) values ($1, 'checklist_assign', $2, $3, $4, $5, $6)
       on conflict (user_id, dedupe_key) where dedupe_key is not null do nothing`,
      [o.userId, `${o.actorName} vous a assigné un point : ${o.taskTitle}`.slice(0, 300), String(prev.text).slice(0, 300), `/tasks?open=${o.taskId}`, o.taskId, `chk:${o.itemId}:${o.userId}:${Date.now()}`]);
  }
}

/** Open checklist points assigned to a user, on tasks the user can see. */
export async function myChecklistPoints(db: Db, userId: string): Promise<any[]> {
  const r = await db.query(
    `select k.id, k.text, k.done, t.id as task_id, t.title as task_title, c.name as client_name
       from task_checklist k join tasks t on t.id = k.task_id left join clients c on c.id = t.client_id
      where k.assignee_user_id = $1 and not k.done and t.status <> 'done' and t.merged_into_id is null and ${taskVisibleSql("$1")}
      order by t.due_date nulls last, t.title, k.position`, [userId]);
  return r.rows;
}
