import { settings } from "../routes/accounting.ts";
import { pool } from "../db.ts";
import * as license from "../license.ts";
import { validEmail, type Mail } from "./mail.ts";

/**
 * Sender settings of the billing emails. The From address is always the verified sender of the Mailjet integration (set in
 * sendMail); the name shown is `fromName` (else the firm's name), replies go to `replyTo` (else the firm's email of the
 * invoice settings), and `ccEmail` / `bccEmail` get a copy of every invoice and credit note email.
 */
export async function senderOptions(withCopies = true): Promise<Pick<Mail, "fromName" | "replyTo" | "cc" | "bcc">> {
  const s = await settings();
  const reply = [s.replyTo, s.email].map((x) => (x ?? "").trim()).find((x) => validEmail(x));
  return {
    fromName: s.fromName.trim() || s.legalName || license.current().branding.appName,
    ...(reply ? { replyTo: { email: reply, name: s.legalName || license.current().branding.appName } } : {}),
    ...(withCopies && validEmail(s.ccEmail) ? { cc: [{ email: s.ccEmail.trim() }] } : {}),
    ...(withCopies && validEmail(s.bccEmail) ? { bcc: [{ email: s.bccEmail.trim() }] } : {}),
  };
}

/** The language of a client's documents and emails: the client's own setting, else the firm's default. */
export async function clientLang(clientId: string): Promise<"fr" | "en"> {
  const r = (await pool.query("select invoice_lang from clients where id = $1", [clientId])).rows[0];
  if (r?.invoice_lang === "fr" || r?.invoice_lang === "en") return r.invoice_lang;
  return (await settings()).defaultLang === "en" ? "en" : "fr";
}
