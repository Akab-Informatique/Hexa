import { pool } from "../db.ts";
import { graphGet } from "./microsoft.ts";
import { ServiceError } from "./services.ts";

// Turning one of the person's e-mails (their own mailbox, or one they have access to) into a task. Everything from the e-mail is untrusted:
// text only, capped, and Graph URLs are built here from a checked mailbox path.
export const MAIL_ID = /^[A-Za-z0-9_=\-]{10,400}$/;
export const MAX_FILE_BYTES = 5_000_000; // same cap as task files (7 MB of base64)
export const MAX_TASK_FILES = 20;
const MAX_SUMMARY = 420;
const FREE_DOMAINS = new Set(["gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "msn.com", "yahoo.com", "yahoo.ca", "icloud.com", "me.com", "videotron.ca", "bell.net", "sympatico.ca", "protonmail.com", "aol.com"]);

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** Plain text from whatever Graph sends (it is asked for text; HTML is stripped anyway as a safety net). */
export function toPlainText(content: string, type: string): string {
  let s = String(content ?? "");
  if (String(type).toLowerCase() === "html") {
    s = s.replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, "").replace(/<br\s*\/?>|<\/(p|div|tr|li|h\d)>/gi, "\n").replace(/<[^>]*>/g, "")
      .replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");
  }
  // eslint-disable-next-line no-control-regex
  return s.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").replace(/\n{3,}/g, "\n\n").trim();
}

export const cleanSubject = (s: string) => clip(String(s ?? "").replace(/^\s*((re|tr|fw|fwd|rv)\s*:\s*)+/i, "").trim() || "(sans objet)", 300);

/**
 * A short summary of what the message says: the new text only (no quoted replies, no earlier thread), a few sentences at most.
 * No guessing: it is the beginning of the message itself, cut at a sentence or a word.
 */
export function summarize(text: string): string {
  const out: string[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (/^(>|-{3,}|_{3,}|De\s*:|From\s*:|Envoy[ée]\s*:|Sent\s*:|Le .{5,80} a [ée]crit|On .{5,80} wrote)/i.test(line) && out.length) break; // start of a quoted thread
    if (!line || line.startsWith(">")) continue;
    out.push(line);
  }
  const flat = out.join(" ").replace(/\s+/g, " ").trim();
  if (flat.length <= MAX_SUMMARY) return flat;
  const cut = flat.slice(0, MAX_SUMMARY);
  const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("? "), cut.lastIndexOf("! "));
  return (end > MAX_SUMMARY * 0.5 ? cut.slice(0, end + 1) : cut.slice(0, cut.lastIndexOf(" ")) + "…").trim();
}

export interface MailAttachment { id: string; name: string; size: number; contentType: string }

/** The file attachments of a message (inline pictures such as signatures are not attachments). */
export async function listAttachments(userId: string, base: string, id: string): Promise<MailAttachment[]> {
  const a = (await graphGet(userId, `${base}/messages/${encodeURIComponent(id)}/attachments?$select=id,name,size,contentType,isInline`)) as { value?: Record<string, any>[] };
  return (a.value ?? [])
    .filter((x) => String(x["@odata.type"] ?? "#microsoft.graph.fileAttachment").endsWith("fileAttachment") && !x.isInline && MAIL_ID.test(String(x.id)))
    .slice(0, 50).map((x) => ({ id: String(x.id), name: clip(String(x.name || "fichier").replace(/[\\/\0]/g, "_"), 200), size: Number(x.size) || 0, contentType: clip(String(x.contentType || "application/octet-stream"), 100) }));
}

