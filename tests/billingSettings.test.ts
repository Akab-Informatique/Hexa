import { describe, expect, test } from "vitest";
import { creditVars, escapeHtml, invoiceVars, levelFor, manualReminderKey, normalizeLevels, renderTemplate, reminderKey, substitute, templateDef, TEMPLATES } from "../apps/instance/src/lib/emailTemplateCore.ts";
import { formatNumber, isForward, lastUsed, nextOf } from "../apps/instance/src/lib/numbering.ts";

const inv = templateDef("invoiceSent")!;
const base = { firm: "Acme", name: "Marie", company: "Boulangerie", number: "F-1001", total: 114.98, balance: 114.98, issueDate: "2026-10-01", dueDate: "2026-10-31", poNumber: "", daysLate: 0, paymentInstructions: "Virement au compte 123" };

describe("email template rendering", () => {
  test("replaces only whitelisted placeholders, leaves the rest as typed", () => {
    expect(substitute("Hi {{name}} {{ number }} {{nope}} {{constructor}}", { name: "A", number: "B" }, ["name", "number"])).toBe("Hi A B {{nope}} {{constructor}}");
    expect(substitute("{{toString}}", {}, ["toString"])).toBe("{{toString}}");
  });
  test("a value is never re-scanned: no template injection", () => {
    const out = substitute("{{name}} / {{firm}}", { name: "{{firm}}", firm: "Acme" }, ["name", "firm"]);
    expect(out).toBe("{{firm}} / Acme");
    const r = renderTemplate(inv, { subject: "S {{name}}", body: "Hello {{name}}" }, { ...invoiceVars(base, "en"), name: "{{paymentInstructions}}" }, "en");
    expect(r.html).toContain("{{paymentInstructions}}");
    expect(r.html).not.toContain("Virement");
  });
  test("values and template text are HTML-escaped, never raw HTML", () => {
    const r = renderTemplate(inv, { subject: "x", body: "<script>alert(1)</script> {{name}}" }, { ...invoiceVars(base, "fr"), name: "<b>x</b>" }, "fr");
    expect(r.html).not.toContain("<script>");
    expect(r.html).not.toContain("<b>x</b>");
    expect(r.html).toContain("&lt;b&gt;x&lt;/b&gt;");
    expect(r.html).toContain("&lt;script&gt;");
    expect(escapeHtml(`a&"'<`)).toBe("a&amp;&quot;&#39;&lt;");
  });
  test("subject has no line break; blank line makes paragraphs; empty ones vanish", () => {
    const r = renderTemplate(inv, { subject: "A\r\nBcc: evil@x.test {{name}}", body: "One\nTwo\n\n{{note}}\n\nThree" }, invoiceVars({ ...base, name: "M\nN" }, "en"), "en");
    expect(r.subject).not.toMatch(/[\r\n]/);
    expect((r.html.match(/<p /g) ?? []).length).toBe(2);
    expect(r.html).toContain("One<br>Two");
  });
  test("defaults exist in both languages for every template and render with their sample values", () => {
    expect(TEMPLATES.map((t) => t.key)).toEqual(["invoiceSent", "creditNoteSent", ...[1, 2, 3, 4, 5, 6].map(reminderKey)]);
    for (const t of TEMPLATES) for (const l of ["fr", "en"] as const) {
      const r = renderTemplate(t, t.defaults[l], t.sample[l], l);
      expect(r.subject.length).toBeGreaterThan(0);
      expect(r.text).not.toMatch(/\{\{/);
    }
  });
  test("default invoice email carries the payment instructions and the credit note vars fill in", () => {
    const r = renderTemplate(inv, inv.defaults.fr, invoiceVars(base, "fr"), "fr");
    expect(r.text).toContain("Virement au compte 123");
    expect(r.subject).toBe("Facture F-1001");
    const c = renderTemplate(templateDef("creditNoteSent")!, templateDef("creditNoteSent")!.defaults.en, creditVars({ firm: "Acme", name: "M", company: "C", number: "NC-1", total: 5, issueDate: "2026-10-01", invoiceNumber: null, reason: "", note: "" }, "en"), "en");
    expect(c.subject).toBe("Credit note NC-1");
  });
});

describe("reminder levels", () => {
  test("old number[] shape is migrated, sorted, de-duplicated, capped at 6", () => {
    expect(normalizeLevels([30, 5, 5, 15])).toEqual([{ days: 5, enabled: true }, { days: 15, enabled: true }, { days: 30, enabled: true }]);
    expect(normalizeLevels([1, 2, 3, 4, 5, 6, 7, 8]).length).toBe(6);
    expect(normalizeLevels([{ days: 10, enabled: false }, 0, -3, "x"])).toEqual([{ days: 10, enabled: false }]);
  });
  test("a disabled level is skipped, a higher enabled one still triggers; key follows the position", () => {
    const lv = [{ days: 5, enabled: true }, { days: 15, enabled: false }, { days: 30, enabled: true }];
    expect(levelFor(lv, 4)).toBeNull();
    expect(levelFor(lv, 20)).toEqual({ days: 5, key: "invoiceReminder1" });
    expect(levelFor(lv, 31)).toEqual({ days: 30, key: "invoiceReminder3" });
    expect(manualReminderKey(lv, 20)).toBe("invoiceReminder2");
    expect(manualReminderKey(lv, 1)).toBe("invoiceReminder1");
  });
});

describe("numbering", () => {
  test("format: prefix + zero padding, 0 = historical format", () => {
    expect(formatNumber("F-", 1001, 0)).toBe("F-1001");
    expect(formatNumber("F-", 42, 5)).toBe("F-00042");
    expect(formatNumber("", 123456, 5)).toBe("123456");
    expect(formatNumber("NC-", 7, -2)).toBe("NC-7");
  });
  test("forward-only guard reads the sequence state", () => {
    const fresh = { last_value: 1001, is_called: false }; // 1001 is the next to hand out
    expect(lastUsed(fresh)).toBe(1000);
    expect(nextOf(fresh)).toBe(1001);
    const used = { last_value: 1050, is_called: true };
    expect(lastUsed(used)).toBe(1050);
    expect(nextOf(used)).toBe(1051);
    expect(isForward(1051, used)).toBe(true);
    expect(isForward(2000, used)).toBe(true);
    expect(isForward(1050, used)).toBe(false);
    expect(isForward(10, used)).toBe(false);
    expect(isForward(0, fresh)).toBe(false);
    expect(isForward(1.5, used)).toBe(false);
    expect(isForward(1001, fresh)).toBe(true);
    expect(isForward(1000, fresh)).toBe(false);
  });
});
