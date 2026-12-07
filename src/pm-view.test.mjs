import test from 'node:test';
import assert from 'node:assert/strict';
import { fmtDate, daysUntil, todayIso, leaseFlags, filterLeases, sortLeases, totals, counterparty, sideLabel } from './pm-view.mjs';

const TODAY = '2026-12-06';
const lease = (o = {}) => ({
  id: 1, name: 'ABCD_Main St', direction: 'payable', status: 'active', address: '100 Main St', city: 'Springfield',
  state: 'PA', zip: '19000', lessor: 'Acme Realty LLC', lessee: 'Example Donuts LLC', monthly_base_rent: '5000.00',
  sqft: '1800', expiration_date: '2030-12-31', doc_count: 2, verified_at: '2026-12-01T00:00:00Z', tags: [], ...o,
});

test('fmtDate shows US dates and never shifts the day', () => {
  assert.equal(fmtDate('2026-12-31'), '12/31/2026');
  assert.equal(fmtDate('2026-01-01T00:00:00.000Z'), '01/01/2026');
  assert.equal(fmtDate(null), '—');
  assert.equal(fmtDate('soon'), '—');
});

test('daysUntil counts whole days, across a DST change too', () => {
  assert.equal(daysUntil('2026-12-06', TODAY), 0);
  assert.equal(daysUntil('2026-12-13', TODAY), 7);
  assert.equal(daysUntil('2026-11-29', TODAY), -7);
  assert.equal(daysUntil('2027-03-31', '2027-03-01'), 30);
  assert.equal(daysUntil(null, TODAY), null);
});

test('todayIso uses Eastern time', () => {
  assert.equal(todayIso(new Date('2026-12-07T03:30:00Z')), '2026-12-06');
  assert.equal(todayIso(new Date('2026-12-07T05:30:00Z')), '2026-12-07');
});

test('a clean lease has no flags', () => {
  assert.deepEqual(leaseFlags(lease(), TODAY), []);
});
test('each flag turns on for its own reason', () => {
  assert.deepEqual(leaseFlags(lease({ expiration_date: '2026-11-30' }), TODAY), ['expired-but-active']);
  assert.deepEqual(leaseFlags(lease({ expiration_date: '2026-11-30', status: 'expired' }), TODAY), []);
  assert.deepEqual(leaseFlags(lease({ doc_count: 0 }), TODAY), ['no-documents']);
  assert.deepEqual(leaseFlags(lease({ verified_at: null }), TODAY), ['unverified']);
  assert.deepEqual(leaseFlags(lease({ monthly_base_rent: '1.00' }), TODAY), ['placeholder']);
  assert.deepEqual(leaseFlags(lease({ monthly_base_rent: null }), TODAY), ['placeholder']);
  assert.deepEqual(leaseFlags(lease({ sqft: null }), TODAY), []);
  assert.deepEqual(leaseFlags(lease({ tags: ['Review - Estimated/Placeholder Term Dates'] }), TODAY), ['placeholder']);
  assert.deepEqual(leaseFlags(lease({ expiration_date: '2027-06-30' }), TODAY), ['expiring-soon']);
  assert.deepEqual(leaseFlags(lease({ expiration_date: '2027-12-07' }), TODAY), []);
});

test('filterLeases: text search needs every word, over name, address and parties', () => {
  const list = [lease(), lease({ id: 2, name: 'WXYZ_Oak Ave', address: '9 Oak Ave', city: 'Riverton', lessor: 'Oak Holdings', pc_number: '345678' })];
  assert.deepEqual(filterLeases(list, { q: 'oak' }, TODAY).map(l => l.id), [2]);
  assert.deepEqual(filterLeases(list, { q: 'ACME main' }, TODAY).map(l => l.id), [1]);
  assert.deepEqual(filterLeases(list, { q: '345678' }, TODAY).map(l => l.id), [2]);
  assert.deepEqual(filterLeases(list, { q: 'oak springfield' }, TODAY), []);
  assert.equal(filterLeases(list, { q: '  ' }, TODAY).length, 2);
});
test('filterLeases: side, status, verified and expiring window', () => {
  const list = [
    lease(),
    lease({ id: 2, direction: 'receivable', verified_at: null }),
    lease({ id: 3, status: 'expired', expiration_date: '2025-01-31' }),
    lease({ id: 4, expiration_date: '2027-03-31' }),
    lease({ id: 5, expiration_date: null }),
  ];
  assert.deepEqual(filterLeases(list, { direction: 'receivable' }, TODAY).map(l => l.id), [2]);
  assert.deepEqual(filterLeases(list, { status: 'expired' }, TODAY).map(l => l.id), [3]);
  assert.deepEqual(filterLeases(list, { verified: false }, TODAY).map(l => l.id), [2]);
  assert.deepEqual(filterLeases(list, { verified: true }, TODAY).map(l => l.id), [1, 3, 4, 5]);
  assert.deepEqual(filterLeases(list, { expiringWithinDays: 365 }, TODAY).map(l => l.id), [4]);
});

