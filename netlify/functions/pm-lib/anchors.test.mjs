import test from 'node:test';
import assert from 'node:assert/strict';
import { ANCHOR_FIELDS, addDays, deadlineField, anchoredDeadline, canRecompute, recomputeDates, applyAnchor } from './anchors.mjs';
import { DATE_ANCHORS, cleanDate } from './clean.mjs';

// Made-up records only.
const LEASE = { id: 10, commencement_date: '2025-01-01', rent_commencement_date: '2025-04-01', possession_date: '2024-11-15', expiration_date: '2030-12-31' };
const renewed = { ...LEASE, expiration_date: '2035-12-31' };
const anchored = (over = {}) => ({ id: 1, lease_id: 10, type: 'Right to Renew', anchor: 'expiration', offset_days: -270,
  notice_start: null, notice_end: '2030-04-05', effective_date: '2030-12-31', manual_override: false, status: 'open', ...over });

test('every anchor the validator accepts maps to a lease date, and the other way round', () => {
  assert.deepEqual([...Object.keys(ANCHOR_FIELDS), 'none'].sort(), [...DATE_ANCHORS].sort());
  assert.deepEqual(Object.values(ANCHOR_FIELDS).sort(), ['commencement_date', 'expiration_date', 'possession_date', 'rent_commencement_date']);
  assert.equal(cleanDate({ type: 't', lease_id: 1, notice_end: '2027-01-01', anchor: 'rent_commencement', offset_days: 30 }).ok, true);
  assert.equal(cleanDate({ type: 't', lease_id: 1, notice_end: '2027-01-01', anchor: 'expiration', offset_days: 99999 }).ok, false);
});

test('addDays counts calendar days, across leap days and year ends', () => {
  assert.equal(addDays('2030-12-31', -270), '2030-04-05');
  assert.equal(addDays('2028-02-28', 2), '2028-03-01');   // leap year
  assert.equal(addDays('2027-12-31', 1), '2028-01-01');
  assert.equal(addDays('2027-03-01', 0), '2027-03-01');
  assert.equal(addDays('2027-03-14', 1), '2027-03-15');   // the day the clocks change
  assert.equal(addDays(null, 5), null);
  assert.equal(addDays('2027-03-01', 1.5), null);
  assert.equal(addDays('soon', 1), null);
});

test('the deadline is the notice deadline when there is a notice window, otherwise the effective date', () => {
  assert.equal(deadlineField({ notice_end: '2030-04-05', effective_date: '2030-12-31' }), 'notice_end');
  assert.equal(deadlineField({ notice_start: '2030-01-01', notice_end: null, effective_date: '2030-12-31' }), 'notice_end');
  assert.equal(deadlineField({ notice_start: null, notice_end: null, effective_date: '2030-12-31' }), 'effective_date');
});

test('deadline = lease date + offset (negative = before)', () => {
  assert.equal(anchoredDeadline(LEASE, 'expiration', -270), '2030-04-05');
  assert.equal(anchoredDeadline(LEASE, 'commencement', 30), '2025-01-31');
  assert.equal(anchoredDeadline(LEASE, 'rent_commencement', 0), '2025-04-01');
  assert.equal(anchoredDeadline(LEASE, 'possession', '-10'), '2024-11-05');
  assert.equal(anchoredDeadline(LEASE, 'none', -270), null);
  assert.equal(anchoredDeadline(LEASE, 'moon', -270), null);
  assert.equal(anchoredDeadline(LEASE, 'expiration', null), null);
  assert.equal(anchoredDeadline({ ...LEASE, expiration_date: null }, 'expiration', -270), null);
  assert.equal(anchoredDeadline(null, 'expiration', -270), null);
});

test('recompute: an open automatic date follows its lease date, on the right column', () => {
  assert.deepEqual(recomputeDates([anchored()], LEASE, renewed), [
    { id: 1, type: 'Right to Renew', anchor: 'expiration', field: 'notice_end', before: '2030-04-05', after: '2035-04-05' },
  ]);
  // No notice window: the effective date is the deadline.
  const plain = anchored({ id: 2, type: 'Surrender Premises', notice_end: null, offset_days: 0, effective_date: '2030-12-31' });
  assert.deepEqual(recomputeDates([plain], LEASE, renewed), [
    { id: 2, type: 'Surrender Premises', anchor: 'expiration', field: 'effective_date', before: '2030-12-31', after: '2035-12-31' },
  ]);
  // Only dates hanging off the lease date that actually changed move.
  const start = anchored({ id: 3, anchor: 'commencement', offset_days: 365, notice_end: null, effective_date: '2026-01-01' });
  assert.deepEqual(recomputeDates([start, anchored()], LEASE, renewed).map(m => m.id), [1]);
  assert.deepEqual(recomputeDates([start, anchored()], LEASE, { ...LEASE, commencement_date: '2025-02-01' }), [
    { id: 3, type: 'Right to Renew', anchor: 'commencement', field: 'effective_date', before: '2026-01-01', after: '2026-02-01' },
  ]);
  // Several at once, and a stored date that was already right is not reported.
  assert.deepEqual(recomputeDates([anchored(), anchored({ id: 4, notice_end: '2035-04-05' })], LEASE, renewed).map(m => m.id), [1]);
  assert.deepEqual(recomputeDates([anchored()], LEASE, LEASE), []);
  assert.deepEqual(recomputeDates(null, LEASE, renewed), []);
});

