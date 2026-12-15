import test from 'node:test';
import assert from 'node:assert/strict';
import { storesFor, defaultBusinessDates, pickableDates, normalizeSlipDate, normalizeSlipTime, normalizeAmount, normalizeLast4, validateSlip, isSameSlip, compareToPos, findInBankFile, readToForm, slipDriveFolders, slipDriveFileName, storeDepositStatus, groupByDistrict } from './deposit-slips.mjs';

test('store list mark: deposited / short / partial / missing', () => {
  const pos = new Map([['2026-12-12', 500], ['2026-12-13', 300]]);
  const due = ['2026-12-12', '2026-12-13']; // Monday: Sat + Sun
  assert.equal(storeDepositStatus({ dueDates: due, slips: [], posCash: pos }).status, 'missing');
  assert.deepEqual(storeDepositStatus({ dueDates: due, slips: [{ businessDates: ['2026-12-12'], amount: 500 }], posCash: pos }).missingDays, ['2026-12-13']);
  assert.equal(storeDepositStatus({ dueDates: due, slips: [{ businessDates: due, amount: 800 }], posCash: pos }).status, 'deposited');
  assert.deepEqual(storeDepositStatus({ dueDates: due, slips: [{ businessDates: due, amount: 750 }], posCash: pos }), { status: 'short', amount: 750, shortBy: 50 });
  // POS not read yet → a slip counts as deposited; $0 POS day needs no slip
  assert.equal(storeDepositStatus({ dueDates: due, slips: [{ businessDates: due, amount: 1 }] }).status, 'deposited');
  assert.equal(storeDepositStatus({ dueDates: ['2026-12-12'], slips: [], posCash: new Map([['2026-12-12', 0]]) }).status, 'nocash');
});

test('stores grouped by district, Test store last', () => {
  const g = groupByDistrict([{ name: 'Oxford', district: 3 }, { name: 'Test store', district: 0 }, { name: 'Bustleton', district: 1 }, { name: 'Aramingo', district: 3 }]);
  assert.deepEqual(g.map(x => [x.label, x.stores.map(s => s.name)]), [['District 1', ['Bustleton']], ['District 3', ['Aramingo', 'Oxford']], ['Practice', ['Test store']]]);
});

test('Drive backup: folder and file name', () => {
  assert.deepEqual(slipDriveFolders('Bustleton', '2026-12-11'), ['Bustleton', '2026-12']);
  assert.deepEqual(slipDriveFolders('', ''), ['Unknown store', 'Undated']);
  const slip = { id: '57', pc: '1', amount: 922.78, slipDate: '2026-12-11', businessDates: ['2026-12-10'] };
  assert.equal(slipDriveFileName(slip, 'Bustleton', 'image/jpeg'), '12-11-2026 Bustleton $922.78 (cash 12-10) #57.jpg');
  assert.equal(slipDriveFileName({ ...slip, businessDates: ['2026-12-13', '2026-12-12'] }, 'A/B', 'image/png'), '12-11-2026 A-B $922.78 (cash 12-12, 12-13) #57.png');
});

const STORES = [{ pc: '100001', district: 1 }, { pc: '100002', district: 1 }, { pc: '200001', district: 2 }, { pc: '400001', district: 4 }];

test('who can use which stores', () => {
  assert.deepEqual(storesFor({ user_type: 'manager', store_pc: '100002' }, STORES).map(s => s.pc), ['100002']);
  assert.deepEqual(storesFor({ user_type: 'manager', store_pc: '100001, 200001' }, STORES).map(s => s.pc), ['100001', '200001']);
  assert.deepEqual(storesFor({ user_type: 'manager', store_pc: null }, STORES), []);
  assert.deepEqual(storesFor({ user_type: 'dm', district: 1 }, STORES).map(s => s.pc), ['100001', '100002']);
  assert.deepEqual(storesFor({ user_type: 'director', district: 9, director_districts: '[2,4]' }, STORES).map(s => s.pc), ['200001', '400001']);
  assert.equal(storesFor({ user_type: 'executive' }, STORES).length, 4);
  assert.deepEqual(storesFor({ user_type: 'vendor' }, STORES), []);
});

