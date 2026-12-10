import test from 'node:test';
import assert from 'node:assert/strict';
import { eighteenthBirthday, dueTurned18, oldestBirthDateToRead, pruneSent, sentKey, turned18Html, turned18Subject } from './minor-turns-18.mjs';

const p = (o) => ({ paycorEmployeeId: 'id-' + o.firstName, lastName: 'Test', status: 'Active', store: 'Sample Store', ...o });

test('18th birthday, including timestamps and Feb 29', () => {
  assert.equal(eighteenthBirthday('2008-12-10'), '2026-12-10');
  assert.equal(eighteenthBirthday('2008-12-10T00:00:00'), '2026-12-10');
  assert.equal(eighteenthBirthday('2008-02-29'), '2026-03-01');
  assert.equal(eighteenthBirthday('2010-02-29'), '2028-02-29');
  assert.equal(eighteenthBirthday(''), null);
  assert.equal(eighteenthBirthday(null), null);
});

test('due: today and the last 7 days, active and terminated, not already sent, not tomorrow', () => {
  const rows = [
    p({ firstName: 'Today', birthDate: '2008-12-10' }),
    p({ firstName: 'Week', birthDate: '2008-12-03' }),
    p({ firstName: 'TooOld', birthDate: '2008-12-02' }),
    p({ firstName: 'Tomorrow', birthDate: '2008-12-11' }),
    p({ firstName: 'Gone', birthDate: '2008-12-10', status: 'Terminated' }),
    p({ firstName: 'Sent', birthDate: '2008-12-09' }),
    p({ firstName: 'NoDob', birthDate: null }),
  ];
  const sent = { [sentKey(rows[5])]: '2026-12-09T14:00:00Z' };
  const due = dueTurned18(rows, '2026-12-10', sent);
  assert.deepEqual(due.map(r => r.firstName), ['Week', 'Gone', 'Today']);
  assert.equal(due[2].turned18On, '2026-12-10');
});

test('database read starts early enough for the catch-up window', () => {
  assert.equal(oldestBirthDateToRead('2026-12-10'), '2008-12-02');
});

test('prune keeps recent sends only', () => {
  const now = Date.parse('2026-12-10T00:00:00Z');
  assert.deepEqual(Object.keys(pruneSent({ a: '2026-12-01T00:00:00Z', b: '2026-09-01T00:00:00Z' }, now)), ['a']);
});

test('email escapes names and says what to do', () => {
  const list = [{ ...p({ firstName: '<b>X</b>', birthDate: '2008-12-10' }), turned18On: '2026-12-10' }];
  const html = turned18Html(list);
  assert.ok(html.includes('&lt;b&gt;X&lt;/b&gt;'));
  assert.ok(html.includes('remove the minor policy'));
  assert.ok(html.includes('12/10/2008'));
  assert.ok(html.includes('Paycor status') && html.includes('>Active<'));
  assert.match(turned18Subject(list), /^Turned 18: /);
  assert.match(turned18Subject([...list, ...list]), /^2 employees turned 18/);
});
