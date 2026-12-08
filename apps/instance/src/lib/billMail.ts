import { config } from "../config.ts";
import { getSetting, pool, setSetting } from "../db.ts";
import * as license from "../license.ts";
import { formatMoney } from "./bills.ts";
import { mailReady, sendMail, validEmail, type Recipient } from "./mail.ts";
import { quebecToday } from "./quebecDate.ts";

// Emails of the client bills feature, in French, through the firm's Mailjet. They never make a request fail: every sender swallows its errors.
// Links point to the web app: /bills/:id for the client's users, /accounting/client-bills/:id for the firm.

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const clientLink = (id: string) => `${config.publicUrl}/bills/${id}`;
const staffLink = (id: string) => `${config.publicUrl}/accounting/client-bills/${id}`;

interface BillBrief { id: string; title: string; vendor: string | null; number: string | null; totalCents: number | null; clientName: string; link: string }
const label = (b: BillBrief) => [b.vendor || b.title, b.number ? `nº ${b.number}` : "", b.totalCents != null ? formatMoney(b.totalCents) : ""].filter(Boolean).join(" · ");

export interface BillMail { subject: string; html: string; text: string }
const frame = (firm: string, intro: string, rows: string[][], items: BillBrief[], cta: string) => {
  const list = items.map((b) => `<tr><td style="padding:6px 0"><a href="${esc(b.link)}">${esc(label(b))}</a><br><span style="color:#666;font-size:13px">${esc(b.clientName)}</span></td></tr>`).join("");
  const html = `<div style="font-family:Segoe UI,Arial,sans-serif;font-size:15px;color:#1a1a1f;max-width:600px"><p>${esc(intro)}</p>`
    + (rows.length ? `<table style="border-collapse:collapse">${rows.map(([k, v]) => `<tr><td style="padding:3px 14px 3px 0;color:#666">${esc(k!)}</td><td>${esc(v!)}</td></tr>`).join("")}</table>` : "")
    + `<table style="border-collapse:collapse">${list}</table><p style="margin-top:18px"><a href="${esc(items[0]!.link)}" style="display:inline-block;padding:10px 18px;border-radius:8px;background:#6d4aff;color:#fff;text-decoration:none">${esc(cta)}</a></p><p style="margin-top:28px;color:#666">${esc(firm)}</p></div>`;
  const text = `${intro}\n\n${rows.map(([k, v]) => `${k} : ${v}`).join("\n")}${rows.length ? "\n\n" : ""}${items.map((b) => `- ${label(b)} (${b.clientName})\n  ${b.link}`).join("\n")}`;
  return { html, text };
};

// Pure texts (unit-tested)
export function submittedMail(firm: string, b: BillBrief): BillMail {
  const subject = `Facture à approuver : ${label(b)}`;
  return { subject, ...frame(firm, `Une facture fournisseur attend votre approbation (${b.clientName}).`, [], [b], "Ouvrir la facture") };
}
export function returnedMail(firm: string, b: BillBrief, kind: "return" | "refuse", comment: string): BillMail {
  const refused = kind === "refuse";
  const subject = `Facture ${refused ? "refusée" : "retournée"} : ${label(b)}`;
  return { subject, ...frame(firm, `Votre facture a été ${refused ? "refusée" : "retournée pour correction"} par un approbateur.`, [["Commentaire", comment]], [b], "Ouvrir la facture") };
}
export function approvedMail(firm: string, b: BillBrief): BillMail {
  const subject = `Facture approuvée à classer : ${label(b)}`;
  return { subject, ...frame(firm, `Une facture fournisseur a été approuvée par ${b.clientName} et attend d'être traitée.`, [], [b], "Ouvrir la facture") };
}
export function toFixMail(firm: string, b: BillBrief, message: string): BillMail {
  const subject = `Facture à corriger : ${label(b)}`;
  return { subject, ...frame(firm, `Le cabinet demande une correction avant de classer cette facture. Merci de la corriger puis de l'approuver de nouveau.`, [["Message du cabinet", message]], [b], "Ouvrir la facture") };
}
export function digestMail(firm: string, intro: string, items: BillBrief[], cta: string): BillMail {
  return { subject: `${intro} (${items.length})`, ...frame(firm, `${intro} : ${items.length} facture(s).`, [], items, cta) };
}

// ------------------------------------------------------------------ Senders
const firmName = () => license.current().branding.appName;
const safe = async (f: () => Promise<unknown>) => { try { await f(); } catch (e) { console.error("[bill-mail]", e instanceof Error ? e.message.slice(0, 200) : "failed"); } };
async function deliver(to: Recipient[], m: BillMail) {
  const list = to.filter((r) => validEmail(r.email));
  if (!list.length || !(await mailReady())) return;
  await sendMail({ to: list, ...m });
}

