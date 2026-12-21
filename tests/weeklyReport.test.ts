import { describe, expect, it } from "vitest";
import { buildReport, lastWeeks, reportCsvRows, weeksBetween } from "../apps/instance/src/lib/weeklyReport.ts";

describe("weekly buckets", () => {
  it("weeks start Monday and end Sunday", () => {
    const w = weeksBetween("2026-12-02", "2026-12-10");
    expect(w.map((x) => [x.start, x.end])).toEqual([["2026-11-30", "2026-12-06"], ["2026-12-07", "2026-12-13"]]);
    expect(w[0]!.label).toBe("Sem. du 2026-11-30");
  });
  it("crosses a year boundary", () => {
    const w = weeksBetween("2026-12-28", "2027-01-05");
    expect(w.map((x) => x.start)).toEqual(["2026-12-28", "2027-01-04"]);
    expect(w[0]!.end).toBe("2027-01-03");
  });
  it("default: last 8 weeks including the current one", () => {
    const w = lastWeeks("2026-12-10", 8);
    expect(w).toHaveLength(8);
    expect(w[7]!.start).toBe("2026-12-07");
    expect(w[0]!.start).toBe("2026-10-19");
  });
  it("buckets invoices by issue date week, with row, column and grand totals", () => {
    const weeks = weeksBetween("2026-12-28", "2027-01-05");
    const rep = buildReport(weeks, [
      { clientId: "1", clientName: "Beta", issueDate: "2027-01-03", subtotal: 100.1, hours: 1.5 },   // Sunday: week 1
      { clientId: "1", clientName: "Beta", issueDate: "2027-01-04", subtotal: 200.2, hours: 2 },     // Monday: week 2
      { clientId: "2", clientName: "Alpha", issueDate: "2026-12-28", subtotal: 50, hours: 0 },
      { clientId: "2", clientName: "Alpha", issueDate: "2027-02-01", subtotal: 999, hours: 9 },      // out of range
    ]);
    expect(rep.rows.map((r) => r.clientName)).toEqual(["Alpha", "Beta"]);
    expect(rep.rows[1]!.cells).toEqual([{ hours: 1.5, amount: 100.1 }, { hours: 2, amount: 200.2 }]);
    expect(rep.rows[1]!.total).toEqual({ hours: 3.5, amount: 300.3 });
    expect(rep.totals).toEqual([{ hours: 1.5, amount: 150.1 }, { hours: 2, amount: 200.2 }]);
    expect(rep.grandTotal).toEqual({ hours: 3.5, amount: 350.3 });
  });
  it("CSV rows in French", () => {
    const rep = buildReport(weeksBetween("2026-12-07", "2026-12-07"), [{ clientId: "1", clientName: "A", issueDate: "2026-12-08", subtotal: 10, hours: 2 }]);
    expect(reportCsvRows(rep, "amount")[0]).toEqual(["Client", "Sem. du 2026-12-07", "Total"]);
    expect(reportCsvRows(rep, "hours")[1]).toEqual(["A", "2.00", "2.00"]);
    expect(reportCsvRows(rep, "amount")[2]).toEqual(["Total", "10.00", "10.00"]);
  });
});
