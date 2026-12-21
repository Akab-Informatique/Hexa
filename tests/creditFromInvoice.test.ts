import { describe, expect, it } from "vitest";
import { CreditBuildError, creditTotals, exceedsBalance, fullCreditLines, partialCreditLines, prorataFee, type InvoiceLineIn } from "../apps/instance/src/lib/creditFromInvoice.ts";

const L = (id: string, q: number, p: number, kind = "normal", taxable = true): InvoiceLineIn => ({ id, description: id, quantity: q, unitPrice: p, taxable, amount: Math.round(q * p * 100) / 100, kind });
const lines = [L("a", 2, 100), L("b", 1, 300), L("fee", 1, 50, "admin_fee")];
const rates = { gst: 5, qst: 9.975 };

describe("credit from invoice", () => {
  it("full credit copies every line, fee included", () => {
    const out = fullCreditLines(lines);
    expect(out).toHaveLength(3);
    expect(creditTotals(out, rates).subtotal).toBe(550);
  });
  it("prorata fee = fee x credited base / invoice base", () => {
    expect(prorataFee(50, 250, 500)).toBe(25);
    expect(prorataFee(50, 500, 500)).toBe(50);
    expect(prorataFee(50, 0, 500)).toBe(0);
    expect(prorataFee(10, 100, 300)).toBe(3.33);
  });
  it("partial: chosen quantity of a line plus prorata fee", () => {
    const out = partialCreditLines(lines, [{ invoiceLineId: "a", quantity: 1 }]);
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({ quantity: 1, unitPrice: 100 });
    expect(out[1]).toMatchObject({ description: "fee", unitPrice: 10 }); // 50 x 100 / 500
  });
  it("partial: an amount on a line", () => {
    const out = partialCreditLines(lines, [{ invoiceLineId: "b", amount: 150 }]);
    expect(out[0]).toMatchObject({ quantity: 1, unitPrice: 150 });
    expect(out[1]!.unitPrice).toBe(15);
  });
  it("partial: whole lines without quantity", () => {
    const out = partialCreditLines(lines, [{ invoiceLineId: "a" }, { invoiceLineId: "b" }]);
    expect(creditTotals(out, rates).subtotal).toBe(550);
  });
  it("refuses unknown lines, the fee line itself, duplicates, empty picks and excess", () => {
    const code = (f: () => unknown) => { try { f(); } catch (e) { return (e as CreditBuildError).code; } };
    expect(code(() => partialCreditLines(lines, []))).toBe("credit_no_lines");
    expect(code(() => partialCreditLines(lines, [{ invoiceLineId: "zzz" }]))).toBe("credit_line_invalid");
    expect(code(() => partialCreditLines(lines, [{ invoiceLineId: "fee" }]))).toBe("credit_line_invalid");
    expect(code(() => partialCreditLines(lines, [{ invoiceLineId: "a" }, { invoiceLineId: "a" }]))).toBe("credit_line_invalid");
    expect(code(() => partialCreditLines(lines, [{ invoiceLineId: "a", quantity: 3 }]))).toBe("credit_quantity_exceeds");
    expect(code(() => partialCreditLines(lines, [{ invoiceLineId: "b", amount: 300.01 }]))).toBe("credit_quantity_exceeds");
  });
  it("balance check", () => {
    expect(exceedsBalance(100, 100, 0).exceeds).toBe(false);
    expect(exceedsBalance(100.01, 100, 0).exceeds).toBe(true);
    expect(exceedsBalance(60, 100, 5000)).toEqual({ exceeds: true, balanceCents: 5000 });
    expect(exceedsBalance(50, 100, 5000).exceeds).toBe(false);
  });
});
