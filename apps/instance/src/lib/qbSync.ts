import { pool } from "../db.ts";
import { audit } from "../auth/access.ts";
import { settings } from "../routes/accounting.ts";
import { allCustomers, createCustomer, customerHash, linkCreditToInvoice, normName, pushCreditMemo, pushInvoice, pushPaymentBody, qbConn, qbSettings, updateCustomer, voidCreditMemo, voidLinkPayment, type QbSettings } from "./quickbooks.ts";
import { loadIntegration, ServiceError } from "./services.ts";

// QuickBooks stays in step with the portal: an invoice or credit note that goes out is pushed by itself (idempotent: sent again =
// updated, never doubled). A failure never blocks what the user did here: it is stored on the document (quickbooks_error), shown
// with a "Retry" button, and retried by the periodic tick.
const why = (e: unknown) => (e instanceof ServiceError ? `${e.code}${e.detail ? `: ${e.detail}` : ""}` : "failed").slice(0, 300);

export async function qbConnected(): Promise<boolean> {
  const c = await qbConn();
  return Boolean(c?.connected && !c.needsReauth);
}

/**
 * Connected but asking to sign in again (an earlier call, such as the number check at creation, saw the token refused): the
 * document is not lost silently. The error is stored on it, so "Retry" and the periodic tick send it after the reconnection.
 */
export async function storeReauthError(table: "invoices" | "credit_notes", id: string): Promise<boolean> {
  const c = await qbConn();
  if (!c?.connected || !c.needsReauth) return false;
  if (!(await qbSettings()).sync[table === "invoices" ? "invoices" : "creditMemos"]) return false; // that sync is switched off: nothing to retry
  await pool.query(`update ${table} set quickbooks_error = 'qb_reauth' where id = $1 and quickbooks_id is null`, [id]);
  return true;
}

interface ClientRow { client_id: string; client_name: string; customer_id: string | null; billing_email: string; client_email: string; address: string; city: string; province: string; postal_code: string; phone: string; qb_sync_hash: string }
const detailsOf = (c: ClientRow) => ({ email: c.billing_email || c.client_email, address: c.address, city: c.city, province: c.province, postalCode: c.postal_code, phone: c.phone });
async function customerOf(inv: ClientRow, s: QbSettings): Promise<string> {
  if (inv.customer_id) {
    // Linked already: its e-mail, phone and billing address follow the client, but only when they changed since the last sync.
    if (s.sync.customers) {
      const h = customerHash(detailsOf(inv));
      if (h !== inv.qb_sync_hash) {
        try { await updateCustomer(inv.customer_id, detailsOf(inv)); await pool.query("update clients set qb_synced_at = now(), qb_sync_hash = $2 where id = $1", [inv.client_id, h]); }
        catch (e) { console.error("[quickbooks] customer update", inv.client_id, why(e)); } // never blocks the invoice; tried again next time
      }
    }
    return inv.customer_id;
  }
  // The client is not a QuickBooks customer yet: tie it to the customer of the same name, or make it (when customer sync is on).
  const found = (await allCustomers()).find((x) => normName(x.DisplayName) === normName(inv.client_name));
  if (!found && !s.sync.customers) throw new ServiceError(409, "qb_customer_not_linked");
  const cu = found ?? await createCustomer({ name: inv.client_name, ...detailsOf(inv) });
  await pool.query("update clients set quickbooks_id = $2, qb_synced_at = now(), qb_sync_hash = $3 where id = $1", [inv.client_id, cu.Id, customerHash(detailsOf(inv))]);
  return cu.Id;
}

/** Kind of the time behind an invoice line (needs alias l = invoice_lines): 't1' / 't2' for an "impôt" task of an individual / business client, 'time' for other time, null when the line holds no time. Mixed kinds give 'time'. */
const TIME_KIND = `(select case when count(*) = 0 then null when count(distinct k) = 1 then min(k) else 'time' end from (
    select case when t.task_type = 'impot' then (case c.client_type when 'individual' then 't1' when 'business' then 't2' else 'time' end) else 'time' end as k
      from invoice_line_items li join billing_items b on b.id = li.billing_item_id and b.source = 'time'
      left join timesheet_entries e on e.id = b.source_id left join tasks t on t.id = e.task_id left join clients c on c.id = b.client_id
     where li.line_id = l.id) kk)`;
