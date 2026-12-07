import test from 'node:test';
import assert from 'node:assert/strict';
import { addMonths, monthsFrom, daysInMonth, monthLabel, stepOn, isHoldover, leaseMonthRent, rentRoll, rentRollRows } from './pm-rent-roll.mjs';

const TODAY = '2026-12-06';
const lease = (o = {}) => ({
  id: 1, name: 'ABCD_Main St', direction: 'payable', status: 'active', lessor: 'Acme Realty LLC', lessee: 'Example Donuts LLC',
  commencement_date: '2020-01-01', rent_commencement_date: null, expiration_date: '2030-12-31', monthly_base_rent: '5000.00', pc_number: '123456', ...o,
});
const step = (o = {}) => ({ id: 1, lease_id: 1, start_date: '2020-01-01', end_date: null, monthly_amount: '4000.00', kind: 'base', ...o });

test('months: adding, the 12-month window, lengths and labels', () => {
  assert.equal(addMonths('2026-12', 1), '2027-01');
  assert.equal(addMonths('2027-01', -1), '2026-12');
  assert.equal(addMonths('2026-03', 11), '2027-02');
  assert.deepEqual(monthsFrom('2026-11', 4), ['2026-11', '2026-12', '2027-01', '2027-02']);
  assert.equal(monthsFrom('2027-01').length, 12);
  assert.deepEqual(monthsFrom('2027-13'), []);
  assert.deepEqual(monthsFrom('soon'), []);
  assert.equal(daysInMonth('2027-02'), 28);
  assert.equal(daysInMonth('2028-02'), 29);
  assert.equal(daysInMonth('2027-12'), 31);
  assert.equal(monthLabel('2027-01'), 'Jan 2027');
  assert.equal(monthLabel('x'), '');
});

test('stepOn: a period covers its first and last day and nothing outside them', () => {
  const s = [step({ start_date: '2027-01-01', end_date: '2027-12-31' })];
  assert.equal(stepOn(s, '2026-12-31'), null);
  assert.equal(stepOn(s, '2027-01-01'), s[0]);
  assert.equal(stepOn(s, '2027-12-31'), s[0]);
  assert.equal(stepOn(s, '2028-01-01'), null);
  assert.equal(stepOn([step({ end_date: null })], '2099-01-01').id, 1);
  assert.equal(stepOn([], '2027-01-01'), null);
  assert.equal(stepOn([step({ monthly_amount: null })], '2027-01-01'), null);
});

test('stepOn: abatement beats base, base beats option, then the later start, then the newer record', () => {
  const base = step({ id: 1 }), abate = step({ id: 2, kind: 'abatement', monthly_amount: '0.00', start_date: '2027-01-01', end_date: '2027-03-31' });
  const option = step({ id: 3, kind: 'option', monthly_amount: '9000', start_date: '2026-01-01' });
  assert.equal(stepOn([base, abate, option], '2027-02-15').id, 2);
  assert.equal(stepOn([option, base], '2027-06-01').id, 1);
  assert.equal(stepOn([option], '2027-06-01').id, 3);
  const later = step({ id: 4, start_date: '2027-01-01', monthly_amount: '4500' });
  assert.equal(stepOn([base, later], '2027-06-01').id, 4);
  assert.equal(stepOn([later, base], '2026-06-01').id, 1);
  assert.equal(stepOn([step({ id: 5 }), step({ id: 6 })], '2027-06-01').id, 6);
});

test('a month fully inside one rent period is that period\'s amount, not an estimate', () => {
  assert.deepEqual(leaseMonthRent(lease(), [step()], '2027-01', TODAY), { amount: 4000, estimate: false, unknown: false });
});

test('a rent step on the 1st changes the month cleanly', () => {
  const steps = [step({ end_date: '2027-06-30' }), step({ id: 2, start_date: '2027-07-01', monthly_amount: '4400.00' })];
  assert.equal(leaseMonthRent(lease(), steps, '2027-06', TODAY).amount, 4000);
  assert.equal(leaseMonthRent(lease(), steps, '2027-07', TODAY).amount, 4400);
});

test('a rent step in the middle of a month is prorated by days', () => {
  // April has 30 days: 15 at 3,000 and 15 at 6,000.
  const steps = [step({ monthly_amount: '3000', end_date: '2027-04-15' }), step({ id: 2, start_date: '2027-04-16', monthly_amount: '6000' })];
  assert.deepEqual(leaseMonthRent(lease(), steps, '2027-04', TODAY), { amount: 4500, estimate: false, unknown: false });
  // January has 31 days: 10 at 3,100 and 21 at 6,200 → (31,000 + 130,200) / 31 = 5,200.
  const jan = [step({ monthly_amount: '3100', end_date: '2027-01-10' }), step({ id: 2, start_date: '2027-01-11', monthly_amount: '6200' })];
  assert.equal(leaseMonthRent(lease(), jan, '2027-01', TODAY).amount, 5200);
});

