import test from 'node:test';
import assert from 'node:assert/strict';
import { pmLevel, pmLevelFresh, pmExecFresh } from './access.mjs';

test('exec and IT are admins', () => {
  assert.equal(pmLevel({ userType: 'executive' }), 'admin');
  assert.equal(pmLevel({ userType: 'it' }), 'admin');
});
test('everyone else has no access', () => {
  for (const t of ['office_staff', 'dm', 'director', 'manager', 'construction', 'maintenance', 'vendor', 'kiosk_pulse', undefined])
    assert.equal(pmLevel({ userType: t }), null);
  assert.equal(pmLevel(null), null);
});
test('the real role wins over a viewed-as role', () => {
  assert.equal(pmLevel({ userType: 'dm', realUserType: 'executive' }), 'admin');
  assert.equal(pmLevel({ userType: 'executive', realUserType: 'director' }), null);
});

// pmLevelFresh: the role is re-read from the database on every request, and fails closed.
const fakeDb = (rows, fail) => async () => { if (fail) throw new Error('db down'); return rows; };
test('fresh check: an active exec or IT user in the database gets in', async () => {
  assert.equal(await pmLevelFresh(fakeDb([{ user_type: 'executive', active: true }]), { sub: 1, userType: 'executive' }), 'admin');
  assert.equal(await pmLevelFresh(fakeDb([{ user_type: 'it', active: null }]), { sub: 1, userType: 'it' }), 'admin');
});
test('fresh check: a token that still says executive is refused once the account is demoted, deactivated or gone', async () => {
  const claims = { sub: 1, userType: 'executive' };
  assert.equal(await pmLevelFresh(fakeDb([{ user_type: 'manager', active: true }]), claims), null);
  assert.equal(await pmLevelFresh(fakeDb([{ user_type: 'executive', active: false }]), claims), null);
  assert.equal(await pmLevelFresh(fakeDb([]), claims), null);
});
test('fresh check: a non-admin token never reaches the database, and a database error is not swallowed', async () => {
  let asked = false;
  assert.equal(await pmLevelFresh(async () => { asked = true; return [{ user_type: 'executive', active: true }]; }, { sub: 1, userType: 'dm' }), null);
  assert.equal(asked, false);
  await assert.rejects(pmLevelFresh(fakeDb([], true), { sub: 1, userType: 'executive' }), /db down/);
});

test('store rent on the P&L: executives only, not IT, re-read from the database', async () => {
  const exec = fakeDb([{ user_type: 'executive', active: true }]);
  assert.equal(await pmExecFresh(exec, { sub: 1, userType: 'executive' }), true);
  assert.equal(await pmExecFresh(fakeDb([{ user_type: 'it', active: true }]), { sub: 1, userType: 'it' }), false);
  assert.equal(await pmExecFresh(exec, { sub: 1, userType: 'it' }), false);
  assert.equal(await pmExecFresh(exec, { sub: 1, userType: 'executive', realUserType: 'it' }), false);
  assert.equal(await pmExecFresh(fakeDb([{ user_type: 'it', active: true }]), { sub: 1, userType: 'executive' }), false);
  assert.equal(await pmExecFresh(fakeDb([{ user_type: 'executive', active: false }]), { sub: 1, userType: 'executive' }), false);
  assert.equal(await pmExecFresh(fakeDb([]), { sub: 1, userType: 'executive' }), false);
  assert.equal(await pmExecFresh(exec, null), false);
  await assert.rejects(pmExecFresh(fakeDb([], true), { sub: 1, userType: 'executive' }));
});
