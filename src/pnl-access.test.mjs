import { test, describe } from 'node:test';
import assert from 'node:assert';
import { canViewPnl, canManagePnlAccess, pnlIds, DEFAULT_PNL_ALLOWED, pnlStorageRule, pnlStorageAllowed } from './pnl-access.mjs';

const mike   = { username: 'mike.bahm', email: 'Mike@PeopleCapitalGroup.com' };
const ahmed1 = { username: 'ahmed', email: 'ahmed@Peoplecapitalgroup.com' };
const ahmed2 = { username: 'ahmed@peoplecapitalgroup.com', email: '' };
const krunal1 = { username: 'Krunal', email: '' };
const krunal2 = { username: 'Krunal@Raogroupinc.com', email: 'Krunal@Raogroupinc.com' };
const taylor = { username: 'taylor.cormier', email: 'taylor@peoplecapitalgroup.com', userType: 'dm' };
const office = { username: 'office.staff', email: '', userType: 'office_staff' };

describe('canManagePnlAccess', () => {
  test('Mike & Ahmed (both username variants) can manage', () => {
    assert.ok(canManagePnlAccess(mike));
    assert.ok(canManagePnlAccess(ahmed1));
    assert.ok(canManagePnlAccess(ahmed2));
  });
  test('Krunal CANNOT manage (view-only grantee)', () => {
    assert.ok(!canManagePnlAccess(krunal1));
    assert.ok(!canManagePnlAccess(krunal2));
  });
  test('other users cannot manage', () => {
    assert.ok(!canManagePnlAccess(taylor));
    assert.ok(!canManagePnlAccess(office));
    assert.ok(!canManagePnlAccess(null));
  });
});

describe('canViewPnl', () => {
  test('managers always view, regardless of list', () => {
    assert.ok(canViewPnl(mike, []));
    assert.ok(canViewPnl(ahmed1, []));
  });
  test('Krunal views via default allow list (both identity variants, case-insensitive)', () => {
    assert.ok(canViewPnl(krunal1, DEFAULT_PNL_ALLOWED));
    assert.ok(canViewPnl(krunal2, DEFAULT_PNL_ALLOWED));
  });
  test('non-listed users cannot view', () => {
    assert.ok(!canViewPnl(taylor, DEFAULT_PNL_ALLOWED));
    assert.ok(!canViewPnl(office, DEFAULT_PNL_ALLOWED));
    assert.ok(!canViewPnl(null, DEFAULT_PNL_ALLOWED));
  });
  test('a granted user matches by email or username, case-insensitively', () => {
    assert.ok(canViewPnl(taylor, ['TAYLOR@peoplecapitalgroup.com'])); // by email, upper
    assert.ok(canViewPnl(taylor, ['taylor.cormier']));                // by username
    assert.ok(!canViewPnl(taylor, ['someone.else']));
  });
  test('empty / nullish allowed list → only managers', () => {
    assert.ok(canViewPnl(mike, null));
    assert.ok(!canViewPnl(taylor, null));
    assert.ok(!canViewPnl(taylor, undefined));
  });
});

describe('pnlIds', () => {
  test('lowercases username + email, drops falsy', () => {
    assert.deepStrictEqual(pnlIds(mike), ['mike.bahm', 'mike@peoplecapitalgroup.com']);
    assert.deepStrictEqual(pnlIds(krunal1), ['krunal']);
    assert.deepStrictEqual(pnlIds(null), []);
  });
});

describe('P&L files in shared storage', () => {
  test('files that are not P&L are left to the other rules', () => {
    for (const k of ['pcg_labor_v1', 'pcg_users_v1', 'pnl', '', null, undefined]) assert.equal(pnlStorageRule(k, 'load'), null);
  });
  test('the figures: read needs P&L access, and nobody saves or deletes them', () => {
    for (const k of ['pcg_pnl_live_v1', 'pcg_pnl_periods_v1', 'pcg_pnl_store_339616', 'pcg_pnl_config_v1', 'pcg_pnl_anything_new']) {
      assert.equal(pnlStorageRule(k, 'load'), 'view');
      assert.equal(pnlStorageRule(k, 'save'), 'deny');
      assert.equal(pnlStorageRule(k, 'delete'), 'deny');
    }
  });
  test('the access list: anyone signed in reads it, only managers save it, nobody deletes it', () => {
    assert.equal(pnlStorageRule('pcg_pnl_access_v1', 'load'), 'open');
    assert.equal(pnlStorageRule('pcg_pnl_access_v1', 'save'), 'manage');
    assert.equal(pnlStorageRule('pcg_pnl_access_v1', 'delete'), 'deny');
    assert.equal(pnlStorageRule('pcg_pnl_access_v1', 'whatever'), 'deny');
  });
  test('view: managers and people on the list, by username or email', () => {
    assert.equal(pnlStorageAllowed('view', mike, []), true);
    assert.equal(pnlStorageAllowed('view', ahmed2, []), true);
    assert.equal(pnlStorageAllowed('view', taylor, []), false);
    assert.equal(pnlStorageAllowed('view', taylor, ['Taylor@PeopleCapitalGroup.com']), true);
    assert.equal(pnlStorageAllowed('view', office, ['taylor.cormier']), false);
  });
  test('view: with no stored list the default applies; an empty stored list means managers only', () => {
    assert.equal(pnlStorageAllowed('view', krunal1, undefined), true);
    assert.equal(pnlStorageAllowed('view', krunal1, null), true);
    assert.equal(pnlStorageAllowed('view', krunal1, []), false);
    assert.equal(pnlStorageAllowed('view', taylor, undefined), false);
  });
  test('manage: only the P&L managers, even if someone is on the list', () => {
    assert.equal(pnlStorageAllowed('manage', mike, []), true);
    assert.equal(pnlStorageAllowed('manage', krunal1, ['krunal']), false);
    assert.equal(pnlStorageAllowed('manage', taylor, ['taylor.cormier']), false);
  });
  test('deny is always refused, open and non-P&L always pass, and no identity never passes', () => {
    assert.equal(pnlStorageAllowed('deny', mike, []), false);
    assert.equal(pnlStorageAllowed('open', {}, []), true);
    assert.equal(pnlStorageAllowed(null, {}, []), true);
    assert.equal(pnlStorageAllowed('view', {}, ['']), false);
    assert.equal(pnlStorageAllowed('view', null, undefined), false);
    assert.equal(pnlStorageAllowed('manage', { username: '', email: '' }, []), false);
  });
});
