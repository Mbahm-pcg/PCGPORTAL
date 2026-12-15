// deposit-watch-cron-background.mjs — v23.87 (user, 2026-12-14): every day at 8 PM ET,
//  1. the "Deposit end-of-day list" (Admin · Notifications) gets every store for the cash day(s)
//     due today: deposited (slip vs POS cash), missing, short — plus anything still not fixed;
//  2. each store missing a deposit or short by ANY amount: email to its manager + DM + DO, every
//     evening until fixed; from the day after it was due, the "Deposit escalation" list is copied.
// Rules: src/deposit-watch.mjs. Slips: deposit_slips (deposit-slips.mjs). POS cash (tender #1) is
// read from Pulse once per store and day and kept in deposit_pos_cash.
//
// Switch (Cash Management › Deposit Slips, exec / IT), blob pcg_deposit_watch_v1:
//   off  = nothing is sent;
//   test = everything goes ONLY to the end-of-day list, reminders labelled with who they'd reach;
//   live = real managers / DMs / DOs / escalation list.
// Only cash days on or after the switch's start date count. "Send a test now" POSTs here with the
// internal key and { force: true, test: true } — always test mode, any time of day.
import { getStore } from '@netlify/blobs';
import { sql } from './_shared/db.mjs';
import { sendHtmlEmail } from './_shared/channels.mjs';
import { isInternalCall } from './_shared/internal-key.mjs';
import { STORES, ALL_STORES } from './tips-report-cron-background.mjs';
import { refreshStoreList } from './_shared/store-status.mjs';
import { APIS, callUpstream } from './pos-negative-cron.mjs';
import { backupMissing } from './_shared/deposit-drive.mjs';
import { evaluate, escalates, summaryEmail, reminderEmail, addDays } from '../../src/deposit-watch.mjs';

// 00:00 and 01:00 UTC = 7/8 PM EST or 8/9 PM EDT; the run that lands on 8 PM ET does the work.
export const config = { schedule: '0 0,1 * * *' };

export const WATCH_KEY = 'pcg_deposit_watch_v1';
export const SUMMARY_LIST_KEY = 'pcg_deposit_summary_notify_v1';
export const ESCALATION_LIST_KEY = 'pcg_deposit_escalation_notify_v1';
// v23.92 (user, 2026-12-14): "it should never be short" — an open missing / short day never drops off;
// everything from the start date is checked until it's made up or cleared. POS cash already read is cached.
const LOOKBACK_DAYS = null;

const blobs = () => getStore({ name: 'pcg-portal', siteID: process.env.PCG_SITE_ID, token: process.env.PCG_AUTH_TOKEN });
export async function blobLoad(key) {
  try { const raw = await blobs().get(key, { type: 'json' }); return raw ? (raw.data !== undefined ? raw.data : raw) : null; } catch { return null; }
}
export const blobSave = (key, data) => blobs().setJSON(key, { savedAt: Date.now(), data });
const listEmails = async (key) => { const l = await blobLoad(key); return Array.isArray(l?.emails) ? [...new Set(l.emails.filter(Boolean))] : []; };

export const todayEt = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const hourEt = () => Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', hour12: false }).format(new Date())) % 24;

export async function ensureWatchTables(db) {
  await db`CREATE TABLE IF NOT EXISTS deposit_pos_cash (
    pc text NOT NULL, business_date text NOT NULL, cash numeric, fetched_on text NOT NULL, fetched_at timestamptz DEFAULT now(),
    PRIMARY KEY (pc, business_date))`;
  await db`CREATE TABLE IF NOT EXISTS deposit_watch_clears (
    pc text NOT NULL, business_date text NOT NULL, note text, cleared_by integer, cleared_by_name text, created_at timestamptz DEFAULT now(),
    PRIMARY KEY (pc, business_date))`;
}

async function posCashFor(pc, date) {
  const cfg = APIS[String(pc) === '345986' ? 'p227' : 'p228'];
  const raw = await callUpstream(cfg, 'getTenderMediaDailyTotals', { locRef: String(pc), busDt: date, include: 'revenueCenters.tenderMedias' });
  const j = JSON.parse(raw);
  if (!j || !Array.isArray(j.revenueCenters)) return null;
  let cash = 0;
  for (const rc of j.revenueCenters) for (const tm of (rc.tenderMedias || [])) if (tm.tmedNum === 1) cash += Number(tm.ttl) || 0; // tender #1 = Cash
  return Math.round(cash * 100) / 100;
}

