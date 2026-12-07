// @ts-check
// src/pm-rent-roll.mjs — Property Management: rent by month for a 12-month window. Pure; tested in
// pm-rent-roll.test.mjs. Money out (leases we pay) and money in (leases that pay us) are two
// sections with two sets of totals. They are never added together or netted.
//
// How one month of one lease is worked out, day by day:
//   • A day counts only inside the lease's term: from the rent start (or lease start) to the
//     expiration. An active lease that is already past its expiration is treated as carrying on
//     month to month, and its row says so.
//   • The rent for a day comes from the rent schedule (pm_rent_steps): the period that covers the day.
//     If two cover it, an abatement wins over base rent, base rent over an option period, and then
//     the one that started latest. A period's amount is what is due per month while it runs.
//   • A day inside the term that no period covers falls back to the lease's "monthly base rent",
//     and the month is marked as an estimate.
//   • The month's figure is the average of its days, so a rent change or a lease ending part-way
//     through a month is prorated by days.
// Expired and terminated leases are left out, as they are from the headline totals.

const iso = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);
const isMonth = (v) => typeof v === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(v);
const cents = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Math.round(Number(v) * 100));
const dollars = (c) => Math.round(c) / 100;
const pad = (n) => String(n).padStart(2, '0');
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** 'YYYY-MM' + n months → 'YYYY-MM'. */
export function addMonths(month, n) {
  const total = Number(month.slice(0, 4)) * 12 + (Number(month.slice(5, 7)) - 1) + n;
  return `${Math.floor(total / 12)}-${pad((total % 12) + 1)}`;
}
/** The window: `count` months starting at `start` ('YYYY-MM'). [] when start is not a month. */
export function monthsFrom(start, count = 12) {
  return isMonth(start) ? Array.from({ length: count }, (_, i) => addMonths(start, i)) : [];
}
export const daysInMonth = (month) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
/** '2027-01' → 'Jan 2027'. */
export const monthLabel = (month) => (isMonth(month) ? `${MONTH_NAMES[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}` : '');

const KIND_ORDER = { abatement: 0, base: 1, option: 2 };
/** The rent period in force on one day, or null. */
export function stepOn(steps, day) {
  let best = null;
  for (const s of steps || []) {
    const from = iso(s.start_date), to = iso(s.end_date);
    if (!from || from > day || (to && to < day) || cents(s.monthly_amount) === null) continue;
    if (!best) { best = s; continue; }
    const a = KIND_ORDER[s.kind] ?? 1, b = KIND_ORDER[best.kind] ?? 1;
    const later = iso(s.start_date) > iso(best.start_date) || (iso(s.start_date) === iso(best.start_date) && Number(s.id || 0) > Number(best.id || 0));
    if (a < b || (a === b && later)) best = s;
  }
  return best;
}

/** True for an active lease whose expiration has already passed: shown as carrying on month to month. */
export const isHoldover = (lease, today) => lease.status === 'active' && !!iso(lease.expiration_date) && !!iso(today) && iso(lease.expiration_date) < iso(today);

/**
 * One lease, one month.
 * → { amount, estimate, unknown }
 *   amount    dollars for the month, or null when the lease owes nothing that month (outside its term)
 *             or the rent is not known
 *   estimate  true when any day used the lease's monthly base rent instead of the rent schedule
 *   unknown   true when the lease runs that month but there is neither a schedule nor a base rent
 */
export function leaseMonthRent(lease, steps, month, today) {
  const start = iso(lease.rent_commencement_date) || iso(lease.commencement_date);
  const end = isHoldover(lease, today) ? null : iso(lease.expiration_date);
  const base = cents(lease.monthly_base_rent);
  const dim = daysInMonth(month);
  let sum = 0, inTerm = 0, fromSteps = 0, fromBase = 0;
  for (let d = 1; d <= dim; d++) {
    const day = `${month}-${pad(d)}`;
    if ((start && day < start) || (end && day > end)) continue;
    inTerm++;
    const step = stepOn(steps, day);
    if (step) { sum += cents(step.monthly_amount); fromSteps++; }
    else if (base !== null) { sum += base; fromBase++; }
  }
  if (!inTerm) return { amount: null, estimate: false, unknown: false };
  if (!fromSteps && !fromBase) return { amount: null, estimate: false, unknown: true };
  return { amount: dollars(sum / dim), estimate: fromBase > 0, unknown: false };
}

