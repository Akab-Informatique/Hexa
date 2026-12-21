import { beforeEach, describe, expect, it, vi } from "vitest";

const calls: { sql: string; params?: unknown[] }[] = [];
let conn: { connected: boolean; needsReauth: boolean } | null = null;
let sync = { invoices: true, creditMemos: true };
vi.mock("../apps/instance/src/db.ts", () => ({ pool: { query: async (sql: string, params?: unknown[]) => { calls.push({ sql, params }); return { rows: [], rowCount: 1 }; } } }));
vi.mock("../apps/instance/src/auth/access.ts", () => ({ audit: async () => {} }));
vi.mock("../apps/instance/src/routes/accounting.ts", () => ({ settings: async () => ({}) }));
vi.mock("../apps/instance/src/lib/quickbooks.ts", () => ({ qbConn: async () => conn, qbSettings: async () => ({ sync }) }));
vi.mock("../apps/instance/src/lib/services.ts", () => ({ ServiceError: class extends Error {}, loadIntegration: async () => ({}) }));

const { autoSyncCreditNote, autoSyncInvoice } = await import("../apps/instance/src/lib/qbSync.ts");

describe("QuickBooks asks to reconnect (e.g. the number check saw the token refused)", () => {
  beforeEach(() => { calls.length = 0; conn = { connected: true, needsReauth: true }; sync = { invoices: true, creditMemos: true }; });
  it("a credit note is issued with the error stored, so Retry works after reconnecting", async () => {
    expect(await autoSyncCreditNote("cn1", null)).toBe("error");
    expect(calls.some((c) => /update credit_notes set quickbooks_error = 'qb_reauth'/.test(c.sql) && c.params?.[0] === "cn1")).toBe(true);
  });
  it("same for an invoice", async () => {
    expect(await autoSyncInvoice("inv1", null)).toBe("error");
    expect(calls.some((c) => /update invoices set quickbooks_error = 'qb_reauth'/.test(c.sql))).toBe(true);
  });
  it("nothing stored when that sync is switched off or QuickBooks is not connected", async () => {
    sync = { invoices: false, creditMemos: false };
    expect(await autoSyncInvoice("inv1", null)).toBe("off");
    conn = { connected: false, needsReauth: false };
    sync = { invoices: true, creditMemos: true };
    expect(await autoSyncCreditNote("cn1", null)).toBe("off");
    expect(calls).toHaveLength(0);
  });
});
