// pulse-history-cron-background.mjs — keeps the Pulse sales history (pulse_daily_sales) filled.
// Hourly, as a background function (15-minute budget). Takes no input and returns no data.
//
//   1. Top-up: once a night (5 AM New York, or whenever yesterday is missing) it pulls the last
//      four closed days for every store. Late corrections can post to a closed day for a while.
//   2. Backfill: every (store, day) from HISTORY_START that is not on file yet, newest first, for as
//      long as the time budget allows. The whole history takes a few hourly runs; after that this
//      step is one query. A failed request is tried again on later runs, up to MAX_ATTEMPTS times.
//
// One run at a time (a lock row); progress is written to the pcg_pulse_history_status_v1 blob.
import { getStore } from '@netlify/blobs';
import { sql } from './_shared/db.mjs';
import { todayET } from './_shared/store-status.mjs';
import { APIS, apiRoute, postJSON } from './pulse-hourly-snapshot.mjs';
import { ensureTables, allStores, saveDays, MAX_ATTEMPTS, STATUS_KEY } from './pulse-history-lib/store.mjs';
import { sumOps, shiftDays, eachDay, HISTORY_START, refusalTracker } from '../../src/pulse-history.mjs';

export const config = { schedule: '20 * * * *' };

const BUDGET_MS = 10 * 60 * 1000;   // stop starting new requests after this
const CONCURRENCY = 4;              // gentle on the POS: about 40 requests a second
const TOPUP_DAYS = 4;
const TOPUP_HOUR_ET = 5;
const GIVE_UP_AFTER = 40;           // this many failures in a row = the POS is refusing us; stop the run
const STORE_REFUSED_AFTER = 3;      // this many in a row for one store = set that store aside for the run

async function fetchDay(pc, d) {
  try {
    const j = await postJSON(APIS[apiRoute(pc)], 'getOperationsDailyTotals', { locRef: pc, busDt: d, include: 'locRef,busDt,revenueCenters' });
    if (!j || typeof j !== 'object') throw new Error('unreadable reply');
    return { pc, d, ...sumOps(j.revenueCenters), ok: true };
  } catch (e) {
    return { pc, d, netSales: 0, guests: 0, forecast: 0, voids: 0, discounts: 0, hasData: false, ok: false, error: e.message };
  }
}

/**
 * Fetch and save `jobs` ([{ pc, d }]) until done, out of time, or the POS keeps failing.
 * A store the POS refuses is set aside after a few tries, so its days do not use up the run or trip the give-up count.
 */
async function work(db, jobs, deadline) {
  let next = 0, fetched = 0, failed = 0, skipped = 0, streak = 0, stopped = null, lastError = null;
  const refused = refusalTracker(STORE_REFUSED_AFTER);
  const pending = [];
  const flush = async () => { const batch = pending.splice(0); if (batch.length) await saveDays(db, batch); };
  const worker = async () => {
    while (next < jobs.length && !stopped) {
      if (Date.now() > deadline) { stopped = 'out of time'; break; }
      const job = jobs[next++];
      if (refused.isBlocked(job.pc)) { skipped++; continue; }
      const r = await fetchDay(job.pc, job.d);
      fetched++;
      refused.record(job.pc, r.ok);
      if (r.ok) streak = 0; else { failed++; lastError = r.error; if (++streak >= GIVE_UP_AFTER) stopped = 'the POS kept failing'; }
      pending.push(r);
      if (pending.length >= 400) await flush();
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  await flush();
  return { fetched, failed, skipped, refusedStores: refused.blocked(), stopped, lastError, left: jobs.length - next };
}

export default async () => {
  const started = Date.now(), deadline = started + BUDGET_MS;
  const db = sql();
  try {
    await ensureTables(db);
    const lock = await db.query(`INSERT INTO pulse_history_state (key, updated_at) VALUES ('lock', now())
      ON CONFLICT (key) DO UPDATE SET updated_at = now() WHERE pulse_history_state.updated_at < now() - interval '14 minutes' RETURNING key`);
    if (!lock.length) { console.log('[pulse-history] another run is still going; skipping'); return; }

    const stores = await allStores();
    const today = todayET(), yesterday = shiftDays(today, -1);
    const have = await db.query(`SELECT pc, bus_dt::text AS d, ok, attempts FROM pulse_daily_sales`);
    const done = new Set(), seen = new Set();
    for (const r of have) { seen.add(`${r.pc}|${r.d}`); if (r.ok || r.attempts >= MAX_ATTEMPTS) done.add(`${r.pc}|${r.d}`); }

    // 1. Top-up
    let etHour = Number(new Date().toLocaleString('en-US', { timeZone: 'America/New_York', hour: '2-digit', hour12: false }));
    if (etHour === 24) etHour = 0;
    const yesterdayMissing = !stores.some(s => seen.has(`${s.pc}|${yesterday}`));
    let topup = null;
    if (etHour === TOPUP_HOUR_ET || yesterdayMissing) {
      const days = eachDay(shiftDays(yesterday, -(TOPUP_DAYS - 1)), yesterday);
      topup = await work(db, days.flatMap(d => stores.map(s => ({ pc: s.pc, d }))), deadline);
      for (const d of days) for (const s of stores) done.add(`${s.pc}|${d}`);
    }

    // 2. Backfill, newest first
    const jobs = [];
    for (const d of eachDay(HISTORY_START, yesterday).reverse()) for (const s of stores) if (!done.has(`${s.pc}|${d}`)) jobs.push({ pc: s.pc, d });
    const backfill = jobs.length ? await work(db, jobs, deadline) : { fetched: 0, failed: 0, skipped: 0, refusedStores: [], stopped: null, lastError: null, left: 0 };

    const [sum] = await db.query(`SELECT count(*)::int AS rows, count(*) FILTER (WHERE has_data)::int AS traded, count(*) FILTER (WHERE NOT ok)::int AS failed,
      min(bus_dt)::text AS earliest, max(bus_dt)::text AS latest FROM pulse_daily_sales`);
    const status = { updatedAt: new Date().toISOString(), ...sum, stores: stores.length, from: HISTORY_START, remaining: backfill.left,
      complete: backfill.left === 0 && !backfill.stopped, lastRun: { ms: Date.now() - started, topup, backfill } };
    await getStore({ name: 'pcg-portal', siteID: process.env.PCG_SITE_ID, token: process.env.PCG_AUTH_TOKEN }).setJSON(STATUS_KEY, { savedAt: status.updatedAt, data: status });
    console.log('[pulse-history]', JSON.stringify(status));
  } catch (e) {
    console.error('[pulse-history] run failed:', e.message);
  } finally {
    try { await db.query(`UPDATE pulse_history_state SET updated_at = 'epoch' WHERE key = 'lock'`); } catch { /* the lock expires on its own */ }
  }
};
