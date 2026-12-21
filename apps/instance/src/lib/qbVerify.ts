import { pool } from "../db.ts";
import { qbConn, qbo, qbSettings } from "./quickbooks.ts";
import { ServiceError } from "./services.ts";
import { syncCreditNote, syncInvoice } from "./qbSync.ts";

// Batch "Sync" button: shows per document whether QuickBooks really has it (read-only check by id, number and total),
// and sends again what is missing or in error (idempotent: sent again = updated, never doubled).
export type SyncKind = "invoice" | "credit_note";
export interface SyncResult {
  id: string; kind: SyncKind; number: string; status: "synced" | "error" | "pending" | "off";
  quickbooksId?: string; quickbooksNumber?: string; totalDiff?: { quickbooks: number; portal: number };
  code?: string; message?: { fr: string; en: string }; detail?: string; resent?: boolean;
}
export const SYNC_MAX = 200;

const MSG: Record<string, { fr: string; en: string }> = {
  qb_reauth: { fr: "QuickBooks demande de se reconnecter.", en: "QuickBooks asks you to sign in again." },
  qb_auth: { fr: "QuickBooks a refusé l'accès (reconnexion requise).", en: "QuickBooks refused access (reconnect needed)." },
  qb_missing: { fr: "Le document n'existe plus dans QuickBooks.", en: "The document no longer exists in QuickBooks." },
  number_mismatch: { fr: "Le numéro dans QuickBooks est différent de celui du portail.", en: "The number in QuickBooks differs from the portal's." },
  qb_customer_not_linked: { fr: "Le client n'est pas lié à un client QuickBooks.", en: "The client is not linked to a QuickBooks customer." },
  qb_validation: { fr: "QuickBooks a refusé le document (données invalides).", en: "QuickBooks rejected the document (invalid data)." },
  qb_link_failed: { fr: "Document envoyé, mais l'application à la facture a échoué.", en: "Document sent, but applying it to the invoice failed." },
  disabled_in_demo: { fr: "QuickBooks est désactivé en mode démo.", en: "QuickBooks is disabled in demo mode." },
  invoice_not_sent: { fr: "La facture n'est pas encore envoyée.", en: "The invoice is not sent yet." },
  credit_note_not_issued: { fr: "La note de crédit n'est pas émise.", en: "The credit note is not issued." },
  total_mismatch: { fr: "Le total dans QuickBooks est différent.", en: "The total in QuickBooks differs." },
  tax_mismatch: { fr: "Les taxes dans QuickBooks sont différentes.", en: "The taxes in QuickBooks differ." },
  quickbooks_error: { fr: "Erreur QuickBooks.", en: "QuickBooks error." },
};
const msgOf = (code: string) => MSG[code] ?? { fr: `Erreur QuickBooks (${code}).`, en: `QuickBooks error (${code}).` };
const codeOf = (stored: string) => /^[a-z_]+/.exec(stored)?.[0] || "quickbooks_error";

/** Reads one document in QuickBooks. Read only. Null = it does not exist (any more). */
export async function qbDocument(kind: SyncKind, qbId: string): Promise<{ number: string; total: number } | null> {
  try {
    const path = kind === "invoice" ? "invoice" : "creditmemo";
    const r = await qbo<any>("GET", `/${path}/${encodeURIComponent(qbId)}`);
    const d = kind === "invoice" ? r.Invoice : r.CreditMemo;
    return { number: String(d.DocNumber ?? ""), total: Number(d.TotalAmt) };
  } catch (e) { if (e instanceof ServiceError && e.code === "not_found") return null; throw e; }
}

const TABLE = { invoice: "invoices", credit_note: "credit_notes" } as const;