test('no rent period covering the month falls back to the monthly base rent, marked as an estimate', () => {
  assert.deepEqual(leaseMonthRent(lease(), [], '2027-01', TODAY), { amount: 5000, estimate: true, unknown: false });
  const ended = [step({ end_date: '2026-12-31' })];
  assert.deepEqual(leaseMonthRent(lease(), ended, '2027-01', TODAY), { amount: 5000, estimate: true, unknown: false });
  assert.deepEqual(leaseMonthRent(lease(), ended, '2026-12', TODAY), { amount: 4000, estimate: false, unknown: false });
});

test('a month only partly covered mixes the schedule and the base rent, and is marked as an estimate', () => {
  // 15 days at 3,000 from the schedule, 15 days at the 5,000 base rent.
  const r = leaseMonthRent(lease(), [step({ monthly_amount: '3000', end_date: '2027-04-15' })], '2027-04', TODAY);
  assert.deepEqual(r, { amount: 4000, estimate: true, unknown: false });
});

test('neither a schedule nor a base rent: the rent is unknown, not zero', () => {
  assert.deepEqual(leaseMonthRent(lease({ monthly_base_rent: null }), [], '2027-01', TODAY), { amount: null, estimate: false, unknown: true });
  assert.deepEqual(leaseMonthRent(lease({ monthly_base_rent: '0' }), [], '2027-01', TODAY), { amount: 0, estimate: true, unknown: false });
});

test('an abatement at zero shows zero, and it is not an estimate', () => {
  const steps = [step(), step({ id: 2, kind: 'abatement', monthly_amount: '0', start_date: '2027-02-01', end_date: '2027-02-28' })];
  assert.deepEqual(leaseMonthRent(lease(), steps, '2027-02', TODAY), { amount: 0, estimate: false, unknown: false });
  assert.equal(leaseMonthRent(lease(), steps, '2027-03', TODAY).amount, 4000);
});

test('nothing is owed before rent starts or after the lease ends; part months are prorated', () => {
  const l = lease({ commencement_date: '2027-01-01', rent_commencement_date: '2027-03-16', expiration_date: '2027-09-10' });
  assert.deepEqual(leaseMonthRent(l, [step()], '2027-02', TODAY), { amount: null, estimate: false, unknown: false });
  assert.equal(leaseMonthRent(l, [step({ monthly_amount: '3100' })], '2027-03', TODAY).amount, 1600); // 16 of 31 days
  assert.equal(leaseMonthRent(l, [step({ monthly_amount: '3000' })], '2027-09', TODAY).amount, 1000); // 10 of 30 days
  assert.deepEqual(leaseMonthRent(l, [step()], '2027-10', TODAY), { amount: null, estimate: false, unknown: false });
  // An option period after the expiration is not rent until the lease is extended.
  assert.equal(leaseMonthRent(l, [step({ kind: 'option', start_date: '2027-09-11' })], '2027-11', TODAY).amount, null);
  // With no start date on file, the lease is taken as already running.
  assert.deepEqual(leaseMonthRent(lease({ commencement_date: null }), [step()], '2019-06', TODAY), { amount: 5000, estimate: true, unknown: false });
});

test('an active lease past its expiration carries on month to month', () => {
  const l = lease({ expiration_date: '2026-06-30' });
  assert.equal(isHoldover(l, TODAY), true);
  assert.equal(isHoldover(lease(), TODAY), false);
  assert.equal(isHoldover(lease({ expiration_date: '2026-06-30', status: 'committed' }), TODAY), false);
  assert.deepEqual(leaseMonthRent(l, [step({ end_date: '2026-06-30' })], '2027-01', TODAY), { amount: 5000, estimate: true, unknown: false });
  assert.deepEqual(leaseMonthRent(l, [step()], '2027-01', TODAY), { amount: 4000, estimate: false, unknown: false });
});

