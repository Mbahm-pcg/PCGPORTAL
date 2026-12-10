// _shared/crew-schedule-clash.mjs — Crew Time Off × the posted schedule (v23.42, user 2026-11-30).
// "Crew member asks for time off → manager approves → manager posts the schedule and puts them on it by
// accident → tell the manager."
//
//   • Every 2 hours, 7am–9pm ET (crew-schedule-clash-cron.mjs), and on demand ("Check now", exec / IT):
//     every crew time off the manager has approved (office step or fully approved) that isn't over yet →
//     that store's posted Paycor shifts for those days (read only) → any shift inside the time off.
//   • A clash: the store's manager(s) (DM if the store has none) by email + text + push + bell. Still on
//     the schedule a day later, or the shift is within a day → the manager again + the district's DM(s),
//     once. Nothing after that. Taken off the schedule → closed quietly.
//   • The approve screen also asks for one request (clashesForRequest) so the manager sees it up front.
//   • Live from the start (user, 2026-11-30: "remove the test … make it live"). Tools · Crew Time Off ›
//     Schedule alerts (exec / IT) can turn it Off: the check then runs but sends and records nothing.
// Rules (tested): src/crew-schedule-clash.mjs.
import { getStore } from '@netlify/blobs';
import { callPaycor } from '../paycor.mjs';
import { STORES, ALL_STORES } from '../tips-report-cron-background.mjs';
import { refreshStoreList } from './store-status.mjs';
import { sendSms, sendPush, sendHtmlEmail } from './channels.mjs';
import { bell, esc, PORTAL } from './form-approval.mjs';
import { clashesFor, clashText, nextAlert, etWall, offWindow, nextDay, shiftText } from '../../../src/crew-schedule-clash.mjs';

export const MODE_KEY = 'pcg_crew_clash_v1';
const blobs = () => getStore({ name: 'pcg-portal', siteID: process.env.PCG_SITE_ID, token: process.env.PCG_AUTH_TOKEN });
const storeOf = (pc) => STORES.find(s => String(s.pc) === String(pc));
const nowEt = () => etWall(new Date().toISOString());
const HORIZON_DAYS = 35; // never ask Paycor for more than this far ahead

export async function getMode() {
  const raw = await blobs().get(MODE_KEY, { type: 'json' }).catch(() => null);
  const d = raw?.data ?? raw ?? {};
  return { mode: d.mode === 'off' ? 'off' : 'live', lastRun: d.lastRun || null, changedBy: d.changedBy || '', changedAt: d.changedAt || null };
}
async function saveMode(m) { await blobs().setJSON(MODE_KEY, { savedAt: new Date().toISOString(), data: m }); }

let ready = null;
function ensureTable(db) {
  return (ready ||= db`CREATE TABLE IF NOT EXISTS crew_schedule_clashes (
      request_id integer NOT NULL, shift_start text NOT NULL, shift_end text NOT NULL, pc text NOT NULL,
      first_at timestamptz, dm_at timestamptz, last_seen_at timestamptz, resolved_at timestamptz,
      PRIMARY KEY (request_id, shift_start))`.catch(e => { ready = null; throw e; }));
}

export async function setMode(db, mode, by) {
  if (!['off', 'live'].includes(mode)) throw new Error('mode must be off or live');
  const cur = await getMode();
  await saveMode({ ...cur, mode, changedBy: by.name, changedAt: new Date().toISOString() });
  return getMode();
}

/** A store's posted shifts between two dates (inclusive). Throws when Paycor doesn't answer, so a failed read never looks like "taken off the schedule". */
export async function postedShifts(store, from, to) {
  const all = [];
  const base = `/legalentities/${store.paycor}/schedulingShifts?startDate=${from}&endDate=${to}`;
  let path = base;
  for (let page = 0; path && page < 20; page++) {
    const res = await callPaycor(path);
    if (res.status !== 200) throw new Error(`Paycor schedule ${res.status} for ${store.name}`);
    const recs = res.data?.records || [];
    all.push(...recs);
    const next = res.data?.continuationToken;
    path = next && recs.length ? `${base}&continuationToken=${encodeURIComponent(next)}` : null;
  }
  return all;
}

