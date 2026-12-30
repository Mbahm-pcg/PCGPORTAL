import test from 'node:test';
import assert from 'node:assert/strict';
import { storeMonthlyRent, rentForDays, rentKey } from './pnl-rent.mjs';

const TODAY = '2026-12-29';
const lease = (o = {}) => ({ id: 1, name: 'Sample Lease', direction: 'payable', status: 'active', commencement_date: '2020-01-01',
  rent_commencement_date: null, expiration_date: '2030-12-31', monthly_base_rent: '3100.00', pc_number: '123456', ...o });

test('storeMonthlyRent: leases we pay are added up per store number, month by month', () => {
  const r = storeMonthlyRent([lease(), lease({ id: 2, monthly_base_rent: '900' }), lease({ id: 3, pc_number: 'PC 222222', monthly_base_rent: '1000' })], [], ['2026-11', '2026-12'], TODAY);
  assert.deepEqual(r.byStore['123456'], { '2026-11': 4000, '2026-12': 4000 });
  assert.deepEqual(r.byStore['222222'], { '2026-11': 1000, '2026-12': 1000 });
  assert.deepEqual(r.unknown, []);
});

test('storeMonthlyRent: leaves out leases that pay us, ended leases and leases with no store number', () => {
  const r = storeMonthlyRent([lease({ direction: 'receivable' }), lease({ id: 2, status: 'terminated' }), lease({ id: 3, pc_number: '' })], [], ['2026-12'], TODAY);
  assert.deepEqual(r.byStore, {});
  assert.deepEqual(r.unknown, []);
});

test('storeMonthlyRent: the rent schedule wins, so an increase counts from its start', () => {
  const steps = [{ id: 1, lease_id: 1, start_date: '2020-01-01', end_date: '2026-11-30', monthly_amount: '3000', kind: 'base' },
    { id: 2, lease_id: 1, start_date: '2026-12-01', end_date: null, monthly_amount: '3300', kind: 'base' }];
  assert.deepEqual(storeMonthlyRent([lease()], steps, ['2026-11', '2026-12'], TODAY).byStore['123456'], { '2026-11': 3000, '2026-12': 3300 });
});

test('storeMonthlyRent: a store whose lease has no rent entered is reported, not shown as zero', () => {
  const r = storeMonthlyRent([lease({ monthly_base_rent: null })], [], ['2026-12'], TODAY);
  assert.deepEqual(r.byStore, {});
  assert.deepEqual(r.unknown, ['123456']);
});

test('rentForDays prorates each month by its own length', () => {
  const rent = { '2026-11': 3000, '2026-12': 3100 };
  assert.equal(rentForDays(rent, { '2026-12': 1 }), 100);
  assert.equal(rentForDays(rent, { '2026-11': 30, '2026-12': 31 }), 6100);
  assert.equal(rentForDays(rent, { '2026-11': 15, '2026-12': 3 }), 1800);
  assert.equal(rentForDays(rent, { '2026-10': 31 }), 0); // a month before the lease: nothing owed
  assert.equal(rentForDays(rent, {}), 0);
  assert.equal(rentForDays(undefined, { '2026-12': 3 }), null);
});

test('rentKey keeps digits only', () => {
  assert.equal(rentKey(' PC#123456 '), '123456');
  assert.equal(rentKey(123456), '123456');
  assert.equal(rentKey(null), '');
});