test('rentRoll keeps money out and money in apart, with their own totals', () => {
  const leases = [
    lease({ id: 1, name: 'B we pay' }),
    lease({ id: 2, name: 'a we pay too', monthly_base_rent: '1000.50' }),
    lease({ id: 3, name: 'Pays us', direction: 'receivable', lessee: 'Sample Tenant Inc', monthly_base_rent: '2500' }),
    lease({ id: 4, name: 'Expired', status: 'expired' }),
    lease({ id: 5, name: 'Terminated', status: 'terminated', direction: 'receivable' }),
    lease({ id: 6, name: 'Starts later', commencement_date: '2029-01-01' }),
  ];
  const steps = [step({ lease_id: 1 }), step({ id: 2, lease_id: 3, monthly_amount: '2600', start_date: '2027-07-01' }), step({ id: 3, lease_id: 4 })];
  const roll = rentRoll(leases, steps, '2027-01', TODAY);
  assert.equal(roll.months.length, 12);
  assert.deepEqual(roll.out.rows.map(r => r.name), ['a we pay too', 'B we pay']);
  assert.deepEqual(roll.in.rows.map(r => r.name), ['Pays us']);
  assert.deepEqual(roll.out.totals, Array(12).fill(5000.5));
  assert.equal(roll.out.total, 60006);
  assert.deepEqual(roll.in.totals, [2500, 2500, 2500, 2500, 2500, 2500, 2600, 2600, 2600, 2600, 2600, 2600]);
  assert.equal(roll.in.total, 30600);
  // No field anywhere holds the two added together or netted.
  assert.deepEqual(Object.keys(roll).sort(), ['in', 'months', 'out']);
  const b = roll.out.rows[1];
  assert.equal(b.party, 'Acme Realty LLC');
  assert.equal(b.total, 48000);
  assert.equal(b.estimate, false);
  assert.equal(roll.out.rows[0].estimate, true);
  assert.equal(roll.out.estimate, true);
  assert.equal(roll.in.rows[0].party, 'Sample Tenant Inc');
  assert.deepEqual(roll.in.rows[0].cells.map(c => c.estimate), [true, true, true, true, true, true, false, false, false, false, false, false]);
});

test('rentRoll totals add up to the cent', () => {
  const leases = [1, 2, 3].map(id => lease({ id, name: `L${id}`, monthly_base_rent: '1000.33', expiration_date: '2027-01-10' }));
  const roll = rentRoll(leases, [], '2027-01', TODAY, 1);
  // 10 of 31 days of 1,000.33 = 322.69 each.
  assert.deepEqual(roll.out.rows.map(r => r.cells[0].amount), [322.69, 322.69, 322.69]);
  assert.deepEqual(roll.out.totals, [968.07]);
  assert.equal(roll.out.total, 968.07);
});

test('rentRoll with nothing to show', () => {
  const roll = rentRoll([], [], '2027-01', TODAY);
  assert.deepEqual(roll.out, { rows: [], totals: Array(12).fill(0), total: 0, estimate: false, unknown: false });
  assert.deepEqual(roll.in.rows, []);
  assert.deepEqual(rentRoll([lease()], [], 'bad', TODAY).months, []);
});

test('rentRollRows lists both sections with a total row each and says what was estimated', () => {
  const leases = [lease({ id: 1, name: 'We pay' }), lease({ id: 2, name: 'Pays us', direction: 'receivable', lessee: '=Sample Tenant', expiration_date: '2026-01-31' }), lease({ id: 3, name: 'No rent', monthly_base_rent: null })];
  const steps = [step({ lease_id: 1, end_date: '2027-01-31' })];
  const rows = rentRollRows(rentRoll(leases, steps, '2027-01', TODAY, 2));
  assert.deepEqual(rows[0], ['Section', 'Lease', 'Landlord / tenant', 'Store number', 'Jan 2027', 'Feb 2027', '12-month total', 'Notes']);
  assert.deepEqual(rows[1], ['Money out (rent we pay)', 'No rent', 'Acme Realty LLC', '123456', null, null, 0, 'Rent not entered for some months']);
  assert.deepEqual(rows[2], ['Money out (rent we pay)', 'We pay', 'Acme Realty LLC', '123456', 4000, 5000, 9000, 'Estimated from the monthly base rent: Feb 2027']);
  assert.deepEqual(rows[3], ['Money out (rent we pay)', 'Total money out', '', '', 4000, 5000, 9000, 'Includes estimates']);
  assert.deepEqual(rows[4], ['Money in (rent paid to us)', 'Pays us', '=Sample Tenant', '123456', 5000, 5000, 10000,
    'All months estimated from the monthly base rent. Past its expiration date; shown as continuing month to month']);
  assert.deepEqual(rows[5], ['Money in (rent paid to us)', 'Total money in', '', '', 5000, 5000, 10000, 'Includes estimates']);
  assert.equal(rows.length, 6);
});
