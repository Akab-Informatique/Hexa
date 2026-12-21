/** Anything that runs queries on one connection (a transaction is opened on it). */
type Db = { query: (sql: string, params?: unknown[]) => Promise<any> };

export type DeletedItem = { id: string; clientId: string; source: string; description: string; quantity: number; unitPrice: number; status: string };
export type DeleteResult = { ok: true; items: DeletedItem[] } | { ok: false; status: 404 | 409; error: "not_found" | "billing_item_invoiced" };

/**
 * Deletes lines of « Travail à facturer », all or nothing. Logical deletion: the row stays with status 'deleted', so the unique
 * (source, source_id) index stops time, contract and expense sync from recreating it, and every reader filters it out.
 * Time lines: only the billing line goes, the hours stay in the timesheet and in the reports.
 * Refused (409): a line already invoiced or linked to an invoice, draft included (remove it from the invoice or delete the draft first).
 */
export async function deleteBillingItems(db: Db, rawIds: string[], userId: string): Promise<DeleteResult> {
  const ids = [...new Set(rawIds)];
  await db.query("begin");
  try {
    const rows = (await db.query("select id, client_id, source, description, quantity, unit_price, status, invoice_id from billing_items where id = any($1::uuid[]) and status <> 'deleted' for update", [ids])).rows;
    if (rows.length !== ids.length) { await db.query("rollback"); return { ok: false, status: 404, error: "not_found" }; }
    const linked = (await db.query("select 1 from invoice_line_items where billing_item_id = any($1::uuid[]) limit 1", [ids])).rows.length > 0;
    if (linked || rows.some((r: any) => r.status === "invoiced" || r.invoice_id)) { await db.query("rollback"); return { ok: false, status: 409, error: "billing_item_invoiced" }; }
    await db.query("update billing_items set status = 'deleted', deleted_at = now(), deleted_by = $2 where id = any($1::uuid[])", [ids, userId]);
    await db.query("commit");
    return { ok: true, items: rows.map((r: any) => ({ id: r.id, clientId: r.client_id, source: r.source, description: r.description, quantity: Number(r.quantity), unitPrice: Number(r.unit_price), status: r.status })) };
  } catch (e) { await db.query("rollback").catch(() => {}); throw e; }
}
