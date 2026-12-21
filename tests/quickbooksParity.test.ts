import { describe, expect, it } from "vitest";
import { buildLines, customerFields, customerHash, detectTaxCodes, docNumberState, parseSettings, paymentBody, requestIdFor, taxCheck } from "../apps/instance/src/lib/quickbooks.ts";

describe("QuickBooks parity helpers", () => {
  it("detects the GST/QST and the exempt tax code by name", () => {
    const codes = [
      { Id: "1", Name: "TPS-TVQ Repas 50%", Taxable: true }, { Id: "2", Name: "GST/QST QC - 9.975", Taxable: true }, { Id: "3", Name: "Exempt", Taxable: false },
      { Id: "4", Name: "GST/QST ON", Taxable: true, Active: false }, { Id: "5", Name: "Zero-rated", Taxable: false },
    ];
    expect(detectTaxCodes(codes)).toEqual({ taxable: "2", exempt: "3" });
    expect(detectTaxCodes([{ Id: "9", Name: "NON", Taxable: false }]).exempt).toBe("9");
    expect(detectTaxCodes([{ Id: "9", Name: "Whatever", Taxable: false }]).exempt).toBe("9");
    expect(detectTaxCodes([{ Id: "1", Name: "TPS-TVQ Repas 50%" }])).toEqual({ taxable: "1", exempt: null }); // a meals-only code is a last resort, never preferred
    expect(detectTaxCodes([])).toEqual({ taxable: null, exempt: null });
  });

  it("compares QuickBooks' tax total with the portal's only when a tax code did the work", () => {
    expect(taxCheck(14.98, 14.98, true)).toEqual({ total: 14.98, mismatch: false });
    expect(taxCheck(15.0, 14.98, true)).toEqual({ total: 15, mismatch: true });
    expect(taxCheck(undefined, 14.98, true)).toEqual({ total: 0, mismatch: true });
    expect(taxCheck(0, 14.98, false)).toEqual({ total: null, mismatch: false });
  });

  it("builds lines with the mapped item, the default item and the exempt code", () => {
    const t = { gst: 5, qst: 9.98, gstRate: 5, qstRate: 9.975 };
    const lines = [{ description: "Tax return", quantity: 1, unitPrice: 100, itemId: "77" }, { description: "Hours", quantity: 2, unitPrice: 50 }, { description: "Gift", quantity: 1, unitPrice: 10, taxable: false }];
    const withCode = buildLines(lines, t, { defaultItem: "1", taxCode: "5", exemptCode: "6" });
    expect(withCode).toHaveLength(3);
    expect(withCode.map((l) => l.SalesItemLineDetail.ItemRef.value)).toEqual(["77", "1", "1"]);
    expect(withCode.map((l) => l.SalesItemLineDetail.TaxCodeRef?.value)).toEqual(["5", "5", "6"]);
    const noCode = buildLines(lines, t, { defaultItem: "1", taxCode: "", exemptCode: "" });
    expect(noCode).toHaveLength(5); // the taxes go as their own lines, under the default item
    expect(noCode.every((l) => !l.SalesItemLineDetail.TaxCodeRef)).toBe(true);
    expect(noCode[3]!.Description).toContain("GST");
    // a non-taxable line with a tax code but no exempt code keeps the tax code (QuickBooks then flags the difference)
    expect(buildLines([lines[2]!], t, { defaultItem: "1", taxCode: "5", exemptCode: "" })[0]!.SalesItemLineDetail.TaxCodeRef?.value).toBe("5");
  });

  it("builds the QuickBooks payment body", () => {
    const b = paymentBody({ customerId: "58", invoiceId: "123", amountCents: 4050, date: "2026-12-01", reference: "CHQ-0001", number: "F-100" });
    expect(b.TotalAmt).toBe(40.5);
    expect(b.CustomerRef.value).toBe("58");
    expect(b.TxnDate).toBe("2026-12-01");
    expect(b.PaymentRefNum).toBe("CHQ-0001");
    expect(b.Line).toEqual([{ Amount: 40.5, LinkedTxn: [{ TxnId: "123", TxnType: "Invoice" }] }]);
    expect(paymentBody({ customerId: "1", invoiceId: "2", amountCents: 100, date: "2026-01-01", reference: "", number: "F-1" }).PaymentRefNum).toBeUndefined();
    expect(paymentBody({ customerId: "1", invoiceId: "2", amountCents: 100, date: "2026-01-01", reference: "x".repeat(40), number: "F-1" }).PaymentRefNum).toHaveLength(21);
  });

  it("gives a payment the same request id every time, and another id for other content", () => {
    const b = paymentBody({ customerId: "58", invoiceId: "123", amountCents: 4050, date: "2026-12-01", reference: "", number: "F-100" });
    expect(requestIdFor("payment", "p1", b)).toBe(requestIdFor("payment", "p1", { ...b }));
    expect(requestIdFor("payment", "p1", b)).not.toBe(requestIdFor("payment", "p2", b));
    expect(requestIdFor("payment", "p1", b)).not.toBe(requestIdFor("invoice", "p1", b));
  });

  it("reads the settings with their defaults", () => {
    expect(parseSettings({})).toEqual({ defaultItemId: "", adminFeeItemId: "", timeItemId: "", taxT1ItemId: "", taxT2ItemId: "", taxCodeId: "", exemptTaxCodeId: "", taxAuto: false, pushAt: "send", autoSync: false, sync: { customers: true, invoices: true, creditMemos: true, payments: true } });
    const s = parseSettings({ pushAt: "creation", syncPayments: "0", syncCustomers: "1", defaultItemId: " 12 ", autoSync: "1", taxAuto: "1" });
    expect(s).toMatchObject({ pushAt: "creation", defaultItemId: "12", autoSync: true, taxAuto: true, sync: { payments: false, customers: true, invoices: true } });
    expect(parseSettings({ pushAt: "whenever" }).pushAt).toBe("send");
  });

  it("tells our own document number from another customer's", () => {
    expect(docNumberState([], "58")).toEqual({ state: "free" });
    expect(docNumberState([{ Id: "9", CustomerRef: { value: "58" } }], "58")).toEqual({ state: "ours", id: "9" });
    expect(docNumberState([{ Id: "9", CustomerRef: { value: "59" } }], "58")).toEqual({ state: "taken" });
    expect(docNumberState([{ Id: "9", CustomerRef: { value: "59" } }, { Id: "10", CustomerRef: { value: "58" } }], "58")).toEqual({ state: "ours", id: "10" });
  });

  it("changes the customer fingerprint only when the contact data changes", () => {
    const c = { email: "a@x.ca", phone: "514-555-0100", address: "1 rue A", city: "Laval", province: "QC", postalCode: "H7A 1A1" };
    expect(customerHash(c)).toBe(customerHash({ ...c }));
    expect(customerHash(c)).not.toBe(customerHash({ ...c, email: "b@x.ca" }));
    expect(customerFields(c).BillAddr).toEqual({ Line1: "1 rue A", City: "Laval", CountrySubDivisionCode: "QC", PostalCode: "H7A 1A1" });
    expect(customerFields({ email: " " })).toEqual({});
  });
});
