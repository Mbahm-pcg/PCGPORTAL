// @ts-check
// src/pulse-history.mjs — Pulse sales history: which periods are compared, and the comparison itself.
// Pure; tested in pulse-history.test.mjs. The rows come from the pulse_daily_sales table, filled by
// pulse-history-cron-background.mjs (one row per store per business day).
//
// A period is compared with the period before it and with the same period last year:
//   wtd / lastWeek        weeks run Sunday to Saturday; "last year" is 364 days back, so the same weekdays
//   mtd / lastMonth       calendar months; the same dates in the month before and in the same month last year
//   qtd / lastQuarter     calendar quarters; the same number of days into the quarter before
//   ytd                   1 January to date, against the same dates last year (there is no "period before")
// Percent changes are on a same-store basis: a store with no sales in either of the two periods is
// left out of both sides, so a store that opened or closed does not look like growth or decline.

export const COMPARE_MODES = ['wtd', 'mtd', 'qtd', 'ytd', 'lastWeek', 'lastMonth', 'lastQuarter'];
export const HISTORY_START = '2023-01-01';

const isDay = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
const pad = (n) => String(n).padStart(2, '0');
const utc = (day) => new Date(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10))));
const toDay = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const dim = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate(); // m = 1..12
const ymd = (y, m, d) => `${y}-${pad(m)}-${pad(Math.min(d, dim(y, m)))}`; // the day is held inside the month
const r2 = (n) => Math.round((n || 0) * 100) / 100;

/** `day` moved by `n` days. */
export function shiftDays(day, n) { const d = utc(day); d.setUTCDate(d.getUTCDate() + n); return toDay(d); }
/** Whole days from `a` to `b`. */
export const daysBetween = (a, b) => Math.round((utc(b).getTime() - utc(a).getTime()) / 86400000);
/** Every day from `from` to `to`, both included. */
export function eachDay(from, to) {
  const out = [];
  if (!isDay(from) || !isDay(to)) return out;
  for (let d = from; d <= to; d = shiftDays(d, 1)) out.push(d);
  return out;
}
/** The same date a year earlier (29 February becomes the 28th). */
export const lastYear = (day) => ymd(Number(day.slice(0, 4)) - 1, Number(day.slice(5, 7)), Number(day.slice(8, 10)));

const monthBack = (y, m, n) => { const t = y * 12 + (m - 1) - n; return [Math.floor(t / 12), (t % 12) + 1]; };

/**
 * The three date ranges for one comparison, ending on `end` (the last closed business day).
 * → { cur: { start, end }, prior: { start, end } | null, ly: { start, end } }; null for a bad mode or date.
 */
export function compareRanges(mode, end) {
  if (!isDay(end) || !COMPARE_MODES.includes(mode)) return null;
  const y = Number(end.slice(0, 4)), m = Number(end.slice(5, 7)), d = Number(end.slice(8, 10));
  const sunday = shiftDays(end, -utc(end).getUTCDay());
  const range = (start, e) => ({ start, end: e });
  const back = (r, n) => range(shiftDays(r.start, -n), shiftDays(r.end, -n));
  if (mode === 'wtd' || mode === 'lastWeek') {
    const cur = mode === 'wtd' ? range(sunday, end) : range(shiftDays(sunday, -7), shiftDays(sunday, -1));
    return { cur, prior: back(cur, 7), ly: back(cur, 364) };
  }
  if (mode === 'mtd') {
    const [py, pm] = monthBack(y, m, 1);
    return { cur: range(ymd(y, m, 1), end), prior: range(ymd(py, pm, 1), ymd(py, pm, d)), ly: range(ymd(y - 1, m, 1), ymd(y - 1, m, d)) };
  }
  if (mode === 'lastMonth') {
    const [cy, cm] = monthBack(y, m, 1), [py, pm] = monthBack(y, m, 2);
    const full = (yy, mm) => range(ymd(yy, mm, 1), ymd(yy, mm, 31));
    return { cur: full(cy, cm), prior: full(py, pm), ly: full(cy - 1, cm) };
  }
  const q1 = Math.floor((m - 1) / 3) * 3 + 1; // first month of this quarter
  const quarter = (yy, mm) => range(ymd(yy, mm, 1), ymd(...monthBack(yy, mm, -2), 31));
  if (mode === 'qtd') {
    const start = ymd(y, q1, 1), [py, pm] = monthBack(y, q1, 3), pq = quarter(py, pm);
    const priorEnd = shiftDays(pq.start, daysBetween(start, end));
    return { cur: range(start, end), prior: range(pq.start, priorEnd > pq.end ? pq.end : priorEnd), ly: range(lastYear(start), lastYear(end)) };
  }
  if (mode === 'lastQuarter') {
    const [cy, cm] = monthBack(y, q1, 3), [py, pm] = monthBack(y, q1, 6);
    return { cur: quarter(cy, cm), prior: quarter(py, pm), ly: quarter(cy - 1, cm) };
  }
  return { cur: range(`${y}-01-01`, end), prior: null, ly: range(`${y - 1}-01-01`, lastYear(end)) }; // ytd
}

/** The earliest and latest day any of the ranges needs. */
export function rangeSpan(ranges) {
  const all = [ranges.cur, ranges.prior, ranges.ly].filter(Boolean);
  return { start: all.map(r => r.start).sort()[0], end: all.map(r => r.end).sort().pop() };
}

