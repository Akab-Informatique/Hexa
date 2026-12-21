import { roundCents } from "@hexa/shared/billing";

// Pure rules to turn approved billing items into invoice lines, and to follow the items of lines being edited.

/** An approved billing item with what its line needs. Task fields are set for time worked on a task. */
export interface ItemForLine {
  id: string; source?: string; description: string; quantity: number; unitPrice: number; taxable: boolean; workDate?: string | null; contractName?: string | null;
  taskId?: string | null; taskNumber?: number | null; taskTitle?: string | null;
}
export interface BuiltLine { description: string; quantity: number; unitPrice: number; taxable: boolean; billingItemIds: string[]; unit?: "h" | "" }

const day = (d?: string | null) => (d ? String(d).slice(0, 10) : "");
const round2 = (n: number) => Math.round(n * 100 + 1e-9) / 100;

/** One line per item, as before: « {contract} · {description} ({date}) ». */
export const singleLine = (it: ItemForLine): BuiltLine => ({
  description: `${it.contractName ? `${it.contractName} · ` : ""}${it.description}${it.workDate ? ` (${day(it.workDate)})` : ""}`,
  quantity: Number(it.quantity), unitPrice: Number(it.unitPrice), taxable: it.taxable !== false, billingItemIds: [it.id], unit: it.source === "time" ? "h" : "",
});

/** « #12 Title »: the task number and title only. Entry descriptions are never written on the invoice (a free note per line does that, see `note`). */
export function taskLineDescription(number: number | null | undefined, title: string): string {
  return `${number != null ? `#${number} ` : ""}${title.trim()}`.trim();
}

/**
 * Time items of a task are grouped by (task, unit price, taxable) into one line: quantity = total hours (2 decimals), amount = quantity x rate.
 * Items without a task (manual, contract, time without a task) stay one line each. Lines keep the order of their first item.
 */
export function buildInvoiceLines(items: ItemForLine[], mode: TimeLinesMode = "detailed"): BuiltLine[] {
  if (mode === "grouped") return buildGroupedLines(items);
  const sorted = [...items].sort((a, b) => (day(a.workDate) || "9999").localeCompare(day(b.workDate) || "9999"));
  const out: BuiltLine[] = [];
  const groups = new Map<string, { at: number; items: ItemForLine[] }>();
  for (const it of sorted) {
    if (it.source === "time" && it.taskId) {
      const key = `${it.taskId}|${Number(it.unitPrice)}|${it.taxable !== false}`;
      const g = groups.get(key);
      if (g) g.items.push(it);
      else { groups.set(key, { at: out.length, items: [it] }); out.push(null as unknown as BuiltLine); }
    } else out.push(singleLine(it));
  }
  for (const g of groups.values()) {
    const first = g.items[0]!;
    out[g.at] = {
      description: taskLineDescription(first.taskNumber, first.taskTitle ?? ""),
      quantity: round2(g.items.reduce((a, i) => a + Number(i.quantity), 0)), unitPrice: Number(first.unitPrice), taxable: first.taxable !== false, billingItemIds: g.items.map((i) => i.id), unit: "h",
    };
  }
  return out;
}

/** `grouped` (default setting): all the time of a client on one line per rate. `detailed`: one line per task and rate (the previous behaviour). */
export type TimeLinesMode = "grouped" | "detailed";
export const GROUPED_LABEL = "Services professionnels";
const MAX_TITLES = 380;

/** « Services professionnels · Tâches : A, B, C »: distinct titles in order, cut cleanly (« … +2 ») when too long for a line. */
export function groupedDescription(titles: string[], label = GROUPED_LABEL): string {
  const uniq = [...new Set(titles.map((t) => t.trim()).filter(Boolean))];
  if (!uniq.length) return label;
  const kept: string[] = [];
  let len = 0;
  for (const t of uniq) {
    const add = (kept.length ? 2 : 0) + t.length;
    if (kept.length && len + add > MAX_TITLES) break;
    kept.push(kept.length || t.length <= MAX_TITLES ? t : t.slice(0, MAX_TITLES - 1) + "…"); len += add;
  }
  const more = uniq.length - kept.length;
  return `${label} · Tâches : ${kept.join(", ")}${more > 0 ? ` … +${more}` : ""}`;
}

/**
 * Grouped mode: every time item (source 'time', with or without a task) becomes ONE line per (unit price, taxable): quantity = total hours
 * (2 decimals), description = label + task titles (chronological, distinct). Contract, manual and expense items stay one line each, as before.
 * The line covers ALL its billing items (billingItemIds). Several hourly rates make several lines. The time line comes first.
 */
function buildGroupedLines(items: ItemForLine[]): BuiltLine[] {
  const sorted = [...items].sort((a, b) => (day(a.workDate) || "9999").localeCompare(day(b.workDate) || "9999"));
  const groups = new Map<string, ItemForLine[]>();
  const others: BuiltLine[] = [];
  for (const it of sorted) {
    if (it.source !== "time") { others.push(singleLine(it)); continue; }
    const key = `${Number(it.unitPrice)}|${it.taxable !== false}`;
    groups.set(key, [...(groups.get(key) ?? []), it]);
  }
  const lines: BuiltLine[] = [...groups.values()].map((g) => ({
    description: groupedDescription(g.map((i) => i.taskTitle ?? "")),
    quantity: round2(g.reduce((a, i) => a + Number(i.quantity), 0)), unitPrice: Number(g[0]!.unitPrice), taxable: g[0]!.taxable !== false, billingItemIds: g.map((i) => i.id), unit: "h" as const,
  }));
  return [...lines, ...others];
}

/** Hours worked on a line (real timesheet minutes) against hours billed: the gap an administrator sees. */
export function hoursGap(workedHours: number | null, billedHours: number): { worked: number; billed: number; gap: number } | null {
  if (workedHours == null) return null;
  return { worked: round2(workedHours), billed: round2(billedHours), gap: round2(billedHours - workedHours) };
}

/**
 * Editing the lines of a draft. `existing` = the lines now in the database with their billing items; `kept` = the line ids still
 * present in what the user sent. Returns the items of removed lines (to release back to 'approved') and the items each kept line keeps.
 */
export function planLineEdit(existing: { id: string; itemIds: string[] }[], keptLineIds: string[]): { release: string[]; keep: Map<string, string[]> } {
  const keptSet = new Set(keptLineIds);
  const keep = new Map<string, string[]>();
  const release: string[] = [];
  for (const l of existing) {
    if (keptSet.has(l.id)) keep.set(l.id, l.itemIds);
    else release.push(...l.itemIds);
  }
  return { release: [...new Set(release)], keep };
}

/** Line amount: typed amount if given, else quantity x unit price. */
export const lineAmount = (quantity: number, unitPrice: number, amount?: number | null): number => (amount != null ? roundCents(amount) : roundCents(quantity * unitPrice));
