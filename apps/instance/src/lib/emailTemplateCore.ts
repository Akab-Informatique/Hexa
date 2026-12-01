// Email templates of the billing emails (invoice, credit note, one per reminder level), like the client portal:
// plain text with {{placeholders}}, a blank line starts a new paragraph. Pure code (no database): the saved text lives in
// email_templates (see emailTemplates.ts), the built-in defaults live here.
//
// Safety rules, tested in tests/emailTemplates.test.ts:
//  - only {{word}} placeholders from the template's own list are replaced; any other {{...}} stays as typed;
//  - one pass: a replaced value is never scanned again, so a client named "{{firm}}" cannot expand anything;
//  - the HTML is built from escaped text (the template is never HTML), values are escaped too;
//  - the subject has no line break (no header injection).
export type Locale = "fr" | "en";
export interface TemplateText { subject: string; body: string }
export type TemplateKey = "invoiceSent" | "creditNoteSent" | "invoiceReminder1" | "invoiceReminder2" | "invoiceReminder3" | "invoiceReminder4" | "invoiceReminder5" | "invoiceReminder6";
export interface TemplateDef {
  key: TemplateKey;
  group: "invoice" | "credit" | "reminder";
  variables: string[];
  defaults: Record<Locale, TemplateText>;
  sample: Record<Locale, Record<string, string>>;
}

export const MAX_LEVELS = 6;
export const reminderKey = (index1: number): TemplateKey => `invoiceReminder${Math.min(MAX_LEVELS, Math.max(1, Math.trunc(index1)))}` as TemplateKey;

const INVOICE_VARS = ["name", "company", "number", "issuedOn", "dueOn", "total", "balance", "daysLate", "poNumber", "firm", "paymentInstructions", "note"];
const CREDIT_VARS = ["name", "company", "number", "issuedOn", "total", "reason", "invoiceNumber", "firm", "note"];

const invoiceSample = (l: Locale, daysLate: string): Record<string, string> => ({
  name: "Marie Tremblay", company: "Boulangerie Lanaudière", number: "F-10452", issuedOn: l === "en" ? "Oct 1, 2026" : "1 octobre 2026", dueOn: l === "en" ? "Oct 31, 2026" : "31 octobre 2026",
  total: l === "en" ? "$1,149.75" : "1 149,75 $", balance: l === "en" ? "$1,149.75" : "1 149,75 $", daysLate, poNumber: "PO-778", firm: "Votre firme", paymentInstructions: l === "en" ? "Pay by bank transfer to account 123-456." : "Payable par virement bancaire au compte 123-456.", note: "",
});
const creditSample = (l: Locale): Record<string, string> => ({
  name: "Marie Tremblay", company: "Boulangerie Lanaudière", number: "NC-1004", issuedOn: l === "en" ? "Oct 1, 2026" : "1 octobre 2026", total: l === "en" ? "$114.98" : "114,98 $", reason: l === "en" ? "Billing correction" : "Correction de facturation", invoiceNumber: "F-10452", firm: "Votre firme", note: "",
});

const FR_FOOT = "{{firm}}";
const reminderBody = (greet: string, text: string, facts: string, closing: string) => `${greet} {{name}},\n\n${text}\n\n${facts}\n\n{{paymentInstructions}}\n\n${closing}`;
const FACTS_FR = "Facture : {{number}} · Date : {{issuedOn}} · Échéance : {{dueOn}} · Solde : {{balance}}";
const FACTS_EN = "Invoice: {{number}} · Date: {{issuedOn}} · Due: {{dueOn}} · Balance: {{balance}}";
const REMINDERS: [string, string, string, string][] = [
  // [fr subject, fr text, en subject, en text]
  ["Rappel : facture {{number}} en retard de {{daysLate}} jours", "Sauf erreur, la facture ci-dessous est en retard de {{daysLate}} jour(s). Si vous l'avez déjà payée, merci d'ignorer ce message.",
    "Reminder: invoice {{number}} is {{daysLate}} days late", "Unless we are mistaken, the invoice below is {{daysLate}} day(s) late. If you have already paid it, please ignore this message."],
  ["Rappel : facture {{number}} toujours impayée ({{daysLate}} jours)", "La facture {{number}} de {{balance}}, due le {{dueOn}}, est en retard de {{daysLate}} jours. Nous vous demandons de la régler dès que possible ou de nous écrire si un problème retarde le paiement.",
    "Reminder: invoice {{number}} is still unpaid ({{daysLate}} days)", "Invoice {{number}} for {{balance}}, due on {{dueOn}}, is {{daysLate}} days past due. Please pay it as soon as possible, or write to us if something is holding up the payment."],
  ["Avis important : facture {{number}} en retard de {{daysLate}} jours", "La facture {{number}} de {{balance}} est en retard de {{daysLate}} jours. Sans paiement ou entente de votre part rapidement, nous devrons suspendre certains services. Communiquez avec nous dès aujourd'hui.",
    "Important notice: invoice {{number}} is {{daysLate}} days past due", "Invoice {{number}} for {{balance}} is {{daysLate}} days past due. Without payment or an arrangement from you soon, we may have to suspend some services. Please contact us today."],
  ["Avis de retard sérieux : facture {{number}} ({{daysLate}} jours)", "La facture {{number}} de {{balance}} est en retard de {{daysLate}} jours. Votre compte est en souffrance. Veuillez la régler immédiatement; à défaut, nous devrons prendre les mesures prévues à notre entente de service.",
    "Serious past-due notice: invoice {{number}} ({{daysLate}} days)", "Invoice {{number}} for {{balance}} is {{daysLate}} days past due. Your account is delinquent. Please pay it immediately; otherwise we will have to take the steps set out in our service agreement."],
  ["Dernier avis : facture {{number}} ({{daysLate}} jours)", "La facture {{number}} de {{balance}} est en retard de {{daysLate}} jours. C'est notre dernier avis avant d'entreprendre des démarches de recouvrement. Pour l'éviter, réglez le solde aujourd'hui ou communiquez avec nous.",
    "Final notice: invoice {{number}} ({{daysLate}} days)", "Invoice {{number}} for {{balance}} is {{daysLate}} days past due. This is our final notice before we begin collection steps. To avoid this, pay the balance today or contact us."],
];
REMINDERS.push(REMINDERS[4]!); // a sixth level repeats the final notice

