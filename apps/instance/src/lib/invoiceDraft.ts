// Deleting a draft invoice: its work goes back to « À facturer » (status 'approved'), a sent invoice is refused. One transaction on the connection given.
type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount?: number | null }> };

export type DraftDelete = { ok: true; releasedItems: string[]; invoice: any } | { ok: false; reason: "not_found" | "invoice_not_draft"; status?: string };

/** The caller owns the transaction (begin/commit): this only reads the invoice locked, frees the items and removes the draft. */
export async function deleteDraftInvoice(db: Db, id: string, linesOf: (id: string) => Promise<unknown[]>): Promise<DraftDelete & { lines?: unknown[] }> {
  const inv = (await db.query("select i.*, cl.name as client_name from invoices i join clients cl on cl.id = i.client_id where i.id = $1 for update of i", [id])).rows[0];
  if (!inv) return { ok: false, reason: "not_found" };
  if (inv.status !== "draft") return { ok: false, reason: "invoice_not_draft", status: inv.status };
  const lines = await linesOf(id);
  const released = (await db.query("update billing_items set status = 'approved', invoice_id = null where invoice_id = $1 returning id", [id])).rows.map((r) => String(r.id));
  await db.query("delete from invoice_lines where invoice_id = $1", [id]); // the links to items go with them (cascade)
  await db.query("delete from invoices where id = $1", [id]);
  return { ok: true, releasedItems: released, invoice: inv, lines };
}