export async function syncBatch(kind: SyncKind, ids: string[] | undefined, userId: string | null, resend = false): Promise<{ results: SyncResult[]; capped: boolean }> {
  const table = TABLE[kind];
  const done = kind === "invoice" ? "status in ('sent','paid')" : "status = 'issued'";
  let rows: any[];
  if (ids?.length) {
    rows = (await pool.query(`select id, number, status, total, quickbooks_id, quickbooks_error from ${table} where id = any($1::uuid[]) order by created_at limit ${SYNC_MAX}`, [[...new Set(ids)].slice(0, SYNC_MAX)])).rows;
  } else {
    rows = (await pool.query(`select id, number, status, total, quickbooks_id, quickbooks_error from ${table} where ${done} and (quickbooks_id is null or quickbooks_error <> '') order by created_at desc limit ${SYNC_MAX}`)).rows;
  }
  const capped = (ids?.length ?? 0) > SYNC_MAX;
  let state: "ok" | "off" | "reauth" = "ok";
  try {
    const c = await qbConn();
    if (!c?.connected) state = "off";
    else if (c.needsReauth) state = "reauth";
    else if (!(await qbSettings()).sync[kind === "invoice" ? "invoices" : "creditMemos"]) state = "off";
  } catch { state = "off"; }
  const results: SyncResult[] = [];
  for (const r of rows) {
    const base = { id: r.id as string, kind, number: String(r.number) };
    if (state === "off") { results.push({ ...base, status: "off", ...(r.quickbooks_id ? { quickbooksId: String(r.quickbooks_id) } : {}) }); continue; }
    if (state === "reauth") { results.push({ ...base, status: "error", code: "qb_reauth", message: msgOf("qb_reauth") }); continue; }
    if (r.status === "draft") { results.push({ ...base, status: "pending", code: "draft" }); continue; }
    if (r.status === "void") { results.push({ ...base, status: "off", code: "void" }); continue; }
    try { results.push(await one(kind, r, userId, resend, base)); }
    catch (e) {
      const code = e instanceof ServiceError ? e.code : "quickbooks_error";
      results.push({ ...base, status: "error", code, message: msgOf(code), ...(e instanceof ServiceError && e.detail ? { detail: String(e.detail) } : {}) });
    }
  }
  return { results, capped };
}

async function one(kind: SyncKind, r: any, userId: string | null, resend: boolean, base: { id: string; kind: SyncKind; number: string }): Promise<SyncResult> {
  const send = async (recreate = false): Promise<SyncResult> => {
    const out = kind === "invoice" ? await syncInvoice(r.id, userId, { fresh: recreate }) : await syncCreditNote(r.id, userId, { fresh: recreate });
    const fresh = (await pool.query(`select total, quickbooks_error from ${TABLE[kind]} where id = $1`, [r.id])).rows[0];
    const err = String(fresh?.quickbooks_error ?? "");
    const res: SyncResult = { ...base, status: "synced", quickbooksId: out.quickbooksId, quickbooksNumber: base.number, resent: true };
    if (err.startsWith("total_mismatch") || err.startsWith("tax_mismatch")) { res.code = codeOf(err); res.message = msgOf(res.code); res.detail = err; }
    return res;
  };
  const stored = String(r.quickbooks_error ?? "");
  const warnOnly = stored.startsWith("total_mismatch") || stored.startsWith("tax_mismatch");
  if (!r.quickbooks_id) return send();
  if (stored && !warnOnly && stored !== "") {
    // In error: sent again (a document QuickBooks lost is recreated only on the explicit "Retry").
    if (stored.startsWith("qb_missing") && !resend) return { ...base, status: "error", code: "qb_missing", message: msgOf("qb_missing"), quickbooksId: String(r.quickbooks_id) };
    // "Retry" on a lost document: drop the dead link first, so it is created again instead of updating an id QuickBooks no longer has.
    if (stored.startsWith("qb_missing")) await pool.query(`update ${TABLE[kind]} set quickbooks_id = null, quickbooks_error = '' where id = $1`, [r.id]);
    return send(stored.startsWith("qb_missing"));
  }
  // Linked: check (read only) that QuickBooks still has it, with the same number and total.
  const d = await qbDocument(kind, String(r.quickbooks_id));
  if (!d) {
    if (!resend) { await pool.query(`update ${TABLE[kind]} set quickbooks_error = 'qb_missing' where id = $1`, [r.id]); return { ...base, status: "error", code: "qb_missing", message: msgOf("qb_missing"), quickbooksId: String(r.quickbooks_id) }; }
    await pool.query(`update ${TABLE[kind]} set quickbooks_id = null, quickbooks_error = '' where id = $1`, [r.id]);
    return send(true);
  }
  if (d.number !== String(r.number)) return { ...base, status: "error", code: "number_mismatch", message: msgOf("number_mismatch"), quickbooksId: String(r.quickbooks_id), quickbooksNumber: d.number, detail: `QuickBooks ${d.number} vs ${r.number}` };
  const res: SyncResult = { ...base, status: "synced", quickbooksId: String(r.quickbooks_id), quickbooksNumber: d.number };
  if (Math.abs(d.total - Number(r.total)) > 0.005) { res.totalDiff = { quickbooks: d.total, portal: Number(r.total) }; res.code = "total_mismatch"; res.message = msgOf("total_mismatch"); }
  return res;
}