/** One attachment's bytes (5 MB at most). */
export async function attachmentBytes(userId: string, base: string, messageId: string, attachmentId: string): Promise<{ name: string; contentType: string; bytes: Buffer }> {
  const a = (await graphGet(userId, `${base}/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}`)) as Record<string, any>;
  const b64 = typeof a.contentBytes === "string" ? a.contentBytes : "";
  if (!String(a["@odata.type"] ?? "").endsWith("fileAttachment") || !b64) throw new ServiceError(404, "not_found");
  if ((b64.length * 3) / 4 > MAX_FILE_BYTES) throw new ServiceError(413, "attachment_too_large");
  return { name: clip(String(a.name || "fichier").replace(/[\\/\0]/g, "_"), 200), contentType: clip(String(a.contentType || "application/octet-stream"), 100), bytes: Buffer.from(b64, "base64") };
}

export async function mailForTask(userId: string, base: string, id: string) {
  const m = (await graphGet(userId, `${base}/messages/${encodeURIComponent(id)}?$select=id,subject,from,receivedDateTime,body,webLink,hasAttachments`, { Prefer: 'outlook.body-content-type="text"' })) as Record<string, any>;
  const fromName = String(m.from?.emailAddress?.name ?? "").slice(0, 200);
  const fromEmail = String(m.from?.emailAddress?.address ?? "").slice(0, 320);
  const receivedAt = String(m.receivedDateTime ?? "");
  const text = toPlainText(m.body?.content ?? "", m.body?.contentType ?? "text");
  const who = fromName || fromEmail;
  const when = receivedAt ? receivedAt.slice(0, 10) : "";
  // The task's description is a brief summary; the whole e-mail (and its attachments) is attached to the task.
  const summary = summarize(text);
  const description = `Courriel de ${who}${when ? ` du ${when}` : ""}${summary ? ` : ${summary}` : "."}`;
  const webLink = typeof m.webLink === "string" && /^https:\/\//.test(m.webLink) ? m.webLink.slice(0, 2000) : null;
  const attachments = m.hasAttachments ? await listAttachments(userId, base, id) : [];
  return { subject: cleanSubject(m.subject), description: clip(description, 1200), from: who, fromEmail, receivedAt, webLink, attachments, suggestedClientId: await guessClient(fromEmail) };
}

