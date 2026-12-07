import test from 'node:test';
import assert from 'node:assert/strict';
import { isoDate, money, cleanLease, cleanProperty, cleanDate, cleanRentStep, cleanContact, cleanClause,
  DIRECTIONS, OWNERSHIPS, LEASE_STATUSES, DATE_STATUSES } from './clean.mjs';

// ── Tests given by the plan (kept as written) ──
test('isoDate accepts ISO and US dates, rejects junk', () => {
  assert.equal(isoDate('2026-12-31'), '2026-12-31');
  assert.equal(isoDate('12/31/2026'), '2026-12-31');
  assert.equal(isoDate('2026-02-30'), null);
  assert.equal(isoDate(''), null);
  assert.equal(isoDate('soon'), null);
});
test('money parses numbers and currency strings', () => {
  assert.equal(money('$5,041.67'), 5041.67);
  assert.equal(money(4000), 4000);
  assert.equal(money(''), null);
  assert.equal(money('abc'), null);
});
test('cleanLease requires name, property and a valid direction', () => {
  const bad = cleanLease({ name: ' ', direction: 'sideways' });
  assert.equal(bad.ok, false);
  assert.deepEqual(bad.problems.sort(), ['direction', 'name', 'property_id']);
  const good = cleanLease({ name: ' 10PH_10500 Roosevelt ', property_id: 7, direction: 'payable',
    expiration_date: '12/31/2029', monthly_base_rent: '$5,041.67', tags: ['a', '', 'a'], junk: 1 });
  assert.equal(good.ok, true);
  assert.equal(good.value.name, '10PH_10500 Roosevelt');
  assert.equal(good.value.expiration_date, '2029-12-31');
  assert.equal(good.value.monthly_base_rent, 5041.67);
  assert.deepEqual(good.value.tags, ['a']);
  assert.equal('junk' in good.value, false);
});
test('cleanLease rejects expiration before commencement', () => {
  const r = cleanLease({ name: 'x', property_id: 1, direction: 'payable', commencement_date: '2026-01-01', expiration_date: '2025-01-01' });
  assert.deepEqual(r.problems, ['expiration_date']);
});
test('cleanProperty defaults ownership and trims', () => {
  const r = cleanProperty({ name: ' 5801 Oxford Ave ', state: 'pa' });
  assert.equal(r.ok, true);
  assert.equal(r.value.ownership, 'leased');
  assert.equal(r.value.state, 'PA');
});
test('cleanDate needs a type and at least one date', () => {
  assert.equal(cleanDate({ type: 'Right to Renew' }).ok, false);
  assert.equal(cleanDate({ type: 'Right to Renew', lease_id: 3, notice_end: '2026-03-31' }).ok, true);
});
test('cleanRentStep needs a start date and an amount', () => {
  assert.equal(cleanRentStep({ lease_id: 1, start_date: '2025-01-01', monthly_amount: '5,041.67' }).value.monthly_amount, 5041.67);
  assert.equal(cleanRentStep({ lease_id: 1, monthly_amount: 5 }).ok, false);
});