const reqOf = (r) => ({ id: r.id, pc: String(r.pc), employeeId: r.employee_id, employeeName: r.employee_name, values: r.form_values || {} });
// The days to read for a set of requests, clipped to today … today + HORIZON_DAYS.
function span(reqs, today) {
  let from = null, to = null;
  for (const r of reqs) {
    const w = offWindow(r.values);
    if (!w) continue;
    const a = w.start.slice(0, 10), b = w.end.slice(0, 10);
    if (!from || a < from) from = a;
    if (!to || b > to) to = b;
  }
  if (!from) return null;
  const max = nextDay(today, HORIZON_DAYS);
  from = from < nextDay(today, -1) ? nextDay(today, -1) : from; // the day before: an overnight shift into today
  to = to > max ? max : to;
  return from <= to ? { from, to } : null;
}

/** For the approve screen: the posted shifts inside one request's time off (8 s cap; null = couldn't check). */
export async function clashesForRequest(row) {
  const store = storeOf(row.pc);
  const req = reqOf(row);
  const sp = span([req], nowEt().slice(0, 10));
  if (!store || !sp) return [];
  try {
    const shifts = await Promise.race([postedShifts(store, sp.from, sp.to), new Promise((_, rej) => setTimeout(() => rej(new Error('slow')), 8000))]);
    return clashesFor(req, shifts, nowEt()).map(s => ({ ...s, text: shiftText(s) }));
  } catch (e) { console.warn('[crew-clash] approve-screen check', e.message); return null; }
}

async function peopleFor(db, pc, withDm) {
  const st = storeOf(pc);
  let mgr = await db`SELECT id, name, email, phone FROM users WHERE active IS NOT FALSE AND user_type = 'manager' AND store_pc::text = ${String(pc)}`;
  const dms = st ? await db`SELECT id, name, email, phone FROM users WHERE active IS NOT FALSE AND user_type = 'dm' AND district::text = ${String(st.district)}` : [];
  if (!mgr.length) return dms; // no manager account: the DM from the start
  const out = [...mgr];
  if (withDm) for (const d of dms) if (!out.some(u => u.id === d.id)) out.push(d);
  return out;
}

const mail = (line) => `<div style="font-family:Arial,sans-serif;font-size:14px;color:#222"><p>${esc(line)}</p>
  <p><a href="${PORTAL}/tools/crew-time-off" style="display:inline-block;background:#FF671F;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none;font-weight:bold">Open Crew Time Off</a></p></div>`;

/** Email + text + push + bell. */
async function deliver(to, subject, text) {
  if (!to.length) return 0;
  const ids = to.map(u => String(u.id));
  await Promise.all([
    to.some(u => u.email) ? sendHtmlEmail(to.map(u => u.email).filter(Boolean), subject, mail(text)) : null,
    to.some(u => u.phone) ? sendSms(to.map(u => u.phone).filter(Boolean), `PCG: ${text}`, { reason: 'Crew Time Off: schedule clash' }) : null,
    sendPush(blobs(), ids, subject, text, `crew-clash-${Date.now()}`, '/tools/crew-time-off'),
    bell(ids, text, `clash-${Date.now()}`, 'crew_time_off'),
  ].map(p => Promise.resolve(p).catch(e => console.warn('[crew-clash] send', e.message))));
  return to.length;
}

/**
 * The check. `send` false = a dry run (Off, or "Check now" while Off): finds clashes, sends and records nothing.
 * @returns {Promise<{ mode: string, requests: number, stores: number, clashes: any[], alerts: number, errors: string[] }>}
 */
