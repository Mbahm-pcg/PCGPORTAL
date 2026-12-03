import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sundayOf, weekDates, aggregateWeek } from './labor-week.mjs';

test('the week is Sunday–Saturday', () => {
  assert.equal(sundayOf('2026-11-26'), '2026-11-22'); // Thu
  assert.equal(sundayOf('2026-11-28'), '2026-11-22'); // Sat ends that week
  assert.equal(sundayOf('2026-11-29'), '2026-11-29'); // Sun starts the next
  assert.equal(sundayOf('2026-11-09'), '2026-11-08');
  assert.deepEqual(weekDates('2026-11-22'), ['2026-11-22', '2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27', '2026-11-28']);
});

test('adds up the days per store; labor % from the totals, not an average', () => {
  const day = (date, labor, sales, hours, head) => ({ date, stores: { '1': { name: 'A', district: 1, today: { laborDollars: labor, sales, hoursWorked: hours, employees: head } } } });
  const w = aggregateWeek([day('2026-11-23', 200, 1000, 20, 5), day('2026-11-24', 300, 500, 30, 7)]);
  assert.deepEqual(
    { labor: w.stores['1'].today.laborDollars, sales: w.stores['1'].today.sales, pct: w.stores['1'].today.laborPct, hours: w.stores['1'].today.hoursWorked, head: w.stores['1'].today.employees, days: w.stores['1'].daysWithData },
    { labor: 500, sales: 1500, pct: 33.3, hours: 50, head: 7, days: 2 });
  assert.equal(w.network.laborPct, 33.3);
});

test('distinct people and weekly overtime (over 40 h) when the history names them', () => {
  const p = (name, h) => ({ name, hoursToday: h });
  const days = [0, 1, 2, 3, 4].map(i => ({ date: `2026-11-2${3 + i}`, stores: { '1': { name: 'A', today: { laborDollars: 100, sales: 400, hoursWorked: 17, employees: 2 }, people: [p('Ann', 9), p('Bob', 8)] } } }));
  const w = aggregateWeek(days);
  assert.equal(w.stores['1'].today.employees, 2);
  assert.equal(w.stores['1'].today.overtimeCount, 1); // Ann 45 h, Bob 40 h (exactly 40 is not over)
});

test('a day without names → no overtime guess; missing days are just left out', () => {
  const w = aggregateWeek([
    { date: 'd1', stores: { '1': { name: 'A', today: { laborDollars: 1, sales: 2, employees: 3 }, people: [{ name: 'Ann', hoursToday: 50 }] } } },
    { date: 'd2', stores: { '1': { name: 'A', today: { laborDollars: 1, sales: 2, employees: 4 } } } },
  ]);
  assert.equal(w.stores['1'].today.overtimeCount, 0);
  assert.equal(aggregateWeek([]).network.sales, 0);
});
