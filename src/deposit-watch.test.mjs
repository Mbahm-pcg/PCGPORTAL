import test from 'node:test';
import assert from 'node:assert/strict';
import { dueDateFor, businessDatesDueOn, evaluate, escalates, summaryEmail, reminderEmail, bankHoliday, bankHolidays } from './deposit-watch.mjs';
import { defaultBusinessDates } from './deposit-slips.mjs';

test('bank holidays move the due date (v23.92)', () => {
  assert.equal(bankHoliday('2026-12-25'), 'Christmas');
  assert.equal(bankHoliday('2026-11-26'), 'Thanksgiving');
  assert.equal(bankHoliday('2027-01-18'), 'Martin Luther King Jr. Day');
  assert.equal(bankHoliday('2026-05-25'), 'Memorial Day');
  assert.equal(bankHoliday('2027-07-05'), 'Independence Day'); // 7/4/2027 is a Sunday → Monday
  assert.equal(bankHolidays(2027).size, 11);
  // Christmas 2026 is a Friday: Thursday's and Friday's cash are both due Saturday 12/26
  assert.equal(dueDateFor('2026-12-24'), '2026-12-26');
  assert.deepEqual(businessDatesDueOn('2026-12-25'), []);
  assert.deepEqual(businessDatesDueOn('2026-12-26'), ['2026-12-24', '2026-12-25']);
  // New Year's 2027 is a Friday too; MLK Monday 1/18/2027: Sat + Sun + Mon cash due Tuesday
  assert.deepEqual(businessDatesDueOn('2027-01-19'), ['2027-01-16', '2027-01-17', '2027-01-18']);
  assert.deepEqual(defaultBusinessDates('2027-01-19'), ['2027-01-16', '2027-01-17', '2027-01-18']);
  assert.deepEqual(defaultBusinessDates('2026-12-25'), ['2026-12-24']); // bank closed: yesterday
});

test('an open short never drops off (lookback null)', () => {
  const stores = [{ pc: '1', name: 'A' }];
  const posCash = new Map([['1|2026-10-01', 100]]);
  const items = evaluate({ stores, today: '2026-12-14', startDate: '2026-10-01', lookbackDays: null, posCash, slips: [{ pc: '1', businessDates: ['2026-10-01'], amount: 90 }] });
  const it = items.find(i => i.date === '2026-10-01');
  assert.equal(it.status, 'short');
  assert.equal(it.shortBy, 10);
});

// 2026-12-11 is a Friday, 12-12 Saturday, 12-13 Sunday, 12-14 Monday.
test('due date: next day, Saturday and Sunday cash due Monday', () => {
  assert.equal(dueDateFor('2026-12-10'), '2026-12-11');
  assert.equal(dueDateFor('2026-12-11'), '2026-12-12');
  assert.equal(dueDateFor('2026-12-12'), '2026-12-14');
  assert.equal(dueDateFor('2026-12-13'), '2026-12-14');
  assert.deepEqual(businessDatesDueOn('2026-12-14'), ['2026-12-12', '2026-12-13']);
  assert.deepEqual(businessDatesDueOn('2026-12-13'), []);
  assert.deepEqual(businessDatesDueOn('2026-12-12'), ['2026-12-11']);
});

const stores = [{ pc: '332941', name: 'Bustleton', district: 7 }];
const cash = (entries) => new Map(Object.entries(entries));

test('the user example: 12/11 cash not deposited by 12/12 → missing, due today (DM + DO), then escalates on 12/13', () => {
  const p = { stores, startDate: '2026-12-10', posCash: cash({ '332941|2026-12-11': 1221 }), slips: [] };
  const day1 = evaluate({ ...p, today: '2026-12-12' }).find(i => i.date === '2026-12-11');
  assert.equal(day1.status, 'missing');
  assert.equal(day1.daysLate, 0);
  assert.equal(escalates(day1), false);
  const day2 = evaluate({ ...p, today: '2026-12-13' }).find(i => i.date === '2026-12-11');
  assert.equal(day2.daysLate, 1);
  assert.equal(escalates(day2), true);
});

test('short by any amount; exact is ok; one slip covering two days', () => {
  const posCash = cash({ '332941|2026-12-12': 500, '332941|2026-12-13': 700.25 });
  const base = { stores, today: '2026-12-14', startDate: '2026-12-12', posCash };
  const short = evaluate({ ...base, slips: [{ pc: '332941', businessDates: ['2026-12-12', '2026-12-13'], amount: 1200.24 }] });
  assert.deepEqual(short.map(i => i.status), ['short', 'short']);
  assert.equal(short[0].shortBy, 0.01);
  const ok = evaluate({ ...base, slips: [{ pc: '332941', businessDates: ['2026-12-12', '2026-12-13'], amount: 1200.25 }] });
  assert.deepEqual(ok.map(i => i.status), ['ok', 'ok']);
  const over = evaluate({ ...base, slips: [{ pc: '332941', businessDates: ['2026-12-12', '2026-12-13'], amount: 1300 }] });
  assert.deepEqual(over.map(i => i.status), ['ok', 'ok']);
});

