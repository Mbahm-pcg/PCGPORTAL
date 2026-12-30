// @ts-check
// src/pnl-periods.mjs — P&L period totals (week, month, quarter and year to date). Pure; tested in
// pnl-periods.test.mjs.
//
// A store's daily P&L history (pcg_pnl_store_{pc}: { date, revenue, labor, cogs, contribution })
// is added up from the start of each period through the business day:
//   wtd  the sales week, Sunday to Saturday (the same week the Pulse email uses)
//   mtd  the calendar month        qtd  the calendar quarter        ytd  the calendar year
// labor-cron.mjs saves the result for every store as pcg_pnl_periods_v1, so the P&L page reads one
// file instead of one history file per store.

export const PERIODS = ['wtd', 'mtd', 'qtd', 'ytd'];

const isDay = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
const pad = (n) => String(n).padStart(2, '0');
const utc = (day) => new Date(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10))));
const toDay = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const r2 = (n) => Math.round((n || 0) * 100) / 100;
const pct1 = (num, den) => (den > 0 ? Math.round((num / den) * 1000) / 10 : 0);

/** The first day of each period that contains `busDt` ('YYYY-MM-DD'); null when it is not a date. */
export function periodStarts(busDt) {
  if (!isDay(busDt)) return null;
  const d = utc(busDt);
  const sunday = new Date(d); sunday.setUTCDate(d.getUTCDate() - d.getUTCDay());
  const y = busDt.slice(0, 4), m = Number(busDt.slice(5, 7));
  return { wtd: toDay(sunday), mtd: `${y}-${pad(m)}-01`, qtd: `${y}-${pad(Math.floor((m - 1) / 3) * 3 + 1)}-01`, ytd: `${y}-01-01` };
}

/** Calendar days from `from` to `to`, both included, counted per month: { 'YYYY-MM': days }. */
export function daysByMonth(from, to) {
  const out = {};
  if (!isDay(from) || !isDay(to) || from > to) return out;
  for (const d = utc(from), end = utc(to); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
    const k = toDay(d).slice(0, 7);
    out[k] = (out[k] || 0) + 1;
  }
  return out;
}

/**
 * One store's totals for every period.
 * → { wtd: { revenue, labor, cogs, contribution, marginPct, laborPct, cogsPct, days, first, daysByMonth }, mtd, qtd, ytd }
 *   days         how many days of P&L were added up
 *   first        the earliest of those days (later than the period start when the history is shorter), or null
 *   daysByMonth  calendar days from `first` through busDt, per month: what rent is charged over,
 *                so a day the store was closed still carries its rent
 */
export function periodTotals(daily, busDt) {
  const starts = periodStarts(busDt);
  if (!starts) return null;
  const rows = (Array.isArray(daily) ? daily : []).filter(d => d && isDay(d.date) && d.date <= busDt);
  const out = {};
  for (const p of PERIODS) {
    const t = { revenue: 0, labor: 0, cogs: 0, contribution: 0 };
    let days = 0, first = null;
    for (const d of rows) {
      if (d.date < starts[p]) continue;
      t.revenue += Number(d.revenue) || 0; t.labor += Number(d.labor) || 0;
      t.cogs += Number(d.cogs) || 0; t.contribution += Number(d.contribution) || 0;
      days++;
      if (first === null || d.date < first) first = d.date;
    }
    out[p] = {
      revenue: r2(t.revenue), labor: r2(t.labor), cogs: r2(t.cogs), contribution: r2(t.contribution),
      marginPct: pct1(t.contribution, t.revenue), laborPct: pct1(t.labor, t.revenue), cogsPct: pct1(t.cogs, t.revenue),
      days, first, daysByMonth: first ? daysByMonth(first, busDt) : {},
    };
  }
  return out;
}
