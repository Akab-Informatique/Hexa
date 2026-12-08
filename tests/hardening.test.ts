import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import { APP_CSP, hit, isCrossSiteWrite, requestSizeLimit, securityHeaders } from "../apps/instance/src/auth/hardening.ts";

const h = (o: Record<string, string>) => (n: string) => o[n];

describe("cross-site write guard", () => {
  it("accepts the same origin, also behind a proxy host", () => {
    expect(isCrossSiteWrite(h({ origin: "https://crm.example.com", host: "crm.example.com" }))).toBe(false);
    expect(isCrossSiteWrite(h({ origin: "https://crm.example.com", host: "127.0.0.1:3000", "x-forwarded-host": "crm.example.com" }))).toBe(false);
  });
  it("refuses another origin, a null origin and garbage", () => {
    expect(isCrossSiteWrite(h({ origin: "https://evil.test", host: "crm.example.com" }))).toBe(true);
    expect(isCrossSiteWrite(h({ origin: "null", host: "crm.example.com" }))).toBe(true);
    expect(isCrossSiteWrite(h({ origin: "::::", host: "crm.example.com" }))).toBe(true);
  });
  it("without Origin falls back on Fetch Metadata", () => {
    expect(isCrossSiteWrite(h({ host: "crm.example.com", "sec-fetch-site": "cross-site" }))).toBe(true);
    expect(isCrossSiteWrite(h({ host: "crm.example.com", "sec-fetch-site": "same-origin" }))).toBe(false);
    expect(isCrossSiteWrite(h({ host: "crm.example.com" }))).toBe(false); // a tool, no browser, no ambient cookie
  });
  it("lets only the listed dev origins through", () => {
    expect(isCrossSiteWrite(h({ origin: "http://localhost:5173", host: "localhost:3000" }), ["http://localhost:5173"])).toBe(false);
    expect(isCrossSiteWrite(h({ origin: "http://localhost:5173", host: "localhost:3000" }), [])).toBe(true);
  });
});

describe("rate limit bucket", () => {
  it("allows max hits per window then refuses, and forgets old hits", () => {
    const t = 1_000_000;
    for (let i = 0; i < 3; i++) expect(hit("k1", 3, 1000, t + i)).toBe(false);
    expect(hit("k1", 3, 1000, t + 10)).toBe(true);
    expect(hit("k1", 3, 1000, t + 5000)).toBe(false);
    expect(hit("k2", 3, 1000, t)).toBe(false); // another key is independent
  });
});

describe("headers and size caps", () => {
  const app = new Hono();
  app.use("*", securityHeaders);
  app.use("/api/*", requestSizeLimit);
  app.get("/", (c) => c.html("<p>x</p>"));
  app.get("/api/x", (c) => c.json({ ok: true }));
  app.post("/api/x", async (c) => c.json({ n: (await c.req.text()).length }));
  it("sets the baseline headers, CSP on HTML only, no-store on the API", async () => {
    const page = await app.request("/");
    expect(page.headers.get("content-security-policy")).toBe(APP_CSP);
    expect(page.headers.get("x-frame-options")).toBe("SAMEORIGIN");
    expect(page.headers.get("x-content-type-options")).toBe("nosniff");
    expect(page.headers.get("referrer-policy")).toBe("no-referrer");
    expect(APP_CSP).toContain("frame-ancestors 'self'");
    const api = await app.request("/api/x");
    expect(api.headers.get("content-security-policy")).toBeNull();
    expect(api.headers.get("cache-control")).toBe("private, no-store");
  });
  it("refuses a JSON body over the cap", async () => {
    const big = "a".repeat(13 * 1024 * 1024);
    const res = await app.request("/api/x", { method: "POST", headers: { "content-type": "application/json", "content-length": String(big.length) }, body: big });
    expect(res.status).toBe(413);
    const ok = await app.request("/api/x", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(ok.status).toBe(200);
  });
});