test('sortLeases: numbers as numbers, empties last both ways, original untouched', () => {
  const list = [lease({ id: 1, monthly_base_rent: '900.00' }), lease({ id: 2, monthly_base_rent: null }), lease({ id: 3, monthly_base_rent: '10000.00' })];
  assert.deepEqual(sortLeases(list, 'monthly_base_rent', 'asc').map(l => l.id), [1, 3, 2]);
  assert.deepEqual(sortLeases(list, 'monthly_base_rent', 'desc').map(l => l.id), [3, 1, 2]);
  assert.deepEqual(list.map(l => l.id), [1, 2, 3]);
  const byDate = [lease({ id: 1, expiration_date: '2030-01-01' }), lease({ id: 2, expiration_date: '2027-01-01' }), lease({ id: 3, expiration_date: null })];
  assert.deepEqual(sortLeases(byDate, 'expiration_date').map(l => l.id), [2, 1, 3]);
});

test('totals keep money out and money in apart, and skip ended leases', () => {
  const t = totals([
    lease({ monthly_base_rent: '5000.10', sqft: '1000' }),
    lease({ monthly_base_rent: '2500.20', sqft: '500' }),
    lease({ direction: 'receivable', monthly_base_rent: '3000', sqft: null }),
    lease({ status: 'expired', monthly_base_rent: '9999' }),
    lease({ status: 'terminated', direction: 'receivable', monthly_base_rent: '9999' }),
  ]);
  assert.deepEqual(t, { count: 3, payable: 2, receivable: 1, payableMonthly: 7500.3, receivableMonthly: 3000, sqft: 1500 });
});

test('counterparty and side follow the direction', () => {
  assert.equal(counterparty(lease()), 'Acme Realty LLC');
  assert.equal(sideLabel(lease()), 'We pay');
  assert.equal(counterparty(lease({ direction: 'receivable' })), 'Example Donuts LLC');
  assert.equal(sideLabel(lease({ direction: 'receivable' })), 'Pays us');
});

// ── Dates set automatically from a lease date ────────────────────────────────────────────────────
import { anchorPhrase, anchoredDeadline as viewAnchoredDeadline } from './pm-view.mjs';
test('anchorPhrase says the rule in plain words', () => {
  assert.equal(anchorPhrase('expiration', -270), '270 days before the expiration date');
  assert.equal(anchorPhrase('commencement', 30), '30 days after the lease start date');
  assert.equal(anchorPhrase('rent_commencement', 1), '1 day after the rent start date');
  assert.equal(anchorPhrase('possession', 0), 'on the possession date');
  assert.equal(anchorPhrase('none', -270), '');
  assert.equal(anchorPhrase('expiration', null), '');
  assert.equal(anchorPhrase('expiration', 1.5), '');
});
test('the screen works the date out with the server\'s own arithmetic', () => {
  assert.equal(viewAnchoredDeadline({ expiration_date: '2030-12-31' }, 'expiration', -270), '2030-04-05');
});

// ── Phase 3: filters, presets, columns, map points ───────────────────────────────────────────────
import { PRESETS, presetFor, activeFilterCount, filterOptions, LEASE_COLUMNS, columnLabel, columnValue, sortByColumn, leasePoints, VIEW_COLUMNS, DEFAULT_COLUMNS, cleanView } from './pm-view.mjs';

const ids = (list) => list.map(l => l.id);
const BOOK = [
  lease({ id: 1 }),
  lease({ id: 2, direction: 'receivable', ownership: 'owned', state: 'nj', lessor: 'Example Donuts LLC', lessee: 'Sample Tenant Inc', monthly_base_rent: '1200.00', tags: ['north'], expiration_date: '2027-06-30', next_notice: '2027-01-15' }),
  lease({ id: 3, status: 'expired', expiration_date: '2025-01-31', verified_at: null, doc_count: 0, lessor: 'Other Landlord LP', monthly_base_rent: null }),
  lease({ id: 4, ownership: 'leased', verified_at: null, monthly_base_rent: '9000', tags: ['north', 'Placeholder'], expiration_date: '2027-12-06', next_notice: '2027-03-06', doc_count: 0 }),
];

test('filters: ownership, state, landlord and tag', () => {
  assert.deepEqual(ids(filterLeases(BOOK, { ownership: 'owned' }, TODAY)), [2]);
  assert.deepEqual(ids(filterLeases(BOOK, { state: 'NJ' }, TODAY)), [2]);
  assert.deepEqual(ids(filterLeases(BOOK, { state: 'pa' }, TODAY)), [1, 3, 4]);
  assert.deepEqual(ids(filterLeases(BOOK, { landlord: 'Other Landlord LP' }, TODAY)), [3]);
  assert.deepEqual(ids(filterLeases(BOOK, { tag: 'north' }, TODAY)), [2, 4]);
  assert.deepEqual(ids(filterLeases(BOOK, { tag: 'nor' }, TODAY)), []);
});

