import { test } from 'node:test';
import assert from 'node:assert/strict';
import { leaderList, compare, preTicked, digitsOf } from './leader-phones.mjs';

test('only active managers, DMs and Directors, Directors first', () => {
  const users = [
    { id: 1, name: 'Zed', userType: 'manager' },
    { id: 2, name: 'Amy', userType: 'dm' },
    { id: 3, name: 'Bo', userType: 'director' },
    { id: 4, name: 'Cy', userType: 'office_staff' },
    { id: 5, name: 'Al', userType: 'manager', active: false },
    { id: 6, name: 'Ann', userType: 'manager' },
  ];
  assert.deepEqual(leaderList(users).map(u => u.id), [3, 2, 6, 1]);
});

test('compare: same number in any format is the same', () => {
  assert.equal(digitsOf('+1 (215) 555-0101'), '2155550101');
  assert.equal(compare('215.555.0101', { found: true, phone: '(215) 555-0101' }), 'same');
  assert.equal(compare('', { found: true, phone: '(215) 555-0101' }), 'new');
  assert.equal(compare('2675550000', { found: true, phone: '(215) 555-0101' }), 'change');
  assert.equal(compare('2675550000', { found: false }), 'none');
  assert.equal(compare('2675550000', undefined), 'none');
});

test('only a new or changed mobile number is ticked to start with', () => {
  assert.equal(preTicked('', { found: true, phone: '(215) 555-0101', mobile: true }), true);
  assert.equal(preTicked('', { found: true, phone: '(215) 555-0101', mobile: false }), false); // home number: a person decides
  assert.equal(preTicked('2155550101', { found: true, phone: '(215) 555-0101', mobile: true }), false); // already there
  assert.equal(preTicked('2155550101', { found: false }), false);
});