// ── Added coverage ──
test('constants are the documented enums', () => {
  assert.deepEqual(DIRECTIONS, ['payable', 'receivable']);
  assert.deepEqual(OWNERSHIPS, ['leased', 'owned', 'ground_lease', 'sublease']);
  assert.deepEqual(LEASE_STATUSES, ['active', 'committed', 'expired', 'terminated', 'inactive']);
  assert.deepEqual(DATE_STATUSES, ['open', 'acknowledged', 'exercised', 'declined', 'done']);
});
test('isoDate edge cases', () => {
  assert.equal(isoDate(' 2024-02-29 '), '2024-02-29');
  assert.equal(isoDate('2023-02-29'), null);
  assert.equal(isoDate('2/9/2026'), '2026-02-09');
  assert.equal(isoDate('13/01/2026'), null);
  assert.equal(isoDate('2026-13-01'), null);
  assert.equal(isoDate('2026-00-10'), null);
  assert.equal(isoDate('2026-12-31T05:00:00.000Z'), '2026-12-31');
  assert.equal(isoDate('2026-12-31 junk'), null);
  assert.equal(isoDate('-'), null);
  assert.equal(isoDate(null), null);
  assert.equal(isoDate(undefined), null);
  assert.equal(isoDate(20261231), null);
  assert.equal(isoDate(new Date(Date.UTC(2026, 11, 31))), '2026-12-31');
  assert.equal(isoDate(new Date('nope')), null);
});
test('money edge cases', () => {
  assert.equal(money('0.00'), 0);
  assert.equal(money(0), 0);
  assert.equal(money(' 1,234 '), 1234);
  assert.equal(money('-12.5'), -12.5);
  assert.equal(money('(1,200.00)'), -1200);
  assert.equal(money(10.005), 10.01);
  assert.equal(money('5.999'), 6);
  assert.equal(money(null), null);
  assert.equal(money(NaN), null);
  assert.equal(money(Infinity), null);
  assert.equal(money('1.2.3'), null);
  assert.equal(money('12abc'), null);
  assert.equal(money('$'), null);
  assert.equal(money(true), null);
  assert.equal(money({}), null);
});
test('clean* tolerate null and non-object input', () => {
  for (const fn of [cleanProperty, cleanLease, cleanDate, cleanContact, cleanRentStep, cleanClause])
    for (const bad of [null, undefined, 'x', 5, []]) {
      const r = fn(bad);
      assert.equal(r.ok, false);
      assert.ok(r.problems.length > 0);
      assert.equal(typeof r.value, 'object');
    }
});
test('cleanLease defaults, enums and unparseable values', () => {
  const r = cleanLease({ name: 'x', property_id: '12', direction: 'receivable' });
  assert.equal(r.ok, true);
  assert.equal(r.value.property_id, 12);
  assert.equal(r.value.status, 'active');
  assert.deepEqual(r.value.tags, []);
  assert.deepEqual(r.value.custom, {});
  assert.equal(r.value.expiration_date, null);
  assert.equal(r.value.monthly_base_rent, null);
  assert.equal('verified_at' in r.value, false);
  assert.equal('id' in r.value, false);

  const bad = cleanLease({ name: 'x', property_id: 1, direction: 'payable', status: 'pending',
    execution_date: 'soon', possession_date: '2026-02-30', monthly_base_rent: 'lots', security_deposit: 'n/a',
    sqft: 'big', tags: 'a,b', custom: [1], parent_lease_id: 'abc', deal_id: -4 });
  assert.deepEqual(bad.problems.sort(), ['custom', 'deal_id', 'execution_date', 'monthly_base_rent',
    'parent_lease_id', 'possession_date', 'security_deposit', 'sqft', 'status', 'tags']);
});
test('cleanLease: empty strings are blanks, not problems; equal dates are fine', () => {
  const r = cleanLease({ name: 'x', property_id: 1, direction: 'payable', execution_date: '', monthly_base_rent: '',
    status: '', sqft: null, commencement_date: '2026-01-01', expiration_date: '2026-01-01', suite: '  ' });
  assert.deepEqual(r.problems, []);
  assert.equal(r.value.execution_date, null);
  assert.equal(r.value.suite, null);
  assert.equal(r.value.status, 'active');
});
test('cleanLease keeps a zero rent and rejects fractional or zero ids', () => {
  assert.equal(cleanLease({ name: 'x', property_id: 1, direction: 'payable', monthly_base_rent: '0.0' }).value.monthly_base_rent, 0);
  assert.deepEqual(cleanLease({ name: 'x', property_id: 1.5, direction: 'payable' }).problems, ['property_id']);
  assert.deepEqual(cleanLease({ name: 'x', property_id: 0, direction: 'payable' }).problems, ['property_id']);
  assert.deepEqual(cleanLease({ name: 'x', property_id: 1, direction: 'PAYABLE' }).problems, []);
});
test('string limits: 500 for ordinary fields, 20,000 for description', () => {
  const r = cleanLease({ name: 'n'.repeat(600), property_id: 1, direction: 'payable', description: 'd'.repeat(25000), lessor: 'L'.repeat(501) });
  assert.equal(r.ok, true);
  assert.equal(r.value.name.length, 500);
  assert.equal(r.value.lessor.length, 500);
  assert.equal(r.value.description.length, 20000);
  assert.equal(cleanProperty({ name: 'p', notes: 'n'.repeat(20001) }).value.notes.length, 20000);
});
test('cleanLease tags and custom', () => {
  const r = cleanLease({ name: 'x', property_id: 1, direction: 'payable', tags: [' a ', 'b', 'a', 7, null, 'B'],
    custom: { ' Team Size ': '0', n: 3, flag: true, empty: '', nothing: null } });
  assert.deepEqual(r.value.tags, ['a', 'b', '7', 'B']);
  assert.deepEqual(r.value.custom, { 'Team Size': '0', n: 3, flag: true });
  assert.deepEqual(cleanLease({ name: 'x', property_id: 1, direction: 'payable', custom: { a: { nested: 1 } } }).problems, ['custom']);
});
test('cleanProperty validation', () => {
  assert.deepEqual(cleanProperty({}).problems, ['name']);
  const bad = cleanProperty({ name: 'p', ownership: 'rented', lat: 'north', lng: 200, sqft: 'x' });
  assert.deepEqual(bad.problems.sort(), ['lat', 'lng', 'ownership', 'sqft']);
  const good = cleanProperty({ name: 'p', ownership: 'Owned', lat: '39.95', lng: -75.16, sqft: '2,400', zip: 19104, extra: 1 });
  assert.equal(good.ok, true);
  assert.equal(good.value.ownership, 'owned');
  assert.equal(good.value.lat, 39.95);
  assert.equal(good.value.lng, -75.16);
  assert.equal(good.value.sqft, 2400);
  assert.equal(good.value.zip, '19104');
  assert.equal('extra' in good.value, false);
});
test('cleanDate validation', () => {
  assert.deepEqual(cleanDate({}).problems.sort(), ['date', 'lease_id', 'type']);
  assert.deepEqual(cleanDate({ type: 't', notice_end: '2026-03-31' }).problems, ['lease_id']);
  assert.equal(cleanDate({ type: 't', property_id: 4, effective_date: '3/31/2026' }).value.effective_date, '2026-03-31');
  const bad = cleanDate({ type: 't', lease_id: 1, notice_start: 'soon', status: 'maybe', anchor: 'moon', offset_days: 1.5 });
  assert.deepEqual(bad.problems.sort(), ['anchor', 'date', 'notice_start', 'offset_days', 'status']);
  const good = cleanDate({ type: ' Right to Renew ', lease_id: 1, notice_start: '2026-01-01', notice_end: '2026-03-31',
    offset_days: '-270', anchor: 'expiration', manual_override: 'true', import_key: 'occ:abc' });
  assert.equal(good.ok, true);
  assert.equal(good.value.type, 'Right to Renew');
  assert.equal(good.value.status, 'open');
  assert.equal(good.value.anchor, 'expiration');
  assert.equal(good.value.offset_days, -270);
  assert.equal(good.value.manual_override, true);
  assert.equal(good.value.import_key, 'occ:abc');
  assert.equal(cleanDate({ type: 't', lease_id: 1, notice_end: '2026-03-31' }).value.anchor, 'none');
  assert.equal(cleanDate({ type: 't', lease_id: 1, notice_end: '2026-03-31' }).value.manual_override, false);
  assert.deepEqual(cleanDate({ type: 't', lease_id: 1, notice_start: '2026-04-01', notice_end: '2026-03-31' }).problems, ['notice_end']);
});
test('cleanContact needs something to identify the person', () => {
  assert.deepEqual(cleanContact({}).problems, ['name']);
  assert.deepEqual(cleanContact({ work_phone: '215-555-0100' }).problems, ['name']);
  assert.equal(cleanContact({ company: 'Acme Holdings LLC' }).ok, true);
  assert.equal(cleanContact({ email: 'a@example.com' }).ok, true);
});
test('cleanContact normalizes and whitelists', () => {
  const r = cleanContact({ first_name: ' Pat ', last_name: 'Example', email: ' Pat@Example.COM ', state: 'nj', zip: 8054,
    job_title: 'Manager', mobile_phone: '', work_phone: '215-555-0100 (ext. 4)', import_key: 'occ:1', role: 'landlord', lease_id: 3 });
  assert.equal(r.ok, true);
  assert.equal(r.value.first_name, 'Pat');
  assert.equal(r.value.email, 'pat@example.com');
  assert.equal(r.value.state, 'NJ');
  assert.equal(r.value.zip, '8054');
  assert.equal(r.value.mobile_phone, null);
  assert.equal(r.value.work_phone, '215-555-0100 (ext. 4)');
  assert.equal('role' in r.value, false);
  assert.equal('lease_id' in r.value, false);
  assert.deepEqual(cleanContact({ first_name: 'Pat', email: 'not-an-email' }).problems, ['email']);
});
test('cleanRentStep validation', () => {
  assert.deepEqual(cleanRentStep({}).problems.sort(), ['lease_id', 'monthly_amount', 'start_date']);
  const good = cleanRentStep({ lease_id: 1, start_date: '1/1/2025', monthly_amount: 0 });
  assert.equal(good.ok, true);
  assert.equal(good.value.start_date, '2025-01-01');
  assert.equal(good.value.monthly_amount, 0);
  assert.equal(good.value.kind, 'base');
  assert.equal(good.value.source, 'manual');
  assert.equal(good.value.end_date, null);
  const bad = cleanRentStep({ lease_id: 1, start_date: '2025-01-01', end_date: '2024-12-31', monthly_amount: 'abc',
    kind: 'bonus', source: 'guess', option_number: 'two' });
  assert.deepEqual(bad.problems.sort(), ['end_date', 'kind', 'monthly_amount', 'option_number', 'source']);
  assert.equal(cleanRentStep({ lease_id: 1, start_date: '2025-01-01', monthly_amount: 5, kind: 'option', source: 'occupier', option_number: '2' }).value.option_number, 2);
});
test('cleanClause needs a lease and a body', () => {
  assert.deepEqual(cleanClause({}).problems.sort(), ['body', 'lease_id']);
  const r = cleanClause({ lease_id: 2, type: 'Parking', section: ' 4.1 ', body: 'b'.repeat(20500), junk: 1 });
  assert.equal(r.ok, true);
  assert.equal(r.value.section, '4.1');
  assert.equal(r.value.body.length, 20000);
  assert.equal(r.value.summary, null);
  assert.equal('junk' in r.value, false);
});
test('a problem is reported once per field', () => {
  const r = cleanLease({ name: 'x', property_id: 1, direction: 'payable', commencement_date: 'bad', expiration_date: 'bad' });
  assert.deepEqual(r.problems.sort(), ['commencement_date', 'expiration_date']);
});
