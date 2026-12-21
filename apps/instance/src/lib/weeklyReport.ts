import { addDays, mondayOf, roundCents } from "@hexa/shared/billing";

// Weekly billing report: invoices (sent or paid) bucketed by the Monday-Sunday week of their issue date.
export interface Week { start: string; end: string; label: string }
export interface Cell { hours: number; amount: number }
export interface ReportRow { clientId: string; clientName: string; cells: Cell[]; total: Cell }
export interface ReportInvoice { clientId: string; clientName: string; issueDate: string; subtotal: number; hours: number }
export interface WeeklyReport { weeks: Week[]; rows: ReportRow[]; totals: Cell[]; grandTotal: Cell }

export const MAX_WEEKS = 36;
const r2 = (n: number) => Math.round(n * 100) / 100;

export const weekLabel = (start: string) => `Sem. du ${start}`;

/** Every week (Monday start, Sunday end) from the week of `from` to the week of `to`. */
export function weeksBetween(from: string, to: string): Week[] {
  const out: Week[] = [];
  const last = mondayOf(to);
  for (let s = mondayOf(from); s <= last && out.length <= MAX_WEEKS + 1; s = addDays(s, 7)) out.push({ start: s, end: addDays(s, 6), label: weekLabel(s) });
  return out;
}

/** The last `n` weeks, the one of `today` included. */
export function lastWeeks(today: string, n: number): Week[] {
  return weeksBetween(addDays(mondayOf(today), -7 * (n - 1)), today);
}

export function buildReport(weeks: Week[], invoices: ReportInvoice[]): WeeklyReport {
  const idx = new Map(weeks.map((w, i) => [w.start, i]));
  const rows = new Map<string, ReportRow>();
  const totals: Cell[] = weeks.map(() => ({ hours: 0, amount: 0 }));
  const grand: Cell = { hours: 0, amount: 0 };
  for (const inv of invoices) {
    const i = idx.get(mondayOf(inv.issueDate.slice(0, 10)));
    if (i === undefined) continue;
    let row = rows.get(inv.clientId);
    if (!row) { row = { clientId: inv.clientId, clientName: inv.clientName, cells: weeks.map(() => ({ hours: 0, amount: 0 })), total: { hours: 0, amount: 0 } }; rows.set(inv.clientId, row); }
    for (const cell of [row.cells[i]!, row.total, totals[i]!, grand]) { cell.hours += inv.hours; cell.amount += inv.subtotal; }
  }
  const fix = (c: Cell) => { c.hours = r2(c.hours); c.amount = roundCents(c.amount); };
  const list = [...rows.values()].sort((a, b) => a.clientName.localeCompare(b.clientName, "fr"));
  for (const r of list) { r.cells.forEach(fix); fix(r.total); }
  totals.forEach(fix); fix(grand);
  return { weeks, rows: list, totals, grandTotal: grand };
}

/** CSV rows in French; `metric` picks hours or amount (before taxes). */
export function reportCsvRows(rep: WeeklyReport, metric: "amount" | "hours"): unknown[][] {
  const pick = (c: Cell) => (metric === "hours" ? c.hours : c.amount).toFixed(2);
  return [
    ["Client", ...rep.weeks.map((w) => w.label), "Total"],
    ...rep.rows.map((r) => [r.clientName, ...r.cells.map(pick), pick(r.total)]),
    ["Total", ...rep.totals.map(pick), pick(rep.grandTotal)],
  ];
}
