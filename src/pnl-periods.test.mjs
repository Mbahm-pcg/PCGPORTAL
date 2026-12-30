import test from 'node:test';
import assert from 'node:assert/strict';
import { periodStarts, daysByMonth, periodTotals } from './pnl-periods.mjs';

const day = (date, revenue = 1000, labor = 250, cogs = 290) => ({ date, revenue, labor, cogs, contribution: revenue - labor - cogs });

test('periodStarts: Sunday week, calendar month, quarter and year', () => {
  assert.deepEqual(periodStarts('2026-12-29'), { wtd: '2026-12-27', mtd: '2026-12-01', qtd: '2026-10-01', ytd: '2026-01-01' }); // a Tuesday
  assert.equal(periodStarts('2026-12-27').wtd, '2026-12-27'); // Sunday starts its own week
  assert.equal(periodStarts('2026-12-26').wtd, '2026-12-20'); // Saturday closes the week before
  assert.equal(periodStarts('2027-01-02').wtd, '2026-12-27'); // a week can start in the year before
  assert.equal(periodStarts('2027-05-15').qtd, '2027-04-01');
  assert.equal(periodStarts('2027-03-31').qtd, '2027-01-01');
  assert.equal(periodStarts('soon'), null);
});

test('daysByMonth counts both ends and splits across months', () => {
  assert.deepEqual(daysByMonth('2026-12-27', '2026-12-29'), { '2026-12': 3 });
  assert.deepEqual(daysByMonth('2026-12-30', '2027-01-02'), { '2026-12': 2, '2027-01': 2 });
  assert.deepEqual(daysByMonth('2027-02-01', '2027-02-28'), { '2027-02': 28 });
  assert.deepEqual(daysByMonth('2027-01-02', '2027-01-01'), {});
});

test('periodTotals adds only the days inside each period, up to the business day', () => {
  const daily = [day('2026-09-30'), day('2026-10-01'), day('2026-12-01'), day('2026-12-26'), day('2026-12-27'), day('2026-12-29'), day('2026-12-30')];
  const t = periodTotals(daily, '2026-12-29');
  assert.equal(t.wtd.days, 2); assert.equal(t.wtd.revenue, 2000); assert.equal(t.wtd.first, '2026-12-27');
  assert.equal(t.mtd.days, 4); assert.equal(t.qtd.days, 5); assert.equal(t.ytd.days, 6);
  assert.equal(t.ytd.contribution, 6 * 460);
  assert.equal(t.ytd.marginPct, 46); assert.equal(t.ytd.laborPct, 25); assert.equal(t.ytd.cogsPct, 29);
});

test('periodTotals: rent days run from the first day on file through the business day, closed days included', () => {
  const t = periodTotals([day('2026-12-27'), day('2026-12-29')], '2026-12-29'); // nothing on the 28th
  assert.deepEqual(t.wtd.daysByMonth, { '2026-12': 3 });
  const short = periodTotals([day('2026-06-04'), day('2026-12-29')], '2026-12-29'); // history starts in June
  assert.equal(short.ytd.first, '2026-06-04');
  assert.equal(short.ytd.daysByMonth['2026-06'], 27);
  assert.equal(short.ytd.daysByMonth['2026-05'], undefined);
});

test('periodTotals: no history gives zeroes, and a bad date gives null', () => {
  const t = periodTotals([], '2026-12-29');
  assert.deepEqual(t.wtd, { revenue: 0, labor: 0, cogs: 0, contribution: 0, marginPct: 0, laborPct: 0, cogsPct: 0, days: 0, first: null, daysByMonth: {} });
  assert.equal(periodTotals(null, '2026-12-29').ytd.days, 0);
  assert.equal(periodTotals([day('2026-12-29')], 'x'), null);
});
