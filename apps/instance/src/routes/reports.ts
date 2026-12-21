import { Hono } from "hono";
import { pool } from "../db.ts";
import { audit } from "../auth/access.ts";
import { requirePermission, type Env } from "../auth/session.ts";
import { isRealDate, quebecDay, toCsv } from "../lib/timesheetPayroll.ts";
import { MAX_WEEKS, buildReport, lastWeeks, reportCsvRows, weeksBetween, type ReportInvoice } from "../lib/weeklyReport.ts";
import { MAX_DAYS, buildClientReport, buildClientTasks, clientCsvRows, fetchEntries, taskCsvRows, type TaskTypeFilter } from "../lib/clientTimeReport.ts";
import { auth, fail } from "./util.ts";

// Reports for administrators only (permission accounting.reports.weekly is granted to the locked Administrators group alone).
export const reportRoutes = new Hono<Env>();
const WEEKLY = requirePermission("accounting.reports.weekly");

/** What was billed per client per week: invoices sent or paid (not draft, not void), by issue date. */
reportRoutes.get("/weekly-billed", WEEKLY, async (c) => {
  const from = c.req.query("from"), to = c.req.query("to");
  if ((from && !isRealDate(from)) || (to && !isRealDate(to))) return fail(c, 400, "report_range_invalid");
  const today = quebecDay(new Date());
  const weeks = from || to ? weeksBetween(from ?? to!, to ?? today) : lastWeeks(today, 8);
  if (!weeks.length || weeks.length > MAX_WEEKS) return fail(c, 400, "report_range_invalid");
  const start = weeks[0]!.start, end = weeks[weeks.length - 1]!.end;

  const inv = await pool.query(
    `select i.id, i.client_id, cl.name as client_name, i.issue_date::text as issue_date, i.subtotal
       from invoices i join clients cl on cl.id = i.client_id
      where i.status in ('sent','paid') and i.issue_date between $1::date and $2::date`, [start, end]);
  const hours = new Map<string, number>();
  const add = (rows: { invoice_id: string; h: string }[]) => { for (const r of rows) hours.set(r.invoice_id, (hours.get(r.invoice_id) ?? 0) + Number(r.h)); };
  add((await pool.query(
    `select l.invoice_id, sum(l.quantity) as h from invoice_lines l join billing_items b on b.id = l.billing_item_id
      join invoices i on i.id = l.invoice_id
      where b.source = 'time' and i.status in ('sent','paid') and i.issue_date between $1::date and $2::date group by l.invoice_id`, [start, end])).rows);
  // Lines that gather several time items (table invoice_line_items, when it exists): count those items' hours once.
  if ((await pool.query("select to_regclass('public.invoice_line_items') as t")).rows[0].t) {
    add((await pool.query(
      `select l.invoice_id, sum(b.quantity) as h from invoice_line_items li join invoice_lines l on l.id = li.line_id
        join billing_items b on b.id = li.billing_item_id join invoices i on i.id = l.invoice_id
        where b.source = 'time' and l.billing_item_id is null and i.status in ('sent','paid') and i.issue_date between $1::date and $2::date group by l.invoice_id`, [start, end])).rows);
  }
  const invoices: ReportInvoice[] = inv.rows.map((r) => ({ clientId: r.client_id, clientName: r.client_name, issueDate: r.issue_date, subtotal: Number(r.subtotal), hours: hours.get(r.id) ?? 0 }));
  const report = buildReport(weeks, invoices);

  if (c.req.query("format") === "csv") {
    const metric = c.req.query("metric") === "hours" ? "hours" : "amount";
    await audit("report.weekly_billed.export", { userId: auth(c).user.id, target: `${start} ${end}`, detail: { metric, clients: report.rows.length, weeks: weeks.length, total: report.grandTotal } });
    return new Response(toCsv(reportCsvRows(report, metric)), { headers: {
      "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="facturation_hebdo_${start}_${end}.csv"`, "cache-control": "private, no-store", "x-content-type-options": "nosniff",
    } });
  }
  return c.json(report);
});

/**
 * Time per client over a period (administrators only, same permission as the weekly report).
 * ?from&to (required, YYYY-MM-DD, 400 days max) &type=all|standard|impot &client=<id> (task detail) &format=csv.
 */
const csvHeaders = (name: string) => ({ "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${name}"`, "cache-control": "private, no-store", "x-content-type-options": "nosniff" });
reportRoutes.get("/client-time", WEEKLY, async (c) => {
  const from = c.req.query("from"), to = c.req.query("to"), type = c.req.query("type") ?? "all", client = c.req.query("client");
  if (!from || !to || !isRealDate(from) || !isRealDate(to) || to < from || (Date.parse(to) - Date.parse(from)) / 86400000 > MAX_DAYS) return fail(c, 400, "client_time_range_invalid");
  if (!["all", "standard", "impot"].includes(type) || (client && !/^[0-9a-f-]{36}$/i.test(client))) return fail(c, 400, "client_time_filter_invalid");
  const filter = type as TaskTypeFilter;
  const entries = await fetchEntries(pool, from, to);
  const wantCsv = c.req.query("format") === "csv";
  if (client) {
    const rep = buildClientTasks(entries, client, filter);
    const name = entries.find((e) => e.clientId === client)?.clientName ?? "";
    if (wantCsv) {
      await audit("report.client_time.export", { userId: auth(c).user.id, target: client, detail: { from, to, type, tasks: rep.rows.length, totals: rep.totals } });
      return new Response(toCsv(taskCsvRows(rep)), { headers: csvHeaders(`temps_client_taches_${from}_${to}.csv`) });
    }
    return c.json({ clientId: client, clientName: name, from, to, type, ...rep });
  }
  const rep = buildClientReport(entries, filter);
  if (wantCsv) {
    await audit("report.client_time.export", { userId: auth(c).user.id, target: `${from} ${to}`, detail: { type, clients: rep.rows.length, totals: rep.totals } });
    return new Response(toCsv(clientCsvRows(rep)), { headers: csvHeaders(`temps_par_client_${from}_${to}.csv`) });
  }
  return c.json({ from, to, type, ...rep });
});
