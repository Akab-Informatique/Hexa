import { beforeEach, describe, expect, it, vi } from "vitest";

let rows: any[] = [];
let conn: { connected: boolean; needsReauth: boolean } | null = { connected: true, needsReauth: false };
let qbDoc: any = null; // what QuickBooks answers on GET (null = not found)
let resendImpl: () => Promise<any> = async () => ({ ok: true, quickbooksId: "Q9" });
const updates: { sql: string; params?: unknown[] }[] = [];
let resent = 0;
vi.mock("../apps/instance/src/db.ts", () => ({ pool: { query: async (sql: string, params?: unknown[]) => {
  if (/^\s*select id, number/.test(sql)) return { rows };
  if (/select total, quickbooks_error from/.test(sql)) return { rows: [{ total: 100, quickbooks_error: "" }] };
  updates.push({ sql, params }); return { rows: [], rowCount: 1 };
} } }));
vi.mock("../apps/instance/src/lib/services.ts", () => ({ ServiceError: class extends Error { constructor(public status: number, public code: string, public detail?: string) { super(code); } } }));
vi.mock("../apps/instance/src/lib/quickbooks.ts", () => ({
  qbConn: async () => conn, qbSettings: async () => ({ sync: { invoices: true, creditMemos: true } }),
  qbo: async () => { if (!qbDoc) { const { ServiceError } = await import("../apps/instance/src/lib/services.ts"); throw new ServiceError(404, "not_found"); } return { Invoice: qbDoc, CreditMemo: qbDoc }; },
}));
vi.mock("../apps/instance/src/lib/qbSync.ts", () => ({ syncInvoice: async () => { resent++; return resendImpl(); }, syncCreditNote: async () => { resent++; return resendImpl(); } }));

const { syncBatch } = await import("../apps/instance/src/lib/qbVerify.ts");
const { ServiceError } = await import("../apps/instance/src/lib/services.ts");
const ID = "11111111-1111-1111-1111-111111111111";

describe("QuickBooks Sync button (batch)", () => {
  beforeEach(() => { updates.length = 0; resent = 0; conn = { connected: true, needsReauth: false }; qbDoc = { DocNumber: "1727", TotalAmt: 100 }; resendImpl = async () => ({ ok: true, quickbooksId: "Q9" }); rows = [{ id: ID, number: "1727", status: "sent", total: 100, quickbooks_id: "Q1", quickbooks_error: "" }]; });

  it("already synced and found: synced, nothing is sent", async () => {
    const r = (await syncBatch("invoice", [ID], null)).results[0]!;
    expect(r).toMatchObject({ status: "synced", quickbooksId: "Q1", quickbooksNumber: "1727" });
    expect(r.totalDiff).toBeUndefined();
    expect(resent).toBe(0);
  });
  it("in error and sent again with success: synced (the service clears the stored error)", async () => {
    rows = [{ ...rows[0], quickbooks_id: null, quickbooks_error: "qb_validation" }];
    const r = (await syncBatch("invoice", [ID], null)).results[0]!;
    expect(r).toMatchObject({ status: "synced", quickbooksId: "Q9", resent: true });
    expect(resent).toBe(1);
  });
  it("resend that fails: error with the message", async () => {
    rows = [{ ...rows[0], quickbooks_id: null }];
    resendImpl = async () => { throw new ServiceError(422, "qb_validation", "Bad line"); };
    const r = (await syncBatch("invoice", [ID], null)).results[0]!;
    expect(r).toMatchObject({ status: "error", code: "qb_validation", detail: "Bad line" });
    expect(r.message?.fr).toMatch(/refusé/);
  });
  it("QuickBooks not connected: off", async () => {
    conn = { connected: false, needsReauth: false };
    expect((await syncBatch("invoice", [ID], null)).results[0]!.status).toBe("off");
    expect(resent).toBe(0);
  });
  it("demo mode (client throws disabled_in_demo): readable error", async () => {
    rows = [{ ...rows[0], quickbooks_id: null }];
    resendImpl = async () => { throw new ServiceError(403, "disabled_in_demo"); };
    expect((await syncBatch("invoice", [ID], null)).results[0]).toMatchObject({ status: "error", code: "disabled_in_demo" });
  });
  it("total differing in QuickBooks is reported, link kept", async () => {
    qbDoc = { DocNumber: "1727", TotalAmt: 90 };
    const r = (await syncBatch("invoice", [ID], null)).results[0]!;
    expect(r).toMatchObject({ status: "synced", code: "total_mismatch", totalDiff: { quickbooks: 90, portal: 100 } });
  });
  it("document gone from QuickBooks: error qb_missing, recreated only on explicit retry", async () => {
    qbDoc = null;
    expect((await syncBatch("invoice", [ID], null)).results[0]).toMatchObject({ status: "error", code: "qb_missing" });
    expect(resent).toBe(0);
    expect((await syncBatch("invoice", [ID], null, true)).results[0]).toMatchObject({ status: "synced", resent: true });
    expect(resent).toBe(1);
  });
  it("different number in QuickBooks: error", async () => {
    qbDoc = { DocNumber: "1800", TotalAmt: 100 };
    expect((await syncBatch("invoice", [ID], null)).results[0]).toMatchObject({ status: "error", code: "number_mismatch" });
  });
  it("drafts stay pending", async () => {
    rows = [{ ...rows[0], status: "draft", quickbooks_id: null }];
    expect((await syncBatch("invoice", [ID], null)).results[0]!.status).toBe("pending");
  });
});
