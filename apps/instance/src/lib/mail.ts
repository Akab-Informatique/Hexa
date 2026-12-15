import nodemailer from "nodemailer";
import { config } from "../config.ts";
import { http, loadIntegration, ServiceError, URLS } from "./services.ts";

// Sending email through the firm's own Mailjet account (Send API v3.1). Nothing is ever sent unless the integration
// is saved and switched on; callers check `mailReady()` and keep the message "pending" otherwise.
export interface Recipient { email: string; name?: string }
export interface Attachment { filename: string; contentType: string; base64: string }
export interface Mail { to: Recipient[]; subject: string; html: string; text?: string; replyTo?: Recipient; from?: Recipient; fromName?: string; cc?: Recipient[]; bcc?: Recipient[]; attachments?: Attachment[]; headers?: Record<string, string> }

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const validEmail = (s: string | null | undefined): s is string => Boolean(s && EMAIL.test(s.trim()));

export async function mailReady(): Promise<boolean> {
  if (config.demoMode) return true; // demo: sending is simulated, so every flow completes
  const m = await loadIntegration("mailjet");
  return m.enabled && Boolean(m.secrets.apiKey && m.secrets.secretKey && validEmail(m.config.senderEmail));
}

/** Sends one message to all its recipients (one email each: nobody sees the others' addresses). */
export async function sendMail(mail: Mail): Promise<{ sent: number; failed: { email: string; error: string }[] }> {
  if (config.demoMode) { // demo: never contact Mailjet or an SMTP server
    const to = mail.to.filter((r) => validEmail(r.email));
    for (const r of to) console.log(`[demo] courriel non envoyé : ${mail.subject} → ${r.email}`);
    return { sent: to.length, failed: mail.to.filter((r) => !validEmail(r.email)).map((r) => ({ email: r.email, error: "invalid_address" })) };
  }
  const m = await loadIntegration("mailjet");
  if (!m.enabled || !m.secrets.apiKey || !m.secrets.secretKey || !validEmail(m.config.senderEmail)) throw new ServiceError(409, "mailjet_not_configured");
  const to = mail.to.filter((r) => validEmail(r.email));
  const failed = mail.to.filter((r) => !validEmail(r.email)).map((r) => ({ email: r.email, error: "invalid_address" }));
  let sent = 0;
  const from = mail.from ?? { email: m.config.senderEmail, name: mail.fromName?.trim() || m.config.senderName || undefined };
  if (m.config.transport === "smtp") return sendSmtp(mail, to, failed, from, m.config, m.secrets.apiKey, m.secrets.secretKey);
  const addrs = (l: Recipient[] | undefined) => (l ?? []).filter((r) => validEmail(r.email)).map((r) => ({ Email: r.email.trim(), ...(r.name ? { Name: r.name } : {}) }));
  const cc = addrs(mail.cc), bcc = addrs(mail.bcc);
  // The API takes up to 50 messages a call.
  for (let i = 0; i < to.length; i += 50) {
    const chunk = to.slice(i, i + 50);
    const res = await http(`${URLS.mailjet()}/v3.1/send`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Basic ${Buffer.from(`${m.secrets.apiKey}:${m.secrets.secretKey}`).toString("base64")}` },
      body: JSON.stringify({ Messages: chunk.map((r) => ({
        From: { Email: from.email, ...(from.name ? { Name: from.name } : {}) }, To: [{ Email: r.email, ...(r.name ? { Name: r.name } : {}) }],
        ...(cc.length ? { Cc: cc } : {}), ...(bcc.length ? { Bcc: bcc } : {}),
        ...(mail.replyTo ? { ReplyTo: { Email: mail.replyTo.email, ...(mail.replyTo.name ? { Name: mail.replyTo.name } : {}) } } : {}),
        Subject: mail.subject, HTMLPart: mail.html, ...(mail.text ? { TextPart: mail.text } : {}), ...(mail.headers ? { Headers: mail.headers } : {}),
        ...(mail.attachments?.length ? { Attachments: mail.attachments.map((a) => ({ ContentType: a.contentType, Filename: a.filename.replace(/[^\w.\- ]+/g, "_").slice(0, 120), Base64Content: a.base64 })) } : {}),
      })) }),
    });
    if (res.status === 401 || res.status === 403) throw new ServiceError(502, "mailjet_refused", "the API key or secret key was refused");
    const j = (await res.json().catch(() => null)) as { Messages?: { Status: string; Errors?: { ErrorMessage?: string }[] }[] } | null;
    chunk.forEach((r, idx) => {
      const st = j?.Messages?.[idx];
      if (res.ok && st?.Status === "success") sent++; else failed.push({ email: r.email, error: st?.Errors?.[0]?.ErrorMessage ?? `http_${res.status}` });
    });
  }
  return { sent, failed };
}

/** Same message through an SMTP server (Mailjet's relay by default; the Mailjet keys are the SMTP login). One email per recipient. */
async function sendSmtp(mail: Mail, to: Recipient[], failed: { email: string; error: string }[], from: Recipient, cfg: Record<string, string>, user: string, pass: string) {
  const port = Number(cfg.smtpPort) || (cfg.smtpSecurity === "ssl" ? 465 : 587);
  const security = cfg.smtpSecurity || "starttls";
  const transport = nodemailer.createTransport({
    host: (cfg.smtpHost || "in-v3.mailjet.com").trim(), port, secure: security === "ssl", requireTLS: security === "starttls", ignoreTLS: security === "none",
    auth: { user, pass }, connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 30_000,
  });
  const fmt = (r: Recipient) => ({ address: r.email.trim(), ...(r.name ? { name: r.name } : {}) });
  const ok = (l: Recipient[] | undefined) => (l ?? []).filter((r) => validEmail(r.email)).map(fmt);
  let sent = 0;
  try {
    for (const r of to) {
      try {
        await transport.sendMail({
          from: fmt(from), to: fmt(r), cc: ok(mail.cc), bcc: ok(mail.bcc), ...(mail.replyTo ? { replyTo: fmt(mail.replyTo) } : {}),
          subject: mail.subject, html: mail.html, ...(mail.text ? { text: mail.text } : {}), ...(mail.headers ? { headers: mail.headers } : {}),
          attachments: (mail.attachments ?? []).map((a) => ({ filename: a.filename.replace(/[^\w.\- ]+/g, "_").slice(0, 120), contentType: a.contentType, content: Buffer.from(a.base64, "base64") })),
        });
        sent++;
      } catch (e) {
        const err = e as { responseCode?: number; code?: string; message?: string };
        if (err.responseCode === 535 || err.code === "EAUTH") throw new ServiceError(502, "mailjet_refused", "the SMTP login (API key / secret key) was refused");
        failed.push({ email: r.email, error: (err.message ?? err.code ?? "smtp_error").slice(0, 200) });
      }
    }
  } finally { transport.close(); }
  return { sent, failed };
}

// ------------------------------------------------------------------ Message texts (French and English)
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const money = (n: number, lang: "fr" | "en") => new Intl.NumberFormat(lang === "fr" ? "fr-CA" : "en-CA", { style: "currency", currency: "CAD" }).format(n);
const day = (s: string, lang: "fr" | "en") => new Date(`${String(s).slice(0, 10)}T12:00:00`).toLocaleDateString(lang === "fr" ? "fr-CA" : "en-CA", { year: "numeric", month: "long", day: "numeric" });
const wrap = (firm: string, inner: string) => `<div style="font-family:Segoe UI,Arial,sans-serif;font-size:15px;color:#1a1a1f;max-width:600px">${inner}<p style="margin-top:28px;color:#666">${esc(firm)}</p></div>`;

export interface InvoiceMailData { firm: string; number: string; client: string; total: number; balance: number; issueDate: string; dueDate: string; poNumber: string; daysLate: number; note?: string }

export function invoiceMail(d: InvoiceMailData, lang: "fr" | "en", kind: "sent" | "reminder"): { subject: string; html: string; text: string } {
  const fr = lang === "fr";
  const late = kind === "reminder" && d.daysLate > 0;
  const subject = kind === "sent" ? (fr ? `Facture ${d.number}` : `Invoice ${d.number}`) : (fr ? `Rappel : facture ${d.number} en retard de ${d.daysLate} jours` : `Reminder: invoice ${d.number} is ${d.daysLate} days late`);
  const intro = kind === "sent" ? (fr ? "Veuillez trouver ci-dessous le détail de votre facture." : "Please find the details of your invoice below.")
    : (fr ? `Sauf erreur, la facture ci-dessous est en retard de ${d.daysLate} jour(s). Si vous l'avez déjà payée, merci d'ignorer ce message.` : `Unless we are mistaken, the invoice below is ${d.daysLate} day(s) late. If you have already paid it, please ignore this message.`);
  const rows: [string, string][] = [[fr ? "Facture" : "Invoice", d.number], [fr ? "Date" : "Date", day(d.issueDate, lang)], [fr ? "Échéance" : "Due", day(d.dueDate, lang)], ...(d.poNumber ? [[fr ? "Bon de commande" : "PO number", d.poNumber] as [string, string]] : []), [fr ? "Total" : "Total", money(d.total, lang)], [fr ? "Solde dû" : "Balance due", money(d.balance, lang)]];
  const html = wrap(d.firm, `<p>${fr ? "Bonjour" : "Hello"} ${esc(d.client)},</p><p>${intro}</p><table style="border-collapse:collapse">${rows.map(([k, v]) => `<tr><td style="padding:4px 14px 4px 0;color:#666">${esc(k)}</td><td style="padding:4px 0;${k === (fr ? "Solde dû" : "Balance due") ? "font-weight:700" : ""}">${esc(v)}</td></tr>`).join("")}</table>${d.note ? `<p>${esc(d.note).replace(/\n/g, "<br>")}</p>` : ""}<p>${fr ? "Merci de votre confiance." : "Thank you for your business."}</p>`);
  const text = `${intro}\n\n${rows.map(([k, v]) => `${k}: ${v}`).join("\n")}${d.note ? `\n\n${d.note}` : ""}`;
  void late;
  return { subject, html, text };
}

export interface StatementMailData { firm: string; client: string; total: number; pastDue: number; rows: { number: string; dueDate: string; balance: number; daysLate: number }[] }
export function statementMail(d: StatementMailData, lang: "fr" | "en") {
  const fr = lang === "fr";
  const subject = fr ? `Relevé de compte : ${money(d.total, lang)} à payer` : `Account statement: ${money(d.total, lang)} owed`;
  const html = wrap(d.firm, `<p>${fr ? "Bonjour" : "Hello"} ${esc(d.client)},</p><p>${fr ? "Voici l'état de votre compte." : "Here is the state of your account."}</p><table style="border-collapse:collapse"><tr style="color:#666"><td style="padding:4px 14px 4px 0">${fr ? "Facture" : "Invoice"}</td><td style="padding:4px 14px">${fr ? "Échéance" : "Due"}</td><td style="padding:4px 14px">${fr ? "Retard" : "Late"}</td><td style="padding:4px 0;text-align:right">${fr ? "Solde" : "Balance"}</td></tr>${d.rows.map((r) => `<tr><td style="padding:4px 14px 4px 0">${esc(r.number)}</td><td style="padding:4px 14px">${esc(day(r.dueDate, lang))}</td><td style="padding:4px 14px">${r.daysLate ? `${r.daysLate} ${fr ? "j" : "d"}` : "—"}</td><td style="padding:4px 0;text-align:right">${esc(money(r.balance, lang))}</td></tr>`).join("")}</table><p><b>${fr ? "Total dû" : "Total owed"}: ${esc(money(d.total, lang))}</b>${d.pastDue ? ` (${fr ? "dont en retard" : "of which late"}: ${esc(money(d.pastDue, lang))})` : ""}</p>`);
  const text = `${d.rows.map((r) => `${r.number}  ${day(r.dueDate, lang)}  ${money(r.balance, lang)}`).join("\n")}\n\n${fr ? "Total dû" : "Total owed"}: ${money(d.total, lang)}`;
  return { subject, html, text };
}

export function boardMail(firm: string, title: string, bodyText: string, lang: "fr" | "en") {
  void lang;
  return { subject: title, html: wrap(firm, `<h2 style="margin:0 0 12px">${esc(title)}</h2><p>${esc(bodyText).replace(/\n/g, "<br>")}</p>`), text: `${title}\n\n${bodyText}` };
}

/** Password reset email of a staff user: a one-time link, never the password itself. */
export function resetMail(d: { firm: string; name: string; link: string; hours: number }, lang: "fr" | "en") {
  const fr = lang === "fr";
  const subject = fr ? `Réinitialisation de votre mot de passe ${d.firm}` : `Reset your ${d.firm} password`;
  const intro = fr ? `Un administrateur de ${d.firm} vous envoie ce lien pour choisir un nouveau mot de passe (valide ${d.hours} h, un seul usage).` : `An administrator at ${d.firm} sent you this link to choose a new password (valid ${d.hours} h, single use).`;
  const html = wrap(d.firm, `<p>${fr ? "Bonjour" : "Hello"} ${esc(d.name)},</p><p>${esc(intro)}</p><p><a href="${esc(d.link)}" style="display:inline-block;padding:10px 18px;border-radius:8px;background:#6d4aff;color:#fff;text-decoration:none">${fr ? "Choisir un mot de passe" : "Choose a password"}</a></p>`);
  return { subject, html, text: `${intro}\n\n${d.link}` };
}

/** Welcome email of a client portal user: a one-time link to choose a password (the password itself is never sent). */
export function welcomeMail(d: { firm: string; name: string; link: string; hours: number }, lang: "fr" | "en") {
  const fr = lang === "fr";
  const subject = fr ? `Votre accès au portail ${d.firm}` : `Your ${d.firm} portal access`;
  const intro = fr ? `Un accès au portail client de ${d.firm} a été créé pour vous. Choisissez votre mot de passe avec le lien ci-dessous (valide ${d.hours} h).` : `A ${d.firm} client portal account was created for you. Choose your password with the link below (valid for ${d.hours} h).`;
  const html = wrap(d.firm, `<p>${fr ? "Bonjour" : "Hello"} ${esc(d.name)},</p><p>${esc(intro)}</p><p><a href="${esc(d.link)}" style="display:inline-block;padding:10px 18px;border-radius:8px;background:#6d4aff;color:#fff;text-decoration:none">${fr ? "Choisir mon mot de passe" : "Choose my password"}</a></p><p style="color:#666;font-size:13px">${esc(d.link)}</p>`);
  return { subject, html, text: `${intro}\n\n${d.link}` };
}

export interface CreditMailData { firm: string; number: string; client: string; total: number; issueDate: string; invoiceNumber: string | null; reason: string; note?: string }
export function creditNoteMail(d: CreditMailData, lang: "fr" | "en"): { subject: string; html: string; text: string } {
  const fr = lang === "fr";
  const subject = fr ? `Note de crédit ${d.number}` : `Credit note ${d.number}`;
  const intro = fr ? "Veuillez trouver ci-joint votre note de crédit (PDF)." : "Please find your credit note attached (PDF).";
  const rows: [string, string][] = [[fr ? "Note de crédit" : "Credit note", d.number], ["Date", day(d.issueDate, lang)], ...(d.invoiceNumber ? [[fr ? "Facture visée" : "Invoice", d.invoiceNumber] as [string, string]] : []), ...(d.reason ? [[fr ? "Motif" : "Reason", d.reason] as [string, string]] : []), ["Total", money(d.total, lang)]];
  const html = wrap(d.firm, `<p>${fr ? "Bonjour" : "Hello"} ${esc(d.client)},</p><p>${intro}</p><table style="border-collapse:collapse">${rows.map(([k, v]) => `<tr><td style="padding:4px 14px 4px 0;color:#666">${esc(k)}</td><td style="padding:4px 0">${esc(v)}</td></tr>`).join("")}</table>${d.note ? `<p>${esc(d.note).replace(/\n/g, "<br>")}</p>` : ""}`);
  return { subject, html, text: `${intro}\n\n${rows.map(([k, v]) => `${k}: ${v}`).join("\n")}${d.note ? `\n\n${d.note}` : ""}` };
}