function section(leases, stepsByLease, months, today) {
  const rows = [];
  for (const l of leases) {
    const cells = months.map(m => leaseMonthRent(l, stepsByLease.get(String(l.id)) || [], m, today));
    if (!cells.some(c => c.amount !== null || c.unknown)) continue; // nothing in this window
    rows.push({
      lease_id: l.id, name: l.name, party: (l.direction === 'receivable' ? l.lessee : l.lessor) || '', pc_number: l.pc_number || '',
      cells, total: dollars(cells.reduce((a, c) => a + Math.round((c.amount || 0) * 100), 0)),
      estimate: cells.some(c => c.estimate), unknown: cells.some(c => c.unknown), holdover: isHoldover(l, today),
    });
  }
  rows.sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'en', { sensitivity: 'base' }));
  const totals = months.map((_, i) => dollars(rows.reduce((a, r) => a + Math.round((r.cells[i].amount || 0) * 100), 0)));
  return { rows, totals, total: dollars(totals.reduce((a, t) => a + Math.round(t * 100), 0)), estimate: rows.some(r => r.estimate), unknown: rows.some(r => r.unknown) };
}

/**
 * The rent roll.
 * @param {object[]} leases     list rows (id, name, direction, status, lease dates, monthly_base_rent, …)
 * @param {object[]} rentSteps  pm_rent_steps rows for all of them (lease_id, start_date, end_date, monthly_amount, kind)
 * @param {string} startMonth   'YYYY-MM', the first month shown
 * @param {string} today        'YYYY-MM-DD'
 * → { months, out: { rows, totals, total, estimate, unknown }, in: { … } }   out = we pay, in = pays us
 */
export function rentRoll(leases, rentSteps, startMonth, today, count = 12) {
  const months = monthsFrom(startMonth, count);
  const stepsByLease = new Map();
  for (const s of rentSteps || []) {
    const k = String(s.lease_id);
    if (!stepsByLease.has(k)) stepsByLease.set(k, []);
    stepsByLease.get(k).push(s);
  }
  const live = (leases || []).filter(l => l.status !== 'expired' && l.status !== 'terminated' && l.status !== 'inactive');
  return {
    months,
    out: section(live.filter(l => l.direction !== 'receivable'), stepsByLease, months, today),
    in: section(live.filter(l => l.direction === 'receivable'), stepsByLease, months, today),
  };
}

/** The rent roll as CSV rows (see pm-csv.mjs toCsv): both sections, each with its own total row. */
export function rentRollRows(roll) {
  const header = ['Section', 'Lease', 'Landlord / tenant', 'Store number', ...roll.months.map(monthLabel), '12-month total', 'Notes'];
  const rows = [header];
  const add = (label, totalLabel, sec) => {
    for (const r of sec.rows) {
      const est = r.cells.map((c, i) => (c.estimate ? monthLabel(roll.months[i]) : null)).filter(Boolean);
      const notes = [
        est.length === r.cells.length ? 'All months estimated from the monthly base rent' : est.length ? `Estimated from the monthly base rent: ${est.join(', ')}` : '',
        r.unknown ? 'Rent not entered for some months' : '',
        r.holdover ? 'Past its expiration date; shown as continuing month to month' : '',
      ].filter(Boolean).join('. ');
      rows.push([label, r.name, r.party, r.pc_number, ...r.cells.map(c => c.amount), r.total, notes]);
    }
    rows.push([label, totalLabel, '', '', ...sec.totals, sec.total, sec.estimate ? 'Includes estimates' : '']);
  };
  add('Money out (rent we pay)', 'Total money out', roll.out);
  add('Money in (rent paid to us)', 'Total money in', roll.in);
  return rows;
}
