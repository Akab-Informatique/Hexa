import { beforeEach, describe, expect, it, vi } from "vitest";

const calls: { sql: string; params?: unknown[] }[] = [];
vi.mock("../apps/instance/src/db.ts", () => ({ pool: { query: async (sql: string, params?: unknown[]) => { calls.push({ sql, params }); return { rows: [], rowCount: 0 }; } } }));
vi.mock("../apps/instance/src/auth/access.ts", () => ({ audit: async () => {} }));
vi.mock("../apps/instance/src/routes/accounting.ts", () => ({ settings: async () => ({}) }));
vi.mock("../apps/instance/src/lib/quickbooks.ts", () => ({ qbConn: async () => ({ connected: true, needsReauth: false }), qbSettings: async () => ({ sync: { invoices: true, creditMemos: true, payments: false }, pushAt: "send" }) }));
vi.mock("../apps/instance/src/lib/services.ts", () => ({ ServiceError: class extends Error {}, loadIntegration: async () => ({ config: { connectedAt: "2026-01-01" } }) }));

const { retryPendingSyncs } = await import("../apps/instance/src/lib/qbSync.ts");

describe("automatic retry skips documents that vanished from QuickBooks", () => {
  beforeEach(() => { calls.length = 0; });
  it("invoice and credit note queries exclude qb_missing (manual Retry only)", async () => {
    await retryPendingSyncs();
    const inv = calls.find((c) => /from invoices where/.test(c.sql));
    const cn = calls.find((c) => /from credit_notes where/.test(c.sql));
    expect(inv?.sql).toMatch(/quickbooks_error not like 'qb_missing%'/);
    expect(cn?.sql).toMatch(/quickbooks_error not like 'qb_missing%'/);
  });
});