/** Everything the emails and the Deposit Slips screen need. `fetch` = also read missing POS cash from Pulse. */
export async function loadWatch(db, { today = todayEt(), fetch = true } = {}) {
  await ensureWatchTables(db);
  const settings = (await blobLoad(WATCH_KEY)) || {};
  const startDate = settings.startDate || today;
  const from = startDate;
  const dates = [];
  for (let d = from; d < today; d = addDays(d, 1)) dates.push(d);
  const stores = STORES.map(s => ({ pc: String(s.pc), name: s.name, district: s.district }));
  const posCash = new Map();
  if (dates.length) {
    const rows = await db`SELECT pc, business_date, cash::float8 AS cash, fetched_on FROM deposit_pos_cash WHERE business_date = ANY(${dates})`;
    const fresh = new Set();
    for (const r of rows) {
      posCash.set(`${r.pc}|${r.business_date}`, r.cash);
      if (r.cash != null && r.fetched_on > r.business_date) fresh.add(`${r.pc}|${r.business_date}`); // read after the day ended
    }
    if (fetch) {
      const todo = [];
      for (const s of stores) for (const d of dates) if (!fresh.has(`${s.pc}|${d}`)) todo.push({ pc: s.pc, d });
      for (let i = 0; i < todo.length; i += 6) {
        await Promise.all(todo.slice(i, i + 6).map(async ({ pc, d }) => {
          try {
            const cash = await posCashFor(pc, d);
            posCash.set(`${pc}|${d}`, cash);
            await db`INSERT INTO deposit_pos_cash (pc, business_date, cash, fetched_on) VALUES (${pc}, ${d}, ${cash}, ${today})
              ON CONFLICT (pc, business_date) DO UPDATE SET cash = EXCLUDED.cash, fetched_on = EXCLUDED.fetched_on, fetched_at = now()`;
          } catch (e) { console.warn('[deposit-watch] POS', pc, d, e.message); }
        }));
      }
    }
  }
  const slips = dates.length ? (await db`SELECT pc, business_dates, amount::float8 AS amount FROM deposit_slips
    WHERE deleted_at IS NULL AND business_dates && ${dates}::text[]`).map(r => ({ pc: String(r.pc), businessDates: r.business_dates || [], amount: Number(r.amount) })) : [];
  const cleared = new Set((dates.length ? await db`SELECT pc, business_date FROM deposit_watch_clears WHERE business_date = ANY(${dates})` : []).map(r => `${r.pc}|${r.business_date}`));
  const items = evaluate({ stores, today, startDate, lookbackDays: LOOKBACK_DAYS, posCash, slips, cleared });
  return { settings, startDate, today, items };
}

