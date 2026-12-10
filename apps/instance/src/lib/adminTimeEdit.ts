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
