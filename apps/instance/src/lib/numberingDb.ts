import { pool } from "../db.ts";
import { formatNumber, isForward, nextOf } from "./numbering.ts";
import { ServiceError } from "./services.ts";

type Db = { query(sql: string, params?: unknown[]): Promise<{ rows: any[]; rowCount: number | null }> }; // eslint-disable-line @typescript-eslint/no-explicit-any
export type NumberKind = "invoice" | "credit";
const SEQ = { invoice: "invoice_number_seq", credit: "credit_note_seq" } as const;
const TABLE = { invoice: "invoices", credit: "credit_notes" } as const;

/** The next free number of this kind. Takes one from the sequence; if that number already exists (after a manual reset or an import), takes another. */
export async function allocateNumber(db: Db, kind: NumberKind, prefix: string, digits: number): Promise<string> {
  for (let i = 0; i < 20; i++) {
    const seq = (await db.query(`select nextval('${SEQ[kind]}') as n`)).rows[0].n;
    const number = formatNumber(prefix, seq, digits);
    if (!(await db.query(`select 1 from ${TABLE[kind]} where number = $1`, [number])).rowCount) return number;
  }
  throw new ServiceError(500, "number_allocation_failed");
}

/** What the next number will look like, without taking it. */
export async function previewNumber(kind: NumberKind, prefix: string, digits: number): Promise<string> {
  const s = (await pool.query(`select last_value, is_called from ${SEQ[kind]}`)).rows[0];
  return formatNumber(prefix, nextOf(s), digits);
}

/**
 * Sets the next number, forward only: the wanted number must be above the last one used (409 number_not_forward). One
 * transaction behind an advisory lock, so two admins cannot interleave; the unique index on `number` plus allocateNumber()
 * keep a number from ever being issued twice, even if an invoice is created at the same instant.
 */
export async function setNextNumber(kind: NumberKind, next: number): Promise<{ next: number }> {
  const db = await pool.connect();
  try {
    await db.query("begin");
    await db.query("select pg_advisory_xact_lock(hashtext($1))", [`numbering:${kind}`]);
    const s = (await db.query(`select last_value, is_called from ${SEQ[kind]}`)).rows[0];
    if (!isForward(next, s)) throw new ServiceError(409, "number_not_forward", String(nextOf(s)));
    await db.query(next > 1 ? `select setval('${SEQ[kind]}', $1, true)` : `select setval('${SEQ[kind]}', 1, false)`, [next - 1]);
    await db.query("commit");
    return { next };
  } catch (e) { await db.query("rollback").catch(() => {}); throw e; } finally { db.release(); }
}
