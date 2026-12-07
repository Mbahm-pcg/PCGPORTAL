import test from 'node:test';
import assert from 'node:assert/strict';
import { fmtDate, daysUntil, todayIso, leaseFlags, filterLeases, sortLeases, totals, counterparty, sideLabel } from './pm-view.mjs';

const TODAY = '2026-12-06';
const lease = (o = {}) => ({
  id: 1, name: 'ABCD_Main St', direction: 'payable', status: 'active', address: '100 Main St', city: 'Springfield',
  state: 'PA', zip: '19000', lessor: 'Acme Realty LLC', lessee: 'Example Donuts LLC', monthly_base_rent: '5000.00',
  sqft: '1800', expiration_date: '2030-12-31', doc_count: 2, verified_at: '2026-12-01T00:00:00Z', tags: [], ...o,
});

test('fmtDate shows US dates and never shifts the day', () => {
  assert.equal(fmtDate('2026-12-31'), '12/31/2026');
  assert.equal(fmtDate('2026-01-01T00:00:00.000Z'), '01/01/2026');
  assert.equal(fmtDate(null), '—');
  assert.equal(fmtDate('soon'), '—');
});

test('daysUntil counts whole days, across a DST change too', () => {
  assert.equal(daysUntil('2026-12-06', TODAY), 0);
  assert.equal(daysUntil('2026-12-13', TODAY), 7);
  assert.equal(daysUntil('2026-11-29', TODAY), -7);
  assert.equal(daysUntil('2027-03-31', '2027-03-01'), 30);
  assert.equal(daysUntil(null, TODAY), null);
});

test('todayIso uses Eastern time', () => {
  assert.equal(todayIso(new Date('2026-12-07T03:30:00Z')), '2026-12-06');
  assert.equal(todayIso(new Date('2026-12-07T05:30:00Z')), '2026-12-07');
});

test('a clean lease has no flags', () => {
  assert.deepEqual(leaseFlags(lease(), TODAY), []);
});
test('each flag turns on for its own reason', () => {
  assert.deepEqual(leaseFlags(lease({ expiration_date: '2026-11-30' }), TODAY), ['expired-but-active']);
  assert.deepEqual(leaseFlags(lease({ expiration_date: '2026-11-30', status: 'expired' }), TODAY), []);
  assert.deepEqual(leaseFlags(lease({ doc_count: 0 }), TODAY), ['no-documents']);
  assert.deepEqual(leaseFlags(lease({ verified_at: null }), TODAY), ['unverified']);
  assert.deepEqual(leaseFlags(lease({ monthly_base_rent: '1.00' }), TODAY), ['placeholder']);
  assert.deepEqual(leaseFlags(lease({ monthly_base_rent: null }), TODAY), ['placeholder']);
  assert.deepEqual(leaseFlags(lease({ sqft: null }), TODAY), []);
  assert.deepEqual(leaseFlags(lease({ tags: ['Review - Estimated/Placeholder Term Dates'] }), TODAY), ['placeholder']);
  assert.deepEqual(leaseFlags(lease({ expiration_date: '2027-06-30' }), TODAY), ['expiring-soon']);
  assert.deepEqual(leaseFlags(lease({ expiration_date: '2027-12-07' }), TODAY), []);
});