test('default cash days: yesterday, Saturday + Sunday on a Monday', () => {
  assert.deepEqual(defaultBusinessDates('2026-12-16'), ['2026-12-15']); // Wednesday
  assert.deepEqual(defaultBusinessDates('2026-12-14'), ['2026-12-12', '2026-12-13']); // Monday
  assert.deepEqual(pickableDates('2026-12-16', 3), ['2026-12-15', '2026-12-14', '2026-12-13']);
});

test('reading what is printed on the slip', () => {
  assert.equal(normalizeSlipDate('12/11/26'), '2026-12-11');
  assert.equal(normalizeSlipDate('2/3/2026'), '2026-02-03');
  assert.equal(normalizeSlipDate('2026-12-11'), '2026-12-11');
  assert.equal(normalizeSlipDate('13/40/26'), null);
  assert.equal(normalizeSlipTime('03:58PM'), '15:58');
  assert.equal(normalizeSlipTime('12:05 am'), '00:05');
  assert.equal(normalizeSlipTime('15:58'), '15:58');
  assert.equal(normalizeSlipTime('3:5'), null);
  assert.equal(normalizeAmount('$922.78'), 922.78);
  assert.equal(normalizeAmount('1,221'), 1221);
  assert.equal(normalizeAmount('12.345'), null);
  assert.equal(normalizeAmount('0'), null);
  assert.equal(normalizeLast4('*1230'), '1230');
});

test('validating a submission', () => {
  const allowed = new Set(['100001']);
  const good = validateSlip({ pc: '100001', businessDates: ['2026-12-15'], amount: '922.78', slipDate: '12/16/26', slipTime: '03:58PM', last4: '*1230' }, '2026-12-16', allowed);
  assert.equal(good.ok, true);
  assert.deepEqual(good.value, { pc: '100001', businessDates: ['2026-12-15'], amount: 922.78, slipDate: '2026-12-16', slipTime: '15:58', last4: '1230' });
  assert.match(validateSlip({ pc: '100001', businessDates: ['2026-12-12', '2026-12-13'], amount: '9', slipDate: '12/14/26' }, '2026-12-16', allowed).errors.join(' '), /one day of cash/);
  const bad = validateSlip({ pc: '200001', businessDates: ['2026-12-16'], amount: '', slipDate: '12/17/26' }, '2026-12-16', allowed);
  assert.equal(bad.ok, false);
  assert.equal(bad.errors.length, 4); // not their store, today is not a past cash day, no amount, future slip date
});

test('same slip twice', () => {
  const a = { pc: '1', slipDate: '2026-12-11', slipTime: '15:58', amount: 922.78 };
  assert.equal(isSameSlip(a, { ...a }), true);
  assert.equal(isSameSlip(a, { ...a, amount: 922.79 }), false);
  assert.equal(isSameSlip(a, { ...a, slipTime: '16:00' }), false);
});

test('slip vs POS cash', () => {
  assert.deepEqual(compareToPos(1221, [1221]), { status: 'match', expected: 1221, diff: 0 });
  assert.deepEqual(compareToPos(1500, [700, 800.5]), { status: 'close', expected: 1500.5, diff: -0.5 });
  assert.equal(compareToPos(1000, [1221]).status, 'off');
  assert.equal(compareToPos(1000, [500, null]).status, 'unknown');
});

test('slip found in the bank file', () => {
  const bank = [{ pc: '1', amount: 922.78, depositDate: '2026-12-12' }, { pc: '2', amount: 922.78, depositDate: '2026-12-11' }];
  assert.equal(findInBankFile({ pc: '1', amount: 922.78, slipDate: '2026-12-11' }, bank)?.depositDate, '2026-12-12');
  assert.equal(findInBankFile({ pc: '1', amount: 922.70, slipDate: '2026-12-11' }, bank), null);
  assert.equal(findInBankFile({ pc: '1', amount: 922.78, slipDate: '2026-12-01' }, bank), null);
});

test('AI answer → form values', () => {
  const f = readToForm({ isDepositSlip: true, date: '12/11/26', time: '03:58PM', amount: '922.78', accountLast4: '*1230', sequence: '297', confidence: 'high', notes: '' });
  assert.deepEqual(f, { isDepositSlip: true, slipDate: '2026-12-11', slipTime: '15:58', amount: '922.78', last4: '1230', sequence: '297', confidence: 'high', notes: '' });
  assert.equal(readToForm({ isDepositSlip: false, amount: 'abc' }).amount, '');
});
