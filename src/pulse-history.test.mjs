import test from 'node:test';
import assert from 'node:assert/strict';
import { compareRanges, rangeSpan, shiftDays, daysBetween, eachDay, lastYear, sumOps, comparePeriods, historyScope, refusalTracker } from './pulse-history.mjs';

const R = (start, end) => ({ start, end });

test('dates: shifting, counting, listing, and the same date last year', () => {
  assert.equal(shiftDays('2027-01-01', -1), '2026-12-31');
  assert.equal(shiftDays('2028-02-28', 1), '2028-02-29');
  assert.equal(daysBetween('2026-10-01', '2026-12-29'), 89);
  assert.deepEqual(eachDay('2026-12-30', '2027-01-01'), ['2026-12-30', '2026-12-31', '2027-01-01']);
  assert.deepEqual(eachDay('2027-01-02', '2027-01-01'), []);
  assert.equal(lastYear('2026-12-29'), '2025-12-29');
  assert.equal(lastYear('2028-02-29'), '2027-02-28');
});

test('week to date and last week: Sunday weeks, last year is the same weekdays (364 days back)', () => {
  assert.deepEqual(compareRanges('wtd', '2026-12-29'), { cur: R('2026-12-27', '2026-12-29'), prior: R('2026-12-20', '2026-12-22'), ly: R('2025-12-28', '2025-12-30') });
  assert.deepEqual(compareRanges('wtd', '2026-12-27').cur, R('2026-12-27', '2026-12-27')); // a Sunday is day one
  assert.deepEqual(compareRanges('lastWeek', '2026-12-29'), { cur: R('2026-12-20', '2026-12-26'), prior: R('2026-12-13', '2026-12-19'), ly: R('2025-12-21', '2025-12-27') });
  assert.equal(new Date('2025-12-28T12:00:00Z').getUTCDay(), 0); // and that day last year is a Sunday too
});

test('month to date: the same dates the month before and in the same month last year, held inside short months', () => {
  assert.deepEqual(compareRanges('mtd', '2026-12-29'), { cur: R('2026-12-01', '2026-12-29'), prior: R('2026-11-01', '2026-11-29'), ly: R('2025-12-01', '2025-12-29') });
  assert.deepEqual(compareRanges('mtd', '2027-03-31').prior, R('2027-02-01', '2027-02-28'));
  assert.deepEqual(compareRanges('mtd', '2027-01-15').prior, R('2026-12-01', '2026-12-15'));
  assert.deepEqual(compareRanges('mtd', '2028-02-29').ly, R('2027-02-01', '2027-02-28'));
});

test('last month: the whole month, the month before it, and the same month last year', () => {
  assert.deepEqual(compareRanges('lastMonth', '2026-12-29'), { cur: R('2026-11-01', '2026-11-30'), prior: R('2026-10-01', '2026-10-31'), ly: R('2025-11-01', '2025-11-30') });
  assert.deepEqual(compareRanges('lastMonth', '2027-01-10'), { cur: R('2026-12-01', '2026-12-31'), prior: R('2026-11-01', '2026-11-30'), ly: R('2025-12-01', '2025-12-31') });
  assert.deepEqual(compareRanges('lastMonth', '2027-03-05').cur, R('2027-02-01', '2027-02-28'));
});

test('quarter to date: the same number of days into the quarter before, never past its end', () => {
  assert.deepEqual(compareRanges('qtd', '2026-12-29'), { cur: R('2026-10-01', '2026-12-29'), prior: R('2026-07-01', '2026-09-28'), ly: R('2025-10-01', '2025-12-29') });
  assert.deepEqual(compareRanges('qtd', '2027-01-20').prior, R('2026-10-01', '2026-10-20'));
  assert.deepEqual(compareRanges('qtd', '2026-12-31').prior, R('2026-07-01', '2026-09-30')); // Q4 has 92 days, Q3 also 92
  assert.deepEqual(compareRanges('qtd', '2027-06-30').prior, R('2027-01-01', '2027-03-31')); // Q2 has 91 days, Q1 only 90
});

test('last quarter and year to date', () => {
  assert.deepEqual(compareRanges('lastQuarter', '2026-12-29'), { cur: R('2026-07-01', '2026-09-30'), prior: R('2026-04-01', '2026-06-30'), ly: R('2025-07-01', '2025-09-30') });
  assert.deepEqual(compareRanges('lastQuarter', '2027-02-01'), { cur: R('2026-10-01', '2026-12-31'), prior: R('2026-07-01', '2026-09-30'), ly: R('2025-10-01', '2025-12-31') });
  assert.deepEqual(compareRanges('ytd', '2026-12-29'), { cur: R('2026-01-01', '2026-12-29'), prior: null, ly: R('2025-01-01', '2025-12-29') });
  assert.equal(compareRanges('nope', '2026-12-29'), null);
  assert.equal(compareRanges('wtd', 'soon'), null);
});

test('rangeSpan covers every range that exists', () => {
  assert.deepEqual(rangeSpan(compareRanges('wtd', '2026-12-29')), R('2025-12-28', '2026-12-29'));
  assert.deepEqual(rangeSpan(compareRanges('ytd', '2026-12-29')), R('2025-01-01', '2026-12-29'));
});

test('sumOps adds the revenue centres and says whether the store traded', () => {
  assert.deepEqual(sumOps([{ netSlsTtl: 2000.005, chkCnt: 300, slsFcst: 2100, vdTtl: 5, itmDscTtl: 10, subDscTtl: 2 }, { netSlsTtl: 343, chkCnt: 42 }]),
    { netSales: 2343.01, guests: 342, forecast: 2100, voids: 5, discounts: 12, hasData: true });
  assert.equal(sumOps([]).hasData, false);
  assert.equal(sumOps(undefined).netSales, 0);
  assert.equal(sumOps([{ netSlsTtl: 0, chkCnt: 0 }]).hasData, false);
});

