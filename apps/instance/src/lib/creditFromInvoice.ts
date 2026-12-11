import { computeInvoice, roundCents, type TaxRates } from "@hexa/shared/billing";

// Pure rules to build a credit note from an invoice (note de crédit à partir d'une facture).
export interface InvoiceLineIn { id: string; description: string; quantity: number; unitPrice: number; taxable: boolean; amount: number; kind?: string | null }
export interface PartialPick { invoiceLineId: string; quantity?: number; amount?: number }
export interface CreditLineOut { description: string; quantity: number; unitPrice: number; taxable: boolean }
export class CreditBuildError extends Error { constructor(public code: string) { super(code); } }

const isFee = (l: InvoiceLineIn) => l.kind === "admin_fee";
const c = (n: number) => Math.round(n * 100);

/** Full credit: every line as invoiced (the admin fee included). */
export function fullCreditLines(lines: InvoiceLineIn[]): CreditLineOut[] {
  return lines.map((l) => ({ description: l.description, quantity: l.quantity, unitPrice: l.unitPrice, taxable: l.taxable }));
}

/** Admin fee for a partial credit: fee x credited base / invoice base (invoice base = lines that are not the fee). */
export function prorataFee(feeAmount: number, creditedBase: number, invoiceBase: number): number {
  if (!(invoiceBase > 0) || !(creditedBase > 0)) return 0;
  return roundCents((feeAmount * Math.min(creditedBase, invoiceBase)) / invoiceBase);
}

/** Partial credit: the chosen lines (a quantity or an amount each), plus the admin fee line(s) prorata. */
export function partialCreditLines(lines: InvoiceLineIn[], picks: PartialPick[]): CreditLineOut[] {
  if (!picks.length) throw new CreditBuildError("credit_no_lines");
  const byId = new Map(lines.map((l) => [l.id, l]));
  const seen = new Set<string>();
  const out: CreditLineOut[] = [];
  let creditedBase = 0;
  for (const p of picks) {
    const l = byId.get(p.invoiceLineId);
    if (!l || isFee(l) || seen.has(p.invoiceLineId)) throw new CreditBuildError("credit_line_invalid");
    seen.add(p.invoiceLineId);
    if (p.amount != null) {
      if (!(p.amount > 0) || c(p.amount) > c(l.amount)) throw new CreditBuildError("credit_quantity_exceeds");
      out.push({ description: l.description, quantity: 1, unitPrice: roundCents(p.amount), taxable: l.taxable });
      creditedBase += roundCents(p.amount);
    } else {
      const q = p.quantity ?? l.quantity;
      if (!(q > 0) || q > l.quantity + 1e-9) throw new CreditBuildError("credit_quantity_exceeds");
      out.push({ description: l.description, quantity: q, unitPrice: l.unitPrice, taxable: l.taxable });
      creditedBase += roundCents(q * l.unitPrice);
    }
  }
  const invoiceBase = roundCents(lines.filter((l) => !isFee(l)).reduce((a, l) => a + l.amount, 0));
  for (const f of lines.filter(isFee)) {
    const fee = prorataFee(f.amount, creditedBase, invoiceBase);
    if (fee > 0) out.push({ description: f.description, quantity: 1, unitPrice: fee, taxable: f.taxable });
  }
  return out;
}

export const creditTotals = (lines: CreditLineOut[], rates: TaxRates) => computeInvoice(lines, rates);

/** A credit may not exceed what is still owed on the invoice. Amounts in cents. */
export const exceedsBalance = (creditTotal: number, invoiceTotal: number, paidCents: number): { exceeds: boolean; balanceCents: number } => {
  const balanceCents = c(invoiceTotal) - paidCents;
  return { exceeds: c(creditTotal) > balanceCents, balanceCents };
};
