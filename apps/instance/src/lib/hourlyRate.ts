/** The firm default hourly rate when the setting was never set. */
export const DEFAULT_HOURLY_RATE = 75;
export const DEFAULT_RATE_KEY = "billing.defaultHourlyRate";

export type RateSource = "contract" | "client" | "default";

/**
 * The one rule for the rate of billable time: an active hourly contract rate (the most specific; 0 = hours included),
 * else the client's own hourly rate, else the firm default. `timeRateSql` below is the same rule in SQL: keep them in step.
 */
export function pickHourlyRate(o: { contract?: number | null; client?: number | null; firm?: number | null }): { rate: number; source: RateSource } {
  if (o.contract != null) return { rate: o.contract, source: "contract" };
  if (o.client != null) return { rate: o.client, source: "client" };
  return { rate: o.firm ?? DEFAULT_HOURLY_RATE, source: "default" };
}

/** A rate typed by a person: 0 to 1000, two decimals at most. */
export const validRate = (n: number): boolean => Number.isFinite(n) && n >= 0 && n <= 1000 && Math.abs(Math.round(n * 100) - n * 100) < 1e-6;

/** SQL expression (numeric) for the firm default rate. */
export const FIRM_RATE_SQL = `coalesce((select (s.value #>> '{}')::numeric from settings s where s.key = '${DEFAULT_RATE_KEY}'), ${DEFAULT_HOURLY_RATE})`;

/** SQL for the rate and its source for the client id expression `clientId` (a column or parameter). */
export function timeRateSql(clientId: string): { rate: string; source: string } {
  const contract = `(select c.hourly_rate from client_contracts c where c.client_id = ${clientId} and c.kind = 'hourly' and c.status = 'active' and c.hourly_rate is not null order by c.created_at desc limit 1)`;
  const own = `(select k.hourly_rate from clients k where k.id = ${clientId})`;
  return {
    rate: `coalesce(${contract}, ${own}, ${FIRM_RATE_SQL})`,
    source: `(case when ${contract} is not null then 'contract' when ${own} is not null then 'client' else 'default' end)`,
  };
}

type Q = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount: number | null }> };

/**
 * A rate changed: pending time items priced from the client rate or the firm default follow it (one client, or all when clientId is null).
 * Approved, excluded, invoiced, hand-edited and contract-priced items never change; clients with an active contract rate are skipped.
 * Returns how many items changed.
 */
export async function repriceTimeItems(db: Q, clientId: string | null): Promise<number> {
  const own = "(select k.hourly_rate from clients k where k.id = b.client_id)";
  const rate = `coalesce(${own}, ${FIRM_RATE_SQL})`;
  const r = await db.query(
    `update billing_items b set unit_price = ${rate}, rate_source = case when ${own} is not null then 'client' else 'default' end
      where b.source = 'time' and b.status = 'pending' and b.rate_source in ('client', 'default') and ($1::uuid is null or b.client_id = $1)
        and b.unit_price is distinct from ${rate}
        and not exists (select 1 from client_contracts c where c.client_id = b.client_id and c.kind = 'hourly' and c.status = 'active' and c.hourly_rate is not null)`, [clientId]);
  return r.rowCount ?? 0;
}
