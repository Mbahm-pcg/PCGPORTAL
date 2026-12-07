import test from 'node:test';
import assert from 'node:assert/strict';
import { weekEndIso, storeSales, occupancyByStore, occupancyRows } from './pm-occupancy.mjs';

const lease = (o = {}) => ({ id: 1, name: 'ABCD_Main St', direction: 'payable', status: 'active', pc_number: '111111', monthly_base_rent: '6500.00', ...o });
const week = (weekEnd, stores, o = {}) => ({ weekNum: 1, weekEnd, stores: Object.entries(stores).map(([pc, lwSale]) => ({ pc, lwSale })), ...o });
const WEEKS = [
  week('11/28/2026', { 111111: 30000, 222222: 20000 }),
  week('11/21/2026', { 111111: 28000, 222222: 0 }),
  week('12/05/2026', { 111111: 32000, 222222: 22000, 333333: 15000 }),
  week('11/14/2026', { 111111: 10000 }),
  week('12/12/2026', { 111111: 99999 }, { isDraft: true }),
];

test('weekEndIso reads the weekly report\'s dates', () => {
  assert.equal(weekEndIso('10/17/2026'), '2026-10-17');
  assert.equal(weekEndIso('1/3/2027'), '2027-01-03');
  assert.equal(weekEndIso('2026-10-17'), '2026-10-17');
  assert.equal(weekEndIso('week 42'), null);
  assert.equal(weekEndIso(null), null);
});

test('storeSales averages the latest weeks, newest first, skipping drafts and weeks with no sales', () => {
  const s = storeSales(WEEKS, 3);
  assert.deepEqual(s.weekEnds, ['2026-12-05', '2026-11-28', '2026-11-21']);
  assert.deepEqual(s.byStore.get('111111'), { avgWeekly: 30000, weeksUsed: 3 });
  assert.deepEqual(s.byStore.get('222222'), { avgWeekly: 21000, weeksUsed: 2 });
  assert.deepEqual(s.byStore.get('333333'), { avgWeekly: 15000, weeksUsed: 1 });
  assert.deepEqual(storeSales(null).weekEnds, []);
  assert.equal(storeSales([{ weekEnd: 'bad', stores: [] }]).byStore.size, 0);
});

test('occupancy: rent as a percent of a month of sales, joined on the store number', () => {
  const out = occupancyByStore([lease()], WEEKS, { weeks: 3 });
  // 30,000 a week × 52 ÷ 12 = 130,000 a month; 6,500 ÷ 130,000 = 5.0%.
  assert.deepEqual(out.rows, [{ pc: '111111', leases: [{ id: 1, name: 'ABCD_Main St' }], rent: 6500, avgWeeklySales: 30000, monthlySales: 130000, pct: 5, weeksUsed: 3 }]);
  assert.deepEqual(out.weekEnds, ['2026-12-05', '2026-11-28', '2026-11-21']);
  assert.equal(out.withoutStoreNumber, 0);
});

test('occupancy: only active leases we pay count; two leases at one store add up', () => {
  const out = occupancyByStore([
    lease({ id: 1 }), lease({ id: 2, name: 'Parking', monthly_base_rent: '650' }),
    lease({ id: 3, name: 'Sublet', direction: 'receivable', monthly_base_rent: '99999' }),
    lease({ id: 4, name: 'Old', status: 'expired' }),
    lease({ id: 5, name: 'No store', pc_number: null }),
    lease({ id: 6, name: 'Other', pc_number: 'PC 222222', monthly_base_rent: '9100' }),
    lease({ id: 7, name: 'Unknown store', pc_number: '444444' }),
    lease({ id: 8, name: 'No rent', pc_number: '333333', monthly_base_rent: null }),
  ], WEEKS, { weeks: 3 });
  assert.deepEqual(out.rows.map(r => [r.pc, r.rent, r.pct, r.leases.length]), [
    ['222222', 9100, 10, 1],      // 21,000 × 52 ÷ 12 = 91,000
    ['111111', 7150, 5.5, 2],
    ['333333', null, null, 1],
    ['444444', 6500, null, 1],
  ]);
  assert.equal(out.rows[3].monthlySales, null);
  assert.equal(out.withoutStoreNumber, 1);
});

test('occupancy with no weekly reports still lists the stores, without a percent', () => {
  const out = occupancyByStore([lease()], [], {});
  assert.deepEqual(out.rows.map(r => [r.pc, r.rent, r.pct, r.weeksUsed]), [['111111', 6500, null, 0]]);
  assert.deepEqual(out.weekEnds, []);
});

test('occupancyRows is a header plus one row per store', () => {
  const rows = occupancyRows(occupancyByStore([lease(), lease({ id: 2, name: 'Parking', monthly_base_rent: '650' })], WEEKS, { weeks: 3 }));
  assert.deepEqual(rows[0], ['Store number', 'Leases', 'Monthly base rent', 'Average weekly sales', 'Estimated monthly sales', 'Rent as % of sales', 'Weeks of sales used']);
  assert.deepEqual(rows[1], ['111111', 'ABCD_Main St; Parking', 7150, 30000, 130000, 5.5, 3]);
});