test('filters: expiration range includes both ends and drops leases with no expiration', () => {
  assert.deepEqual(ids(filterLeases(BOOK, { expFrom: '2027-06-30', expTo: '2027-12-06' }, TODAY)), [2, 4]);
  assert.deepEqual(ids(filterLeases(BOOK, { expFrom: '2027-07-01' }, TODAY)), [1, 4]);
  assert.deepEqual(ids(filterLeases(BOOK, { expTo: '2025-01-31' }, TODAY)), [3]);
  assert.deepEqual(ids(filterLeases([lease({ id: 9, expiration_date: null })], { expTo: '2099-01-01' }, TODAY)), []);
});

test('filters: rent range includes both ends and drops leases with no rent', () => {
  assert.deepEqual(ids(filterLeases(BOOK, { rentMin: 1200, rentMax: 5000 }, TODAY)), [1, 2]);
  assert.deepEqual(ids(filterLeases(BOOK, { rentMin: 5000.01 }, TODAY)), [4]);
  assert.deepEqual(ids(filterLeases(BOOK, { rentMax: 0 }, TODAY)), []);
  assert.deepEqual(ids(filterLeases([lease({ id: 9, monthly_base_rent: 0 })], { rentMax: 0 }, TODAY)), [9]);
});

test('filters: has documents or not, verified or not', () => {
  assert.deepEqual(ids(filterLeases(BOOK, { hasDocs: true }, TODAY)), [1, 2]);
  assert.deepEqual(ids(filterLeases(BOOK, { hasDocs: false }, TODAY)), [3, 4]);
  assert.deepEqual(ids(filterLeases(BOOK, { verified: true }, TODAY)), [1, 2]);
  assert.deepEqual(ids(filterLeases(BOOK, { verified: false }, TODAY)), [3, 4]);
});

test('filters: needs review means not verified or placeholder data', () => {
  const list = [lease({ id: 1 }), lease({ id: 2, verified_at: null }), lease({ id: 3, monthly_base_rent: '1.00' }), lease({ id: 4, tags: ['placeholder rent'] })];
  assert.deepEqual(ids(filterLeases(list, { needsReview: true }, TODAY)), [2, 3, 4]);
  assert.deepEqual(ids(filterLeases(list, { needsReview: false }, TODAY)), [1, 2, 3, 4]);
});

test('filters: notices due within N days counts from today to the day itself', () => {
  const list = [lease({ id: 1, next_notice: '2026-12-06' }), lease({ id: 2, next_notice: '2027-03-06' }), lease({ id: 3, next_notice: '2027-03-07' }), lease({ id: 4, next_notice: null }), lease({ id: 5, next_notice: '2026-12-05' })];
  assert.deepEqual(ids(filterLeases(list, { noticeWithinDays: 90 }, TODAY)), [1, 2]);
});

test('filters combine, and work with the search text', () => {
  assert.deepEqual(ids(filterLeases(BOOK, { q: 'main', tag: 'north', hasDocs: false }, TODAY)), [4]);
  assert.deepEqual(ids(filterLeases(BOOK, {}, TODAY)), [1, 2, 3, 4]);
});

test('preset views pick the right leases', () => {
  const run = (key) => ids(filterLeases(BOOK, PRESETS.find(p => p.key === key).filters, TODAY));
  assert.deepEqual(PRESETS.map(p => p.label), ['Expiring in 12 months', 'Notices due in 90 days', 'Leases that pay us', 'Needs review', 'No documents']);
  assert.deepEqual(run('expiring'), [2, 4]);          // 4 expires exactly 365 days out; 3 already expired
  assert.deepEqual(run('notices'), [2, 4]);           // 4's notice is exactly 90 days out
  assert.deepEqual(run('pays-us'), [2]);
  assert.deepEqual(run('review'), [3, 4]);
  assert.deepEqual(run('no-docs'), [3, 4]);
  for (const p of PRESETS) assert.deepEqual(cleanView({ filters: p.filters }).value.filters, p.filters);
});

test('presetFor recognises exactly a preset and nothing looser', () => {
  assert.equal(presetFor({ direction: 'receivable' }), 'pays-us');
  assert.equal(presetFor({ direction: 'receivable', status: '' }), 'pays-us');
  assert.equal(presetFor({ direction: 'receivable', status: 'active' }), null);
  assert.equal(presetFor({ hasDocs: false }), 'no-docs');
  assert.equal(presetFor({ hasDocs: true }), null);
  assert.equal(presetFor({ status: 'active', expiringWithinDays: 365 }), 'expiring');
  assert.equal(presetFor({}), null);
  assert.equal(activeFilterCount({ status: 'active', verified: false, needsReview: false, tag: '', rentMin: 0 }), 3);
});

