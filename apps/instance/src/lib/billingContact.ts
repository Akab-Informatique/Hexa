import { pool } from "../db.ts";
import { validEmail } from "./mail.ts";

/**
 * Where a client's invoices, credit notes and reminders go: the billing contact (the one picked on the client file, else the
 * one flagged "billing"), else the billing email typed in the client's billing tab. Never the client's general email:
 * a firm must name who receives its bills. No address = nothing is sent (`no_billing_contact`).
 */
export async function billingRecipient(clientId: string): Promise<{ name: string; email: string | null; contactName: string | null }> {
  const cl = (await pool.query("select name, billing_email, billing_contact_id from clients where id = $1", [clientId])).rows[0];
  if (!cl) return { name: "", email: null, contactName: null };
  const contacts = (await pool.query(
    "select id, name, email, is_billing from client_contacts where client_id = $1 and email <> '' order by (id = $2) desc, is_billing desc, created_at limit 3", [clientId, cl.billing_contact_id])).rows;
  const chosen = contacts.find((k) => k.id === cl.billing_contact_id && validEmail(k.email));
  if (chosen) return { name: cl.name, email: String(chosen.email).trim(), contactName: chosen.name };
  // An address typed in the billing tab frees the link to a contact (and then wins over a stale "billing" flag).
  if (validEmail(cl.billing_email)) return { name: cl.name, email: String(cl.billing_email).trim(), contactName: null };
  const flagged = contacts.find((k) => k.is_billing && validEmail(k.email));
  return { name: cl.name, email: flagged ? String(flagged.email).trim() : null, contactName: flagged?.name ?? null };
}