export const TEMPLATES: TemplateDef[] = [
  {
    key: "invoiceSent", group: "invoice", variables: INVOICE_VARS,
    defaults: {
      fr: { subject: "Facture {{number}}", body: `Bonjour {{name}},\n\nVeuillez trouver ci-joint votre facture {{number}} (PDF).\n\nFacture : {{number}}\nDate : {{issuedOn}}\nÉchéance : {{dueOn}}\nTotal : {{total}}\nSolde dû : {{balance}}\n\n{{note}}\n\n{{paymentInstructions}}\n\nMerci de votre confiance.\n${FR_FOOT}` },
      en: { subject: "Invoice {{number}}", body: `Hello {{name}},\n\nPlease find your invoice {{number}} attached (PDF).\n\nInvoice: {{number}}\nDate: {{issuedOn}}\nDue: {{dueOn}}\nTotal: {{total}}\nBalance due: {{balance}}\n\n{{note}}\n\n{{paymentInstructions}}\n\nThank you for your business.\n${FR_FOOT}` },
    },
    sample: { fr: invoiceSample("fr", "0"), en: invoiceSample("en", "0") },
  },
  {
    key: "creditNoteSent", group: "credit", variables: CREDIT_VARS,
    defaults: {
      fr: { subject: "Note de crédit {{number}}", body: `Bonjour {{name}},\n\nVeuillez trouver ci-joint votre note de crédit {{number}} (PDF).\n\nNote de crédit : {{number}}\nDate : {{issuedOn}}\nFacture visée : {{invoiceNumber}}\nMotif : {{reason}}\nTotal : {{total}}\n\n{{note}}\n\n${FR_FOOT}` },
      en: { subject: "Credit note {{number}}", body: `Hello {{name}},\n\nPlease find your credit note {{number}} attached (PDF).\n\nCredit note: {{number}}\nDate: {{issuedOn}}\nRelated invoice: {{invoiceNumber}}\nReason: {{reason}}\nTotal: {{total}}\n\n{{note}}\n\n${FR_FOOT}` },
    },
    sample: { fr: creditSample("fr"), en: creditSample("en") },
  },
  ...REMINDERS.map((r, i): TemplateDef => ({
    key: reminderKey(i + 1), group: "reminder", variables: INVOICE_VARS,
    defaults: {
      fr: { subject: r[0], body: reminderBody("Bonjour", r[1], FACTS_FR, FR_FOOT) },
      en: { subject: r[2], body: reminderBody("Hello", r[3], FACTS_EN, FR_FOOT) },
    },
    sample: { fr: invoiceSample("fr", String([5, 15, 30, 60, 90, 120][i])), en: invoiceSample("en", String([5, 15, 30, 60, 90, 120][i])) },
  })),
];
export const templateDef = (key: string): TemplateDef | undefined => TEMPLATES.find((t) => t.key === key);

// ------------------------------------------------------------------ Rendering
export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);
}
const MAX_VALUE = 5000;
/** One pass over `src`: `{{word}}` for a word in `allowed` becomes the (mapped) value; nothing else changes and a value is never re-read. */
export function substitute(src: string, vars: Record<string, string>, allowed: readonly string[], map: (v: string) => string = (v) => v): string {
  return src.replace(/\{\{\s*(\w+)\s*\}\}/g, (m, k: string) => (allowed.includes(k) && Object.hasOwn(vars, k) ? map(String(vars[k] ?? "").slice(0, MAX_VALUE)) : m));
}

