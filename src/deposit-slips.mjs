// @ts-check
// src/deposit-slips.mjs — Bank deposit slips (v23.79). The rules shared by the phone screen
// (src/screens/DepositSlip.jsx), the server (netlify/functions/deposit-slips.mjs) and Cash
// Management's Slips tab. No I/O here, so it is all tested (deposit-slips.test.mjs).
//
// A manager, DM or Director makes the bank deposit, photographs the TD receipt slip on their phone,
// the AI reads it, they check the numbers and submit. Each slip says which business day(s) of cash
// it covers; the office then sees it beside the POS cash for those days and the bank file.
import { businessDatesDueOn } from './deposit-watch.mjs';

/** Who may submit a slip (from the phone) and who may see slips (Finance). */
export const SUBMIT_ROLES = ['manager', 'dm', 'director', 'executive', 'it'];
export const VIEW_ROLES = ['manager', 'dm', 'director', 'executive', 'it', 'office_staff'];

/** Directors keep their districts as text ("1,4" or "[1,4]"); everyone else has one district. */
export function parseDistrictList(v) {
  if (v == null || v === '') return [];
  if (Array.isArray(v)) return v.map(String).filter(Boolean);
  return String(v).replace(/[[\]"\s]/g, '').split(',').filter(Boolean);
}

/**
 * The stores a person may submit for / see. `row` is their users row (re-read from the database on
 * every request), `stores` the open store list ({ pc, district }).
 * @param {{ user_type?: string, store_pc?: any, district?: any, director_districts?: any }} row
 * @param {Array<{ pc: any, district: any }>} stores
 */
export function storesFor(row, stores) {
  const role = row?.user_type;
  if (role === 'executive' || role === 'it' || role === 'office_staff') return stores;
  if (role === 'manager') {
    const mine = String(row.store_pc ?? '').split(',').map(s => s.trim()).filter(Boolean);
    return stores.filter(s => mine.includes(String(s.pc)));
  }
  if (role === 'dm' || role === 'director') {
    const ds = role === 'director' ? parseDistrictList(row.director_districts) : (row.district != null ? [String(row.district)] : []);
    return stores.filter(s => ds.includes(String(s.district)));
  }
  return [];
}

const pad = (n) => String(n).padStart(2, '0');
const iso = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const addDays = (isoDate, n) => { const d = new Date(isoDate + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return iso(d); };

/** The day(s) a deposit made today normally covers: yesterday; on a Monday, Saturday + Sunday;
 *  after a bank holiday, that day too (v23.92). On a day the bank is closed: yesterday. */
export function defaultBusinessDates(todayIso) {
  const due = businessDatesDueOn(todayIso);
  return due.length ? due : [addDays(todayIso, -1)];
}

/** The last `n` days (newest first) a person can pick from, starting yesterday. */
export function pickableDates(todayIso, n = 14) {
  return Array.from({ length: n }, (_, i) => addDays(todayIso, -(i + 1)));
}

/** "12/11/26" / "12/11/2026" / "2026-12-11" → "2026-12-11"; null if it isn't a real date. */
export function normalizeSlipDate(s) {
  const t = String(s ?? '').trim();
  let y, m, d;
  let x = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(t);
  if (x) { [, y, m, d] = x; }
  else if ((x = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/.exec(t))) { [, m, d, y] = x; if (y.length === 2) y = '20' + y; }
  else return null;
  const out = `${y}-${pad(m)}-${pad(d)}`;
  const dt = new Date(out + 'T00:00:00Z');
  return !isNaN(dt.getTime()) && iso(dt) === out ? out : null;
}

/** "03:58PM" / "3:58 pm" / "15:58" → "15:58"; null if unreadable. */
export function normalizeSlipTime(s) {
  const x = /^(\d{1,2}):(\d{2})\s*([AaPp][Mm])?$/.exec(String(s ?? '').trim());
  if (!x) return null;
  let h = Number(x[1]); const mi = Number(x[2]);
  if (x[3]) { const pm = /p/i.test(x[3]); if (h < 1 || h > 12) return null; h = (h % 12) + (pm ? 12 : 0); }
  if (h > 23 || mi > 59) return null;
  return `${pad(h)}:${pad(mi)}`;
}

/** "$922.78" / "1,221.00" / 922.78 → 922.78; null unless a positive amount with at most 2 decimals. */
export function normalizeAmount(v) {
  if (typeof v === 'number') { const r = Math.round(v * 100) / 100; return v > 0 && Math.abs(v - r) < 1e-9 ? r : null; }
  const t = String(v ?? '').replace(/[$,\s]/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return null;
  const n = Number(t);
  return n > 0 ? Math.round(n * 100) / 100 : null;
}

/** "*1230" → "1230". */
export function normalizeLast4(v) {
  const d = String(v ?? '').replace(/\D/g, '');
  return d.length >= 4 ? d.slice(-4) : (d || null);
}

/**
 * Check what a person is about to submit. Returns { ok, errors[], value }.
 * @param {{ pc?: any, businessDates?: any, amount?: any, slipDate?: any, slipTime?: any, last4?: any }} input
 * @param {string} todayIso Eastern today
 * @param {Set<string>} allowedPcs
 */
export function validateSlip(input, todayIso, allowedPcs) {
  const errors = [];
  const pc = String(input?.pc ?? '').trim();
  if (!pc || !allowedPcs.has(pc)) errors.push('Pick one of your stores.');
  const dates = [...new Set((Array.isArray(input?.businessDates) ? input.businessDates : []).map(String))].sort();
  const oldest = addDays(todayIso, -45);
  if (!dates.length) errors.push('Pick the day(s) of cash this deposit covers.');
  else if (dates.some(d => !normalizeSlipDate(d) || d >= todayIso || d < oldest)) errors.push('The cash days must be before today and within the last 45 days.');
  // v23.98 (user, 2026-12-15): each day's cash is its own bank deposit — one slip, one cash day.
  if (dates.length > 1) errors.push("Each slip is for one day of cash. Send each day's deposit separately.");
  const amount = normalizeAmount(input?.amount);
  if (amount == null) errors.push('Enter the deposit amount from the slip.');
  else if (amount > 100000) errors.push('That amount looks too large. Check it against the slip.');
  const slipDate = normalizeSlipDate(input?.slipDate);
  if (!slipDate) errors.push('Enter the date printed on the slip.');
  else if (slipDate > todayIso || slipDate < oldest) errors.push('The slip date must be today or within the last 45 days.');
  const slipTime = input?.slipTime ? normalizeSlipTime(input.slipTime) : null;
  if (input?.slipTime && !slipTime) errors.push('The time on the slip should look like 3:58 PM.');
  const last4 = normalizeLast4(input?.last4);
  return { ok: errors.length === 0, errors, value: { pc, businessDates: dates, amount, slipDate, slipTime, last4 } };
}

/** The same slip twice: same store, slip date, time and amount (time may be missing on both). */
export function isSameSlip(a, b) {
  return String(a.pc) === String(b.pc) && a.slipDate === b.slipDate && (a.slipTime || '') === (b.slipTime || '')
    && Math.round(Number(a.amount) * 100) === Math.round(Number(b.amount) * 100);
}

/**
 * Slip amount vs the POS cash for the days it covers.
 * @param {number} amount
 * @param {Array<number|null|undefined>} posCash one entry per covered day (null = not loaded / no data)
 * @returns {{ status: 'match'|'close'|'off'|'unknown', expected: number|null, diff: number|null }}
 */
export function compareToPos(amount, posCash) {
  if (!posCash.length || posCash.some(v => v == null)) return { status: 'unknown', expected: null, diff: null };
  const expected = Math.round(posCash.reduce((s, v) => s + Number(v), 0) * 100) / 100;
  const diff = Math.round((Number(amount) - expected) * 100) / 100;
  const a = Math.abs(diff);
  return { status: a < 0.01 ? 'match' : a <= 5 ? 'close' : 'off', expected, diff };
}

/**
 * Is this slip in the bank file yet? Same store, the same amount to the penny, deposited within
 * 4 days either side of the slip date.
 * @param {{ pc: any, amount: number, slipDate: string }} slip
 * @param {Array<{ pc: any, amount: number, depositDate: string }>} bankDeposits
 */
export function findInBankFile(slip, bankDeposits) {
  const cents = Math.round(Number(slip.amount) * 100);
  const t = Date.parse(slip.slipDate + 'T00:00:00Z');
  return (bankDeposits || []).find(d => String(d.pc) === String(slip.pc) && Math.round(Number(d.amount) * 100) === cents
    && Math.abs(Date.parse(String(d.depositDate) + 'T00:00:00Z') - t) <= 4 * 86400000) || null;
}

/** What the AI must return (JSON schema for structured output). */
export const SLIP_READ_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['isDepositSlip', 'date', 'time', 'amount', 'accountLast4', 'sequence', 'confidence', 'notes'],
  properties: {
    isDepositSlip: { type: 'boolean', description: 'true only if the photo shows a bank deposit receipt' },
    date: { type: ['string', 'null'], description: 'date printed on the slip, exactly as MM/DD/YY or MM/DD/YYYY' },
    time: { type: ['string', 'null'], description: 'time printed on the slip, e.g. 03:58PM' },
    amount: { type: ['string', 'null'], description: 'deposit amount, digits and decimal point only, e.g. 922.78' },
    accountLast4: { type: ['string', 'null'], description: 'the account digits shown after the asterisk, e.g. 1230' },
    sequence: { type: ['string', 'null'], description: 'the short number printed after the amount, if any' },
    confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
    notes: { type: 'string', description: 'one short sentence on anything hard to read, or empty' },
  },
};

/** Turn the AI's answer into form values (strings the person can still edit). */
export function readToForm(read) {
  const r = read || {};
  return {
    isDepositSlip: r.isDepositSlip !== false,
    slipDate: normalizeSlipDate(r.date) || '',
    slipTime: normalizeSlipTime(r.time) || '',
    amount: normalizeAmount(r.amount) != null ? normalizeAmount(r.amount).toFixed(2) : '',
    last4: normalizeLast4(r.accountLast4) || '',
    sequence: r.sequence ? String(r.sequence).replace(/\D/g, '').slice(0, 10) : '',
    confidence: ['high', 'medium', 'low'].includes(r.confidence) ? r.confidence : 'low',
    notes: r.notes ? String(r.notes).slice(0, 200) : '',
  };
}

// ── v23.90: has this store deposited the cash that is due? (store list on the phone) ──
// dueDates = the cash day(s) the screen asks about (yesterday; Sat + Sun on a Monday).
// slips = this store's slips [{ businessDates, amount }]; posCash = Map date → POS cash (may be missing).
// deposited: every due day has a slip and (where POS cash is known for every day those slips cover)
// the slips add up to at least the POS cash · short: covered but less than POS cash · partial: some
// due days have no slip · missing: none do. A day with $0 POS cash needs no slip.
export function storeDepositStatus({ dueDates = [], slips = [], posCash = new Map() }) {
  const need = dueDates.filter(d => posCash.get(d) !== 0);
  const covering = slips.filter(s => (s.businessDates || []).some(d => dueDates.includes(d)));
  const amount = Math.round(covering.reduce((t, s) => t + Number(s.amount || 0), 0) * 100) / 100;
  if (!need.length) return { status: 'nocash', amount, shortBy: 0 };
  const covered = need.filter(d => covering.some(s => s.businessDates.includes(d)));
  if (!covered.length) return { status: 'missing', amount: 0, shortBy: 0 };
  if (covered.length < need.length) return { status: 'partial', amount, shortBy: 0, missingDays: need.filter(d => !covered.includes(d)) };
  const days = [...new Set(covering.flatMap(s => s.businessDates))];
  const pos = days.map(d => posCash.get(d));
  if (pos.some(v => v == null)) return { status: 'deposited', amount, shortBy: 0 };
  const shortBy = Math.round((pos.reduce((t, v) => t + v, 0) - amount) * 100) / 100;
  return shortBy > 0 ? { status: 'short', amount, shortBy } : { status: 'deposited', amount, shortBy: 0 };
}

/** Stores grouped by district (1, 2, …), names A–Z inside each; district 0 (Test store) last. */
export function groupByDistrict(stores) {
  const key = (s) => (Number(s.district) > 0 ? Number(s.district) : 999);
  const sorted = [...stores].sort((a, b) => key(a) - key(b) || String(a.name).localeCompare(String(b.name)));
  const groups = [];
  for (const s of sorted) {
    const k = key(s);
    if (!groups.length || groups[groups.length - 1].key !== k) groups.push({ key: k, label: k === 999 ? 'Practice' : `District ${k}`, stores: [] });
    groups[groups.length - 1].stores.push(s);
  }
  return groups;
}

// ── v23.89: Google Drive backup of each slip photo ───────────────────────────
// Filed store → month of the slip ("Bustleton" → "2026-12"), so a month of one store sits together.
export function slipDriveFolders(storeName, slipDate) {
  return [String(storeName || '').trim() || 'Unknown store', String(slipDate || '').slice(0, 7) || 'Undated'];
}

const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const mdy = (iso) => { const [y, m, d] = String(iso || '').split('-'); return y && m && d ? `${m}-${d}-${y}` : ''; };

/** "12-11-2026 Bustleton $922.78 (cash 12-10) #57.jpg" — the slip id keeps two same-day slips apart. */
export function slipDriveFileName(slip, storeName, mimeType) {
  const days = (slip.businessDates || []).slice().sort().map(d => mdy(d).slice(0, 5)).join(', ');
  const amt = `$${Number(slip.amount || 0).toFixed(2)}`;
  const name = `${mdy(slip.slipDate)} ${storeName || `PC ${slip.pc}`} ${amt}${days ? ` (cash ${days})` : ''} #${slip.id}`;
  return `${name.replace(/[\\/:*?"<>|]/g, '-').trim()}.${EXT[mimeType] || 'jpg'}`;
}
