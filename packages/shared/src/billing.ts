// Invoice math, shared by the API (authoritative) and the web UI (live preview).
// Rule taken from the reference portal: taxes are computed line by line and rounded half-up to the
// cent, so the totals always match what QuickBooks computes.

export interface TaxRates { gst: number; qst: number } // percentages, e.g. 5 and 9.975
/** `amount`, when given, is the line total typed by hand (else quantity x unit price). */
export interface LineInput { quantity: number; unitPrice: number; taxable: boolean; amount?: number }
export interface LineResult extends LineInput { amount: number; gst: number; qst: number }

/** Round half away from zero to cents, immune to binary float noise (1.005 -> 1.01). */
export const roundCents = (n: number): number => Math.sign(n) * Math.round(Math.abs(n) * 100 + 1e-9) / 100;

export function computeInvoice(lines: LineInput[], rates: TaxRates) {
  const out: LineResult[] = lines.map((l) => {
    const amount = l.amount !== undefined ? roundCents(l.amount) : roundCents(l.quantity * l.unitPrice);
    return {
      ...l,
      amount,
      gst: l.taxable ? roundCents((amount * rates.gst) / 100) : 0,
      qst: l.taxable ? roundCents((amount * rates.qst) / 100) : 0,
    };
  });
  const sum = (f: (l: LineResult) => number) => roundCents(out.reduce((a, l) => a + f(l), 0));
  const subtotal = sum((l) => l.amount);
  const gst = sum((l) => l.gst);
  const qst = sum((l) => l.qst);
  return { lines: out, subtotal, gst, qst, total: roundCents(subtotal + gst + qst) };
}

export const DEFAULT_RATES: TaxRates = { gst: 5, qst: 9.975 };

// ---- Administration fee: a percentage of every other line, itself taxable ----
/** `mode`: 'included' (default) = the percent is added to the HOURS of time lines (rates stay as they are), no fee line; 'line' = a separate « Frais d'administration » line. */
export type AdminFeeMode = "included" | "line";
export interface AdminFeeSetting { enabled: boolean; percent: number; mode?: AdminFeeMode }
export const DEFAULT_ADMIN_FEE: AdminFeeSetting = { enabled: true, percent: 5, mode: "included" };

/** Hours raised by `percent` (10 h -> 10.5 h at 5 %), to 2 decimals like every quantity. Applied ONCE, when a line is created from the hours worked. */
export const markupHours = (hours: number, percent: number): number => roundCents(hours * (1 + percent / 100));
/** Same for lines: only time lines (unit 'h') change, and only their quantity (a hand-typed `amount` follows). Fixed prices, contracts and expenses are left alone. */
export function markupLines<T extends { quantity: number; unit?: string; amount?: number }>(lines: T[], percent: number): T[] {
  if (!(percent > 0)) return lines;
  return lines.map((l) => (l.unit !== "h" ? l : { ...l, quantity: markupHours(l.quantity, percent), ...(l.amount !== undefined ? { amount: roundCents(l.amount * (1 + percent / 100)) } : {}) }));
}

/** « Frais d'administration (5 %) »: the percent is written the fr-CA way (2,5). */
export const adminFeeDescription = (percent: number): string => `Frais d'administration (${new Intl.NumberFormat("fr-CA", { maximumFractionDigits: 3 }).format(percent)} %)`;

/** Fee amount: percent of the sum of the (already rounded) amounts of all the other lines, rounded to the cent. */
export const adminFeeAmount = (otherAmounts: number[], percent: number): number => roundCents((otherAmounts.reduce((a, x) => a + x, 0) * percent) / 100);

/**
 * Totals of an invoice whose lines are `lines` (the fee line never among them). With `percent` set, the fee line is appended
 * (quantity 1, taxable) and taxed like any other. Returns the calculation of ALL the lines and the fee (0 when none).
 */
export function computeWithAdminFee(lines: LineInput[], rates: TaxRates, percent: number | null) {
  const base = computeInvoice(lines, rates);
  if (percent == null || percent <= 0 || !lines.length) return { ...base, fee: 0, feeLine: null as LineInput | null };
  const fee = adminFeeAmount(base.lines.map((l) => l.amount), percent);
  if (fee === 0) return { ...base, fee: 0, feeLine: null as LineInput | null };
  const feeLine: LineInput = { quantity: 1, unitPrice: fee, taxable: true };
  return { ...computeInvoice([...lines, feeLine], rates), fee, feeLine };
}