async function brief(billId: string, staff = false): Promise<(BillBrief & { clientId: string; createdBy: string | null; approvedBy: string | null; mode: string; staffEmail: string | null }) | null> {
  const r = (await pool.query(
    `select b.id, b.title, b.vendor, b.number, b.total_cents, b.client_id, b.created_by, b.approved_by, c.name as client_name, s.notify_mode, s.staff_notify_email
       from bills b join clients c on c.id = b.client_id left join client_bill_settings s on s.client_id = b.client_id where b.id = $1`, [billId])).rows[0];
  if (!r) return null;
  return { id: r.id, title: r.title, vendor: r.vendor, number: r.number, totalCents: r.total_cents == null ? null : Number(r.total_cents), clientName: r.client_name, link: staff ? staffLink(r.id) : clientLink(r.id),
    clientId: r.client_id, createdBy: r.created_by, approvedBy: r.approved_by, mode: r.notify_mode ?? "immediate", staffEmail: r.staff_notify_email };
}
const approversOf = async (clientId: string, exceptUserId: string | null = null): Promise<Recipient[]> =>
  (await pool.query("select email, name from users where kind = 'client' and client_id = $1 and bill_role = 'approver' and active and ($2::uuid is null or id <> $2)", [clientId, exceptUserId])).rows
    .map((u) => ({ email: u.email as string, name: u.name as string }));

/** A bill needs an approver (submitted, or half approved): immediate mode only; the digest covers the other clients. */
export const notifySubmitted = (billId: string) => safe(async () => {
  const b = await brief(billId);
  if (!b || b.mode !== "immediate") return;
  await deliver(await approversOf(b.clientId, b.approvedBy), submittedMail(firmName(), b));
});

export const notifyReturned = (billId: string, kind: "return" | "refuse", comment: string) => safe(async () => {
  const b = await brief(billId);
  if (!b || !b.createdBy) return;
  const u = (await pool.query("select email, name from users where id = $1 and active", [b.createdBy])).rows[0];
  if (u) await deliver([{ email: u.email, name: u.name }], returnedMail(firmName(), b, kind, comment));
});

/** The firm learns that a bill is approved (immediate mode); with no staff_notify_email nothing is sent. */
export const notifyApproved = (billId: string) => safe(async () => {
  const b = await brief(billId, true);
  if (!b || b.mode !== "immediate" || !validEmail(b.staffEmail)) return;
  await deliver([{ email: b.staffEmail }], approvedMail(firmName(), b));
});

export const notifyToFix = (billId: string, message: string) => safe(async () => {
  const b = await brief(billId);
  if (!b) return;
  await deliver(await approversOf(b.clientId), toFixMail(firmName(), b, message));
});

// ------------------------------------------------------------------ Daily digest at 7:00 (Quebec)
/** Runs every few minutes; sends once per Quebec day, after 7:00, to the clients in "digest" mode. Returns the number of mails sent. */
export async function billDigestTick(now: Date = new Date()): Promise<number> {
  const today = quebecToday(now);
  const hour = Number(new Intl.DateTimeFormat("en-CA", { timeZone: "America/Toronto", hour: "2-digit", hour12: false }).format(now)) % 24;
  if (hour < 7) return 0;
  const key = "billDigest.lastDate";
  if ((await getSetting<string>(key)) === today) return 0;
  await setSetting(key, today); // before sending: a crash must never mail the same people twice
  let sent = 0;
  await safe(async () => {
    const clients = (await pool.query("select client_id, staff_notify_email from client_bill_settings where enabled and notify_mode = 'digest'")).rows;
    for (const cl of clients) {
      const rows = (await pool.query(
        `select b.id, b.title, b.vendor, b.number, b.total_cents, b.status, c.name as client_name from bills b join clients c on c.id = b.client_id
          where b.client_id = $1 and b.status in ('submitted','awaiting_second','to_fix','approved') order by b.created_at limit 200`, [cl.client_id])).rows;
      const mk = (r: (typeof rows)[number], staff: boolean): BillBrief => ({ id: r.id, title: r.title, vendor: r.vendor, number: r.number, totalCents: r.total_cents == null ? null : Number(r.total_cents), clientName: r.client_name, link: staff ? staffLink(r.id) : clientLink(r.id) });
      const toApprove = rows.filter((r) => r.status !== "approved").map((r) => mk(r, false));
      if (toApprove.length) {
        const to = await approversOf(cl.client_id);
        if (to.length && await mailReady()) { await safe(() => deliver(to, digestMail(firmName(), "Factures en attente de votre approbation", toApprove, "Ouvrir les factures"))); sent++; }
      }
      const approved = rows.filter((r) => r.status === "approved").map((r) => mk(r, true));
      if (approved.length && validEmail(cl.staff_notify_email)) { await safe(() => deliver([{ email: cl.staff_notify_email }], digestMail(firmName(), "Factures approuvées à classer", approved, "Ouvrir la facture"))); sent++; }
    }
  });
  return sent;
}
