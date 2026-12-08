import { describe, expect, test } from "vitest";
import {
  approvalOutcome, autoApproves, canEdit, canonicalJson, confirmationText, deviceLabel, eventHash, formatMoney, GENESIS_HASH, nextStatus, sniffFile, spFileName, spFolder,
  spSafe, statusAfterEdit, validateApproval, verifyChain, type EventFields,
} from "../apps/instance/src/lib/bills.ts";

describe("transitions", () => {
  test("entry submits, approver decides, staff processes", () => {
    expect(nextStatus("submit", "draft", "entry")).toBe("submitted");
    expect(nextStatus("submit", "returned", "entry")).toBe("submitted");
    expect(nextStatus("submit", "submitted", "entry")).toBeNull();
    expect(nextStatus("approve", "submitted", "entry")).toBeNull();
    expect(nextStatus("approve", "submitted", "approver")).toBe("approved");
    expect(nextStatus("approve", "to_fix", "approver")).toBe("approved");
    expect(nextStatus("approve", "draft", "approver")).toBeNull();
    expect(nextStatus("refuse", "submitted", "approver")).toBe("refused");
    expect(nextStatus("return", "submitted", "approver")).toBe("returned");
    expect(nextStatus("approve", "refused", "approver")).toBeNull();
    expect(nextStatus("processing", "approved", "staff")).toBe("processing");
    expect(nextStatus("processing", "approved", "approver")).toBeNull();
    expect(nextStatus("filed", "processing", "staff")).toBe("filed");
    expect(nextStatus("filed", "submitted", "staff")).toBeNull();
    expect(nextStatus("to_fix", "processing", "staff")).toBe("to_fix");
    expect(nextStatus("to_fix", "filed", "staff")).toBeNull();
  });
  test("who can edit, and the fall back to submitted", () => {
    expect(canEdit("entry", "draft")).toBe(true);
    expect(canEdit("entry", "submitted")).toBe(false);
    expect(canEdit("entry", "approved")).toBe(false);
    expect(canEdit("approver", "approved")).toBe(true);
    expect(canEdit("approver", "processing")).toBe(false);
    expect(canEdit("approver", "filed")).toBe(false);
    expect(canEdit("staff", "draft")).toBe(false);
    expect(statusAfterEdit("approved")).toBe("submitted");
    expect(statusAfterEdit("awaiting_second")).toBe("submitted");
    expect(statusAfterEdit("draft")).toBe("draft");
    expect(statusAfterEdit("to_fix")).toBe("to_fix");
  });
  test("settings: auto approval, self approval, second approval", () => {
    const s = { autoApproveBelow: 5000, secondApprovalAbove: 100000, allowSelfApproval: false, authorizePayment: false };
    expect(autoApproves(s, 4999)).toBe(true);
    expect(autoApproves(s, 5000)).toBe(false);
    expect(autoApproves(s, null)).toBe(false);
    expect(autoApproves({ ...s, autoApproveBelow: 0 }, 1)).toBe(false);
    const bill = { status: "submitted" as const, totalCents: 20000, createdBy: "u1", approvedBy: null };
    expect(approvalOutcome(s, bill, "u1")).toEqual({ error: "self_approval_forbidden" });
    expect(approvalOutcome({ ...s, allowSelfApproval: true }, bill, "u1")).toEqual({ status: "approved", second: false });
    const big = { ...bill, totalCents: 100001 };
    expect(approvalOutcome(s, big, "u2")).toEqual({ status: "awaiting_second", second: false });
    expect(approvalOutcome(s, { ...big, status: "awaiting_second", approvedBy: "u2" }, "u2")).toEqual({ error: "second_approver_must_differ" });
    expect(approvalOutcome(s, { ...big, status: "awaiting_second", approvedBy: "u2" }, "u3")).toEqual({ status: "approved", second: true });
    expect(approvalOutcome({ ...s, secondApprovalAbove: null }, big, "u2")).toEqual({ status: "approved", second: false });
  });
});

describe("validateApproval", () => {
  const bill = { vendor: "Telus", number: "F1", billDate: "2026-11-14", totalCents: 10000 };
  const allowed = new Set(["c1:a1", "c2:a2"]);
  test("a complete bill passes", () => {
    expect(validateApproval(bill, [{ centreId: "c1", accountId: "a1", amountCents: 6000 }, { centreId: "c2", accountId: "a2", amountCents: 4000 }], allowed, 1)).toEqual([]);
  });
  test("missing fields and files", () => {
    expect(validateApproval({ vendor: " ", number: null, billDate: null, totalCents: null }, [], allowed, 0)).toEqual(
      ["vendor_required", "number_required", "date_required", "total_required", "file_required", "lines_required"]);
  });
  test("lines need centre and account, allowed together, summing to the total", () => {
    expect(validateApproval(bill, [{ centreId: "c1", accountId: "a2", amountCents: 10000 }], allowed, 1)).toEqual(["line_account_not_allowed"]);
    expect(validateApproval(bill, [{ centreId: null, accountId: "a1", amountCents: 10000 }], allowed, 1)).toEqual(["line_centre_required"]);
    expect(validateApproval(bill, [{ centreId: "c1", accountId: null, amountCents: 10000 }], allowed, 1)).toEqual(["line_account_required"]);
    expect(validateApproval(bill, [{ centreId: "c1", accountId: "a1", amountCents: 9999 }], allowed, 1)).toEqual(["lines_sum_mismatch"]);
    expect(validateApproval(bill, [{ centreId: "c1", accountId: "a1", amountCents: 0 }], allowed, 1)).toContain("line_amount_invalid");
  });
});