const STORES = [{ pc: '1', name: 'Alpha', district: 1 }, { pc: '2', name: 'Beta', district: 1 }, { pc: '3', name: 'Gamma', district: 2 }];
const ranges = { cur: R('2026-12-27', '2026-12-29'), prior: R('2026-12-20', '2026-12-22'), ly: R('2025-12-28', '2025-12-30') };
const row = (pc, d, net, guests = net / 10) => ({ pc, d, net, guests });

test('comparePeriods: totals, per-store changes, biggest store first', () => {
  const c = comparePeriods([row('1', '2026-12-27', 1100), row('1', '2026-12-28', 1100), row('1', '2026-12-21', 2000), row('1', '2025-12-29', 1760),
    row('2', '2026-12-29', 500), row('2', '2026-12-22', 400), row('2', '2025-12-30', 625), row('2', '2026-12-25', 9999)], ranges, STORES);
  assert.equal(c.totals.cur.net, 2700); assert.equal(c.totals.cur.guests, 270); assert.equal(c.totals.cur.avgCheck, 10); assert.equal(c.totals.cur.stores, 2);
  assert.equal(c.totals.prior.net, 2400); assert.equal(c.totals.prior.netPct, 12.5); assert.equal(c.totals.prior.comparable, 2);
  assert.equal(c.totals.ly.net, 2385); assert.equal(c.totals.ly.netPct, 13.2);
  assert.deepEqual(c.stores.map(s => [s.name, s.net, s.vsPrior, s.vsLy]), [['Alpha', 2200, 10, 25], ['Beta', 500, 25, -20]]); // Gamma never traded: left out
});

test('comparePeriods: a store missing from one side is left out of that percentage only', () => {
  const c = comparePeriods([row('1', '2026-12-27', 1000), row('1', '2026-12-20', 800), row('1', '2025-12-28', 500),
    row('3', '2026-12-27', 600), row('3', '2026-12-20', 600) /* Gamma is new: nothing last year */, row('2', '2025-12-28', 900) /* Beta has since closed */], ranges, STORES);
  assert.equal(c.totals.cur.net, 1600);
  assert.equal(c.totals.prior.netPct, 14.3); assert.equal(c.totals.prior.comparable, 2); assert.equal(c.totals.prior.of, 2);
  assert.equal(c.totals.ly.net, 1400);          // everything sold last year, closed store included
  assert.equal(c.totals.ly.netPct, 100);        // but the change is Alpha against Alpha: 1000 vs 500
  assert.equal(c.totals.ly.comparable, 1); assert.equal(c.totals.ly.of, 2);
  const g = c.stores.find(s => s.name === 'Gamma'), b = c.stores.find(s => s.name === 'Beta');
  assert.equal(g.vsLy, null); assert.equal(g.vsPrior, 0);
  assert.equal(b.net, 0); assert.equal(b.lyNet, 900); assert.equal(b.vsLy, null);
});

test('comparePeriods: no "period before" for year to date, rows for other stores are ignored, and nothing at all is safe', () => {
  const ytd = { cur: R('2026-01-01', '2026-12-29'), prior: null, ly: R('2025-01-01', '2025-12-29') };
  const c = comparePeriods([row('1', '2026-03-01', 100), row('1', '2025-03-01', 80), row('99', '2026-03-01', 5000)], ytd, STORES);
  assert.equal(c.totals.prior, null); assert.equal(c.totals.cur.net, 100); assert.equal(c.totals.ly.netPct, 25);
  assert.equal(c.stores[0].priorNet, null); assert.equal(c.stores[0].vsPrior, null);
  const empty = comparePeriods([], ranges, STORES);
  assert.equal(empty.totals.cur.net, 0); assert.equal(empty.totals.ly.netPct, null); assert.deepEqual(empty.stores, []);
});

test('historyScope: the same reach as the Pulse page, and nobody else', () => {
  for (const t of ['executive', 'it', 'office_staff', 'auditor']) assert.deepEqual(historyScope({ userType: t }, STORES), ['1', '2', '3']);
  assert.deepEqual(historyScope({ userType: 'dm', district: 1 }, STORES, ['1']), ['1', '2']);
  assert.deepEqual(historyScope({ userType: 'dm', realUserType: 'director', district: 2 }, STORES, [1, 2]), ['1', '2', '3']);
  assert.deepEqual(historyScope({ userType: 'dm' }, STORES, []), []);
  assert.deepEqual(historyScope({ userType: 'manager', storePC: '3' }, STORES), ['3']);
  assert.deepEqual(historyScope({ userType: 'manager' }, STORES), []);
  assert.deepEqual(historyScope({ userType: 'manager', storePC: '77' }, STORES), []);
  for (const t of ['construction', 'maintenance', 'vendor', 'store_tablet', undefined]) assert.equal(historyScope({ userType: t }, STORES), null);
  assert.equal(historyScope({ userType: 'executive', realUserType: 'manager', storePC: '2' }, STORES).length, 1); // the real role decides
  assert.equal(historyScope(null, STORES), null);
});

test('refused stores: set aside after three failures in a row, a success resets the count, other stores are unaffected', () => {
  const t = refusalTracker(3);
  t.record('345986', false); t.record('345986', false);
  assert.equal(t.isBlocked('345986'), false);
  t.record('345986', false);
  assert.equal(t.isBlocked(345986), true);
  t.record('300001', false); t.record('300001', false); t.record('300001', true); t.record('300001', false);
  assert.equal(t.isBlocked('300001'), false);
  assert.deepEqual(t.blocked(), ['345986']);
});
