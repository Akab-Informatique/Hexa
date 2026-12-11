import { createHmac, timingSafeEqual } from "node:crypto";

// Pure parts of the mass email to clients (no database, no network): who receives it, the signed unsubscribe link,
// the LCAP footer, the batching and the attachment checks.

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const isEmail = (s: string | null | undefined): s is string => Boolean(s && EMAIL.test(s.trim()));

export interface MassFilters { clientTypes?: ("business" | "individual")[]; classKeys?: string[]; taskTypes?: string[] }

export interface Candidate {
  id: string; name: string; status: string; clientType: string; classKey: string | null;
  /** Task types the client has at least one task of (only filled when a task-type filter is asked for). */
  taskTypes?: string[];
  optedOut: boolean;
  primaryEmail: string | null; billingEmail: string | null; email: string | null;
}
export type ExcludeReason = "opted_out" | "no_valid_email" | "duplicate_address";
export interface Selection {
  recipients: { clientId: string; name: string; email: string }[];
  excluded: { clientId: string; name: string; reason: ExcludeReason }[];
}

/** The address a client is written to: primary contact, else billing email, else the client's own email. */
export function pickEmail(c: Pick<Candidate, "primaryEmail" | "billingEmail" | "email">): string | null {
  const e = [c.primaryEmail, c.billingEmail, c.email].find((x) => isEmail(x));
  return e ? e.trim() : null;
}

/** Normalizes filters from the request (unknown values dropped, empty lists mean "no filter"). */
export function normalizeFilters(f: MassFilters | null | undefined): MassFilters {
  const out: MassFilters = {};
  const types = (f?.clientTypes ?? []).filter((t) => t === "business" || t === "individual");
  if (types.length) out.clientTypes = [...new Set(types)];
  const classes = (f?.classKeys ?? []).filter((k) => typeof k === "string" && k.length > 0 && k.length <= 60);
  if (classes.length) out.classKeys = [...new Set(classes)];
  const tasks = (f?.taskTypes ?? []).filter((k) => typeof k === "string" && /^[a-z_]{1,30}$/.test(k));
  if (tasks.length) out.taskTypes = [...new Set(tasks)];
  return out;
}

/** Clients that pass the filters (a kind of filter matches any of its values; the kinds combine with AND). Only active clients. */
export function inScope(c: Candidate, f: MassFilters): boolean {
  if (c.status !== "active") return false;
  if (f.clientTypes?.length && !f.clientTypes.includes(c.clientType as "business")) return false;
  if (f.classKeys?.length && !(c.classKey && f.classKeys.includes(c.classKey))) return false;
  if (f.taskTypes?.length && !f.taskTypes.some((t) => c.taskTypes?.includes(t))) return false;
  return true;
}

/** Who gets the mailing and who is left out (opted out, no usable address, address already used by another client). */
export function selectRecipients(cands: Candidate[], filters: MassFilters): Selection {
  const sel: Selection = { recipients: [], excluded: [] };
  const seen = new Set<string>();
  for (const c of [...cands].sort((a, b) => a.name.localeCompare(b.name, "fr"))) {
    if (!inScope(c, filters)) continue;
    if (c.optedOut) { sel.excluded.push({ clientId: c.id, name: c.name, reason: "opted_out" }); continue; }
    const email = pickEmail(c);
    if (!email) { sel.excluded.push({ clientId: c.id, name: c.name, reason: "no_valid_email" }); continue; }
    const k = email.toLowerCase();
    if (seen.has(k)) { sel.excluded.push({ clientId: c.id, name: c.name, reason: "duplicate_address" }); continue; }
    seen.add(k);
    sel.recipients.push({ clientId: c.id, name: c.name, email });
  }
  return sel;
}

/** Fixed-size slices (batches of 50 by default). */
export function batches<T>(items: T[], size = 50): T[][] {
  const n = Math.max(1, Math.floor(size));
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += n) out.push(items.slice(i, i + n));
  return out;
}

// ------------------------------------------------------------------ Unsubscribe token
// token = <client id>.<HMAC-SHA256(secret, "mass-unsubscribe:" + id)>; no expiry (an old email must still work), tied to one client.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const mac = (secret: string, id: string) => createHmac("sha256", secret).update(`mass-unsubscribe:${id.toLowerCase()}`).digest("base64url");

