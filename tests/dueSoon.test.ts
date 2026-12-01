import { describe, expect, test } from "vitest";
import { isDueWithin48h } from "../apps/instance/src/lib/dueSoon.ts";

// Quebec in December is UTC-5 (EST). 2026-12-01 12:00 Quebec = 17:00Z.
const now = new Date("2026-12-01T17:00:00Z");
describe("isDueWithin48h", () => {
  test("due today, no time: end of day, still ahead", () => expect(isDueWithin48h("2026-12-01", null, now)).toBe(true));
  test("due today at a time already passed: no", () => expect(isDueWithin48h("2026-12-01", "09:00", now)).toBe(false));
  test("due today at a later time: yes", () => expect(isDueWithin48h("2026-12-01", "16:30", now)).toBe(true));
  test("exactly 48 h: included", () => expect(isDueWithin48h("2026-12-03", "12:00", now)).toBe(true));
  test("one minute past 48 h: no", () => expect(isDueWithin48h("2026-12-03", "12:01", now)).toBe(false));
  test("no time, day after tomorrow: window ends 12:00 on the 3rd so end of the 3rd is out", () => expect(isDueWithin48h("2026-12-03", null, now)).toBe(false));
  test("no time, tomorrow: yes", () => expect(isDueWithin48h("2026-12-02", null, now)).toBe(true));
  test("past due: no", () => expect(isDueWithin48h("2026-11-30", null, now)).toBe(false));
  test("far future: no", () => expect(isDueWithin48h("2026-12-10", "10:00", now)).toBe(false));
});
