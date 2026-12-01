// Invoice and credit note numbers: prefix + the sequence value, zero-padded to `digits` (0 = no padding, the historical format).
// Padding and prefix only touch NEW numbers; a number already issued is never rewritten.
export const formatNumber = (prefix: string, seq: number | string, digits: number): string => `${prefix}${String(seq).padStart(Math.max(0, Math.min(12, Math.trunc(digits) || 0)), "0")}`;

/**
 * Where a sequence stands: `last_value` / `is_called` as PostgreSQL reports them. Before the first nextval(), last_value is the
 * number that will be handed out first (is_called false); after, it is the last one handed out.
 */
export const lastUsed = (s: { last_value: number | string; is_called: boolean }): number => (s.is_called ? Number(s.last_value) : Number(s.last_value) - 1);
export const nextOf = (s: { last_value: number | string; is_called: boolean }): number => lastUsed(s) + 1;

/** The numbering may only move forward: the wanted next number must be above the last one used. */
export const isForward = (wanted: number, s: { last_value: number | string; is_called: boolean }): boolean => Number.isInteger(wanted) && wanted >= 1 && wanted > lastUsed(s);