export function signUnsubscribe(clientId: string, secret: string): string {
  return `${clientId.toLowerCase()}.${mac(secret, clientId)}`;
}
/** The client id when the token is genuine, else null. */
export function readUnsubscribe(token: string, secret: string): string | null {
  const i = token.indexOf(".");
  if (i < 0) return null;
  const id = token.slice(0, i), s = token.slice(i + 1);
  if (!UUID.test(id) || !s) return null;
  const a = Buffer.from(mac(secret, id)), b = Buffer.from(s);
  return a.length === b.length && timingSafeEqual(a, b) ? id.toLowerCase() : null;
}

// ------------------------------------------------------------------ Message
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

export interface FooterData { firmName: string; firmAddress: string; unsubscribeUrl: string }

/** Anti-spam law (LCAP) footer, in French: who writes, where, why the person receives it, and the way out. */
export function lcapFooter(d: FooterData): { html: string; text: string } {
  const sender = [d.firmName.trim(), d.firmAddress.trim().replace(/\s*\n\s*/g, ", ")].filter(Boolean).join(", ");
  const reason = `Vous recevez ce courriel parce que vous êtes client de ${d.firmName.trim() || "notre cabinet"}.`;
  const text = `--\n${sender}\n${reason}\nPour ne plus recevoir nos courriels d'information : ${d.unsubscribeUrl}`;
  const html = `<hr style="border:none;border-top:1px solid #ddd;margin:28px 0 12px"><p style="font-size:12px;color:#666;line-height:1.5;margin:0">${esc(sender)}<br>${esc(reason)}<br><a href="${esc(d.unsubscribeUrl)}" style="color:#666">Se désabonner des courriels d'information</a></p>`;
  return { html, text };
}

// The message is written in a tiny markup, never HTML: **gras**, [texte](https://lien), a blank line starts a paragraph,
// a single line break stays a line break. Everything is escaped first, so raw HTML typed by the author can never reach the email.
const LINK = /\[([^\]\n]{1,200})\]\((https?:\/\/[^\s()<>"]{1,500}|mailto:[^\s()<>"]{1,200})\)/g;
const BOLD = /\*\*([^*\n]+?)\*\*/g;

/** Safe HTML paragraphs from the author's text (escape, then bold and http/https/mailto links only). */
export function renderBodyHtml(body: string): string {
  const para = (p: string) => esc(p.trim())
    .replace(LINK, (_m, t: string, u: string) => `<a href="${u}" style="color:#2563eb">${t}</a>`)
    .replace(BOLD, "<strong>$1</strong>")
    .replace(/\r?\n/g, "<br>");
  return body.replace(/\r\n/g, "\n").split(/\n{2,}/).filter((p) => p.trim()).map((p) => `<p style="margin:0 0 14px">${para(p)}</p>`).join("");
}
/** The same message as plain text (the text part of the email). */
export function renderBodyText(body: string): string {
  return body.replace(/\r\n/g, "\n").replace(LINK, "$1 ($2)").replace(BOLD, "$1").trim();
}

/** One recipient's message: the administrator's text plus the footer. */
export function buildMassMail(m: { subject: string; body: string }, footer: FooterData): { subject: string; html: string; text: string } {
  const f = lcapFooter(footer);
  const html = `<div style="font-family:Segoe UI,Arial,sans-serif;font-size:15px;color:#1a1a1f;max-width:600px">${renderBodyHtml(m.body)}${f.html}</div>`;
  return { subject: m.subject, html, text: `${renderBodyText(m.body)}\n\n${f.text}` };
}

/** Headers that let mail apps offer one-click unsubscribe (RFC 2369 / 8058). */
export const unsubscribeHeaders = (url: string): Record<string, string> => ({ "List-Unsubscribe": `<${url}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" });

// ------------------------------------------------------------------ Attachment
export const ATTACHMENT_MAX = 5 * 1024 * 1024;
export type AttachKind = { type: string; ext: string };
/** Magic bytes decide, never the declared type: pdf, png, jpg, docx, xlsx (the last two are zip files, told apart by their entries). */
export function sniffAttachment(b: Buffer): AttachKind | null {
  if (b.length >= 5 && b.subarray(0, 5).toString("latin1") === "%PDF-") return { type: "application/pdf", ext: "pdf" };
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { type: "image/jpeg", ext: "jpg" };
  if (b.length >= 4 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return { type: "image/png", ext: "png" };
  if (b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04) {
    const s = b.toString("latin1");
    if (s.includes("word/")) return { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", ext: "docx" };
    if (s.includes("xl/")) return { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ext: "xlsx" };
  }
  return null;
}
