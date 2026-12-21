import { describe, expect, it } from "vitest";
import { adminFeeAmount, markupLines, markupPrice, DEFAULT_ADMIN_FEE, adminFeeDescription, computeInvoice, computeWithAdminFee, DEFAULT_RATES } from "../packages/shared/src/billing.ts";
import { buildInvoiceLines, hoursGap, lineAmount, planLineEdit, taskLineDescription, type ItemForLine } from "../apps/instance/src/lib/invoiceLines.ts";
import { pickHourlyRate } from "../apps/instance/src/lib/hourlyRate.ts";

const t = (id: string, o: Partial<ItemForLine> = {}): ItemForLine => ({ id, source: "time", description: "", quantity: 1, unitPrice: 100, taxable: true, workDate: "2026-12-01", taskId: "T1", taskNumber: 12, taskTitle: "Bilan 2025", ...o });

describe("one line per task (lot B #13)", () => {
  it("groups time items of a task by rate: quantity is the sum, amount is quantity x rate", () => {
    const lines = buildInvoiceLines([t("a", { quantity: 1.25, description: "Appels" }), t("b", { quantity: 0.5, description: "Courriels", workDate: "2026-12-02" }), t("c", { quantity: 2, description: "Appels", workDate: "2026-12-03" })]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ description: "#12 Bilan 2025", quantity: 3.75, unitPrice: 100, billingItemIds: ["a", "b", "c"] });
    expect(computeInvoice([lines[0]!], DEFAULT_RATES).lines[0]!.amount).toBe(375);
  });
  it("two rates on the same task make two lines", () => {
    const lines = buildInvoiceLines([t("a"), t("b", { unitPrice: 120 })]);
    expect(lines.map((l) => l.unitPrice)).toEqual([100, 120]);
  });
  it("different tasks stay apart; items without a task keep one line each", () => {
    const lines = buildInvoiceLines([t("a"), t("b", { taskId: "T2", taskNumber: 13, taskTitle: "TPS" }), t("m", { source: "manual", taskId: null, description: "Frais", workDate: null }), t("n", { source: "time", taskId: null, description: "Réunion", workDate: "2026-12-04" })]);
    expect(lines).toHaveLength(4);
    expect(lines[0]!.description.startsWith("#12 ")).toBe(true);
    expect(lines.find((l) => l.billingItemIds[0] === "n")!.description).toBe("Réunion (2026-12-04)");
  });
  it("writes the task number and title only, never the entry descriptions", () => {
    expect(taskLineDescription(7, "Titre")).toBe("#7 Titre");
    expect(taskLineDescription(null, " Titre ")).toBe("Titre");
    const lines = buildInvoiceLines([t("late", { description: "tard", workDate: "2026-12-09" }), t("early", { description: "tôt", workDate: "2026-12-01" })]);
    expect(lines).toHaveLength(1);
    expect(lines[0]!.description).toBe("#12 Bilan 2025");
    expect(lines[0]!.description).not.toMatch(/tôt|tard/);
  });
  it("rounds the summed hours to two decimals", () => {
    expect(buildInvoiceLines([t("a", { quantity: 0.33 }), t("b", { quantity: 0.33 }), t("c", { quantity: 0.34 })])[0]!.quantity).toBe(1);
  });
});

