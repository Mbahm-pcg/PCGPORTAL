// pulse-history-lib/store.mjs — the pulse_daily_sales table: one row per store per business day,
// filled from the POS by pulse-history-cron-background.mjs and read by pulse-history.mjs.
//
//   ok        the POS answered (false = the request failed; it is tried again, up to MAX_ATTEMPTS times)
//   has_data  the store traded that day (false = the POS answered with no sales: closed, or not open yet)
import { STORES, ALL_STORES } from '../analyst-lib/analyst-data.mjs';
import { refreshStoreList } from '../_shared/store-status.mjs';

export const MAX_ATTEMPTS = 3;
export const STATUS_KEY = 'pcg_pulse_history_status_v1';

let ensured = false;
export async function ensureTables(db) {
  if (ensured) return;
  await db.query(`CREATE TABLE IF NOT EXISTS pulse_daily_sales (
    pc text NOT NULL, bus_dt date NOT NULL,
    net_sales numeric(12,2) NOT NULL DEFAULT 0, guests numeric(10,0) NOT NULL DEFAULT 0, forecast numeric(12,2) NOT NULL DEFAULT 0,
    voids numeric(12,2) NOT NULL DEFAULT 0, discounts numeric(12,2) NOT NULL DEFAULT 0,
    ok boolean NOT NULL DEFAULT true, has_data boolean NOT NULL DEFAULT false, attempts int NOT NULL DEFAULT 1,
    fetched_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (pc, bus_dt))`);
  await db.query(`CREATE INDEX IF NOT EXISTS pulse_daily_sales_day ON pulse_daily_sales (bus_dt)`);
  await db.query(`CREATE TABLE IF NOT EXISTS pulse_history_state (key text PRIMARY KEY, value jsonb NOT NULL DEFAULT '{}', updated_at timestamptz NOT NULL DEFAULT now())`);
  ensured = true;
}

/** Every store, open or closed, with its current district (Locations is the source of truth). */
export async function allStores() {
  await refreshStoreList(STORES, ALL_STORES, { graceDays: 0 });
  return ALL_STORES.map(s => ({ pc: String(s.pc), name: s.name, district: s.district ?? null }));
}

/**
 * Save fetched days. A failed fetch never replaces a good row; it only counts another attempt.
 * @param {{ pc, d, netSales, guests, forecast, voids, discounts, ok, hasData }[]} days
 */
export async function saveDays(db, days) {
  for (let i = 0; i < days.length; i += 500) {
    const part = days.slice(i, i + 500), col = (f) => part.map(f);
    await db.query(`
      INSERT INTO pulse_daily_sales (pc, bus_dt, net_sales, guests, forecast, voids, discounts, ok, has_data)
      SELECT * FROM unnest($1::text[], $2::date[], $3::numeric[], $4::numeric[], $5::numeric[], $6::numeric[], $7::numeric[], $8::boolean[], $9::boolean[])
      ON CONFLICT (pc, bus_dt) DO UPDATE SET
        net_sales = CASE WHEN EXCLUDED.ok THEN EXCLUDED.net_sales ELSE pulse_daily_sales.net_sales END,
        guests    = CASE WHEN EXCLUDED.ok THEN EXCLUDED.guests    ELSE pulse_daily_sales.guests END,
        forecast  = CASE WHEN EXCLUDED.ok THEN EXCLUDED.forecast  ELSE pulse_daily_sales.forecast END,
        voids     = CASE WHEN EXCLUDED.ok THEN EXCLUDED.voids     ELSE pulse_daily_sales.voids END,
        discounts = CASE WHEN EXCLUDED.ok THEN EXCLUDED.discounts ELSE pulse_daily_sales.discounts END,
        has_data  = CASE WHEN EXCLUDED.ok THEN EXCLUDED.has_data  ELSE pulse_daily_sales.has_data END,
        ok        = pulse_daily_sales.ok OR EXCLUDED.ok,
        attempts  = CASE WHEN EXCLUDED.ok THEN pulse_daily_sales.attempts ELSE pulse_daily_sales.attempts + 1 END,
        fetched_at = now()`,
      [col(x => x.pc), col(x => x.d), col(x => x.netSales), col(x => x.guests), col(x => x.forecast), col(x => x.voids), col(x => x.discounts), col(x => x.ok), col(x => x.hasData)]);
  }
}
