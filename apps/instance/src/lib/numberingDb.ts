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

type Conn = Db & { release(): void };
export const MAX_NUMBER_TRIES = 50;

/**
 * Moves the sequence forward past numbers that `isTaken` (the accounting system) already uses, so the portal number and the
 * QuickBooks number stay the same. Never goes back, never reuses a number. Run BEFORE the transaction that takes the number,
 * so no outside call happens while locks are held. Each step is one short transaction behind the numbering advisory lock and
 * only moves the sequence if nobody else moved it past that number meanwhile. After MAX_NUMBER_TRIES taken numbers: 409.
 * Returns the numbers that were skipped.
 */
export async function advancePastTaken(kind: NumberKind, prefix: string, digits: number, isTaken: (number: string) => Promise<boolean>, pg: { connect(): Promise<Conn> } = pool as never): Promise<string[]> {
  const skipped: string[] = [];
  for (let i = 0; i < MAX_NUMBER_TRIES; i++) {
    const c = await pg.connect();
    let n: number;
    try { n = nextOf((await c.query(`select last_value, is_called from ${SEQ[kind]}`)).rows[0]); } finally { c.release(); }
    const number = formatNumber(prefix, n, digits);
    if (!(await isTaken(number))) return skipped;
    skipped.push(number);
    const w = await pg.connect();
    try {
      await w.query("begin");
      await w.query("select pg_advisory_xact_lock(hashtext($1))", [`numbering:${kind}`]);
      const s = (await w.query(`select last_value, is_called from ${SEQ[kind]}`)).rows[0];
      if (nextOf(s) <= n) await w.query(`select setval('${SEQ[kind]}', $1, true)`, [n]); // next = n + 1
      await w.query("commit");
    } catch (e) { await w.query("rollback").catch(() => {}); throw e; } finally { w.release(); }
  }
  throw new ServiceError(409, "number_all_taken_in_qb", String(MAX_NUMBER_TRIES));
}