const timeItem = (s: { timeItemId: string; taxT1ItemId: string; taxT2ItemId: string }, kind: string | null): string | null =>
  kind ? ((kind === "t1" ? s.taxT1ItemId : kind === "t2" ? s.taxT2ItemId : "") || s.timeItemId || null) : null;

const CL = "cl.name as client_name, cl.quickbooks_id as customer_id, cl.billing_email, cl.email as client_email, cl.address, cl.city, cl.province, cl.postal_code, cl.phone, cl.qb_sync_hash";

/** `fresh`: the QuickBooks document was deleted there; create it again with a new requestid (QuickBooks would replay the old answer for the same one). */
export async function syncInvoice(id: string, userId: string | null, opts: { fresh?: boolean } = {}) {
  const inv = (await pool.query(`select i.*, ${CL} from invoices i join clients cl on cl.id = i.client_id where i.id = $1`, [id])).rows[0];
  if (!inv) throw new ServiceError(404, "not_found");
  const s = await qbSettings();
  // A draft goes to QuickBooks only when the firm chose "push at creation"; it is updated (sparse) when edited and when sent.
  if (inv.status === "void" || (inv.status === "draft" && s.pushAt !== "creation")) throw new ServiceError(409, "invoice_not_sent");
  // The line's item is the one mapped to its service (null = the default item); time lines have no service. The administration fee line goes to its own item (adminFeeItemId), else the default one.
  const lines = (await pool.query(
    `select l.description, l.quantity, l.unit_price, l.taxable, l.kind,
            ${TIME_KIND} as time_kind,
            (select sv.qb_item_id from invoice_line_items li join billing_items b on b.id = li.billing_item_id join services sv on sv.id = b.service_id
              where li.line_id = l.id and sv.qb_item_id is not null order by b.work_date nulls last, b.created_at limit 1) as qb_item_id
       from invoice_lines l where l.invoice_id = $1 order by l.position`, [id])).rows;
  const rates = await settings();
  try {
    const customerId = await customerOf(inv, s);
    const r = await pushInvoice({
      fresh: opts.fresh,
      number: inv.number, customerId, issueDate: String(inv.issue_date).slice(0, 10), dueDate: String(inv.due_date).slice(0, 10), note: inv.po_number ? `PO: ${inv.po_number}` : "", memo: String(inv.notes ?? ""),
      email: inv.billing_email || inv.client_email || "", lines: lines.map((l) => ({ description: l.description, quantity: Number(l.quantity), unitPrice: Number(l.unit_price), taxable: l.taxable !== false, itemId: l.kind === "admin_fee" ? (s.adminFeeItemId || null) : (l.qb_item_id || timeItem(s, l.time_kind) || null) })),
      gst: Number(inv.gst), qst: Number(inv.qst), gstRate: rates.gst, qstRate: rates.qst, existing: inv.quickbooks_id ? { id: inv.quickbooks_id } : undefined,
    });
    // After each send the totals are compared: a difference keeps the link but is shown, never hidden.
    const mismatch = Math.abs(r.total - Number(inv.total)) > 0.005;
    const warning = mismatchText(mismatch, r.taxMismatch, r, Number(inv.total), Number(inv.gst) + Number(inv.qst));
    await pool.query("update invoices set quickbooks_id = $2, quickbooks_synced_at = now(), quickbooks_error = $3, quickbooks_tax_total = $4, quickbooks_tax_mismatch = $5 where id = $1", [id, r.id, warning.text, r.taxTotal, r.taxMismatch]);
    await audit("quickbooks.invoice", { userId, target: inv.number, detail: { qbId: r.id, updated: Boolean(inv.quickbooks_id), draft: inv.status === "draft" } });
    return { ok: true as const, quickbooksId: r.id, updated: Boolean(inv.quickbooks_id), warning: warning.code };
  } catch (e) {
    await pool.query("update invoices set quickbooks_error = $2 where id = $1", [id, why(e)]);
    await audit("quickbooks.invoice_failed", { userId, target: inv.number, detail: { reason: why(e) } }).catch(() => {});
    throw e;
  }
}

