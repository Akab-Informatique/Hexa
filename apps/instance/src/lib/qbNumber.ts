import { advancePastTaken, type NumberKind } from "./numberingDb.ts";
import { qboQuery, qbConn, qEscape } from "./quickbooks.ts";
import { ServiceError } from "./services.ts";

/** Sales documents share one numbering in QuickBooks, so a number is free only if no Invoice, CreditMemo or SalesReceipt has it. */
const ENTITIES = ["Invoice", "CreditMemo", "SalesReceipt"] as const;
const QB_DOC_MAX = 21;

export async function numberTakenInQb(number: string): Promise<boolean> {
  const doc = qEscape(number.slice(0, QB_DOC_MAX));
  for (const e of ENTITIES) if ((await qboQuery(`select Id from ${e} where DocNumber = '${doc}'`)).length) return true;
  return false;
}

/**
 * Before a portal number is taken: if QuickBooks is connected, skips the numbers it already uses so both sides match.
 * QuickBooks not connected or unreachable: never blocks, the local number is used and a warning is logged (the send to
 * QuickBooks then reports a clash clearly). Returns what happened.
 */
export async function skipNumbersTakenInQb(kind: NumberKind, prefix: string, digits: number, check: (n: string) => Promise<boolean> = numberTakenInQb, connected?: () => Promise<boolean>, pg?: Parameters<typeof advancePastTaken>[4]): Promise<{ checked: boolean; skipped: string[] }> {
  try {
    const ok = connected ? await connected() : await qbConn().then((c) => Boolean(c?.connected && !c.needsReauth));
    if (!ok) return { checked: false, skipped: [] };
    return { checked: true, skipped: await advancePastTaken(kind, prefix, digits, check, pg) };
  } catch (e) {
    if (e instanceof ServiceError && e.code === "number_all_taken_in_qb") throw e;
    console.warn(`[quickbooks] number check skipped (${kind}):`, e instanceof ServiceError ? e.code : e instanceof Error ? e.message : e);
    return { checked: false, skipped: [] };
  }
}

/** Highest purely-numeric number after `prefix` among the document numbers (others ignored). Pure. */
export function maxNumberOf(docs: (string | undefined)[], prefix: string): number {
  let max = 0;
  for (const d of docs) {
    if (!d || !d.startsWith(prefix)) continue;
    const rest = d.slice(prefix.length);
    if (/^\d{1,9}$/.test(rest)) max = Math.max(max, Number(rest));
  }
  return max;
}

/** The highest invoice and credit memo numbers in QuickBooks (looks at the 1000 most recent of each). */
export async function highestInQb(invoicePrefix: string, creditPrefix: string): Promise<{ invoice: number; credit: number }> {
  const recent = async (e: "Invoice" | "CreditMemo") => (await qboQuery<{ DocNumber?: string }>(`select DocNumber from ${e} orderby MetaData.CreateTime desc maxresults 1000`)).map((r) => r.DocNumber);
  return { invoice: maxNumberOf(await recent("Invoice"), invoicePrefix), credit: maxNumberOf(await recent("CreditMemo"), creditPrefix) };
}
