import { roundCents } from "@hexa/shared/billing";

// Pure rules to turn approved billing items into invoice lines, and to follow the items of lines being edited.

/** An approved billing item with what its line needs. Task fields are set for time worked on a task. */
export interface ItemForLine {
  id: string; source?: string; description: string; quantity: number; unitPrice: number; taxable: boolean; workDate?: string | null; contractName?: string | null;
  taskId?: string | null; taskNumber?: number | null; taskTitle?: string | null;
}
export interface BuiltLine { description: string; quantity: number; unitPrice: number; taxable: boolean; billingItemIds: string[] }

const day = (d?: string | null) => (d ? String(d).slice(0, 10) : "");
const round2 = (n: number) => Math.round(n * 100 + 1e-9) / 100;

/** One line per item, as before: « {contract} · {description} ({date}) ». */
export const singleLine = (it: ItemForLine): BuiltLine => ({
  description: `${it.contractName ? `${it.contractName} · ` : ""}${it.description}${it.workDate ? ` (${day(it.workDate)})` : ""}`,
  quantity: Number(it.quantity), unitPrice: Number(it.unitPrice), taxable: it.taxable !== false, billingItemIds: [it.id],
});

/** « #12 Title : desc1; desc2 »: empty and repeated descriptions (and the title itself) left out, work-date order kept. */
export function taskLineDescription(number: number | null | undefined, title: string, descriptions: string[]): string {
  const seen = new Set<string>([title.trim().toLowerCase()]);
  const parts: string[] = [];
  for (const raw of descriptions) {
    const d = raw.trim();
    if (!d || seen.has(d.toLowerCase())) continue;
    seen.add(d.toLowerCase());
    parts.push(d);
  }
  const head = `${number != null ? `#${number} ` : ""}${title.trim()}`.trim();
  return parts.length ? `${head} : ${parts.join("; ")}` : head;
}

/**
 * Time items of a task are grouped by (task, unit price, taxable) into one line: quantity = total hours (2 decimals), amount = quantity x rate.
 * Items without a task (manual, contract, time without a task) stay one line each. Lines keep the order of their first item.
 */
export function buildInvoiceLines(items: ItemForLine[]): BuiltLine[] {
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
      description: taskLineDescription(first.taskNumber, first.taskTitle ?? "", g.items.map((i) => i.description)),
      quantity: round2(g.items.reduce((a, i) => a + Number(i.quantity), 0)), unitPrice: Number(first.unitPrice), taxable: first.taxable !== false, billingItemIds: g.items.map((i) => i.id),
    };
  }
  return out;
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
