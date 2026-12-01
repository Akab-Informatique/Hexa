import { pool } from "../db.ts";
import { audit } from "../auth/access.ts";
import { settings } from "../routes/accounting.ts";
import { allCustomers, createCustomer, linkCreditToInvoice, normName, pushCreditMemo, pushInvoice, qbConn, voidCreditMemo, voidLinkPayment } from "./quickbooks.ts";
import { loadIntegration, ServiceError } from "./services.ts";

// QuickBooks stays in step with the portal: an invoice or credit note that goes out is pushed by itself (idempotent: sent again =
// updated, never doubled). A failure never blocks what the user did here: it is stored on the document (quickbooks_error), shown
// with a "Retry" button, and retried by the periodic tick.
const why = (e: unknown) => (e instanceof ServiceError ? `${e.code}${e.detail ? `: ${e.detail}` : ""}` : "failed").slice(0, 300);

export async function qbConnected(): Promise<boolean> {
  const c = await qbConn();
  return Boolean(c?.connected && !c.needsReauth);
}

interface ClientRow { client_id: string; client_name: string; customer_id: string | null; billing_email: string; client_email: string; address: string; city: string; province: string; postal_code: string; phone: string }
async function customerOf(inv: ClientRow): Promise<string> {
  if (inv.customer_id) return inv.customer_id;
  // The client is not a QuickBooks customer yet: make it (or tie it to the customer of the same name).
  const found = (await allCustomers()).find((x) => normName(x.DisplayName) === normName(inv.client_name));
  const cu = found ?? await createCustomer({ name: inv.client_name, email: inv.billing_email || inv.client_email, address: inv.address, city: inv.city, province: inv.province, postalCode: inv.postal_code, phone: inv.phone });
  await pool.query("update clients set quickbooks_id = $2 where id = $1", [inv.client_id, cu.Id]);
  return cu.Id;
}

const CL = "cl.name as client_name, cl.quickbooks_id as customer_id, cl.billing_email, cl.email as client_email, cl.address, cl.city, cl.province, cl.postal_code, cl.phone";

export async function syncInvoice(id: string, userId: string | null) {
  const inv = (await pool.query(`select i.*, ${CL} from invoices i join clients cl on cl.id = i.client_id where i.id = $1`, [id])).rows[0];
  if (!inv) throw new ServiceError(404, "not_found");
  if (inv.status === "draft" || inv.status === "void") throw new ServiceError(409, "invoice_not_sent");
  const lines = (await pool.query("select description, quantity, unit_price from invoice_lines where invoice_id = $1 order by position", [id])).rows;
  const rates = await settings();
  try {
    const customerId = await customerOf(inv);
    const r = await pushInvoice({
      number: inv.number, customerId, issueDate: String(inv.issue_date).slice(0, 10), dueDate: String(inv.due_date).slice(0, 10), note: [inv.po_number ? `PO: ${inv.po_number}` : "", inv.notes].filter(Boolean).join("\n"),
      email: inv.billing_email || inv.client_email || "", lines: lines.map((l) => ({ description: l.description, quantity: Number(l.quantity), unitPrice: Number(l.unit_price) })),
      gst: Number(inv.gst), qst: Number(inv.qst), gstRate: rates.gst, qstRate: rates.qst, existing: inv.quickbooks_id ? { id: inv.quickbooks_id } : undefined,
    });
    // After each send the totals are compared: a difference keeps the link but is shown, never hidden.
    const mismatch = Math.abs(r.total - Number(inv.total)) > 0.005;
    await pool.query("update invoices set quickbooks_id = $2, quickbooks_synced_at = now(), quickbooks_error = $3 where id = $1", [id, r.id, mismatch ? `total_mismatch: QuickBooks ${r.total.toFixed(2)} vs ${Number(inv.total).toFixed(2)}` : ""]);
    await audit("quickbooks.invoice", { userId, target: inv.number, detail: { qbId: r.id, updated: Boolean(inv.quickbooks_id) } });
    return { ok: true as const, quickbooksId: r.id, updated: Boolean(inv.quickbooks_id), warning: mismatch ? "total_mismatch" : null };
  } catch (e) {
    await pool.query("update invoices set quickbooks_error = $2 where id = $1", [id, why(e)]);
    await audit("quickbooks.invoice_failed", { userId, target: inv.number, detail: { reason: why(e) } }).catch(() => {});
    throw e;
  }
}