test('recompute never touches acknowledged, exercised, declined, done or overridden dates', () => {
  for (const status of ['acknowledged', 'exercised', 'declined', 'done']) {
    assert.deepEqual(recomputeDates([anchored({ status })], LEASE, renewed), [], status);
    assert.equal(canRecompute(anchored({ status })), false, status);
  }
  assert.deepEqual(recomputeDates([anchored({ manual_override: true })], LEASE, renewed), []);
  assert.deepEqual(recomputeDates([anchored({ offset_days: null })], LEASE, renewed), []);
  assert.deepEqual(recomputeDates([anchored({ anchor: 'none' })], LEASE, renewed), []);
  assert.deepEqual(recomputeDates([anchored({ anchor: 'something else' })], LEASE, renewed), []);
  assert.equal(canRecompute(anchored()), true);
  // A lease date that was cleared gives nothing to count from: the date stays where it is.
  assert.deepEqual(recomputeDates([anchored()], LEASE, { ...LEASE, expiration_date: null }), []);
  // One of each in the same lease: only the open, untouched one moves.
  const mixed = [anchored({ id: 1 }), anchored({ id: 2, status: 'acknowledged' }), anchored({ id: 3, status: 'exercised' }), anchored({ id: 4, status: 'declined' }),
    anchored({ id: 5, status: 'done' }), anchored({ id: 6, manual_override: true }), anchored({ id: 7, offset_days: null })];
  assert.deepEqual(recomputeDates(mixed, LEASE, renewed).map(m => m.id), [1]);
});

test('saving a date: a new or changed rule sets the deadline from the lease', () => {
  const sent = anchored({ id: undefined, notice_end: '2029-01-01' });       // whatever the screen sent
  const made = applyAnchor(sent, null, LEASE);
  assert.deepEqual(made.problems, []);
  assert.equal(made.value.notice_end, '2030-04-05');
  assert.equal(made.value.manual_override, false);
  // Changing the number of days moves it.
  const moved = applyAnchor(anchored({ offset_days: -180 }), anchored(), LEASE);
  assert.equal(moved.value.notice_end, '2030-07-04');
  // A fixed date switched to automatic.
  const switched = applyAnchor(anchored({ notice_end: null, effective_date: '2031-06-30', offset_days: 0 }), anchored({ anchor: 'none', offset_days: null, notice_end: null, effective_date: '2031-06-30' }), LEASE);
  assert.equal(switched.value.effective_date, '2030-12-31');
  // "Set automatically" chosen again on a date that had been typed over.
  const back = applyAnchor(anchored({ notice_end: '2030-05-01', manual_override: false }), anchored({ notice_end: '2030-05-01', manual_override: true }), LEASE);
  assert.equal(back.value.notice_end, '2030-04-05');
  assert.equal(back.value.manual_override, false);
});

test('saving a date: typing over an automatic date marks it so the lease no longer moves it', () => {
  const typed = applyAnchor(anchored({ notice_end: '2030-05-01' }), anchored(), LEASE);
  assert.equal(typed.value.manual_override, true);
  assert.equal(typed.value.notice_end, '2030-05-01');
  assert.deepEqual(recomputeDates([typed.value], LEASE, renewed), []);
  // A status change, or anything else that leaves the date alone, does not.
  assert.equal(applyAnchor(anchored({ status: 'exercised' }), anchored(), LEASE).value.manual_override, false);
  assert.equal(applyAnchor(anchored({ description: 'new words' }), anchored(), LEASE).value.manual_override, false);
  // Even when the stored date had drifted from the rule (it was acknowledged when the lease moved).
  const drifted = anchored({ status: 'acknowledged' });
  assert.deepEqual(applyAnchor({ ...drifted, status: 'open' }, drifted, renewed).value, { ...drifted, status: 'open' });
  // A fixed date is never touched.
  const fixed = anchored({ anchor: 'none', offset_days: null, notice_end: '2030-05-01' });
  assert.deepEqual(applyAnchor(fixed, anchored({ anchor: 'none', offset_days: null }), LEASE), { value: fixed, problems: [] });
});

test('saving a date: an automatic rule that cannot be worked out is refused, plainly', () => {
  assert.deepEqual(applyAnchor(anchored(), null, { ...LEASE, expiration_date: null }).problems, ['anchor']);
  assert.deepEqual(applyAnchor(anchored(), null, null).problems, ['anchor']);
  assert.deepEqual(applyAnchor(anchored({ offset_days: null }), null, LEASE).problems, ['offset_days']);
  assert.deepEqual(applyAnchor(anchored({ notice_start: '2030-06-01' }), null, LEASE).problems, ['notice_end']);
  // An existing automatic date on a lease whose date has since been cleared can still have its status changed.
  assert.deepEqual(applyAnchor(anchored({ status: 'done' }), anchored(), { ...LEASE, expiration_date: null }).problems, []);
});