/** What is stored (and shown) when QuickBooks' total or tax differs from the portal's; empty when they agree. */
function mismatchText(totalBad: boolean, taxBad: boolean, r: { total: number; taxTotal: number | null }, total: number, tax: number) {
  if (totalBad) return { code: "total_mismatch" as const, text: `total_mismatch: QuickBooks ${r.total.toFixed(2)} vs ${total.toFixed(2)}${r.taxTotal != null ? ` (tax ${r.taxTotal.toFixed(2)} vs ${tax.toFixed(2)})` : ""}` };
  if (taxBad) return { code: "tax_mismatch" as const, text: `tax_mismatch: QuickBooks tax ${(r.taxTotal ?? 0).toFixed(2)} vs ${tax.toFixed(2)}` };
  return { code: null, text: "" };
}

/** Pushes the invoice when QuickBooks is connected and invoice sync is on; never throws. "off" = not connected or switched off, "error" = stored for a retry. */
export async function autoSyncInvoice(id: string, userId: string | null): Promise<"synced" | "off" | "error"> {
  try { if (await storeReauthError("invoices", id)) return "error"; if (!(await qbConnected()) || !(await qbSettings()).sync.invoices) return "off"; await syncInvoice(id, userId); return "synced"; }
  catch (e) { console.error("[quickbooks] auto invoice", id, why(e)); return "error"; }
}

/** "Push at creation": a new or edited draft goes to QuickBooks too. Does nothing in the default "push when sent" mode. */
export async function autoPushDraft(id: string, userId: string | null): Promise<"synced" | "off" | "error"> {
  try { if ((await qbSettings()).pushAt !== "creation") return "off"; return await autoSyncInvoice(id, userId); }
  catch { return "error"; }
}

