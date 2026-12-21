import { describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { advancePastTaken, allocateNumber } from "../apps/instance/src/lib/numberingDb.ts";
import { maxNumberOf, skipNumbersTakenInQb } from "../apps/instance/src/lib/qbNumber.ts";
import { ServiceError } from "../apps/instance/src/lib/services.ts";

async function setup() {
  const p = new PGlite();
  await p.exec(`create sequence invoice_number_seq; create sequence credit_note_seq;
    create table invoices (number text unique); create table credit_notes (number text unique);`);
  const wrap = { query: async (sql: string, params?: unknown[]) => { const r = await p.query(sql, params as never[]); return { rows: r.rows as any[], rowCount: r.affectedRows ?? r.rows.length }; } };
  const pg = { connect: async () => ({ ...wrap, release() {} }) };
  return { p, wrap, pg };
}
const taken = (set: string[], calls: string[] = []) => async (n: string) => { calls.push(n); return set.includes(n); };
const online = async () => true;

describe("number check against QuickBooks", () => {
  it("keeps a free number", async () => {
    const { wrap, pg } = await setup();
    const calls: string[] = [];
    expect(await advancePastTaken("invoice", "", 0, taken([], calls), pg)).toEqual([]);
    expect(calls).toEqual(["1"]);
    expect(await allocateNumber(wrap, "invoice", "", 0)).toBe("1");
  });
  it("skips a taken number to the next", async () => {
    const { wrap, pg } = await setup();
    expect(await advancePastTaken("invoice", "F-", 4, taken(["F-0001"]), pg)).toEqual(["F-0001"]);
    expect(await allocateNumber(wrap, "invoice", "F-", 4)).toBe("F-0002");
  });
  it("jumps over several taken numbers in a row to the first free one, never back", async () => {
    const { wrap, pg } = await setup();
    await advancePastTaken("invoice", "", 0, taken(["1", "2", "3"]), pg);
    expect(await allocateNumber(wrap, "invoice", "", 0)).toBe("4");
    await advancePastTaken("invoice", "", 0, taken([]), pg); // nothing taken: no movement
    expect(await allocateNumber(wrap, "invoice", "", 0)).toBe("5");
  });
  it("credit notes use their own sequence", async () => {
    const { wrap, pg } = await setup();
    expect(await skipNumbersTakenInQb("credit", "NC-", 0, taken(["NC-1", "NC-2"]), online, pg)).toEqual({ checked: true, skipped: ["NC-1", "NC-2"] });
    expect(await allocateNumber(wrap, "credit", "NC-", 0)).toBe("NC-3");
    expect(await allocateNumber(wrap, "invoice", "", 0)).toBe("1");
  });
  it("gives a clear error after too many taken numbers", async () => {
    const { pg } = await setup();
    await expect(advancePastTaken("invoice", "", 0, async () => true, pg)).rejects.toMatchObject({ code: "number_all_taken_in_qb" });
  });
  it("QuickBooks not connected: no call, local number", async () => {
    const { wrap, pg } = await setup();
    const check = vi.fn(async () => true);
    expect(await skipNumbersTakenInQb("invoice", "", 0, check, async () => false, pg)).toEqual({ checked: false, skipped: [] });
    expect(check).not.toHaveBeenCalled();
    expect(await allocateNumber(wrap, "invoice", "", 0)).toBe("1");
  });
  it("QuickBooks in error: never blocks, warns", async () => {
    const { wrap, pg } = await setup();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const r = await skipNumbersTakenInQb("invoice", "", 0, async () => { throw new ServiceError(504, "service_unreachable"); }, online, pg);
    expect(r).toEqual({ checked: false, skipped: [] });
    expect(warn).toHaveBeenCalled();
    expect(await allocateNumber(wrap, "invoice", "", 0)).toBe("1");
    warn.mockRestore();
  });
  it("finds the highest numeric number with the same prefix", () => {
    expect(maxNumberOf(["1724", "1726", "1725", "x9", undefined, "F-1800", "17a"], "")).toBe(1726);
    expect(maxNumberOf(["F-0012", "F-0100", "1900", "F-x"], "F-")).toBe(100);
    expect(maxNumberOf([], "")).toBe(0);
  });
});
