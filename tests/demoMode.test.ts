import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.resetModules(); });

describe("mode démo", () => {
  it("config lit DEMO_MODE, même en production", async () => {
    vi.stubEnv("DEMO_MODE", "1"); vi.stubEnv("NODE_ENV", "production"); vi.stubEnv("APP_SECRET", "x".repeat(32));
    vi.resetModules();
    expect((await import("../apps/instance/src/config.ts")).config.demoMode).toBe(true);
    vi.stubEnv("DEMO_MODE", ""); vi.resetModules();
    expect((await import("../apps/instance/src/config.ts")).config.demoMode).toBe(false);
  });

  it("aucun courriel ni appel réseau en mode démo", async () => {
    vi.stubEnv("DEMO_MODE", "1"); vi.resetModules();
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const { sendMail, mailReady } = await import("../apps/instance/src/lib/mail.ts");
    const { http } = await import("../apps/instance/src/lib/services.ts");
    expect(await mailReady()).toBe(true);
    const r = await sendMail({ to: [{ email: "a@b.ca" }, { email: "bad" }], subject: "Facture 1", html: "<p>x</p>" });
    expect(r.sent).toBe(1);
    expect(r.failed).toEqual([{ email: "bad", error: "invalid_address" }]);
    expect(log).toHaveBeenCalledWith("[demo] courriel non envoyé : Facture 1 → a@b.ca");
    await expect(http("https://quickbooks.api.intuit.com/x")).rejects.toMatchObject({ code: "disabled_in_demo" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("l'endpoint /api/config expose demoMode", async () => {
    const src = (await import("node:fs")).readFileSync("apps/instance/src/app.ts", "utf8");
    expect(src).toMatch(/app\.get\("\/api\/config"[\s\S]*?demoMode: config\.demoMode/);
  });
});
