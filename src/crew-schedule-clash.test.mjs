import { test } from 'node:test';
import assert from 'node:assert/strict';
import { etWall, offWindow, clashesFor, shiftText, nextAlert, clashText, isTheirs } from './crew-schedule-clash.mjs';

const req = (v, extra = {}) => ({ employeeId: 'E1', employeeName: 'Jane Doe', values: { startDate: '2026-12-02', startTime: '06:00', returnDate: '2026-12-04', returnTime: '06:00', ...v }, ...extra });
const sh = (start, end, id = 'E1', name = 'Jane Doe') => ({ employeeId: id, employeeName: name, startDateTime: start, endDateTime: end });

test('Paycor times become Eastern wall clock', () => {
  assert.equal(etWall('2026-12-02T06:00:00'), '2026-12-02T06:00');
  assert.equal(etWall('2026-12-02T11:00:00Z'), '2026-12-02T06:00');       // EST
  assert.equal(etWall('2026-07-02T10:00:00Z'), '2026-07-02T06:00');       // EDT
  assert.equal(etWall('2026-12-02T06:00:00-05:00'), '2026-12-02T06:00');
  assert.equal(etWall(''), null);
});

test('the time off window: start → back to work', () => {
  assert.deepEqual(offWindow(req({}).values), { start: '2026-12-02T06:00', end: '2026-12-04T06:00' });
  assert.deepEqual(offWindow({ startDate: '2026-12-02', startTime: '06:00', returnDate: '2026-12-02', returnTime: '06:00' }), { start: '2026-12-02T06:00', end: '2026-12-03T00:00' });
  assert.equal(offWindow({}), null);
});

test('a shift inside the time off clashes; touching the edges does not', () => {
  const shifts = [
    sh('2026-12-01T22:00:00', '2026-12-02T06:00:00'), // ends exactly at the start → fine
    sh('2026-12-02T05:00:00', '2026-12-02T13:00:00'), // overlaps the start → clash
    sh('2026-12-03T06:00:00', '2026-12-03T14:00:00'), // fully inside → clash
    sh('2026-12-04T06:00:00', '2026-12-04T14:00:00'), // starts when they're back → fine
    sh('2026-12-03T06:00:00', '2026-12-03T14:00:00', 'E2', 'Someone Else'), // not theirs
  ];
  assert.deepEqual(clashesFor(req({}), shifts).map(s => s.start), ['2026-12-02T05:00', '2026-12-03T06:00']);
});

test('a partial day: off from 2 PM, the morning shift is fine', () => {
  const r = req({ startDate: '2026-12-02', startTime: '14:00', returnDate: '2026-12-03', returnTime: '06:00' });
  assert.equal(clashesFor(r, [sh('2026-12-02T06:00:00', '2026-12-02T13:00:00')]).length, 0);
  assert.equal(clashesFor(r, [sh('2026-12-02T12:00:00', '2026-12-02T18:00:00')]).length, 1);
});

test('matches by name when the IDs differ; skips shifts already over; no duplicates', () => {
  assert.ok(isTheirs({ employeeId: 'X', employeeName: 'JANE  DOE' }, { employeeId: 'E1', employeeName: 'Jane Doe' }));
  const s = sh('2026-12-03T06:00:00', '2026-12-03T14:00:00', 'X', 'Jane Doe');
  assert.equal(clashesFor(req({}), [s, s]).length, 1);
  assert.equal(clashesFor(req({}), [s], '2026-12-03T15:00').length, 0);
});

test('alert steps: manager first, then manager + DM once', () => {
  const now = '2026-11-30T09:00', ms = Date.parse('2026-11-30T14:00:00Z');
  assert.equal(nextAlert({}, '2026-12-05T06:00', now, ms), 'manager');
  assert.equal(nextAlert({}, '2026-12-01T06:00', now, ms), 'manager+dm'); // within a day
  assert.equal(nextAlert({ firstAt: new Date(ms - 3 * 3600e3).toISOString() }, '2026-12-05T06:00', now, ms), null);
  assert.equal(nextAlert({ firstAt: new Date(ms - 25 * 3600e3).toISOString() }, '2026-12-05T06:00', now, ms), 'manager+dm');
  assert.equal(nextAlert({ firstAt: 'x', dmAt: 'y' }, '2026-12-01T06:00', now, ms), null);
});

test('the words', () => {
  assert.equal(shiftText({ start: '2026-12-02T06:00', end: '2026-12-02T14:30' }), 'Wed 12/2, 6:00 AM–2:30 PM');
  assert.match(clashText({ employeeName: 'Jane Doe', storeName: 'Bustleton', shifts: [{ start: '2026-12-02T06:00', end: '2026-12-02T14:00' }], values: req({}).values }),
    /^Jane Doe \(Bustleton\) is on the posted schedule Wed 12\/2, 6:00 AM–2:00 PM, but their time off 12\/2 to 12\/4 was approved\./);
});