describe("administration fee (lot B #9)", () => {
  it("is percent x the sum of the other line amounts, taxed like a line", () => {
    const r = computeWithAdminFee([{ quantity: 2, unitPrice: 100, taxable: true }, { quantity: 1, unitPrice: 50, taxable: false }], DEFAULT_RATES, 5);
    expect(r.fee).toBe(12.5);
    expect(r.subtotal).toBe(262.5);
    expect(r.gst).toBe(10.63); // (200 + 12.5) x 5 %
    expect(r.qst).toBe(21.2); // 212.5 x 9.975 %
    expect(r.total).toBe(294.33);
    expect(r.lines.at(-1)).toMatchObject({ quantity: 1, unitPrice: 12.5, amount: 12.5, taxable: true });
  });
  it("rounds to the cent and adds nothing when off, zero or empty", () => {
    expect(adminFeeAmount([33.33], 5)).toBe(1.67);
    expect(adminFeeAmount([0.1, 0.2], 5)).toBe(0.02);
    expect(computeWithAdminFee([{ quantity: 1, unitPrice: 100, taxable: true }], DEFAULT_RATES, null).fee).toBe(0);
    expect(computeWithAdminFee([{ quantity: 1, unitPrice: 100, taxable: true }], DEFAULT_RATES, 0).feeLine).toBeNull();
    expect(computeWithAdminFee([], DEFAULT_RATES, 5).total).toBe(0);
  });
  it("is named with the percent written the fr-CA way", () => {
    expect(adminFeeDescription(5)).toBe("Frais d'administration (5 %)");
    expect(adminFeeDescription(2.5)).toBe("Frais d'administration (2,5 %)");
  });
  it("a line amount typed by hand wins over quantity x price", () => {
    expect(computeInvoice([{ quantity: 2, unitPrice: 100, taxable: true, amount: 150 }], DEFAULT_RATES).subtotal).toBe(150);
    expect(lineAmount(3, 10.005)).toBe(30.02);
    expect(lineAmount(3, 10, 25)).toBe(25);
  });
});

describe("hourly rate priority with a task rate (lot B #11)", () => {
  it("task beats contract, client and default; 0 on a task counts", () => {
    expect(pickHourlyRate({ task: 140, contract: 120, client: 90, firm: 80 })).toEqual({ rate: 140, source: "task" });
    expect(pickHourlyRate({ task: 0, contract: 120 })).toEqual({ rate: 0, source: "task" });
    expect(pickHourlyRate({ task: null, contract: 120, client: 90 })).toEqual({ rate: 120, source: "contract" });
  });
});

describe("editing or deleting a draft releases the work (lot B #12, #14)", () => {
  const existing = [{ id: "L1", itemIds: ["a", "b"] }, { id: "L2", itemIds: ["c"] }, { id: "L3", itemIds: [] }];
  it("a removed line releases its items, a kept line keeps them", () => {
    const p = planLineEdit(existing, ["L1", "L3"]);
    expect(p.release).toEqual(["c"]);
    expect(p.keep.get("L1")).toEqual(["a", "b"]);
    expect(p.keep.has("L2")).toBe(false);
  });
  it("no line kept (a new set of lines) releases everything; unknown ids change nothing", () => {
    expect(planLineEdit(existing, []).release.sort()).toEqual(["a", "b", "c"]);
    expect(planLineEdit(existing, ["L1", "L2", "L3", "ghost"]).release).toEqual([]);
  });
  it("hours worked against hours billed", () => {
    expect(hoursGap(3.5, 4)).toEqual({ worked: 3.5, billed: 4, gap: 0.5 });
    expect(hoursGap(null, 4)).toBeNull();
  });
});

describe("administration fee included in the rates (default mode)", () => {
  it("defaults to the included mode", () => { expect(DEFAULT_ADMIN_FEE.mode).toBe("included"); });
  it("raises a 100 $ line to 105 $, no fee line, taxes on 105", () => {
    const lines = markupLines([{ quantity: 1, unitPrice: 100, taxable: true }], 5);
    expect(lines[0]!.unitPrice).toBe(105);
    const r = computeWithAdminFee(lines, DEFAULT_RATES, null);
    expect(r.feeLine).toBeNull();
    expect(r.lines).toHaveLength(1);
    expect(r.subtotal).toBe(105);
    expect(r.gst).toBe(5.25);
    expect(r.qst).toBe(10.47); // 105 x 9.975 %
  });
  it("same total as the separate line, to the rounding", () => {
    const base = [{ quantity: 2, unitPrice: 100, taxable: true }, { quantity: 1, unitPrice: 50, taxable: true }]; // (old mode taxed the fee even on non-taxable lines; included mode keeps a non-taxable line non-taxable)
    const sep = computeWithAdminFee(base, DEFAULT_RATES, 5);
    const inc = computeWithAdminFee(markupLines(base, 5), DEFAULT_RATES, null);
    expect(inc.total).toBe(sep.total);
    // odd rates can differ by a few cents: each unit price is rounded, then the amount
    const odd = [{ quantity: 1.5, unitPrice: 97.33, taxable: true }];
    expect(Math.abs(computeWithAdminFee(markupLines(odd, 5), DEFAULT_RATES, null).total - computeWithAdminFee(odd, DEFAULT_RATES, 5).total)).toBeLessThanOrEqual(0.05);
  });
  it("an exempted invoice (no percent) keeps its price; rounding to the cent", () => {
    expect(markupLines([{ unitPrice: 100 }], 0)[0]!.unitPrice).toBe(100);
    expect(markupPrice(33.33, 5)).toBe(35);
    expect(markupPrice(0.1, 5)).toBe(0.11);
  });
  it("is applied once by the caller: marking up never mutates its input and a final price is not re-marked by the compute", () => {
    const src = [{ quantity: 1, unitPrice: 100, taxable: true }];
    const once = markupLines(src, 5);
    expect(src[0]!.unitPrice).toBe(100);
    expect(computeWithAdminFee(once, DEFAULT_RATES, null).lines[0]!.unitPrice).toBe(105); // recomputing a draft's lines: still 105
  });
});

