import { pool } from "../db.ts";
import { audit } from "../auth/access.ts";
import { allCustomerEmails } from "./quickbooks.ts";
import { validEmail } from "./mail.ts";

export type BillingEmailStatus = "same" | "new" | "different" | "missing_in_qb" | "invalid";
export interface BillingEmailRow {
  clientId: string; clientName: string; qbName: string | null; portalEmail: string;
  /** The first valid address of the QuickBooks customer (the portal keeps one billing address). */
  qbEmail: string; /** What QuickBooks holds, as typed. */ qbRaw: string; /** QuickBooks holds more than one address: only the first is kept. */ multiple: boolean;
  status: BillingEmailStatus;
}

/** QuickBooks may hold several addresses in one field ("a@x.com, b@x.com"); the portal's billing email is a single address: the first valid one. */
export function firstAddress(raw: string | null | undefined): { email: string; multiple: boolean; valid: boolean } {
  const parts = String(raw ?? "").split(/[,;\s]+/).map((x) => x.trim()).filter(Boolean);
  const email = parts.find((x) => validEmail(x)) ?? "";
  return { email, multiple: parts.length > 1, valid: Boolean(email) };
}

export function statusOf(portal: string, qbRaw: string, found: boolean): { status: BillingEmailStatus; email: string; multiple: boolean } {
  const a = firstAddress(qbRaw);
  if (!found || !String(qbRaw ?? "").trim()) return { status: "missing_in_qb", email: "", multiple: false };
  if (!a.valid) return { status: "invalid", email: "", multiple: a.multiple };
  const p = String(portal ?? "").trim().toLowerCase();
  const status: BillingEmailStatus = !p ? "new" : p === a.email.toLowerCase() ? "same" : "different";
  return { status, email: a.email, multiple: a.multiple };
}

async function linkedClients(ids?: string[]): Promise<{ id: string; name: string; billing_email: string; quickbooks_id: string }[]> {
  return (await pool.query(
    `select id, name, billing_email, quickbooks_id from clients where status <> 'inactive' and quickbooks_id is not null ${ids ? "and id = any($1::uuid[])" : ""} order by lower(name)`, ids ? [ids] : [])).rows;
}

/** For each portal client matched to a QuickBooks customer: the portal's billing email next to QuickBooks'. Reads, changes nothing. */
export async function billingEmailPlan(): Promise<{ rows: BillingEmailRow[] }> {
  const clients = await linkedClients();
  if (!clients.length) return { rows: [] };
  const byId = new Map((await allCustomerEmails()).map((x) => [x.Id, x]));
  return { rows: clients.map((cl) => rowOf(cl, byId.get(cl.quickbooks_id))) };
}

function rowOf(cl: { id: string; name: string; billing_email: string }, cu: { DisplayName: string; PrimaryEmailAddr?: { Address?: string } } | undefined): BillingEmailRow {
  const raw = String(cu?.PrimaryEmailAddr?.Address ?? "").trim();
  const s = statusOf(cl.billing_email, raw, Boolean(cu));
  return { clientId: cl.id, clientName: cl.name, qbName: cu?.DisplayName ?? null, portalEmail: cl.billing_email ?? "", qbEmail: s.email, qbRaw: raw, multiple: s.multiple, status: s.status };
}

/** Copies QuickBooks' email into the billing email of the chosen clients only (QuickBooks is read again now). Never touches another client. */
export async function applyBillingEmails(clientIds: string[], userId: string | null): Promise<{ applied: number; skipped: { clientId: string; name: string; reason: string }[] }> {
  const ids = [...new Set(clientIds)];
  const clients = await linkedClients(ids);
  const skipped: { clientId: string; name: string; reason: string }[] = ids.filter((i) => !clients.some((c) => c.id === i)).map((i) => ({ clientId: i, name: "", reason: "not_linked" }));
  const byId = new Map((await allCustomerEmails()).map((x) => [x.Id, x]));
  const changes: { clientId: string; name: string; from: string; to: string }[] = [];
  for (const cl of clients) {
    const r = rowOf(cl, byId.get(cl.quickbooks_id));
    if (r.status !== "new" && r.status !== "different") { skipped.push({ clientId: cl.id, name: cl.name, reason: r.status }); continue; }
    // As when the address is typed on the client file: it frees the link to a billing contact, so this address is the one used.
    await pool.query("update clients set billing_email = $2, billing_contact_id = null where id = $1", [cl.id, r.qbEmail]);
    changes.push({ clientId: cl.id, name: cl.name, from: cl.billing_email ?? "", to: r.qbEmail });
  }
  await audit("quickbooks.billing_emails", { userId, detail: { applied: changes.length, skipped: skipped.length, changes } });
  return { applied: changes.length, skipped };
}
