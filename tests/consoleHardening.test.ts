import { describe, expect, it } from "vitest";
import { callerIp, overLimit, weakAdminPassword } from "../apps/console/src/security.ts";

describe("console hardening helpers", () => {
  it("counts hits in a window and refuses after the max", () => {
    const t = 5_000_000;
    for (let i = 0; i < 3; i++) expect(overLimit("a", 3, 1000, true, t + i)).toBe(false);
    expect(overLimit("a", 3, 1000, true, t + 10)).toBe(true);
    expect(overLimit("a", 3, 1000, true, t + 2000)).toBe(false); // the window passed
  });
  it("can check without recording", () => {
    const t = 9_000_000;
    for (let i = 0; i < 5; i++) expect(overLimit("peek", 2, 1000, false, t + i)).toBe(false);
  });
  it("takes the caller from the proxy, never from the leftmost forwarded entry", () => {
    expect(callerIp((n) => ({ "x-real-ip": "203.0.113.9" })[n])).toBe("203.0.113.9");
    expect(callerIp((n) => ({ "x-forwarded-for": "1.1.1.1, 203.0.113.7" })[n])).toBe("203.0.113.7");
    expect(callerIp(() => undefined)).toBe("local");
  });
  it("flags weak admin passwords", () => {
    expect(weakAdminPassword("admin")).toBe(true);
    expect(weakAdminPassword("short-one")).toBe(true);
    expect(weakAdminPassword("change-me-long-and-random")).toBe(true);
    expect(weakAdminPassword("correct horse battery staple")).toBe(false);
  });
});
