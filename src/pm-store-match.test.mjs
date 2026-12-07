import { test } from 'node:test';
import assert from 'node:assert/strict';
import { leasesForStore, sameAddress, streetNumber, streetWord } from './pm-store-match.mjs';

const store = { pc: 111222, address: '100 S Example St', city: 'Testville', zip: '19000' };
const L = (o) => ({ id: 1, name: 'A', status: 'active', address: '100 South Example Street', city: 'Testville', zip: '19000-1234', pc_number: null, ...o });

test('street parts', () => {
  assert.equal(streetNumber('9367-75 Sample Blvd'), '9367');
  assert.equal(streetWord('2654 South 18th St'), '18th');
  assert.equal(streetWord('100 N Example Ave'), 'example');
});
test('store number wins over address', () => {
  const rows = [L({ id: 1, pc_number: '111222', address: '9 Other Rd', zip: '18000' }), L({ id: 2 })];
  assert.deepEqual(leasesForStore(store, rows).map(l => l.id), [1]);
});
test('falls back to street number + ZIP, tolerant of abbreviations', () => {
  assert.deepEqual(leasesForStore(store, [L({ id: 2 })]).map(l => l.id), [2]);
});
test('a property numbered for another store never matches by address', () => {
  assert.deepEqual(leasesForStore(store, [L({ pc_number: '999999' })]), []);
});
test('different ZIP, number or street name does not match', () => {
  assert.equal(sameAddress(store, L({ zip: '19001' })), false);
  assert.equal(sameAddress(store, L({ address: '102 S Example St' })), false);
  assert.equal(sameAddress(store, L({ address: '100 Different Rd' })), false);
  assert.equal(sameAddress({ address: '', zip: '19000' }, L({ address: '' })), false);
});
test('no ZIP on one side: city must agree', () => {
  assert.equal(sameAddress({ ...store, zip: '' }, L({})), true);
  assert.equal(sameAddress({ ...store, zip: '' }, L({ city: 'Elsewhere' })), false);
});
test('live leases first; deleted left out', () => {
  const rows = [L({ id: 1, status: 'inactive' }), L({ id: 2, status: 'active', name: 'B' }), L({ id: 3, deleted_at: '2026-01-01' })];
  assert.deepEqual(leasesForStore(store, rows).map(l => l.id), [2, 1]);
});