export async function syncCreditNote(id: string, userId: string | null, opts: { fresh?: boolean } = {}) {
  const cn = (await pool.query(`select n.*, ${CL}, inv.quickbooks_id as invoice_qb_id, inv.status as invoice_status from credit_notes n join clients cl on cl.id = n.client_id left join invoices inv on inv.id = n.invoice_id where n.id = $1`, [id])).rows[0];
  if (!cn) throw new ServiceError(404, "not_found");
  if (cn.status !== "issued") throw new ServiceError(409, "credit_note_not_issued");
  const lines = (await pool.query("select description, quantity, unit_price, taxable from credit_note_lines where credit_note_id = $1 order by position", [id])).rows;
  const rates = await settings();
  const s = await qbSettings();
  // A credit made from an invoice posts each line on the same QuickBooks item as on the invoice (matched by description; the fee line on the fee item).
  const itemByDesc = new Map<string, string | null>();
  if (cn.invoice_id) {
    const il = (await pool.query(
      `select l.description, l.kind,
              ${TIME_KIND} as time_kind,
              (select sv.qb_item_id from invoice_line_items li join billing_items b on b.id = li.billing_item_id join services sv on sv.id = b.service_id
                where li.line_id = l.id and sv.qb_item_id is not null order by b.work_date nulls last, b.created_at limit 1) as qb_item_id
         from invoice_lines l where l.invoice_id = $1 order by l.position`, [cn.invoice_id])).rows;
    for (const x of il) if (!itemByDesc.has(x.description)) itemByDesc.set(x.description, x.kind === "admin_fee" ? (s.adminFeeItemId || null) : (x.qb_item_id || timeItem(s, x.time_kind) || null));
  }
  try {
    const customerId = await customerOf(cn, s);
    const r = await pushCreditMemo({
      fresh: opts.fresh,
      number: cn.number, customerId, issueDate: String(cn.issue_date).slice(0, 10), note: String(cn.notes ?? ""), memo: String(cn.reason ?? ""), email: cn.billing_email || cn.client_email || "",
      lines: lines.map((l) => ({ description: l.description, quantity: Number(l.quantity), unitPrice: Number(l.unit_price), taxable: l.taxable !== false, itemId: itemByDesc.get(l.description) ?? null })), gst: Number(cn.gst), qst: Number(cn.qst), gstRate: rates.gst, qstRate: rates.qst,
      existing: cn.quickbooks_id ? { id: cn.quickbooks_id } : undefined,
    });
    const mismatch = Math.abs(r.total - Number(cn.total)) > 0.005;
    const warning = mismatchText(mismatch, r.taxMismatch, r, Number(cn.total), Number(cn.gst) + Number(cn.qst));
    await pool.query("update credit_notes set quickbooks_id = $2, quickbooks_synced_at = now(), quickbooks_error = $3, quickbooks_tax_total = $4, quickbooks_tax_mismatch = $5 where id = $1", [id, r.id, warning.text, r.taxTotal, r.taxMismatch]);
    // Applied to an invoice here = applied there too (the invoice goes to QuickBooks first if it never did).
    let linkError = "";
    if (cn.invoice_id && !cn.quickbooks_link_id && cn.invoice_status !== "draft" && cn.invoice_status !== "void") {
      try {
        let invQb = cn.invoice_qb_id as string | null;
        if (!invQb) invQb = (await syncInvoice(cn.invoice_id, userId)).quickbooksId;
        const link = await linkCreditToInvoice({ customerId, invoiceId: invQb, creditId: r.id, amount: Number(cn.total), date: String(cn.issue_date).slice(0, 10) });
        await pool.query("update credit_notes set quickbooks_link_id = $2 where id = $1", [id, link.id]);
      } catch (e) { linkError = `link_failed: ${why(e)}`.slice(0, 300); await pool.query("update credit_notes set quickbooks_error = $2 where id = $1", [id, linkError]); }
    }
    await audit("quickbooks.credit_note", { userId, target: cn.number, detail: { qbId: r.id, updated: Boolean(cn.quickbooks_id), linkError } });
    if (linkError) throw new ServiceError(502, "qb_link_failed", linkError);
    return { ok: true as const, quickbooksId: r.id, updated: Boolean(cn.quickbooks_id), warning: warning.code };
  } catch (e) {
    if (!(e instanceof ServiceError && e.code === "qb_link_failed")) await pool.query("update credit_notes set quickbooks_error = $2 where id = $1", [id, why(e)]);
    await audit("quickbooks.credit_note_failed", { userId, target: cn.number, detail: { reason: why(e) } }).catch(() => {});
    throw e;
  }
}

export async function autoSyncCreditNote(id: string, userId: string | null): Promise<"synced" | "off" | "error"> {
  try { if (await storeReauthError("credit_notes", id)) return "error"; if (!(await qbConnected()) || !(await qbSettings()).sync.creditMemos) return "off"; await syncCreditNote(id, userId); return "synced"; }
  catch (e) { console.error("[quickbooks] auto credit note", id, why(e)); return "error"; }
}

/** Voids a credit note in QuickBooks (the linking payment first). Never throws: a failure is stored as `void_pending` and retried. */
export async function voidCreditNoteInQb(id: string, userId: string | null): Promise<"voided" | "off" | "error"> {
  const cn = (await pool.query("select number, quickbooks_id, quickbooks_link_id from credit_notes where id = $1", [id])).rows[0];
  if (!cn?.quickbooks_id) return "off";
  try {
    if (!(await qbConnected())) throw new ServiceError(409, "quickbooks_not_connected");
    if (cn.quickbooks_link_id) { await voidLinkPayment(cn.quickbooks_link_id); await pool.query("update credit_notes set quickbooks_link_id = null where id = $1", [id]); }
    await voidCreditMemo(cn.quickbooks_id);
    await pool.query("update credit_notes set quickbooks_synced_at = now(), quickbooks_error = '' where id = $1", [id]);
    await audit("quickbooks.credit_note_voided", { userId, target: cn.number });
    return "voided";
  } catch (e) {
    await pool.query("update credit_notes set quickbooks_error = $2 where id = $1", [id, `void_pending: ${why(e)}`.slice(0, 300)]);
    console.error("[quickbooks] void credit note", id, why(e));
    return "error";
  }
}