test('filterLeases: text search needs every word, over name, address and parties', () => {
  const list = [lease(), lease({ id: 2, name: 'WXYZ_Oak Ave', address: '9 Oak Ave', city: 'Riverton', lessor: 'Oak Holdings', pc_number: '345678' })];
  assert.deepEqual(filterLeases(list, { q: 'oak' }, TODAY).map(l => l.id), [2]);
  assert.deepEqual(filterLeases(list, { q: 'ACME main' }, TODAY).map(l => l.id), [1]);
  assert.deepEqual(filterLeases(list, { q: '345678' }, TODAY).map(l => l.id), [2]);
  assert.deepEqual(filterLeases(list, { q: 'oak springfield' }, TODAY), []);
  assert.equal(filterLeases(list, { q: '  ' }, TODAY).length, 2);
});
test('filterLeases: side, status, verified and expiring window', () => {
  const list = [
    lease(),
    lease({ id: 2, direction: 'receivable', verified_at: null }),
    lease({ id: 3, status: 'expired', expiration_date: '2025-01-31' }),
    lease({ id: 4, expiration_date: '2027-03-31' }),
    lease({ id: 5, expiration_date: null }),
  ];
  assert.deepEqual(filterLeases(list, { direction: 'receivable' }, TODAY).map(l => l.id), [2]);
  assert.deepEqual(filterLeases(list, { status: 'expired' }, TODAY).map(l => l.id), [3]);
  assert.deepEqual(filterLeases(list, { verified: false }, TODAY).map(l => l.id), [2]);
  assert.deepEqual(filterLeases(list, { verified: true }, TODAY).map(l => l.id), [1, 3, 4, 5]);
  assert.deepEqual(filterLeases(list, { expiringWithinDays: 365 }, TODAY).map(l => l.id), [4]);
});

test('sortLeases: numbers as numbers, empties last both ways, original untouched', () => {
  const list = [lease({ id: 1, monthly_base_rent: '900.00' }), lease({ id: 2, monthly_base_rent: null }), lease({ id: 3, monthly_base_rent: '10000.00' })];
  assert.deepEqual(sortLeases(list, 'monthly_base_rent', 'asc').map(l => l.id), [1, 3, 2]);
  assert.deepEqual(sortLeases(list, 'monthly_base_rent', 'desc').map(l => l.id), [3, 1, 2]);
  assert.deepEqual(list.map(l => l.id), [1, 2, 3]);
  const byDate = [lease({ id: 1, expiration_date: '2030-01-01' }), lease({ id: 2, expiration_date: '2027-01-01' }), lease({ id: 3, expiration_date: null })];
  assert.deepEqual(sortLeases(byDate, 'expiration_date').map(l => l.id), [2, 1, 3]);
});

test('totals keep money out and money in apart, and skip ended leases', () => {
  const t = totals([
    lease({ monthly_base_rent: '5000.10', sqft: '1000' }),
    lease({ monthly_base_rent: '2500.20', sqft: '500' }),
    lease({ direction: 'receivable', monthly_base_rent: '3000', sqft: null }),
    lease({ status: 'expired', monthly_base_rent: '9999' }),
    lease({ status: 'terminated', direction: 'receivable', monthly_base_rent: '9999' }),
  ]);
  assert.deepEqual(t, { count: 3, payable: 2, receivable: 1, payableMonthly: 7500.3, receivableMonthly: 3000, sqft: 1500 });
});

test('counterparty and side follow the direction', () => {
  assert.equal(counterparty(lease()), 'Acme Realty LLC');
  assert.equal(sideLabel(lease()), 'We pay');
  assert.equal(counterparty(lease({ direction: 'receivable' })), 'Example Donuts LLC');
  assert.equal(sideLabel(lease({ direction: 'receivable' })), 'Pays us');
});

// ── Dates set automatically from a lease date ────────────────────────────────────────────────────
import { anchorPhrase, anchoredDeadline as viewAnchoredDeadline } from './pm-view.mjs';
test('anchorPhrase says the rule in plain words', () => {
  assert.equal(anchorPhrase('expiration', -270), '270 days before the expiration date');
  assert.equal(anchorPhrase('commencement', 30), '30 days after the lease start date');
  assert.equal(anchorPhrase('rent_commencement', 1), '1 day after the rent start date');
  assert.equal(anchorPhrase('possession', 0), 'on the possession date');
  assert.equal(anchorPhrase('none', -270), '');
  assert.equal(anchorPhrase('expiration', null), '');
  assert.equal(anchorPhrase('expiration', 1.5), '');
});
test('the screen works the date out with the server\'s own arithmetic', () => {
  assert.equal(viewAnchoredDeadline({ expiration_date: '2030-12-31' }, 'expiration', -270), '2030-04-05');
});
