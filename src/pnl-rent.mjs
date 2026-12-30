// @ts-check
// src/pnl-rent.mjs — rent on the P&L (executives only). Pure; tested in pnl-rent.test.mjs.
//
// Rent comes from Property Management: the leases we pay, matched to a store by store number, month
// by month with the same working as the rent roll (pm-rent-roll.mjs), so a rent increase part-way
// through the year is counted from the day it starts. Base rent only: taxes, insurance and
// shared-area charges are not held in the portal. Rent that a tenant pays us is not taken off.
//
// A period's rent is each month's rent × (days of that month in the period ÷ days in the month).
import { leaseMonthRent, daysInMonth } from './pm-rent-roll.mjs';

const pcKey = (v) => String(v ?? '').replace(/\D/g, '');
const SKIP = new Set(['expired', 'terminated', 'inactive']);

/**
 * @param {object[]} leases     pm.mjs list rows (direction, status, pc_number, lease dates, monthly_base_rent, id)
 * @param {object[]} rentSteps  pm_rent_steps rows (lease_id, start_date, end_date, monthly_amount, kind)
 * @param {string[]} months     'YYYY-MM' months to work out
 * @param {string} today        'YYYY-MM-DD'
 * → { byStore: { [store number]: { [month]: dollars } }, unknown: [store numbers with a lease but no rent entered] }
 */
export function storeMonthlyRent(leases, rentSteps, months, today) {
  const steps = new Map();
  for (const s of rentSteps || []) {
    const k = String(s.lease_id);
    if (!steps.has(k)) steps.set(k, []);
    steps.get(k).push(s);
  }
  const cents = new Map(), known = new Set(), seen = new Set();
  for (const l of leases || []) {
    if (l.direction === 'receivable' || SKIP.has(l.status)) continue;
    const pc = pcKey(l.pc_number);
    if (!pc) continue;
    seen.add(pc);
    for (const m of months || []) {
      const { amount } = leaseMonthRent(l, steps.get(String(l.id)) || [], m, today);
      if (amount === null) continue;
      known.add(pc);
      const row = cents.get(pc) || {};
      row[m] = (row[m] || 0) + Math.round(amount * 100);
      cents.set(pc, row);
    }
  }
  const byStore = {};
  for (const [pc, row] of cents) byStore[pc] = Object.fromEntries(Object.entries(row).map(([m, c]) => [m, c / 100]));
  return { byStore, unknown: [...seen].filter(pc => !known.has(pc)).sort() };
}

/**
 * Rent for a set of days. `monthRent` = one store's { month: dollars }; `days` = { month: days in the period }.
 * → dollars, or null when the store has no rent on file (shown as a dash, never as $0).
 */
export function rentForDays(monthRent, days) {
  if (!monthRent) return null;
  let total = 0;
  for (const [m, n] of Object.entries(days || {})) total += (Number(monthRent[m]) || 0) * n / daysInMonth(m);
  return Math.round(total * 100) / 100;
}

/** The store-number key both sides are matched on (digits only). */
export const rentKey = pcKey;
