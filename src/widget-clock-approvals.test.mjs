import test from 'node:test';
import assert from 'node:assert/strict';
import { clockStatus, punchAllowed } from './widget-clock.mjs';
import { summarizeApprovals } from './widget-approvals.mjs';

const at = (hhmm) => `2026-11-30T${hhmm}:00.000Z`;
const now = new Date(at('17:00'));

test('clock: nobody punched yet → clocked out, only Clock in offered', () => {
  const s = clockStatus([], now);
  assert.equal(s.state, 'out');
  assert.deepEqual(s.nextActions, ['clock_in']);
  assert.equal(s.workedMinutesToday, 0);
});

test('clock: on the clock counts the running stretch up to now', () => {
  const s = clockStatus([{ punchType: 'clock_in', capturedAt: at('13:00') }], now);
  assert.equal(s.state, 'in');
  assert.equal(s.workedMinutesToday, 240);
  assert.equal(s.shiftStart, at('13:00'));
  assert.deepEqual(s.nextActions, ['clock_out'], 'no meal button: PCG office staff only clock in and out');
});

test('clock: a meal does not count as worked time', () => {
  const p = [
    { punchType: 'clock_in', capturedAt: at('13:00') },
    { punchType: 'meal_start', capturedAt: at('16:00') },
  ];
  const s = clockStatus(p, now);
  assert.equal(s.state, 'meal');
  assert.equal(s.workedMinutesToday, 180);
  assert.equal(s.since, at('16:00'));
  assert.deepEqual(s.nextActions, ['meal_end']);
  const back = clockStatus([...p, { punchType: 'meal_end', capturedAt: at('16:30') }], now);
  assert.equal(back.state, 'in');
  assert.equal(back.workedMinutesToday, 210);
});

test('clock: clocked out after a full day; punches out of order are ignored, any order in', () => {
  const s = clockStatus([
    { punchType: 'clock_out', capturedAt: at('21:00') },
    { punchType: 'meal_end', capturedAt: at('17:30') },
    { punchType: 'clock_in', capturedAt: at('13:00') },
    { punchType: 'meal_start', capturedAt: at('17:00') },
    { punchType: 'meal_end', capturedAt: at('12:00') }, // before any clock-in: ignored
  ], new Date(at('22:00')));
  assert.equal(s.state, 'out');
  assert.equal(s.workedMinutesToday, 4 * 60 + 210);
  assert.deepEqual(s.nextActions, ['clock_in']);
});

test('clock: no meals offered while on the clock', () => {
  assert.equal(punchAllowed('meal_start', [{ punchType: 'clock_in', capturedAt: at('13:00') }], now), false);
});

test('clock: the server refuses punches that are out of order', () => {
  assert.equal(punchAllowed('clock_in', [], now), true);
  assert.equal(punchAllowed('clock_out', [], now), false);
  const onClock = [{ punchType: 'clock_in', capturedAt: at('13:00') }];
  assert.equal(punchAllowed('clock_in', onClock, now), false, 'no double clock-in');
  assert.equal(punchAllowed('meal_end', onClock, now), false);
  assert.equal(punchAllowed('clock_out', onClock, now), true);
});

test('approvals: counts by type, oldest, and how many waited 3+ hours', () => {
  const w = summarizeApprovals([
    { kind: 'pay', at: at('10:00') },
    { kind: 'pay', at: at('16:30') },
    { kind: 'timeoff', at: at('13:30') },
    { kind: 'violation', at: at('14:00') },
  ], now);
  assert.equal(w.total, 4);
  assert.equal(w.overdue, 3);  // 10:00, 13:30 and 14:00 are 3+ hours before 17:00
  assert.equal(w.oldestAt, at('10:00'));
  assert.deepEqual(w.byKind.map((k) => [k.label, k.count]), [['Pay rate changes', 2], ['Time off requests', 1], ['Violation notices', 1]]);
});

test('approvals: nothing waiting', () => {
  assert.deepEqual(summarizeApprovals([], now), { total: 0, overdue: 0, overdueHours: 3, oldestAt: null, byKind: [] });
});
