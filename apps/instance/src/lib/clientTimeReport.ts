// Time per client over a period (admins). One row per client; click a client for the hours per task.
//
// Definitions (all in hours, hundredths):
//  - total       = every timesheet entry hours of the client (all types, billable or not, any entry status).
//  - facturables = billable entries only: coalesce(billable_minutes, minutes) of entries with billable = true.
//  - facturées   = billable hours that sit on an invoice that is not a draft (and not void): the billing item of the
//                  entry (billing_items source 'time', source_id = entry id) is linked to an invoice sent or paid.
//  - non facturées = facturables - facturées (never below zero).
// Entries without a client are left out. An entry without task counts as task type 'standard'.

export type TaskTypeFilter = "all" | "standard" | "impot";
export const MAX_DAYS = 400;

export interface TimeEntryRow {
  clientId: string; clientName: string;
  taskId: string | null; taskNumber: number | null; taskTitle: string | null; taskType: string | null;
  minutes: number; billable: boolean; billableMinutes: number | null;
  /** Hours of this entry's billing item that are on a sent or paid invoice (0 when none). */
  invoicedHours: number;
}
export interface Hours { total: number; billable: number; invoiced: number; unbilled: number }
export interface ClientRow extends Hours { clientId: string; clientName: string }
export interface TaskRow extends Hours { taskId: string | null; number: number | null; title: string; taskType: string }
export interface ClientTimeReport { rows: ClientRow[]; totals: Hours }

type Q = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> };
const r2 = (n: number) => Math.round(n * 100) / 100;
const typeOf = (e: TimeEntryRow) => (e.taskType === "impot" ? "impot" : "standard");

/** One entry's own hours. Invoiced hours never exceed the billable hours. */
export function entryHours(e: TimeEntryRow): Hours {
  const total = e.minutes / 60;
  const billable = e.billable ? (e.billableMinutes ?? e.minutes) / 60 : 0;
  const invoiced = Math.min(Math.max(e.invoicedHours, 0), billable);
  return { total, billable, invoiced, unbilled: billable - invoiced };
}
const zero = (): Hours => ({ total: 0, billable: 0, invoiced: 0, unbilled: 0 });
const addTo = (a: Hours, b: Hours) => { a.total += b.total; a.billable += b.billable; a.invoiced += b.invoiced; a.unbilled += b.unbilled; };
const fix = <T extends Hours>(h: T): T => { h.total = r2(h.total); h.billable = r2(h.billable); h.invoiced = r2(h.invoiced); h.unbilled = r2(h.billable - h.invoiced); return h; };
const keep = (e: TimeEntryRow, f: TaskTypeFilter) => f === "all" || typeOf(e) === f;

/** Per client (sorted by name in French); clients with no hours do not appear. */
export function buildClientReport(entries: TimeEntryRow[], filter: TaskTypeFilter = "all"): ClientTimeReport {
  const rows = new Map<string, ClientRow>();
  const totals = zero();
  for (const e of entries) {
    if (!keep(e, filter) || e.minutes <= 0) continue;
    let row = rows.get(e.clientId);
    if (!row) { row = { clientId: e.clientId, clientName: e.clientName, ...zero() }; rows.set(e.clientId, row); }
    const h = entryHours(e);
    addTo(row, h); addTo(totals, h);
  }
  const list = [...rows.values()].sort((a, b) => a.clientName.localeCompare(b.clientName, "fr"));
  list.forEach(fix);
  return { rows: list, totals: fix(totals) };
}

/** Per task of one client (same period and filter); entries without a task are grouped on one line. Sorted by task number. */
export function buildClientTasks(entries: TimeEntryRow[], clientId: string, filter: TaskTypeFilter = "all"): { rows: TaskRow[]; totals: Hours } {
  const rows = new Map<string, TaskRow>();
  const totals = zero();
  for (const e of entries) {
    if (e.clientId !== clientId || !keep(e, filter) || e.minutes <= 0) continue;
    const key = e.taskId ?? "none";
    let row = rows.get(key);
    if (!row) { row = { taskId: e.taskId, number: e.taskNumber, title: e.taskId ? (e.taskTitle ?? "") : "", taskType: typeOf(e), ...zero() }; rows.set(key, row); }
    const h = entryHours(e);
    addTo(row, h); addTo(totals, h);
  }
  const list = [...rows.values()].sort((a, b) => (a.number ?? Infinity) - (b.number ?? Infinity) || a.title.localeCompare(b.title, "fr"));
  list.forEach(fix);
  return { rows: list, totals: fix(totals) };
}

export type SortKey = "clientName" | "total" | "billable" | "invoiced" | "unbilled";
export function sortRows<T extends ClientRow>(rows: T[], key: SortKey, dir: "asc" | "desc"): T[] {
  const m = dir === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => (key === "clientName" ? a.clientName.localeCompare(b.clientName, "fr") : a[key] - b[key]) * m || a.clientName.localeCompare(b.clientName, "fr"));
}

/** Entries of the period with their invoiced hours. Invoiced = billing item of the entry linked to an invoice sent or paid. */
export async function fetchEntries(db: Q, from: string, to: string): Promise<TimeEntryRow[]> {
  const r = await db.query(
    `select e.client_id, cl.name as client_name, e.task_id, k.number as task_number, k.title as task_title, k.task_type,
            e.minutes, e.billable, e.billable_minutes,
            coalesce((select sum(b.quantity) from billing_items b join invoices i on i.id = b.invoice_id
                       where b.source = 'time' and b.source_id = e.id and i.status in ('sent', 'paid')), 0) as invoiced_hours
       from timesheet_entries e join clients cl on cl.id = e.client_id left join tasks k on k.id = e.task_id
      where e.work_date between $1::date and $2::date`, [from, to]);
  return r.rows.map((x) => ({
    clientId: x.client_id, clientName: x.client_name, taskId: x.task_id, taskNumber: x.task_number == null ? null : Number(x.task_number), taskTitle: x.task_title, taskType: x.task_type,
    minutes: Number(x.minutes), billable: !!x.billable, billableMinutes: x.billable_minutes == null ? null : Number(x.billable_minutes), invoicedHours: Number(x.invoiced_hours),
  }));
}

const H = ["Heures totales", "Heures facturables", "Heures facturées", "Heures non facturées"];
const hv = (h: Hours) => [h.total, h.billable, h.invoiced, h.unbilled].map((n) => n.toFixed(2));
export const clientCsvRows = (rep: ClientTimeReport): unknown[][] => [
  ["Client", ...H], ...rep.rows.map((r) => [r.clientName, ...hv(r)]), ["Total", ...hv(rep.totals)],
];
export const taskCsvRows = (rep: { rows: TaskRow[]; totals: Hours }): unknown[][] => [
  ["Tâche", "Titre", "Type", ...H], ...rep.rows.map((r) => [r.number == null ? "" : `#${r.number}`, r.title || "Sans tâche", r.taskType === "impot" ? "Impôt" : "Standard", ...hv(r)]), ["Total", "", "", ...hv(rep.totals)],
];