/** One day's totals from the POS reply's revenue centres. hasData = the store traded that day. */
export function sumOps(revenueCenters) {
  const t = { netSales: 0, guests: 0, forecast: 0, voids: 0, discounts: 0 };
  for (const r of Array.isArray(revenueCenters) ? revenueCenters : []) {
    t.netSales += Number(r?.netSlsTtl) || 0; t.guests += Number(r?.chkCnt) || 0; t.forecast += Number(r?.slsFcst) || 0;
    t.voids += Number(r?.vdTtl) || 0; t.discounts += (Number(r?.itmDscTtl) || 0) + (Number(r?.subDscTtl) || 0);
  }
  return { netSales: r2(t.netSales), guests: Math.round(t.guests), forecast: r2(t.forecast), voids: r2(t.voids), discounts: r2(t.discounts), hasData: t.netSales > 0 || t.guests > 0 };
}

const pct = (now, then) => (then > 0 ? Math.round(((now - then) / then) * 1000) / 10 : null);
const avg = (net, guests) => (guests > 0 ? r2(net / guests) : 0);

/**
 * @param {{ pc: string, d: string, net: number, guests: number }[]} rows  days inside rangeSpan(ranges)
 * @param {{ cur: object, prior: object | null, ly: object }} ranges
 * @param {{ pc: string, name: string, district?: any }[]} stores  the stores the caller may see
 * → { totals: { cur, prior, ly }, stores: [...] }
 *   totals.cur          { net, guests, avgCheck, stores }                     every store with sales
 *   totals.prior / ly   the same, plus netPct / guestsPct / avgCheckPct (same-store), comparable and of
 *                       (how many of this period's stores had sales in both); null when there is no such period
 *   stores              { pc, name, district, net, guests, avgCheck, priorNet, lyNet, vsPrior, vsLy }, biggest first;
 *                       a store with no sales in any of the periods is left out
 */
export function comparePeriods(rows, ranges, stores) {
  const keys = ['cur', 'prior', 'ly'].filter(k => ranges[k]);
  const by = new Map((stores || []).map(s => [String(s.pc), { cur: { net: 0, guests: 0 }, prior: { net: 0, guests: 0 }, ly: { net: 0, guests: 0 } }]));
  for (const r of rows || []) {
    const s = by.get(String(r.pc));
    if (!s || !isDay(r.d)) continue;
    for (const k of keys) if (r.d >= ranges[k].start && r.d <= ranges[k].end) { s[k].net += Number(r.net) || 0; s[k].guests += Number(r.guests) || 0; }
  }
  const total = (k, only) => {
    const t = { net: 0, guests: 0, stores: 0 };
    for (const [pc, s] of by) { if (only && !only.has(pc)) continue; if (s[k].net > 0) { t.net += s[k].net; t.guests += s[k].guests; t.stores++; } }
    return { net: r2(t.net), guests: Math.round(t.guests), avgCheck: avg(t.net, t.guests), stores: t.stores };
  };
  const cur = total('cur');
  const against = (k) => {
    if (!ranges[k]) return null;
    const both = new Set([...by].filter(([, s]) => s.cur.net > 0 && s[k].net > 0).map(([pc]) => pc));
    const a = total('cur', both), b = total(k, both);
    return { ...total(k), netPct: pct(a.net, b.net), guestsPct: pct(a.guests, b.guests), avgCheckPct: pct(a.avgCheck, b.avgCheck), comparable: both.size, of: cur.stores };
  };
  const list = (stores || []).map(st => {
    const s = by.get(String(st.pc));
    const both = (k) => (ranges[k] && s.cur.net > 0 && s[k].net > 0 ? pct(s.cur.net, s[k].net) : null);
    return { pc: String(st.pc), name: st.name, district: st.district ?? null, net: r2(s.cur.net), guests: Math.round(s.cur.guests), avgCheck: avg(s.cur.net, s.cur.guests),
      priorNet: ranges.prior ? r2(s.prior.net) : null, lyNet: r2(s.ly.net), vsPrior: both('prior'), vsLy: both('ly') };
  }).filter(s => s.net > 0 || s.priorNet > 0 || s.lyNet > 0).sort((a, b) => b.net - a.net || String(a.name).localeCompare(String(b.name)));
  return { totals: { cur, prior: against('prior'), ly: against('ly') }, stores: list };
}

/**
 * Which stores may this signed-in person see history for? The same scope as the Pulse page:
 * exec / IT / office staff / auditor see every store, a DM (or a Director viewing a district) their
 * districts, a manager their own store. → an array of store numbers, or null for no access.
 */
export function historyScope(claims, stores, districts = []) {
  if (!claims) return null;
  const real = claims.realUserType || claims.userType, all = (stores || []).map(s => String(s.pc));
  if (['executive', 'it', 'office_staff', 'auditor'].includes(real)) return all;
  if (claims.userType === 'dm' || real === 'director') {
    const mine = new Set((districts || []).map(String));
    return (stores || []).filter(s => mine.has(String(s.district))).map(s => String(s.pc));
  }
  if (real === 'manager') return claims.storePC ? all.filter(pc => pc === String(claims.storePC)) : [];
  return null;
}

/**
 * Tracks stores the POS keeps refusing during one backfill run, so one refused store cannot stall the rest.
 * A store is set aside for the run after `limit` failures in a row; a success clears its count.
 * @param {number} [limit]
 */
export function refusalTracker(limit = 3) {
  const streaks = new Map(), blocked = new Set();
  return {
    isBlocked: pc => blocked.has(String(pc)),
    record(pc, ok) {
      const k = String(pc);
      if (ok) { streaks.delete(k); return; }
      const n = (streaks.get(k) || 0) + 1;
      streaks.set(k, n);
      if (n >= limit) blocked.add(k);
    },
    blocked: () => [...blocked].sort(),
  };
}