describe("grouped time lines (default)", () => {
  const g = (items: ItemForLine[]) => buildInvoiceLines(items, "grouped");
  it("3 tasks, same rate: one line with the total hours and the 3 titles, covering all items", () => {
    const lines = g([t("a", { quantity: 1.5, taskId: "T1", taskTitle: "Tenue de livres – mars" }), t("b", { quantity: 2.75, taskId: "T2", taskTitle: "TPS/TVQ T1", workDate: "2026-12-02" }), t("c", { quantity: 2, taskId: "T3", taskTitle: "Paie décembre", workDate: "2026-12-03" })]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ description: "Services professionnels · Tâches : Tenue de livres – mars, TPS/TVQ T1, Paie décembre", quantity: 6.25, unitPrice: 100, unit: "h", billingItemIds: ["a", "b", "c"] });
  });
  it("titles are distinct and chronological; no employee or date detail", () => {
    const l = g([t("late", { taskTitle: "B", workDate: "2026-12-09" }), t("early", { taskTitle: "A", workDate: "2026-12-01" }), t("again", { taskTitle: "A", workDate: "2026-12-10" })])[0]!;
    expect(l.description).toBe("Services professionnels · Tâches : A, B");
  });
  it("two rates make two lines", () => {
    expect(g([t("a"), t("b", { unitPrice: 120, taskId: "T2" })]).map((l) => l.unitPrice)).toEqual([100, 120]);
  });
  it("contract and manual items stay separate and detailed", () => {
    const lines = g([t("a"), t("m", { source: "manual", taskId: null, description: "Frais", workDate: null }), t("k", { source: "contract", taskId: null, description: "Mensuel", contractName: "Tenue", workDate: "2026-12-05" })]);
    expect(lines).toHaveLength(3);
    expect(lines[0]!.billingItemIds).toEqual(["a"]);
    expect(lines.map((l) => l.description)).toContain("Tenue · Mensuel (2026-12-05)");
  });
  it("time without a task joins the line; no titles gives the label alone; long lists are cut cleanly", () => {
    expect(g([t("n", { taskId: null, taskTitle: null })])[0]!.description).toBe("Services professionnels");
    const many = Array.from({ length: 60 }, (_, i) => t(`x${i}`, { taskId: `T${i}`, taskTitle: `Tâche numéro ${i}` }));
    const d = g(many)[0]!.description;
    expect(d.length).toBeLessThanOrEqual(500);
    expect(d).toMatch(/ … \+\d+$/);
  });
  it("detailed mode is unchanged (one line per task)", () => {
    expect(buildInvoiceLines([t("a"), t("b", { taskId: "T2", taskTitle: "TPS" })], "detailed")).toHaveLength(2);
  });
  it("included fee is applied once on the grouped unit price", () => {
    const l = markupLines(g([t("a", { quantity: 1.5 }), t("b", { quantity: 2.75 }), t("c", { quantity: 2 })]), 5);
    expect(l).toHaveLength(1);
    expect(l[0]!.unitPrice).toBe(105);
    expect(computeInvoice(l, DEFAULT_RATES).subtotal).toBe(656.25);
  });
});
