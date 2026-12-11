import { describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { buildClientReport, buildClientTasks, clientCsvRows, entryHours, fetchEntries, sortRows, taskCsvRows, type TimeEntryRow } from "../apps/instance/src/lib/clientTimeReport.ts";

const e = (o: Partial<TimeEntryRow>): TimeEntryRow => ({ clientId: "A", clientName: "Alpha", taskId: null, taskNumber: null, taskTitle: null, taskType: null, minutes: 60, billable: true, billableMinutes: null, invoicedHours: 0, ...o });
const data: TimeEntryRow[] = [
  e({ taskId: "t1", taskNumber: 1, taskTitle: "T1", taskType: "standard", minutes: 120, invoicedHours: 2 }),
  e({ taskId: "t2", taskNumber: 2, taskTitle: "TPS", taskType: "impot", minutes: 90, billableMinutes: 60 }),
  e({ minutes: 30, billable: false }),
  e({ clientId: "B", clientName: "Beta", taskId: "t3", taskNumber: 3, taskTitle: "T3", taskType: "impot", minutes: 45, invoicedHours: 99 }),
];

describe("client time report", () => {
  it("entry: billable minutes, non billable, invoiced capped", () => {
    expect(entryHours(data[1]!)).toEqual({ total: 1.5, billable: 1, invoiced: 0, unbilled: 1 });
    expect(entryHours(data[2]!)).toEqual({ total: 0.5, billable: 0, invoiced: 0, unbilled: 0 });
    expect(entryHours(data[3]!).invoiced).toBe(0.75);
  });
  it("per client: total, billable, invoiced, unbilled", () => {
    const r = buildClientReport(data);
    expect(r.rows.map((x) => [x.clientName, x.total, x.billable, x.invoiced, x.unbilled])).toEqual([["Alpha", 4, 3, 2, 1], ["Beta", 0.75, 0.75, 0.75, 0]]);
    expect(r.totals).toEqual({ total: 4.75, billable: 3.75, invoiced: 2.75, unbilled: 1 });
  });
  it("task type filter; no task counts as standard", () => {
    expect(buildClientReport(data, "impot").rows.map((x) => [x.clientName, x.total])).toEqual([["Alpha", 1.5], ["Beta", 0.75]]);
    expect(buildClientReport(data, "standard").rows).toEqual([{ clientId: "A", clientName: "Alpha", total: 2.5, billable: 2, invoiced: 2, unbilled: 0 }]);
  });
  it("task detail with number and title, entries without task on one line", () => {
    const t = buildClientTasks(data, "A");
    expect(t.rows.map((x) => [x.number, x.title, x.total])).toEqual([[1, "T1", 2], [2, "TPS", 1.5], [null, "", 0.5]]);
    expect(t.totals.total).toBe(4);
    expect(buildClientTasks(data, "A", "impot").rows).toHaveLength(1);
  });
  it("sorting and CSV", () => {
    expect(sortRows(buildClientReport(data).rows, "total", "desc").map((x) => x.clientId)).toEqual(["A", "B"]);
    expect(sortRows(buildClientReport(data).rows, "unbilled", "asc").map((x) => x.clientId)).toEqual(["B", "A"]);
    expect(clientCsvRows(buildClientReport(data))[1]).toEqual(["Alpha", "4.00", "3.00", "2.00", "1.00"]);
    expect(taskCsvRows(buildClientTasks(data, "A")).at(-1)![3]).toBe("4.00");
  });
});

describe("fetchEntries (pglite)", () => {
  it("invoiced hours only on sent or paid invoices", async () => {
    const p = new PGlite();
    await p.exec(`
      create table clients (id text primary key, name text);
      create table tasks (id text primary key, number int, title text, task_type text);
      create table timesheet_entries (id text primary key, client_id text, task_id text, work_date date, minutes int, billable boolean, billable_minutes int);
      create table invoices (id text primary key, status text);
      create table billing_items (id text primary key, source text, source_id text, invoice_id text, quantity numeric);
      insert into clients values ('A','Alpha');
      insert into tasks values ('t1',7,'Bilan','impot');
      insert into timesheet_entries values ('e1','A','t1','2026-12-01',120,true,null),('e2','A','t1','2026-12-02',60,true,null),('e3','A',null,'2026-12-03',60,true,null),('e4','A',null,'2027-01-03',60,true,null);
      insert into invoices values ('i1','sent'),('i2','draft');
      insert into billing_items values ('b1','time','e1','i1',2),('b2','time','e2','i2',1);`);
    const rows = await fetchEntries({ query: async (s, a) => ({ rows: (await p.query(s, a as never[])).rows as any[] }) }, "2026-12-01", "2026-12-31");
    expect(rows).toHaveLength(3);
    const rep = buildClientReport(rows);
    expect(rep.rows[0]).toMatchObject({ total: 4, billable: 4, invoiced: 2, unbilled: 2 });
    expect(rows.find((x) => x.taskNumber === 7)!.taskType).toBe("impot");
  });
});
