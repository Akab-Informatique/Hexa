import { billedHours } from "./timeBilling.ts";

type Q = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount: number | null }> };

export interface EntryItem { id: string; status: string; invoice_id: string | null; invoice_status: string | null }

/**
 * May an administrator change this entry, given its billing item? Pure, so the rule is tested without a database.
 * - no item, or pending / approved / excluded and not on an invoice: yes (the item follows, keeping its status);
 * - on a draft invoice: no, "remove it from the draft invoice first";
 * - on any other invoice (sent, paid, void...) or invoiced without a known invoice: no.
 */
export function adminEntryLock(item: EntryItem | null | undefined): null | "entry_on_sent_invoice" | "entry_on_draft_invoice" {
  if (!item) return null;
  if (item.invoice_id) return item.invoice_status === "draft" ? "entry_on_draft_invoice" : "entry_on_sent_invoice";
  return item.status === "invoiced" ? "entry_on_sent_invoice" : null;
}

export async function entryItem(db: Q, entryId: string): Promise<EntryItem | null> {
  const r = await db.query(
    `select b.id, b.status, b.invoice_id, i.status as invoice_status from billing_items b left join invoices i on i.id = b.invoice_id
      where b.source = 'time' and b.source_id = $1`, [entryId]);
  return (r.rows[0] as EntryItem | undefined) ?? null;
}

/** The billing item after an admin edit: same quantity rule as billing (billable minutes, else all minutes). Null = nothing to bill any more. */
export function itemAfterEdit(e: { billable: boolean; minutes: number; billable_minutes: number | null }): { quantity: number } | null {
  const q = e.billable ? billedHours(e.minutes, e.billable_minutes) : 0;
  return q > 0 ? { quantity: q } : null;
}

/**
 * After an admin changed an entry: its item (pending, approved or excluded) is updated in place, status and price kept.
 * An entry that no longer has anything to bill loses its item. Returns what happened, for the audit trail.
 */
export async function resyncItemKeepingStatus(db: Q, entryId: string): Promise<{ action: "none" | "updated" | "removed"; status?: string }> {
  const item = await entryItem(db, entryId);
  if (!item) return { action: "none" };
  const e = (await db.query(
    `select e.billable, e.minutes, e.billable_minutes, e.work_date, e.description, k.title as task_title from timesheet_entries e left join tasks k on k.id = e.task_id where e.id = $1`, [entryId])).rows[0];
  if (!e) return { action: "none" };
  const next = itemAfterEdit(e);
  if (!next) {
    await db.query("delete from billing_items where id = $1 and invoice_id is null", [item.id]);
    return { action: "removed", status: item.status };
  }
  await db.query(
    "update billing_items set quantity = $2, description = coalesce(nullif($3, ''), $4, 'Temps de travail'), work_date = $5 where id = $1",
    [item.id, next.quantity, e.description, e.task_title, e.work_date]);
  return { action: "updated", status: item.status };
}

export type AuditFn = (action: string, opts: { userId?: string | null; target?: string; detail?: unknown }) => Promise<unknown>;

const dayText = (d: unknown) => (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10)); // dates are text in production (db.ts type parser); a Date (UTC midnight) only comes from other drivers

/** What the audit trail keeps when an administrator deletes someone's time: who (actor, owner), what (date, task, description) and the deleted duration. */
export function adminDeleteAuditDetail(cur: { user_id: string; work_date: unknown; minutes: number; task_id?: string | null; client_id?: string | null; description?: string | null; billable?: boolean }, snapshot: unknown) {
  return { ownerId: cur.user_id, deletedMinutes: cur.minutes, workDate: dayText(cur.work_date), taskId: cur.task_id ?? null, clientId: cur.client_id ?? null, description: cur.description ?? "", billable: cur.billable ?? null, before: snapshot, after: null };
}

/**
 * An administrator deletes an entry (any employee's, any week status). Refused when its billing item is on an invoice (draft or sent):
 * the caller turns the returned code into a French message that proposes a credit note. Otherwise the pending / approved / excluded item goes with it,
 * `removeEntry` does the rest (history, ledger) and the deletion is audited with the deleted duration.
 */
export async function adminDeleteEntry(db: Q, cur: { id: string; user_id: string; work_date: unknown; minutes: number; task_id?: string | null; client_id?: string | null; description?: string | null; billable?: boolean },
  actorId: string, snapshot: unknown, removeEntry: () => Promise<unknown>, audit: AuditFn): Promise<{ ok: true } | { ok: false; code: "entry_on_sent_invoice" | "entry_on_draft_invoice" }> {
  const lk = adminEntryLock(await entryItem(db, cur.id));
  if (lk) return { ok: false, code: lk };
  await db.query("delete from billing_items where source = 'time' and source_id = $1 and status in ('pending','approved','excluded') and invoice_id is null", [cur.id]);
  await removeEntry();
  await audit("timesheet.admin_delete", { userId: actorId, target: cur.id, detail: adminDeleteAuditDetail(cur, snapshot) });
  return { ok: true };
}