// ---- Dates (all "date" values travel as YYYY-MM-DD strings, never as timestamps) ----
export const toISODate = (d: Date) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
export const parseISODate = (s: string) => new Date(`${s}T00:00:00Z`);
export const addDays = (s: string, n: number) => { const d = parseISODate(s); d.setUTCDate(d.getUTCDate() + n); return toISODate(d); };
/** Monday of the week containing the given date. */
export const mondayOf = (s: string) => { const d = parseISODate(s); const dow = (d.getUTCDay() + 6) % 7; d.setUTCDate(d.getUTCDate() - dow); return toISODate(d); };
export const todayISO = () => toISODate(new Date());

export function addRecurrence(date: string, r: { every: number; unit: "day" | "week" | "month" | "year" }): string {
  const d = parseISODate(date);
  if (r.unit === "day") d.setUTCDate(d.getUTCDate() + r.every);
  else if (r.unit === "week") d.setUTCDate(d.getUTCDate() + 7 * r.every);
  else if (r.unit === "month") {
    const day = d.getUTCDate();
    d.setUTCDate(1);
    d.setUTCMonth(d.getUTCMonth() + r.every);
    const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
    d.setUTCDate(Math.min(day, last)); // Jan 31 + 1 month = Feb 28/29, not Mar 3
  } else d.setUTCFullYear(d.getUTCFullYear() + r.every);
  return toISODate(d);
}

/**
 * An invoice goes out as soon as it is finalized, so its due day counts from the day it is sent:
 * sent day + terms + 1 day (terms 0 = on receipt, due the next day). Reference rule.
 */
export const dueAfterSent = (sentDay: string, termsDays: number): string => addDays(sentDay, termsDays + 1);

/** Days late (0 when not late yet) and the aging bucket of an unpaid invoice. */
export function aging(dueDate: string, today: string): { daysLate: number; bucket: "notDue" | "d1_30" | "d31_60" | "d61_90" | "d90" } {
  const late = Math.round((parseISODate(today).getTime() - parseISODate(dueDate).getTime()) / 86_400_000);
  if (late <= 0) return { daysLate: 0, bucket: "notDue" };
  return { daysLate: late, bucket: late <= 30 ? "d1_30" : late <= 60 ? "d31_60" : late <= 90 ? "d61_90" : "d90" };
}