describe("texts", () => {
  test("money format", () => {
    expect(formatMoney(123456)).toBe("1 234,56 $");
    expect(formatMoney(5)).toBe("0,05 $");
    expect(formatMoney(100000000)).toBe("1 000 000,00 $");
  });
  test("confirmation text", () => {
    const t = confirmationText({ totalCents: 123456, authorizePayment: false });
    expect(t).toContain("1 234,56 $");
    expect(t).not.toContain("payer");
    expect(confirmationText({ totalCents: 123456, authorizePayment: true, firm: "Cabinet X" })).toMatch(/Cabinet X.*payer/);
  });
  test("device label", () => {
    expect(deviceLabel("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1")).toBe("iPhone – Safari");
    expect(deviceLabel("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36")).toBe("Windows – Chrome");
    expect(deviceLabel("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36 Edg/120.0")).toBe("Windows – Edge");
    expect(deviceLabel("Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36")).toBe("Android – Chrome");
    expect(deviceLabel("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15")).toBe("Mac – Safari");
    expect(deviceLabel("Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:120.0) Gecko/20100101 Firefox/120.0")).toBe("Mac – Firefox");
    expect(deviceLabel("")).toBe("Inconnu");
  });
});

describe("hash chain", () => {
  const ev = (n: number, over: Partial<EventFields> = {}): EventFields => ({
    billId: "b1", at: `2026-11-14T10:00:0${n}.000Z`, userId: "u1", userName: "Marie", userEmail: "m@x.ca", role: "approver", action: "approve", comment: null,
    ip: "1.2.3.4", userAgent: "ua", device: "Mac – Safari", mfa: true, snapshot: { lines: [{ b: 1, a: 2 }], total: 10 }, confirmation: "ok", ...over,
  });
  const build = (n: number) => {
    const rows: { id: number; prevHash: string; hash: string; fields: EventFields }[] = [];
    let prev = GENESIS_HASH;
    for (let i = 1; i <= n; i++) { const f = ev(i); const h = eventHash(prev, f); rows.push({ id: i, prevHash: prev, hash: h, fields: f }); prev = h; }
    return rows;
  };
  test("canonical json ignores key order and undefined", () => {
    expect(canonicalJson({ b: 1, a: { d: 1, c: undefined } })).toBe(canonicalJson({ a: { d: 1 }, b: 1 }));
  });
  test("an intact chain verifies", () => { expect(verifyChain(build(3))).toEqual({ ok: true, brokenAt: null }); });
  test("a changed field, a removed event or a swapped order breaks it", () => {
    const rows = build(3);
    expect(verifyChain(rows.map((r) => (r.id === 2 ? { ...r, fields: { ...r.fields, snapshot: { total: 11 } } } : r)))).toEqual({ ok: false, brokenAt: 2 });
    expect(verifyChain([rows[0]!, rows[2]!]).ok).toBe(false);
    expect(verifyChain([rows[1]!, rows[0]!, rows[2]!]).ok).toBe(false);
  });
});

describe("files and SharePoint names", () => {
  test("magic bytes", () => {
    expect(sniffFile(Buffer.from("%PDF-1.7 abc"))?.ext).toBe("pdf");
    expect(sniffFile(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))?.mime).toBe("image/jpeg");
    expect(sniffFile(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d]))?.ext).toBe("png");
    expect(sniffFile(Buffer.from("<html><script>"))).toBeNull();
    expect(sniffFile(Buffer.from("PK\u0003\u0004"))).toBeNull();
  });
  test("forbidden characters are removed", () => {
    expect(spSafe('Tel"us*: <A>?/B\\C|')).not.toMatch(/["*:<>?/\\|]/);
    expect(spSafe("  ..nom.. ")).toBe("nom");
  });
  test("file name and folder", () => {
    expect(spFileName({ billDate: "2026-11-14", vendor: "Telus", number: "F12345", totalCents: 123456, ext: "PDF" })).toBe("2026-11-14 – Telus – F12345 – 1 234,56 $.pdf");
    expect(spFileName({ billDate: "2026-11-14", vendor: "A/B: C", number: "1", totalCents: 100, ext: "jpg", index: 1 })).toBe("2026-11-14 – A-B- C – 1 – 1,00 $ (2).jpg");
    expect(spFolder("2026-11-14")).toBe("Factures fournisseurs/2026/11 – Novembre");
    expect(spFolder("2026-02-01")).toBe("Factures fournisseurs/2026/02 – Février");
  });
});