// Manager(s) of the store, its DM, and the Director(s) over its district.
async function leadersFor(db, store) {
  const d = String(store.district ?? '');
  const rows = await db`SELECT name, email, user_type, store_pc, district, director_districts FROM users
    WHERE active = true AND email IS NOT NULL AND email <> '' AND user_type IN ('manager', 'dm', 'director')`;
  const inList = (v, x) => String(v ?? '').replace(/[[\]"\s]/g, '').split(',').filter(Boolean).includes(String(x));
  return rows.filter(u => (u.user_type === 'manager' && inList(u.store_pc, store.pc))
    || (u.user_type === 'dm' && d && String(u.district) === d)
    || (u.user_type === 'director' && d && inList(u.director_districts, d)))
    .map(u => ({ name: u.name, email: u.email, role: u.user_type === 'director' ? 'DO' : u.user_type === 'dm' ? 'DM' : 'Manager' }));
}

export async function runWatch(db, { test = false } = {}) {
  await refreshStoreList(STORES, ALL_STORES); // open stores only (closed stores are history)
  const { settings, today, items } = await loadWatch(db, { fetch: true });
  const mode = test ? 'test' : (settings.mode || 'off');
  const summaryTo = await listEmails(SUMMARY_LIST_KEY);
  const escalationTo = await listEmails(ESCALATION_LIST_KEY);
  const result = { at: new Date().toISOString(), today, mode, summarySent: false, reminders: 0, problems: 0, unknown: 0 };
  if (mode === 'off') return { ...result, skipped: 'off' };

  // Reminders: one per store with something missing or short.
  const problems = items.filter(i => i.status === 'missing' || i.status === 'short');
  result.problems = problems.length;
  result.unknown = items.filter(i => i.status === 'unknown').length;
  const byStore = new Map();
  for (const p of problems) { if (!byStore.has(p.pc)) byStore.set(p.pc, []); byStore.get(p.pc).push(p); }
  const plan = [];
  for (const [pc, list] of byStore) {
    const store = STORES.find(x => String(x.pc) === pc) || { pc, district: list[0].district };
    const leaders = await leadersFor(db, store);
    // v23.92: nobody on file for the store → the escalation list gets it from day one, never nobody.
    const noLeader = !leaders.some(l => l.email);
    const esc = list.some(escalates) || noLeader ? escalationTo : [];
    plan.push({ pc, name: list[0].name, list, to: [...new Set([...leaders.map(l => l.email), ...esc])],
      label: [...leaders.map(l => `${l.name} (${l.role})`), ...(esc.length ? [`escalation list (${esc.length})`] : [])].join(', ') || 'nobody: no manager, DM or DO email on file' });
  }

  // 1. the end-of-day list (in test mode it also shows who each reminder would go to)
  if (summaryTo.length) {
    const s = summaryEmail(items, today, { test: mode === 'test' });
    const preview = mode === 'test' && plan.length
      ? `<div style="font-family:Arial,sans-serif;font-size:14px;color:#222"><h3 style="margin:22px 0 6px;font-size:15px">Reminders that would go out tonight (live mode)</h3><ul>${plan.map(p => `<li><b>${p.name}</b>: ${p.label}</li>`).join('')}</ul></div>` : '';
    result.summarySent = !!(await sendHtmlEmail(summaryTo, s.subject, s.html + preview));
  } else console.warn('[deposit-watch] Deposit end-of-day list is empty — no summary sent');

  // 2. live only: the reminders themselves
  if (mode === 'live') {
    for (const p of plan) {
      if (!p.to.length) { console.warn('[deposit-watch] no recipients for', p.pc); continue; }
      const m = reminderEmail(p.list);
      if (await sendHtmlEmail(p.to, m.subject, m.html)) result.reminders++;
    }
  } else result.wouldRemind = plan.length;
  console.log('[deposit-watch]', JSON.stringify(result));
  return result;
}

export default async (request) => {
  const manual = request?.method === 'POST' && isInternalCall(request);
  const body = manual ? await request.json().catch(() => ({})) : {};
  if (!manual && hourEt() !== 20) return; // only the run that lands on 8 PM ET
  if (!manual) { // never twice in one evening (a retry, or a stray call at 8 PM)
    const last = (await blobLoad(WATCH_KEY))?.lastRun;
    if (last && !last.error && last.today === todayEt() && last.mode !== 'test-now') return;
  }
  const db = sql();
  try {
    const result = await runWatch(db, { test: !!body.test });
    // v23.89: any slip photo not yet in Drive (Drive was slow or down at submit) — runs even while emails are Off.
    try { await refreshStoreList(STORES, ALL_STORES); result.drive = await backupMissing(db, new Map(ALL_STORES.map(s => [String(s.pc), s.name]))); }
    catch (e) { result.drive = { error: e.message }; }
    if (manual) result.mode = 'test-now'; // a manual test never blocks tonight's real run
    const settings = (await blobLoad(WATCH_KEY)) || {};
    await blobSave(WATCH_KEY, { ...settings, lastRun: result });
  } catch (e) {
    console.error('[deposit-watch] failed', e.message);
    const settings = (await blobLoad(WATCH_KEY)) || {};
    await blobSave(WATCH_KEY, { ...settings, lastRun: { at: new Date().toISOString(), error: e.message } }).catch(() => {});
  }
};