/** Easter Sunday (Gregorian), as YYYY-MM-DD. */
export function easterSunday(year: number): string {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** The nth Monday (1-based) of a month, or the last Monday strictly before a given day when `before` is set. */
const nthMonday = (year: number, month: number, n: number) => {
  const first = parseISODate(`${year}-${String(month).padStart(2, "0")}-01`);
  const shift = (8 - first.getUTCDay()) % 7; // days to the first Monday
  return addDays(toISODate(first), shift + 7 * (n - 1));
};

/** Quebec statutory holidays of a year: date and name (FR, EN). Easter Monday stands for the Good Friday / Easter Monday choice. */
export function quebecHolidays(year: number): { date: string; fr: string; en: string }[] {
  const easter = easterSunday(year);
  const may25 = parseISODate(`${year}-05-25`);
  const back = (may25.getUTCDay() + 6) % 7; // days since Monday
  const patriots = addDays(toISODate(may25), back === 0 ? -7 : -back); // the Monday strictly before May 25
  return [
    { date: `${year}-01-01`, fr: "Jour de l'An", en: "New Year's Day" },
    { date: addDays(easter, 1), fr: "Lundi de Pâques", en: "Easter Monday" },
    { date: patriots, fr: "Journée nationale des patriotes", en: "National Patriots' Day" },
    { date: `${year}-06-24`, fr: "Fête nationale du Québec", en: "Quebec National Day" },
    { date: `${year}-07-01`, fr: "Fête du Canada", en: "Canada Day" },
    { date: nthMonday(year, 9, 1), fr: "Fête du Travail", en: "Labour Day" },
    { date: nthMonday(year, 10, 2), fr: "Action de grâce", en: "Thanksgiving" },
    { date: `${year}-12-25`, fr: "Noël", en: "Christmas Day" },
  ];
}

/** Friday that ends the working week of a day: this week's Friday, or the coming one on a weekend. */
export function fridayOf(day: string): string {
  const dow = (parseISODate(day).getUTCDay() + 6) % 7; // Monday = 0
  return dow >= 5 ? addDays(day, 7 - dow + 4) : addDays(day, 4 - dow);
}

// ------------------------------------------------------------------ Cash forecast (vendor payments)
export type Freq = "weekly" | "monthly" | "yearly";

/** Dates of a recurring payment between two days (inclusive): the anchor date and then every week / month / year. */
export function recurrenceDates(anchor: string, freq: Freq, from: string, to: string): string[] {
  const unit = freq === "weekly" ? "week" : freq === "monthly" ? "month" : "year";
  const out: string[] = [];
  // Counted from the anchor each time (Jan 31, Feb 28, Mar 31), never from the previous date.
  for (let k = 0; k < 5000; k++) {
    const d = addRecurrence(anchor, { every: k, unit });
    if (d > to) break;
    if (d >= from) out.push(d);
  }
  return out;
}

export interface ForecastInput {
  today: string; days: number; balanceCents: number;
  /** Days after the due date that vendors are really paid / clients really pay. Overdue amounts are counted from today. */
  payDelayDays: number; lateDelayDays: number;
  bills: { vendor: string; dueDate: string | null; amountCents: number }[];
  invoices: { client: string; dueDate: string; balanceCents: number }[];
  recurring: { label: string; anchor: string; freq: Freq; amountCents: number }[];
  /** Weekday of payday (Monday = 0) and what is paid out each week. */
  payrollWeekday: number | null; payrollWeeklyCents: number;
}
export interface ForecastItem { kind: "invoice" | "bill" | "recurring" | "payroll"; label: string; cents: number }
export interface ForecastDay { date: string; inCents: number; outCents: number; balanceCents: number; items: ForecastItem[] }

/** Day-by-day cash: invoices in, bills / recurring payments / payroll out, from the balance typed by hand. */
export function buildForecast(i: ForecastInput) {
  const end = addDays(i.today, i.days - 1);
  const byDay = new Map<string, ForecastItem[]>();
  const put = (date: string, item: ForecastItem) => { if (date >= i.today && date <= end) byDay.set(date, [...(byDay.get(date) ?? []), item]); };
  const later = (a: string, b: string) => (a > b ? a : b);
  for (const inv of i.invoices) put(later(i.today, addDays(inv.dueDate, i.lateDelayDays)), { kind: "invoice", label: inv.client, cents: inv.balanceCents });
  for (const b of i.bills) put(b.dueDate ? later(i.today, addDays(b.dueDate, i.payDelayDays)) : i.today, { kind: "bill", label: b.vendor, cents: -b.amountCents });
  for (const r of i.recurring) for (const d of recurrenceDates(r.anchor, r.freq, i.today, end)) put(d, { kind: "recurring", label: r.label, cents: -r.amountCents });
  if (i.payrollWeekday !== null && i.payrollWeeklyCents > 0) {
    for (let k = 0; k < i.days; k++) { const d = addDays(i.today, k); if ((parseISODate(d).getUTCDay() + 6) % 7 === i.payrollWeekday) put(d, { kind: "payroll", label: "payroll", cents: -i.payrollWeeklyCents }); }
  }
  const rows: ForecastDay[] = [];
  let bal = i.balanceCents;
  for (let k = 0; k < i.days; k++) {
    const date = addDays(i.today, k);
    const items = byDay.get(date) ?? [];
    const inC = items.filter((x) => x.cents > 0).reduce((a, x) => a + x.cents, 0), outC = -items.filter((x) => x.cents < 0).reduce((a, x) => a + x.cents, 0);
    bal += inC - outC;
    rows.push({ date, inCents: inC, outCents: outC, balanceCents: bal, items });
  }
  const firstShortfall = rows.find((r) => r.balanceCents < 0) ?? null;
  const lowest = rows.reduce((m, r) => (r.balanceCents < m.balanceCents ? r : m), rows[0]!);
  return { rows, firstShortfall: firstShortfall ? { date: firstShortfall.date, balanceCents: firstShortfall.balanceCents } : null, lowest: { date: lowest.date, balanceCents: lowest.balanceCents }, endBalanceCents: bal };
}
