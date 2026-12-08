import pg from "pg";
import { config } from "./config.ts";

// DATE stays a plain "YYYY-MM-DD" string (no timezone shifting); NUMERIC and BIGINT become numbers.
pg.types.setTypeParser(1082, (v) => v);
pg.types.setTypeParser(1700, (v) => Number.parseFloat(v));
pg.types.setTypeParser(20, (v) => Number.parseInt(v, 10));

export const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 10 });

// Settings are read on hot paths (every PDF, every branding request) but change rarely: short in-process cache,
// dropped on every write made through setSetting/invalidateSetting. Returned values are copies, so callers may mutate them.
const SETTING_TTL_MS = 30_000;
const settingCache = new Map<string, { at: number; value: unknown }>();

/** Forget a cached setting (call after writing it with raw SQL). */
export function invalidateSetting(key?: string): void { if (key) settingCache.delete(key); else settingCache.clear(); }

export async function getSetting<T>(key: string): Promise<T | undefined> {
  const hit = settingCache.get(key);
  if (hit && Date.now() - hit.at < SETTING_TTL_MS) return hit.value === undefined ? undefined : structuredClone(hit.value) as T;
  const r = await pool.query("select value from settings where key=$1", [key]);
  const value = r.rows[0]?.value as T | undefined;
  settingCache.set(key, { at: Date.now(), value: value === undefined ? undefined : structuredClone(value) });
  return value;
}

export async function setSetting(key: string, value: unknown): Promise<void> {
  await pool.query(
    `insert into settings (key, value) values ($1, $2::jsonb)
     on conflict (key) do update set value = excluded.value, updated_at = now()`,
    [key, JSON.stringify(value)],
  );
  invalidateSetting(key);
}