// ---------------------------------------------------------------- Payments recorded here, pushed back to QuickBooks
const paying = new Set<string>();

/**
 * Pushes one payment recorded in the portal to QuickBooks as a Payment tied to its invoice. Never for a payment brought from QuickBooks
 * (method "quickbooks") or a credit-note application (those have their own link), never twice (the id is kept, and the request id
 * answers a retry with the first result), and only when payment sync is on and the invoice is already in QuickBooks.
 */
export async function syncPayment(id: string, userId: string | null): Promise<"synced" | "skipped"> {
  if (paying.has(id)) return "skipped";
  paying.add(id);
  try {
    const p = (await pool.query(
      `select p.id, p.amount_cents, p.paid_on, p.reference, p.method, p.credit_note_id, p.quickbooks_id, i.quickbooks_id as invoice_qb, i.number, i.status, cl.quickbooks_id as customer_id
         from invoice_payments p join invoices i on i.id = p.invoice_id join clients cl on cl.id = i.client_id where p.id = $1`, [id])).rows[0];
    if (!p || p.quickbooks_id || p.credit_note_id || p.method === "quickbooks" || p.status === "void") return "skipped";
    if (!(await qbSettings()).sync.payments || !p.invoice_qb || !p.customer_id) return "skipped";
    try {
      const r = await pushPaymentBody(id, { customerId: p.customer_id, invoiceId: p.invoice_qb, amountCents: Number(p.amount_cents), date: String(p.paid_on).slice(0, 10), reference: String(p.reference ?? ""), number: p.number });
      await pool.query("update invoice_payments set quickbooks_id = $2, quickbooks_error = '' where id = $1 and quickbooks_id is null", [id, r.id]);
      await audit("quickbooks.payment", { userId, target: p.number, detail: { qbId: r.id, cents: Number(p.amount_cents) } });
      return "synced";
    } catch (e) {
      await pool.query("update invoice_payments set quickbooks_error = $2 where id = $1", [id, why(e)]);
      await audit("quickbooks.payment_failed", { userId, target: p.number, detail: { reason: why(e) } }).catch(() => {});
      throw e;
    }
  } finally { paying.delete(id); }
}

/** Pushes the payment when QuickBooks is connected; never throws (a failure is stored on the payment and retried by the tick). */
export async function autoSyncPayment(id: string, userId: string | null): Promise<"synced" | "off" | "error"> {
  try { if (!(await qbConnected())) return "off"; return (await syncPayment(id, userId)) === "synced" ? "synced" : "off"; }
  catch (e) { console.error("[quickbooks] auto payment", id, why(e)); return "error"; }
}

/**
 * A payment that was pushed is deleted here: its QuickBooks Payment is voided so the balances stay equal. If that fails (offline,
 * not connected) the QuickBooks id is kept in quickbooks_pending_voids and retried by the tick; until then the invoice is not pulled.
 */
export async function voidPaymentInQb(qbId: string, invoiceId: string, userId: string | null): Promise<"voided" | "error"> {
  try {
    if (!(await qbConnected())) throw new ServiceError(409, "quickbooks_not_connected");
    await voidLinkPayment(qbId);
    await pool.query("delete from quickbooks_pending_voids where kind = 'payment' and qb_id = $1", [qbId]);
    await audit("quickbooks.payment_voided", { userId, target: invoiceId, detail: { qbId } });
    return "voided";
  } catch (e) {
    await pool.query("insert into quickbooks_pending_voids (kind, qb_id, invoice_id, error) values ('payment', $1, $2, $3) on conflict (kind, qb_id) do update set error = excluded.error", [qbId, invoiceId, `void_pending: ${why(e)}`.slice(0, 300)]);
    console.error("[quickbooks] void payment", qbId, why(e));
    return "error";
  }
}