/** Pushes the invoice when QuickBooks is connected; never throws. "off" = not connected, "error" = stored for a retry. */
export async function autoSyncInvoice(id: string, userId: string | null): Promise<"synced" | "off" | "error"> {
  try { if (!(await qbConnected())) return "off"; await syncInvoice(id, userId); return "synced"; }
  catch (e) { console.error("[quickbooks] auto invoice", id, why(e)); return "error"; }
}

export async function syncCreditNote(id: string, userId: string | null) {
  const cn = (await pool.query(`select n.*, ${CL}, inv.quickbooks_id as invoice_qb_id, inv.status as invoice_status from credit_notes n join clients cl on cl.id = n.client_id left join invoices inv on inv.id = n.invoice_id where n.id = $1`, [id])).rows[0];
  if (!cn) throw new ServiceError(404, "not_found");
  if (cn.status !== "issued") throw new ServiceError(409, "credit_note_not_issued");
  const lines = (await pool.query("select description, quantity, unit_price from credit_note_lines where credit_note_id = $1 order by position", [id])).rows;
  const rates = await settings();
  try {
    const customerId = await customerOf(cn);
    const r = await pushCreditMemo({
      number: cn.number, customerId, issueDate: String(cn.issue_date).slice(0, 10), note: [cn.reason, cn.notes].filter(Boolean).join("\n"), email: cn.billing_email || cn.client_email || "",
      lines: lines.map((l) => ({ description: l.description, quantity: Number(l.quantity), unitPrice: Number(l.unit_price) })), gst: Number(cn.gst), qst: Number(cn.qst), gstRate: rates.gst, qstRate: rates.qst,
      existing: cn.quickbooks_id ? { id: cn.quickbooks_id } : undefined,
    });
    const mismatch = Math.abs(r.total - Number(cn.total)) > 0.005;
    await pool.query("update credit_notes set quickbooks_id = $2, quickbooks_synced_at = now(), quickbooks_error = $3 where id = $1", [id, r.id, mismatch ? `total_mismatch: QuickBooks ${r.total.toFixed(2)} vs ${Number(cn.total).toFixed(2)}` : ""]);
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
    return { ok: true as const, quickbooksId: r.id, updated: Boolean(cn.quickbooks_id), warning: mismatch ? "total_mismatch" : null };
  } catch (e) {
    if (!(e instanceof ServiceError && e.code === "qb_link_failed")) await pool.query("update credit_notes set quickbooks_error = $2 where id = $1", [id, why(e)]);
    await audit("quickbooks.credit_note_failed", { userId, target: cn.number, detail: { reason: why(e) } }).catch(() => {});
    throw e;
  }
}

export async function autoSyncCreditNote(id: string, userId: string | null): Promise<"synced" | "off" | "error"> {
  try { if (!(await qbConnected())) return "off"; await syncCreditNote(id, userId); return "synced"; }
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

/** The periodic tick: pushes what is still waiting (sent after the connection, never synced or failed), at most 50 each time. */
export async function retryPendingSyncs(): Promise<{ invoices: number; creditNotes: number }> {
  if (!(await qbConnected())) return { invoices: 0, creditNotes: 0 };
  const since = (await loadIntegration("quickbooks")).config.connectedAt || "1970-01-01";
  const inv = (await pool.query(
    `select id from invoices where status in ('sent','paid') and sent_at >= $1::timestamptz and (quickbooks_id is null or (quickbooks_error <> '' and quickbooks_error not like 'total_mismatch%')) order by sent_at limit 50`, [since])).rows;
  let invoices = 0, creditNotes = 0;
  for (const r of inv) if ((await autoSyncInvoice(r.id, null)) === "synced") invoices++;
  const cns = (await pool.query(
    `select id, status from credit_notes where (status = 'issued' and issued_at >= $1::timestamptz and (quickbooks_id is null or (quickbooks_error <> '' and quickbooks_error not like 'total_mismatch%') or (invoice_id is not null and quickbooks_link_id is null)))
        or (status = 'void' and quickbooks_error like 'void_pending%') order by created_at limit 50`, [since])).rows;
  for (const r of cns) if ((r.status === "void" ? await voidCreditNoteInQb(r.id, null) : await autoSyncCreditNote(r.id, null)) !== "error") creditNotes++;
  return { invoices, creditNotes };
}
