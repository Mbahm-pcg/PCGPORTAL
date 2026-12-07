// @ts-check
// src/pm-occupancy.mjs — Property Management: occupancy cost per store (rent as a percent of sales).
// Pure; tested in pm-occupancy.test.mjs.
//
// Rent  = the monthly base rent of the store's active leases that we pay, joined on the store number
//         (pm_properties.pc_number). Base rent only: other charges (taxes, insurance, common-area
//         costs) are not held in the portal yet, so the true occupancy cost is higher.
// Sales = the uploaded weekly report (`pcg_sales_v1`, the same figures the Executive page's Week tab
//         uses): each store's net sales (`lwSale`) averaged over the most recent weeks on file, then
//         turned into a month (× 52 ÷ 12). Draft weeks are left out.

const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const pcKey = (v) => String(v ?? '').replace(/\D/g, '');
const r2 = (n) => Math.round(n * 100) / 100;

/** A week-ending date as 'YYYY-MM-DD' from 'MM/DD/YYYY' (how the weekly report stores it) or ISO; null otherwise. */
export function weekEndIso(v) {
  const s = String(v ?? '').trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
  return m ? `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : null;
}

/**
 * Average weekly sales per store over the latest `weeks` weekly reports.
 * → { weekEnds: ['YYYY-MM-DD', …] newest first, byStore: Map(store number → { avgWeekly, weeksUsed }) }
 * A store is averaged over the weeks in which it has sales, so a week it was closed does not drag it down.
 */
export function storeSales(salesWeeks, weeks = 4) {
  const dated = (Array.isArray(salesWeeks) ? salesWeeks : [])
    .filter(w => w && !w.isDraft && Array.isArray(w.stores) && weekEndIso(w.weekEnd))
    .map(w => ({ end: weekEndIso(w.weekEnd), stores: w.stores }))
    .sort((a, b) => (a.end < b.end ? 1 : a.end > b.end ? -1 : 0));
  const seen = new Set();
  const latest = dated.filter(w => (seen.has(w.end) ? false : (seen.add(w.end), true))).slice(0, Math.max(1, weeks));
  const sums = new Map();
  for (const w of latest) for (const s of w.stores) {
    const pc = pcKey(s?.pc), sale = num(s?.lwSale);
    if (!pc || sale === null || sale <= 0) continue;
    const t = sums.get(pc) || { total: 0, n: 0 };
    t.total += sale; t.n++; sums.set(pc, t);
  }
  const byStore = new Map([...sums].map(([pc, t]) => [pc, { avgWeekly: r2(t.total / t.n), weeksUsed: t.n }]));
  return { weekEnds: latest.map(w => w.end), byStore };
}

/**
 * @param {object[]} leases      list rows (direction, status, pc_number, monthly_base_rent, name, id)
 * @param {object[]} salesWeeks  the `pcg_sales_v1` weeks
 * → { rows, weekEnds, withoutStoreNumber }
 *   rows: one per store number with an active lease we pay —
 *     { pc, leases: [{ id, name }], rent, avgWeeklySales, monthlySales, pct, weeksUsed }
 *     rent null = no base rent entered; monthlySales / pct null = no sales on file for that store.
 *     Sorted with the highest percent first; stores without a percent last.
 *   withoutStoreNumber: active leases we pay that have no store number, so they cannot be matched.
 */
export function occupancyByStore(leases, salesWeeks, { weeks = 4 } = {}) {
  const sales = storeSales(salesWeeks, weeks);
  const stores = new Map();
  let withoutStoreNumber = 0;
  for (const l of leases || []) {
    if (l.direction === 'receivable' || l.status !== 'active') continue;
    const pc = pcKey(l.pc_number);
    if (!pc) { withoutStoreNumber++; continue; }
    const row = stores.get(pc) || { pc, leases: [], rentCents: 0, hasRent: false };
    row.leases.push({ id: l.id, name: l.name });
    const rent = num(l.monthly_base_rent);
    if (rent !== null) { row.rentCents += Math.round(rent * 100); row.hasRent = true; }
    stores.set(pc, row);
  }
  const rows = [...stores.values()].map(s => {
    const sale = sales.byStore.get(s.pc) || null;
    const rent = s.hasRent ? s.rentCents / 100 : null;
    const monthlySales = sale ? r2(sale.avgWeekly * 52 / 12) : null;
    const pct = rent !== null && monthlySales ? Math.round((rent / monthlySales) * 1000) / 10 : null;
    return { pc: s.pc, leases: s.leases, rent, avgWeeklySales: sale ? sale.avgWeekly : null, monthlySales, pct, weeksUsed: sale ? sale.weeksUsed : 0 };
  }).sort((a, b) => (a.pct === null) - (b.pct === null) || (b.pct ?? 0) - (a.pct ?? 0) || a.pc.localeCompare(b.pc));
  return { rows, weekEnds: sales.weekEnds, withoutStoreNumber };
}

/** CSV rows (see pm-csv.mjs toCsv). */
export function occupancyRows(result) {
  return [
    ['Store number', 'Leases', 'Monthly base rent', 'Average weekly sales', 'Estimated monthly sales', 'Rent as % of sales', 'Weeks of sales used'],
    ...result.rows.map(r => [r.pc, r.leases.map(l => l.name).join('; '), r.rent, r.avgWeeklySales, r.monthlySales, r.pct, r.weeksUsed]),
  ];
}