test('a second slip fixes a short; no cash = nothing due; unknown POS never alerts; cleared; start date respected', () => {
  const posCash = cash({ '332941|2026-12-11': 300, '332941|2026-12-10': 0 });
  const two = evaluate({ stores, today: '2026-12-12', startDate: '2026-12-11', posCash,
    slips: [{ pc: '332941', businessDates: ['2026-12-11'], amount: 250 }, { pc: '332941', businessDates: ['2026-12-11'], amount: 50 }] });
  assert.deepEqual(two.map(i => [i.date, i.status]), [['2026-12-11', 'ok']]);
  const r = evaluate({ stores, today: '2026-12-12', startDate: '2026-12-01', posCash, slips: [] });
  assert.equal(r.find(i => i.date === '2026-12-10').status, 'nocash');
  assert.equal(r.find(i => i.date === '2026-12-09').status, 'unknown');
  const c = evaluate({ stores, today: '2026-12-12', startDate: '2026-12-11', posCash, slips: [], cleared: new Set(['332941|2026-12-11']) });
  assert.equal(c[0].status, 'cleared');
});

test('emails name the store, the day and the amounts', () => {
  const items = evaluate({ stores, today: '2026-12-13', startDate: '2026-12-11', posCash: cash({ '332941|2026-12-11': 1221 }), slips: [] });
  const s = summaryEmail(items, '2026-12-13');
  assert.match(s.html, /Still not fixed from earlier days/);
  assert.match(s.html, /Bustleton/);
  const m = reminderEmail(items.filter(i => i.status === 'missing'), { test: true, wouldGoTo: 'mgr, dm' });
  assert.match(m.subject, /^\[TEST\] Overdue: Bustleton has a missing deposit/);
  assert.match(m.html, /\$1,221\.00/);
});

test("user's case: short on Monday's deposit, made up by extra on Tuesday's deposit", () => {
  // Monday 12/14 deposit covers Sat + Sun cash; Tuesday 12/15 deposit covers Monday's cash.
  const posCash = cash({ '332941|2026-12-12': 500, '332941|2026-12-13': 500, '332941|2026-12-14': 800 });
  const base = { stores, today: '2026-12-16', startDate: '2026-12-12', posCash };
  const mon = { pc: '332941', businessDates: ['2026-12-12', '2026-12-13'], amount: 950 };
  const full = evaluate({ ...base, slips: [mon, { pc: '332941', businessDates: ['2026-12-14'], amount: 850 }] });
  const sat = full.find(i => i.date === '2026-12-12');
  assert.equal(sat.status, 'madeup');
  assert.equal(sat.originalShort, 50);
  assert.deepEqual(sat.madeUpBy, ['2026-12-14']);
  assert.equal(sat.madeUpDue, '2026-12-15');
  assert.equal(full.find(i => i.date === '2026-12-14').status, 'ok');
  // Only $30 extra: still short $20, and the reminder keeps going.
  const part = evaluate({ ...base, slips: [mon, { pc: '332941', businessDates: ['2026-12-14'], amount: 830 }] });
  assert.equal(part.find(i => i.date === '2026-12-12').status, 'short');
  assert.equal(part.find(i => i.date === '2026-12-12').shortBy, 20);
  // The 8 PM list the evening it's made up shows it once.
  const html = summaryEmail(full, '2026-12-15').html;
  assert.match(html, /Made up today/);
  assert.match(html, /was short \$50\.00, made up by the 12\/14\/2026 deposit/);
});

test('a missing day is made up when the next deposit brings its cash too', () => {
  const posCash = cash({ '332941|2026-12-09': 400, '332941|2026-12-10': 600 });
  const r = evaluate({ stores, today: '2026-12-12', startDate: '2026-12-09', posCash,
    slips: [{ pc: '332941', businessDates: ['2026-12-10'], amount: 1000 }] });
  assert.equal(r.find(i => i.date === '2026-12-09').status, 'madeup');
  assert.equal(r.find(i => i.date === '2026-12-09').was, 'missing');
});

test('overlapping slips are checked as one group (Sat+Sun and Sun+Mon)', () => {
  const posCash = cash({ '332941|2026-12-12': 100, '332941|2026-12-13': 100, '332941|2026-12-14': 100 });
  const r = evaluate({ stores, today: '2026-12-16', startDate: '2026-12-12', posCash, slips: [
    { pc: '332941', businessDates: ['2026-12-12', '2026-12-13'], amount: 150 },
    { pc: '332941', businessDates: ['2026-12-13', '2026-12-14'], amount: 150 }] });
  assert.deepEqual(r.filter(i => i.date <= '2026-12-14').map(i => i.status), ['ok', 'ok', 'ok']);
});