export async function runClashCheck(db, { manual = false } = {}) {
  await refreshStoreList(STORES, ALL_STORES);
  const mode = await getMode();
  const send = mode.mode !== 'off';
  const now = nowEt(), today = now.slice(0, 10), nowMs = Date.now();
  const rows = await db`SELECT id, pc, employee_id, employee_name, form_values FROM crew_time_off
    WHERE status IN ('office', 'approved') AND form_values IS NOT NULL AND (form_values->>'returnDate') >= ${nextDay(today, -1)}`;
  const reqs = rows.map(reqOf).filter(r => { const w = offWindow(r.values); return w && w.end > now; });
  const byStore = new Map();
  for (const r of reqs) { if (!storeOf(r.pc)) continue; if (!byStore.has(r.pc)) byStore.set(r.pc, []); byStore.get(r.pc).push(r); }
  if (send) await ensureTable(db);
  const out = { mode: mode.mode, requests: reqs.length, stores: byStore.size, clashes: [], alerts: 0, errors: [] };

  for (const [pc, list] of byStore) {
    const store = storeOf(pc);
    const sp = span(list, today);
    if (!sp) continue;
    let shifts;
    try { shifts = await postedShifts(store, sp.from, sp.to); }
    catch (e) { out.errors.push(e.message); continue; } // unknown → leave every record for this store as it was
    for (const r of list) {
      const found = clashesFor(r, shifts, now);
      const item = { id: r.id, name: r.employeeName, store: store.name, shifts: found.map(shiftText), sentTo: null };
      if (send) {
        const known = await db`SELECT shift_start, first_at, dm_at FROM crew_schedule_clashes WHERE request_id = ${r.id} AND resolved_at IS NULL`;
        // taken off the schedule since → closed
        for (const k of known) if (!found.some(f => f.start === k.shift_start)) await db`UPDATE crew_schedule_clashes SET resolved_at = now() WHERE request_id = ${r.id} AND shift_start = ${k.shift_start}`;
        if (found.length) {
          // one alert per request per run, at the most urgent step any of its shifts needs
          let step = null;
          for (const f of found) {
            const k = known.find(x => x.shift_start === f.start) || {};
            const s = nextAlert({ firstAt: k.first_at, dmAt: k.dm_at }, f.start, now, nowMs);
            if (s === 'manager+dm') step = s; else if (s && !step) step = s;
          }
          if (step) {
            const people = await peopleFor(db, pc, step === 'manager+dm');
            const reminder = known.length > 0;
            const line = clashText({ employeeName: r.employeeName, storeName: store.name, shifts: found, values: r.values }, { reminder });
            out.alerts += await deliver(people, `${reminder ? 'Still scheduled' : 'Scheduled on approved time off'}: ${r.employeeName}`, line);
            item.sentTo = people.map(p => p.name);
            for (const f of found) {
              await db`INSERT INTO crew_schedule_clashes (request_id, shift_start, shift_end, pc, first_at, dm_at, last_seen_at)
                VALUES (${r.id}, ${f.start}, ${f.end}, ${pc}, now(), ${step === 'manager+dm' ? new Date() : null}, now())
                ON CONFLICT (request_id, shift_start) DO UPDATE SET last_seen_at = now(), resolved_at = NULL,
                  first_at = COALESCE(crew_schedule_clashes.first_at, now()),
                  dm_at = COALESCE(crew_schedule_clashes.dm_at, EXCLUDED.dm_at)`;
            }
          } else {
            for (const f of found) await db`UPDATE crew_schedule_clashes SET last_seen_at = now() WHERE request_id = ${r.id} AND shift_start = ${f.start}`;
          }
        }
      }
      if (found.length) out.clashes.push(item);
    }
  }
  await saveMode({ ...(await getMode()), lastRun: { at: new Date().toISOString(), manual, requests: out.requests, stores: out.stores, clashes: out.clashes.length, alerts: out.alerts, errors: out.errors.length } }).catch(() => {});
  return out;
}

