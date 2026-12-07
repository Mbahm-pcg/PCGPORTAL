import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCalendar, feedDates, escapeText, foldLine, utcStamp, eventUid, eventSummary, eventDescription, CALENDAR_NAME } from './ics.mjs';

// Made-up records only.
const TODAY = '2027-03-01';
const STAMP = new Date('2027-03-01T13:15:00Z');
const plus = (n) => new Date(Date.parse(TODAY + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
const date = (id, over = {}) => ({ id, lease_id: 10, lease_name: 'Maple Court Unit 4', lease_status: 'active', lease_deleted_at: null,
  type: 'Right to Renew', notice_start: plus(10), notice_end: plus(40), effective_date: plus(220), status: 'open', ...over });
const unfold = (ics) => ics.replace(/\r\n /g, '');
const events = (ics) => unfold(ics).split('BEGIN:VEVENT').slice(1).map(e => e.split('END:VEVENT')[0]);
const prop = (block, name) => block.split('\r\n').find(l => l.startsWith(name + ':') || l.startsWith(name + ';'));

test('escapeText: backslash, semicolon, comma and every kind of line break', () => {
  assert.equal(escapeText('a\\b;c,d'), 'a\\\\b\\;c\\,d');
  assert.equal(escapeText('one\r\ntwo\nthree\rfour'), 'one\\ntwo\\nthree\\nfour');
  assert.equal(escapeText('tab\there\u0007'), 'tab here ');
  assert.equal(escapeText(null), '');
});

test('foldLine: nothing longer than 75 octets, continuation lines start with a space, unfolding restores the line', () => {
  assert.equal(foldLine('SUMMARY:short'), 'SUMMARY:short');
  const exact = 'X'.repeat(75);
  assert.equal(foldLine(exact), exact);
  const long = 'DESCRIPTION:' + 'Notice é — window ☕ '.repeat(30);
  const folded = foldLine(long);
  const parts = folded.split('\r\n');
  assert.ok(parts.length > 1);
  for (const p of parts) assert.ok(Buffer.byteLength(p, 'utf8') <= 75, `line is ${Buffer.byteLength(p, 'utf8')} octets`);
  for (const p of parts.slice(1)) assert.equal(p[0], ' ');
  assert.equal(folded.replace(/\r\n /g, ''), long);
  // A multi-byte character is never cut in half.
  assert.ok(!folded.includes('�'));
  assert.equal(Buffer.from(folded, 'utf8').toString('utf8'), folded);
});

test('utcStamp', () => {
  assert.equal(utcStamp(STAMP), '20270301T131500Z');
  assert.equal(utcStamp('2027-01-02T03:04:05.678Z'), '20270102T030405Z');
  assert.equal(utcStamp('nonsense'), null);
  assert.equal(utcStamp(null), null);
});

test('feedDates: watched only, settled skipped, 30 days of overdue kept, everything ahead kept, soonest first', () => {
  const rows = feedDates([
    date(1, { notice_end: plus(900), effective_date: plus(1100) }),      // far ahead: kept
    date(2, { notice_end: plus(-30) }),                                   // 30 days overdue: kept
    date(3, { notice_end: plus(-31) }),                                   // 31 days overdue: dropped
    date(4, { status: 'exercised' }), date(5, { status: 'declined' }), date(6, { status: 'done' }),
    date(7, { lease_status: 'expired' }),                                 // lease not live
    date(8, { lease_deleted_at: '2027-01-01T00:00:00Z' }),                // lease deleted
    date(9, { notice_end: null, effective_date: null }),                  // no deadline
    date(10, { status: 'acknowledged', notice_end: plus(5) }),            // acknowledged is still watched
    date(11, { lease_id: null, lease_status: null, notice_end: null, notice_start: null, effective_date: plus(0) }), // property-level, today
  ], TODAY);
  assert.deepEqual(rows.map(r => r.date.id), [2, 11, 10, 1]);
  assert.deepEqual(rows.map(r => r.daysLeft), [-30, 0, 5, 900]);
  assert.deepEqual(feedDates(null, TODAY), []);
});

test('the event sits on the notice deadline when there is one, otherwise on the effective date', () => {
  const ics = buildCalendar([date(1), date(2, { notice_start: null, notice_end: null, type: 'Insurance Certificate Due', effective_date: '2027-12-31' })], { today: TODAY, stamp: STAMP });
  const [a, b] = events(ics);
  assert.equal(prop(a, 'DTSTART'), `DTSTART;VALUE=DATE:${plus(40).replace(/-/g, '')}`);
  assert.equal(prop(a, 'DTEND'), `DTEND;VALUE=DATE:${plus(41).replace(/-/g, '')}`);
  // All-day, and the end rolls over the year.
  assert.equal(prop(b, 'DTSTART'), 'DTSTART;VALUE=DATE:20271231');
  assert.equal(prop(b, 'DTEND'), 'DTEND;VALUE=DATE:20280101');
});

test('calendar: required properties, CRLF everywhere, name, one event per date, stable UIDs', () => {
  const dates = [date(1), date(2, { notice_end: plus(5) })];
  const ics = buildCalendar(dates, { today: TODAY, stamp: STAMP });
  assert.ok(ics.startsWith('BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:'));
  assert.ok(ics.endsWith('END:VCALENDAR\r\n'));
  assert.ok(!/(^|[^\r])\n/.test(ics), 'a bare LF');
  assert.ok(!/\r(?!\n)/.test(ics), 'a bare CR');
  for (const line of ics.split('\r\n')) assert.ok(Buffer.byteLength(line, 'utf8') <= 75);
  assert.equal(CALENDAR_NAME, 'PCG Property dates');
  assert.ok(ics.includes('X-WR-CALNAME:PCG Property dates\r\n'));
  assert.ok(ics.includes('NAME:PCG Property dates\r\n'));
  assert.ok(!ics.includes('VALARM'));
  const ev = events(ics);
  assert.equal(ev.length, 2);
  assert.equal(ics.split('END:VEVENT').length - 1, 2);
  for (const e of ev) for (const name of ['UID', 'DTSTAMP', 'DTSTART', 'DTEND', 'SUMMARY', 'DESCRIPTION']) assert.ok(prop(e, name), name);
  assert.equal(prop(ev[0], 'UID'), 'UID:pm-date-2@uop.peoplecapitalgroup.com'); // soonest first
  assert.equal(eventUid({ id: 2 }), 'pm-date-2@uop.peoplecapitalgroup.com');
  // The same date keeps the same UID on another day and after its deadline moves.
  const later = buildCalendar([date(2, { notice_end: plus(60) })], { today: plus(3), stamp: new Date('2027-03-04T09:00:00Z') });
  assert.equal(prop(events(later)[0], 'UID'), 'UID:pm-date-2@uop.peoplecapitalgroup.com');
});

test('DTSTAMP: the record\'s last change when known, otherwise the generation time', () => {
  const ics = buildCalendar([date(1, { updated_at: '2027-02-10T08:00:00.000Z' }), date(2)], { today: TODAY, stamp: STAMP });
  const [a, b] = events(ics);
  assert.equal(prop(a, 'DTSTAMP'), 'DTSTAMP:20270210T080000Z');
  assert.equal(prop(b, 'DTSTAMP'), 'DTSTAMP:20270301T131500Z');
});

test('summary and description: lease name, type, dates, status and next steps, all escaped', () => {
  const d = date(1, { lease_name: 'Birch; Row, Suite 2', type: 'Right to Renew', description: 'Two 5-year options.\nWritten notice, certified mail; see s. 4', next_steps: 'Call counsel\\broker', updated_at: null });
  assert.equal(eventSummary(d), 'Birch; Row, Suite 2: Right to Renew');
  const ics = buildCalendar([d], { today: TODAY, stamp: STAMP });
  const [e] = events(ics);
  assert.equal(prop(e, 'SUMMARY'), 'SUMMARY:Birch\\; Row\\, Suite 2: Right to Renew');
  const desc = prop(e, 'DESCRIPTION');
  assert.ok(desc.includes('Type: Right to Renew\\n'));
  assert.ok(desc.includes('Description: Two 5-year options.\\nWritten notice\\, certified mail\\; see s. 4\\n'));
  assert.ok(desc.includes('This event is on the notice deadline.'));
  const us = (iso) => `${iso.slice(5, 7)}/${iso.slice(8, 10)}/${iso.slice(0, 4)}`;
  assert.ok(desc.includes(`Effective date: ${us(plus(220))}`));
  assert.ok(desc.includes(`Notice window: ${us(plus(10))} to ${us(plus(40))}`));
  assert.ok(desc.includes('Status: open'));
  assert.ok(desc.endsWith('Next steps: Call counsel\\\\broker'));
  // No raw line break survives inside a value.
  assert.ok(!/DESCRIPTION:[^\r]*\n(?! )/.test(e.split('\r\nTRANSP')[0].replace(/\r\n/g, '')));
});

test('description: no notice window without a notice deadline; an out-of-date acknowledgement reads as open', () => {
  const plainDate = date(1, { notice_start: null, notice_end: null, type: 'Tax Appeal Deadline', description: null, next_steps: null });
  const text = eventDescription(plainDate, TODAY);
  assert.ok(text.includes('This event is on the effective date.'));
  assert.ok(!text.includes('Notice window'));
  assert.ok(!text.includes('Description:') && !text.includes('Next steps:'));
  const stale = date(2, { status: 'acknowledged', acknowledged_at: '2027-01-01T00:00:00Z', acknowledged_key: 'something-old' });
  assert.ok(eventDescription(stale, TODAY).includes('Status: open'));
  const current = date(3, { status: 'acknowledged', acknowledged_at: '2027-02-20T00:00:00Z', acknowledged_key: `${plus(40)}:90` });
  assert.ok(eventDescription(current, TODAY).includes('Status: acknowledged'));
  // A date with no lease falls back to the property name.
  assert.equal(eventSummary({ id: 4, property_name: 'Cedar Lot', type: 'Permit Renewal' }), 'Cedar Lot: Permit Renewal');
  assert.equal(eventSummary({ id: 5, type: 'Permit Renewal' }), 'Property: Permit Renewal');
});

test('an empty feed is still a valid calendar; a missing clock is an error, not a guess', () => {
  const ics = buildCalendar([], { today: TODAY, stamp: STAMP });
  assert.ok(ics.startsWith('BEGIN:VCALENDAR\r\n') && ics.endsWith('END:VCALENDAR\r\n'));
  assert.ok(!ics.includes('VEVENT'));
  assert.throws(() => buildCalendar([], { today: 'soon', stamp: STAMP }));
  assert.throws(() => buildCalendar([], { today: TODAY, stamp: 'nonsense' }));
});
