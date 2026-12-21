import { beforeEach, describe, expect, it, vi } from "vitest";

const calls: { sql: string; params?: unknown[] }[] = [];
const audits: { action: string; opts: any }[] = [];
let clients: { id: string; name: string; billing_email: string; quickbooks_id: string }[] = [];
let qb: { Id: string; DisplayName: string; PrimaryEmailAddr?: { Address?: string } }[] = [];
let qbError: Error | null = null;
vi.mock("../apps/instance/src/db.ts", () => ({
  pool: { query: async (sql: string, params?: unknown[]) => { calls.push({ sql, params }); if (/^select/.test(sql)) { const ids = params?.[0] as string[] | undefined; return { rows: ids ? clients.filter((c) => ids.includes(c.id)) : clients }; } return { rows: [], rowCount: 1 }; } },
}));
vi.mock("../apps/instance/src/auth/access.ts", () => ({ audit: async (action: string, opts: unknown) => { audits.push({ action, opts }); } }));
vi.mock("../apps/instance/src/lib/quickbooks.ts", () => ({ allCustomerEmails: async () => { if (qbError) throw qbError; return qb; } }));

const { applyBillingEmails, billingEmailPlan, firstAddress, statusOf } = await import("../apps/instance/src/lib/qbBillingEmails.ts");
const writes = () => calls.filter((c) => /^update/.test(c.sql));

describe("billing email statuses", () => {
  it("same, new, different, missing, invalid", () => {
    expect(statusOf("A@x.com", "a@x.com", true).status).toBe("same");
    expect(statusOf("", "a@x.com", true).status).toBe("new");
    expect(statusOf("b@x.com", "a@x.com", true).status).toBe("different");
    expect(statusOf("b@x.com", "", true).status).toBe("missing_in_qb");
    expect(statusOf("b@x.com", "a@x.com", false).status).toBe("missing_in_qb");
    expect(statusOf("", "not an email", true).status).toBe("invalid");
  });
  it("keeps the first valid address and flags several", () => {
    expect(firstAddress("bad, a@x.com; b@x.com")).toEqual({ email: "a@x.com", multiple: true, valid: true });
  });
});

describe("applying billing emails", () => {
  beforeEach(() => {
    calls.length = 0; audits.length = 0; qbError = null;
    clients = [
      { id: "c1", name: "One", billing_email: "", quickbooks_id: "1" },
      { id: "c2", name: "Two", billing_email: "old@x.com", quickbooks_id: "2" },
      { id: "c3", name: "Three", billing_email: "", quickbooks_id: "3" },
      { id: "c4", name: "Four", billing_email: "", quickbooks_id: "4" },
    ];
    qb = [
      { Id: "1", DisplayName: "One", PrimaryEmailAddr: { Address: "one@x.com" } },
      { Id: "2", DisplayName: "Two", PrimaryEmailAddr: { Address: "two@x.com" } },
      { Id: "3", DisplayName: "Three", PrimaryEmailAddr: { Address: "garbage" } },
      { Id: "4", DisplayName: "Four", PrimaryEmailAddr: { Address: "four@x.com" } },
    ];
  });
  it("the plan reads and changes nothing", async () => {
    const { rows } = await billingEmailPlan();
    expect(rows.map((r) => r.status)).toEqual(["new", "different", "invalid", "new"]);
    expect(writes()).toHaveLength(0);
  });
  it("touches only the chosen clients and frees the billing contact", async () => {
    const r = await applyBillingEmails(["c1", "c2"], "u1");
    expect(r.applied).toBe(2);
    expect(writes()).toHaveLength(2);
    expect(writes().every((w) => /billing_contact_id = null/.test(w.sql))).toBe(true);
    expect(writes().map((w) => w.params?.[0]).sort()).toEqual(["c1", "c2"]);
    expect(writes().some((w) => w.params?.[0] === "c4")).toBe(false);
    expect(audits[0]?.action).toBe("quickbooks.billing_emails");
  });
  it("ignores an invalid address", async () => {
    const r = await applyBillingEmails(["c3"], null);
    expect(r.applied).toBe(0);
    expect(r.skipped[0]?.reason).toBe("invalid");
    expect(writes()).toHaveLength(0);
  });
  it("QuickBooks not connected: error, nothing changed", async () => {
    qbError = Object.assign(new Error("x"), { code: "quickbooks_not_connected" });
    await expect(applyBillingEmails(["c1"], null)).rejects.toMatchObject({ code: "quickbooks_not_connected" });
    expect(writes()).toHaveLength(0);
    expect(audits).toHaveLength(0);
  });
  it("disabled in demo: the error passes through, nothing changed", async () => {
    qbError = Object.assign(new Error("x"), { code: "disabled_in_demo" });
    await expect(billingEmailPlan()).rejects.toMatchObject({ code: "disabled_in_demo" });
    await expect(applyBillingEmails(["c1"], null)).rejects.toMatchObject({ code: "disabled_in_demo" });
    expect(writes()).toHaveLength(0);
  });
});