export interface Rendered { subject: string; text: string; html: string }
export function renderTemplate(def: TemplateDef, tpl: TemplateText, vars: Record<string, string>, lang: Locale): Rendered {
  const subject = substitute(tpl.subject, vars, def.variables).replace(/[\r\n]+/g, " ").replace(new RegExp(String.fromCharCode(92)+"u2028|"+String.fromCharCode(92)+"u2029", "g"), " ").trim().slice(0, 300);
  const text = `${substitute(tpl.body.replace(/\r\n?/g, "\n"), vars, def.variables).replace(/\n{3,}/g, "\n\n").trim()}\n`;
  const paragraphs = substitute(escapeHtml(tpl.body.replace(/\r\n?/g, "\n")), vars, def.variables, escapeHtml)
    .split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean)
    .map((p) => `<p style="margin:0 0 14px;line-height:1.55">${p.replace(/\n/g, "<br>")}</p>`).join("");
  const html = `<div lang="${lang}" style="font-family:Segoe UI,Arial,sans-serif;font-size:15px;color:#1a1a1f;max-width:600px">${paragraphs}</div>`;
  return { subject, text, html };
}

// ------------------------------------------------------------------ Values
export const money = (n: number, lang: Locale) => new Intl.NumberFormat(lang === "fr" ? "fr-CA" : "en-CA", { style: "currency", currency: "CAD" }).format(n);
export const day = (s: string, lang: Locale) => new Date(`${String(s).slice(0, 10)}T12:00:00`).toLocaleDateString(lang === "fr" ? "fr-CA" : "en-CA", { year: "numeric", month: "long", day: "numeric" });

export interface InvoiceVarsInput { firm: string; name: string; company: string; number: string; total: number; balance: number; issueDate: string; dueDate: string; poNumber: string; daysLate: number; paymentInstructions: string; note?: string }
export function invoiceVars(d: InvoiceVarsInput, lang: Locale): Record<string, string> {
  return { name: d.name, company: d.company, number: d.number, issuedOn: day(d.issueDate, lang), dueOn: day(d.dueDate, lang), total: money(d.total, lang), balance: money(d.balance, lang), daysLate: String(d.daysLate), poNumber: d.poNumber ?? "", firm: d.firm, paymentInstructions: (d.paymentInstructions ?? "").trim(), note: (d.note ?? "").trim() };
}
export interface CreditVarsInput { firm: string; name: string; company: string; number: string; total: number; issueDate: string; invoiceNumber: string | null; reason: string; note?: string }
export function creditVars(d: CreditVarsInput, lang: Locale): Record<string, string> {
  return { name: d.name, company: d.company, number: d.number, issuedOn: day(d.issueDate, lang), total: money(d.total, lang), reason: d.reason?.trim() || "-", invoiceNumber: d.invoiceNumber || "-", firm: d.firm, note: (d.note ?? "").trim() };
}

// ------------------------------------------------------------------ Reminder levels
export interface ReminderLevel { days: number; enabled: boolean }
/** Reads the saved levels: the old shape (a list of day numbers) becomes enabled levels; sorted, no duplicate day, at most MAX_LEVELS. */
export function normalizeLevels(raw: unknown): ReminderLevel[] {
  const list = Array.isArray(raw) ? raw : [];
  const out = new Map<number, ReminderLevel>();
  for (const x of list) {
    const days = typeof x === "number" ? x : x && typeof x === "object" ? Number((x as { days?: unknown }).days) : NaN;
    if (!Number.isInteger(days) || days < 1 || days > 365) continue;
    const enabled = typeof x === "number" ? true : (x as { enabled?: unknown }).enabled !== false;
    out.set(days, { days, enabled });
  }
  return [...out.values()].sort((a, b) => a.days - b.days).slice(0, MAX_LEVELS);
}
/** The enabled level an invoice `daysLate` days late has reached (the highest one), with its template key (by position among all levels). */
export function levelFor(levels: ReminderLevel[], daysLate: number): { days: number; key: TemplateKey } | null {
  const sorted = normalizeLevels(levels);
  let hit: { days: number; key: TemplateKey } | null = null;
  for (const [i, l] of sorted.entries()) if (l.enabled && daysLate >= l.days) hit = { days: l.days, key: reminderKey(i + 1) };
  return hit;
}
/** Template for a manual reminder: the level reached even if it is switched off, else the first one. */
export function manualReminderKey(levels: ReminderLevel[], daysLate: number): TemplateKey {
  const sorted = normalizeLevels(levels);
  let idx = 1;
  for (const [i, l] of sorted.entries()) if (daysLate >= l.days) idx = i + 1;
  return reminderKey(idx);
}