/** Pushes the payments still waiting (never pushed or failed) whose invoice is in QuickBooks, at most 50 at a time. Does nothing when payment sync is off. */
export async function pushPendingPayments(userId: string | null): Promise<{ pushed: number; errors: number }> {
  if (!(await qbConnected()) || !(await qbSettings()).sync.payments) return { pushed: 0, errors: 0 };
  // Only payments recorded since this feature was switched on (set by migration 0046 on an existing QuickBooks setup): older ones were
  // most likely entered in QuickBooks by hand too, and pushing them again would pay the invoice twice there.
  const from = (await loadIntegration("quickbooks")).config.paymentsPushFrom || "1970-01-01";
  const pays = (await pool.query(
    `select p.id from invoice_payments p join invoices i on i.id = p.invoice_id
      where p.quickbooks_id is null and p.credit_note_id is null and p.method <> 'quickbooks' and p.created_at >= $1::timestamptz and i.quickbooks_id is not null and i.status in ('sent','paid') order by p.created_at limit 50`, [from])).rows;
  let pushed = 0, errors = 0;
  for (const r of pays) { const o = await autoSyncPayment(r.id, userId); if (o === "synced") pushed++; else if (o === "error") errors++; }
  return { pushed, errors };
}

/** The periodic tick: pushes what is still waiting (sent after the connection, never synced or failed), at most 50 each time. */
export async function retryPendingSyncs(): Promise<{ invoices: number; creditNotes: number; payments: number }> {
  if (!(await qbConnected())) return { invoices: 0, creditNotes: 0, payments: 0 };
  const cfg = await loadIntegration("quickbooks");
  const s = await qbSettings();
  const since = cfg.config.connectedAt || "1970-01-01";
  let invoices = 0, creditNotes = 0, payments = 0;
  if (s.sync.invoices) {
    const inv = (await pool.query(
      `select id from invoices where ((status in ('sent','paid') and sent_at >= $1::timestamptz) or (status = 'draft' and $2 and created_at >= $1::timestamptz))
          and quickbooks_error not like 'qb_missing%' and (quickbooks_id is null or (quickbooks_error <> '' and quickbooks_error not like 'total_mismatch%' and quickbooks_error not like 'tax_mismatch%')) order by created_at limit 50`, [since, s.pushAt === "creation"])).rows;
    for (const r of inv) if ((await autoSyncInvoice(r.id, null)) === "synced") invoices++;
  }
  if (s.sync.creditMemos) {
    const cns = (await pool.query(
      `select id, status from credit_notes where (status = 'issued' and quickbooks_error not like 'qb_missing%' and issued_at >= $1::timestamptz and (quickbooks_id is null or (quickbooks_error <> '' and quickbooks_error not like 'total_mismatch%' and quickbooks_error not like 'tax_mismatch%') or (invoice_id is not null and quickbooks_link_id is null)))
          or (status = 'void' and quickbooks_error like 'void_pending%') order by created_at limit 50`, [since])).rows;
    for (const r of cns) if ((r.status === "void" ? await voidCreditNoteInQb(r.id, null) : await autoSyncCreditNote(r.id, null)) !== "error") creditNotes++;
  }
  payments = (await pushPendingPayments(null)).pushed;
  // A deleted payment that could not be voided yet (kept even when payment sync is off: it exists in QuickBooks).
  const voids = (await pool.query("select qb_id, invoice_id from quickbooks_pending_voids where kind = 'payment' order by created_at limit 50")).rows;
  for (const v of voids) await voidPaymentInQb(v.qb_id, v.invoice_id, null);
  return { invoices, creditNotes, payments };
}