test('filterOptions lists only what is on a lease, sorted, without blanks', () => {
  assert.deepEqual(filterOptions(BOOK), {
    ownership: ['leased', 'owned'], status: ['active', 'expired'], state: ['NJ', 'PA'],
    landlord: ['Acme Realty LLC', 'Example Donuts LLC', 'Other Landlord LP'], tag: ['north', 'Placeholder'],
  });
  assert.deepEqual(filterOptions([]), { ownership: [], status: [], state: [], landlord: [], tag: [] });
});

test('columns: every column has a label and the standard set is a subset', () => {
  assert.deepEqual(LEASE_COLUMNS.map(c => c.key), VIEW_COLUMNS);
  assert.ok(LEASE_COLUMNS.every(c => c.label && ['text', 'money', 'number', 'date'].includes(c.kind)));
  assert.ok(DEFAULT_COLUMNS.every(k => VIEW_COLUMNS.includes(k)));
  assert.equal(columnLabel('pc_number'), 'Store number');
});

test('columnValue gives numbers for money, ISO days for dates and plain words for the rest', () => {
  const l = lease({ pc_number: '123456', security_deposit: null, next_date: '2027-01-15T00:00:00Z', tags: ['north', 'corner'], verified_at: null });
  assert.equal(columnValue(l, 'name', TODAY), 'ABCD_Main St');
  assert.equal(columnValue(l, 'address', TODAY), '100 Main St, Springfield');
  assert.equal(columnValue(l, 'direction', TODAY), 'We pay');
  assert.equal(columnValue(l, 'counterparty', TODAY), 'Acme Realty LLC');
  assert.equal(columnValue(l, 'monthly_base_rent', TODAY), 5000);
  assert.equal(columnValue(l, 'security_deposit', TODAY), null);
  assert.equal(columnValue(l, 'doc_count', TODAY), 2);
  assert.equal(columnValue(l, 'expiration_date', TODAY), '2030-12-31');
  assert.equal(columnValue(l, 'next_date', TODAY), '2027-01-15');
  assert.equal(columnValue(l, 'next_notice', TODAY), null);
  assert.equal(columnValue(l, 'verified', TODAY), 'No');
  assert.equal(columnValue(l, 'tags', TODAY), 'north, corner');
  assert.equal(columnValue(l, 'flags', TODAY), 'Not verified');
  assert.equal(columnValue(l, 'ownership', TODAY), '');
});

test('sortByColumn sorts worked-out columns and keeps empty values last', () => {
  const list = [lease({ id: 1, lessor: 'Zed LLC' }), lease({ id: 2, lessor: null }), lease({ id: 3, direction: 'receivable', lessee: 'alpha Inc' }), lease({ id: 4, monthly_base_rent: '900', verified_at: null })];
  assert.deepEqual(ids(sortByColumn(list, 'counterparty', 'asc', TODAY)), [4, 3, 1, 2]);
  assert.deepEqual(ids(sortByColumn(list, 'counterparty', 'desc', TODAY)), [1, 3, 4, 2]);
  assert.deepEqual(ids(sortByColumn(list, 'monthly_base_rent', 'asc', TODAY))[0], 4);
  assert.deepEqual(ids(sortByColumn(list, 'verified', 'asc', TODAY))[0], 4);
});

test('leasePoints uses the property location first, then the store location, and groups shared spots', () => {
  const properties = [{ id: 10, lat: 40.1, lng: -75.1 }, { id: 11, lat: null, lng: null }, { id: 12, lat: 0, lng: 0 }, { id: 13, lat: '', lng: '' }];
  const leases = [
    { id: 1, property_id: 10, pc_number: '111111' },
    { id: 2, property_id: 10, pc_number: null },
    { id: 3, property_id: 11, pc_number: 'PC 222222' },
    { id: 4, property_id: 12, pc_number: '999999' },
    { id: 5, property_id: 13, pc_number: '' },
    { id: 6, property_id: 99, pc_number: '222222' },
  ];
  const out = leasePoints(leases, properties, { 111111: { lat: 1, lng: 1 }, 222222: { lat: 40.2, lng: -75.2 } });
  assert.deepEqual(out.points.map(p => [p.lat, p.lng, ids(p.leases)]), [[40.1, -75.1, [1, 2]], [40.2, -75.2, [3, 6]]]);
  assert.deepEqual(ids(out.missing), [4, 5]);
  assert.deepEqual(leasePoints([], [], {}), { points: [], missing: [] });
});
