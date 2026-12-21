import type { Context, MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { config } from "../config.ts";
import { clientIp } from "./session.ts";

// ---- Security headers ------------------------------------------------------------------------------------------------
// The web app is one same-origin bundle: scripts and styles come from this origin only (styles also inline: React `style` props),
// images may be data:/blob: (receipts, previews), frames are this origin or blob: (PDF previews). Nothing may embed us elsewhere.
export const APP_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:", // a firm's branding logo/favicon may be an https URL on its own site; images can't run code
  "font-src 'self' data:",
  "connect-src 'self'",
  "frame-src 'self' blob:",
  "object-src 'self' blob:", // Chrome's built-in PDF viewer (invoice and file previews in a frame) is checked against object-src as well; no plugins exist, so this only lets it show our own PDFs
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self'",
].join("; ");

/**
 * Headers on every response. The strict CSP goes on the HTML pages only: API answers such as PDFs, images and CSV keep their own
 * (a CSP on a PDF breaks the browser's viewer). HSTS only when the request really came in over https (set by the proxy).
 */
export const securityHeaders: MiddlewareHandler = async (c, next) => {
  await next();
  const h = c.res.headers;
  const set = (k: string, v: string) => { if (!h.has(k)) h.set(k, v); };
  set("x-content-type-options", "nosniff");
  set("x-frame-options", "SAMEORIGIN");
  set("referrer-policy", "no-referrer"); // the one-time password links carry their token in the address
  set("permissions-policy", "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()");
  set("cross-origin-opener-policy", "same-origin");
  set("cross-origin-resource-policy", "same-origin");
  if (config.isProd && (c.req.header("x-forwarded-proto") ?? "").split(",")[0]?.trim() === "https") set("strict-transport-security", "max-age=15552000");
  const type = h.get("content-type") ?? "";
  if (type.startsWith("text/html")) set("content-security-policy", APP_CSP);
  // Answers from the API are personal data: never kept by a shared cache or the browser's history cache.
  if (c.req.path.startsWith("/api/")) set("cache-control", "private, no-store");
};

// ---- Request size caps -----------------------------------------------------------------------------------------------
const tooLarge = (c: Context) => c.json({ error: "request_too_large" }, 413);
/** File uploads (raw bytes) up to 60 MB (the proxy template allows 50 MB); everything else (JSON, base64 files up to ~9 MB) up to 12 MB. */
export const MAX_UPLOAD_BYTES = 60 * 1024 * 1024;
export const MAX_JSON_BYTES = 12 * 1024 * 1024;
const uploadLimit = bodyLimit({ maxSize: MAX_UPLOAD_BYTES, onError: tooLarge });
const jsonLimit = bodyLimit({ maxSize: MAX_JSON_BYTES, onError: tooLarge });
export const requestSizeLimit: MiddlewareHandler = (c, next) => {
  if (c.req.method === "GET" || c.req.method === "HEAD" || c.req.method === "OPTIONS") return next();
  const raw = (c.req.header("content-type") ?? "").startsWith("application/octet-stream") || c.req.header("x-hexa-upload") === "1" || c.req.header("x-logo-type");
  return raw ? uploadLimit(c, next) : jsonLimit(c, next);
};

// ---- Rate limits (in memory, per process: enough for a single-instance deployment) ------------------------------------
const buckets = new Map<string, number[]>();
let lastSweep = 0;

/** Counts a hit and says whether the limit is exceeded. Old hits are forgotten; the table is swept every minute so it cannot grow. */
export function hit(key: string, max: number, windowMs: number, now = Date.now()): boolean {
  if (now - lastSweep > 60_000) {
    lastSweep = now;
    for (const [k, v] of buckets) if (!v.length || now - v[v.length - 1]! > 3_600_000) buckets.delete(k);
  }
  const list = (buckets.get(key) ?? []).filter((t) => now - t < windowMs);
  list.push(now);
  buckets.set(key, list);
  return list.length > max;
}

/** Limit per user (or per address when anonymous) for one family of routes. */
export const rateLimit = (name: string, max: number, windowMs = 60_000): MiddlewareHandler => async (c, next) => {
  const who = (c.get("auth" as never) as { user?: { id: string } } | undefined)?.user?.id ?? clientIp(c);
  if (hit(`${name}|${who}`, max, windowMs)) return c.json({ error: "too_many_requests" }, 429, { "retry-after": String(Math.ceil(windowMs / 1000)) });
  await next();
};

// ---- Cross-site write guard ---------------------------------------------------------------------------------------------
/**
 * True when a state-changing request comes from another site. Origin is checked against the host the browser addressed (the proxy's
 * X-Forwarded-Host first). A request without Origin falls back on Fetch Metadata (Sec-Fetch-Site), which browsers always send: it covers
 * old clients and the "Origin: null" case of sandboxed frames. Calls from tools (curl, no browser headers) carry no ambient cookie to abuse.
 */
export function isCrossSiteWrite(h: (name: string) => string | undefined, devOrigins: string[] = config.isProd ? [] : config.devOrigins): boolean {
  const origin = h("origin");
  const host = h("x-forwarded-host")?.split(",")[0]?.trim() || h("host");
  if (origin) {
    let o: URL;
    try { o = new URL(origin); } catch { return true; } // "null" or garbage
    if (host && o.host === host) return false;
    return !devOrigins.includes(o.origin);
  }
  const site = h("sec-fetch-site");
  return site === "cross-site" || site === "same-site";
}
