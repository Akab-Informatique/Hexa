import { describe, expect, it } from "vitest";
import { SUMMARY_SELECT, toInvoiceSummary } from "../apps/instance/src/lib/invoiceSummary.ts";

describe("invoice list summary", () => {
  it("converts cents to dollars and keeps the counts", () => {
    expect(toInvoiceSummary({ n: 4, total_cents: "100050", collected_cents: "40000", receivable_cents: "60050", overdue_n: 1, overdue_cents: "15025" }))
      .toEqual({ count: 4, amount: 1000.5, collected: 400, receivable: 600.5, overdueCount: 1, overdueAmount: 150.25 });
  });
  it("an empty filter gives zeros", () => {
    expect(toInvoiceSummary({})).toEqual({ count: 0, amount: 0, collected: 0, receivable: 0, overdueCount: 0, overdueAmount: 0 });
  });
  it("collected and receivable ignore drafts and voided invoices", () => {
    expect(SUMMARY_SELECT).toMatch(/paid_cents\) filter \(where view in \('open','overdue','partial','paid'\)\)/);
    expect(SUMMARY_SELECT).toMatch(/filter \(where view in \('open','overdue','partial'\)\)/);
  });
});
