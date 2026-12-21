/** The cards above the invoice list: totals over the whole current filter (not only the displayed page). */
export interface InvoiceSummary { count: number; amount: number; collected: number; receivable: number; overdueCount: number; overdueAmount: number }

const cents = (v: unknown) => Math.round(Number(v ?? 0)) / 100;

/** Maps the aggregate row of the list query (all money columns in cents) to the response `summary`. */
export function toInvoiceSummary(r: Record<string, unknown>): InvoiceSummary {
  return { count: Number(r.n ?? 0), amount: cents(r.total_cents), collected: cents(r.collected_cents), receivable: cents(r.receivable_cents), overdueCount: Number(r.overdue_n ?? 0), overdueAmount: cents(r.overdue_cents) };
}

/** Aggregates over the `v` view of WITH_PAID. Collected = payments on sent/paid invoices; receivable = balance of open, overdue and partial ones. */
export const SUMMARY_SELECT = `select count(*)::int as n,
    coalesce(sum(round(total * 100)), 0) as total_cents,
    coalesce(sum(paid_cents) filter (where view in ('open','overdue','partial','paid')), 0) as collected_cents,
    coalesce(sum(round(total * 100) - paid_cents) filter (where view in ('open','overdue','partial')), 0) as receivable_cents,
    count(*) filter (where view = 'overdue')::int as overdue_n,
    coalesce(sum(round(total * 100) - paid_cents) filter (where view = 'overdue'), 0) as overdue_cents`;