/** The whole message as one self-contained page (text only, escaped) that can be previewed, printed and downloaded from the task. */
export async function mailAsHtml(userId: string, base: string, id: string): Promise<{ name: string; html: string }> {
  const m = (await graphGet(userId, `${base}/messages/${encodeURIComponent(id)}?$select=id,subject,from,toRecipients,ccRecipients,receivedDateTime,body`, { Prefer: 'outlook.body-content-type="text"' })) as Record<string, any>;
  const who = (r: any) => { const e = r?.emailAddress ?? {}; return e.name && e.address ? `${e.name} <${e.address}>` : String(e.address ?? e.name ?? ""); };
  const list = (rs: any[] | undefined) => (rs ?? []).map(who).filter(Boolean).join(", ");
  const subject = String(m.subject ?? "").trim() || "(sans objet)";
  const received = m.receivedDateTime ? `${String(m.receivedDateTime).slice(0, 16).replace("T", " ")} UTC` : "";
  const rows: [string, string][] = [["De", who(m.from)], ["À", list(m.toRecipients)], ["Cc", list(m.ccRecipients)], ["Reçu le", received]];
  const body = toPlainText(m.body?.content ?? "", m.body?.contentType ?? "text");
  const html = `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="color-scheme" content="light"><meta name="darkreader-lock"><title>${esc(subject)}</title><style>:root{color-scheme:light}html,body{background:#fff}body{font:15px/1.55 Segoe UI,Arial,sans-serif;color:#1a1a1f;margin:28px;max-width:820px}h1,td,pre{color:#1a1a1f}h1{font-size:20px;margin:0 0 14px}table{border-collapse:collapse;margin-bottom:18px}td{padding:2px 14px 2px 0;vertical-align:top}td:first-child{color:#666;white-space:nowrap}pre{white-space:pre-wrap;word-wrap:break-word;font:inherit;margin:0;padding-top:16px;border-top:1px solid #ddd}</style></head><body><h1>${esc(subject)}</h1><table>${rows.filter(([, v]) => v).map(([k, v]) => `<tr><td>${k}</td><td>${esc(clip(v, 2000))}</td></tr>`).join("")}</table><pre>${esc(body.slice(0, 200_000))}</pre></body></html>`;
  const name = clip(`Courriel - ${subject}`.replace(/[\\/:*?"<>|\0\r\n]+/g, " ").replace(/\s+/g, " ").trim(), 190) + ".html";
  return { name, html };
}

/** A client only when exactly one matches: the sender's address first (contacts, billing e-mail), then a business domain. */
export async function guessClient(email: string): Promise<string | null> {
  const e = email.trim().toLowerCase();
  if (!e.includes("@")) return null;
  const exact = await pool.query("select client_id as id from client_contacts where lower(email) = $1 union select id from clients where lower(billing_email) = $1", [e]);
  if (exact.rowCount === 1) return exact.rows[0].id;
  if (exact.rowCount) return null;
  const domain = e.split("@")[1];
  if (!domain || FREE_DOMAINS.has(domain)) return null;
  const dom = await pool.query("select client_id as id from client_contacts where lower(email) like '%@' || $1 union select id from clients where lower(billing_email) like '%@' || $1", [domain.replace(/[%_\\]/g, "")]);
  return dom.rowCount === 1 ? dom.rows[0].id : null;
}

const fileCount = async (taskId: string) => Number((await pool.query("select count(*) as n from task_files where task_id = $1", [taskId])).rows[0].n);

/** Stores the e-mail itself as a file of the task (a page that can be previewed, printed and downloaded). */
export async function attachMail(userId: string, base: string, taskId: string, messageId: string): Promise<string | null> {
  if ((await fileCount(taskId)) >= MAX_TASK_FILES) return null;
  const { name, html } = await mailAsHtml(userId, base, messageId);
  const data = Buffer.from(html, "utf8");
  if (data.length > MAX_FILE_BYTES) return null;
  await pool.query("insert into task_files (task_id, name, content_type, size, data_b64, created_by) values ($1,$2,'text/html',$3,$4,$5)", [taskId, name, data.length, data.toString("base64"), userId]);
  return name;
}

/** Copies the attachments of the message into the task's files (all of them unless a list is given). Returns what was stored and what was skipped. */
export async function copyAttachments(userId: string, base: string, taskId: string, messageId: string, ids?: string[]) {
  const stored: string[] = []; const skipped: string[] = [];
  const wanted = ids ?? (await listAttachments(userId, base, messageId)).map((a) => a.id);
  let count = await fileCount(taskId);
  for (const aid of [...new Set(wanted)].slice(0, MAX_TASK_FILES)) {
    if (!MAIL_ID.test(aid) || count >= MAX_TASK_FILES) { skipped.push(aid); continue; }
    try {
      const a = (await graphGet(userId, `${base}/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(aid)}`)) as Record<string, any>;
      const b64 = typeof a.contentBytes === "string" ? a.contentBytes : "";
      const size = Math.floor((b64.length * 3) / 4);
      if (!String(a["@odata.type"] ?? "").endsWith("fileAttachment") || a.isInline || !b64 || size > MAX_FILE_BYTES) { skipped.push(String(a.name ?? aid)); continue; }
      await pool.query("insert into task_files (task_id, name, content_type, size, data_b64, created_by) values ($1,$2,$3,$4,$5,$6)",
        [taskId, clip(String(a.name || "fichier").replace(/[\\/\0]/g, "_"), 200), clip(String(a.contentType || "application/octet-stream"), 100), size, b64, userId]);
      count++; stored.push(String(a.name ?? aid));
    } catch (e) {
      if (e instanceof ServiceError && e.code === "ms_reauth") throw e;
      skipped.push(aid);
    }
  }
  return { stored, skipped };
}
