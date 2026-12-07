import test from 'node:test';
import assert from 'node:assert/strict';
import { describeChange, fieldChange, weekChanges, MAX_CHANGE_LINES } from './changes.mjs';

// Made-up records only.
const TODAY = '2027-03-01';
const at = (daysAgo, hour = 15) => new Date(Date.parse(`${TODAY}T${String(hour).padStart(2, '0')}:00:00Z`) - daysAgo * 86400000).toISOString();
let seq = 0;
const row = (over = {}) => ({ id: ++seq, at: at(1), entity: 'lease', entity_id: 10, lease_id: 10, lease_name: 'Maple Court Unit 4', action: 'update', before: null, after: null, user_name: 'Alex Rivera', ...over });

test('a changed field reads as a sentence, with money and dates the way people write them', () => {
  assert.equal(fieldChange('monthly_base_rent', 4000, 4250), 'Rent changed from $4,000.00 to $4,250.00');
  assert.equal(fieldChange('expiration_date', '2030-12-31', '2035-12-31'), 'Expiration date changed from 12/31/2030 to 12/31/2035');
  assert.equal(fieldChange('security_deposit', null, 12000.5), 'Security deposit set to $12,000.50');
  assert.equal(fieldChange('suite', 'B', null), 'Suite cleared (was B)');
  assert.equal(fieldChange('direction', 'payable', 'receivable'), 'Side changed from we pay to pays us');
  assert.equal(fieldChange('description', 'long old text', 'long new text'), 'Description changed');
  assert.equal(fieldChange('lessor', null, ''), null);
});

test('lease changes', () => {
  assert.deepEqual(describeChange(row({ before: { monthly_base_rent: 4000, expiration_date: '2030-12-31' }, after: { monthly_base_rent: 4250, expiration_date: '2035-12-31', verified: false } })), [
    'Rent changed from $4,000.00 to $4,250.00',
    'Expiration date changed from 12/31/2030 to 12/31/2035',
    'No longer marked verified, because the terms changed',
  ]);
  assert.deepEqual(describeChange(row({ action: 'verify', before: { verified: false }, after: { verified: true } })), ['Marked verified by Alex Rivera']);
  assert.deepEqual(describeChange(row({ action: 'unverify', user_name: '' })), ['Marked not verified']);
  assert.deepEqual(describeChange(row({ action: 'create', after: { name: 'Maple Court Unit 4' } })), ['Lease added']);
  // Bookkeeping fields say nothing.
  assert.deepEqual(describeChange(row({ before: { property_id: 1, occupier_id: 'a' }, after: { property_id: 2, occupier_id: 'b' } })), []);
});

test('date changes name the date they are about', () => {
  const d = (over) => row({ entity: 'date', entity_id: 5, date_type: 'Right to Renew', ...over });
  assert.deepEqual(describeChange(d({ before: { notice_end: '2027-03-31' }, after: { notice_end: '2027-04-30' } })), ['Right to Renew: notice deadline changed from 03/31/2027 to 04/30/2027']);
  assert.deepEqual(describeChange(d({ before: { status: 'open' }, after: { status: 'exercised' } })), ['Right to Renew: status changed from open to exercised']);
  assert.deepEqual(describeChange(d({ action: 'acknowledge', after: { status: 'acknowledged', covers: '2027-03-31:90' } })), ['Right to Renew: acknowledged by Alex Rivera']);
  assert.deepEqual(describeChange(d({ action: 'unacknowledge' })), ['Right to Renew: acknowledgement undone by Alex Rivera']);
  assert.deepEqual(describeChange(d({ action: 'owners', after: { owner_user_ids: ['3'] } })), ['Right to Renew: alert owners changed']);
  assert.deepEqual(describeChange(d({ action: 'tiers', after: { warning_tiers: [120, 60] } })), ['Right to Renew: warnings changed to 120, 60 days before']);
  assert.deepEqual(describeChange(d({ action: 'tiers', after: { warning_tiers: null } })), ['Right to Renew: warnings changed to the standard days']);
  assert.deepEqual(describeChange(d({ action: 'recompute', before: { notice_end: '2030-04-05' }, after: { notice_end: '2035-04-05', anchor: 'expiration' } })),
    ['Right to Renew: notice deadline moved automatically from 04/05/2030 to 04/05/2035, because the expiration date changed']);
  assert.deepEqual(describeChange(d({ action: 'create', date_type: null, after: { type: 'Tax Appeal Deadline' } })), ['Date added: Tax Appeal Deadline']);
});

test('documents, notes, rent periods and contacts', () => {
  assert.deepEqual(describeChange(row({ entity: 'document', action: 'upload', after: { name: 'Second Amendment.pdf', folder: '', size: 1 } })), ['Document added: Second Amendment.pdf']);
  assert.deepEqual(describeChange(row({ entity: 'document', action: 'download', after: { name: 'Second Amendment.pdf' } })), []);   // someone opened it: not a change
  assert.deepEqual(describeChange(row({ entity: 'note', action: 'create', after: { body: 'private words' } })), ['Note added']);
  assert.deepEqual(describeChange(row({ entity: 'rent_step', action: 'create', after: { monthly_amount: 4250, start_date: '2028-01-01' } })), ['Rent period added: $4,250.00 a month from 01/01/2028']);
  assert.deepEqual(describeChange(row({ entity: 'rent_step', before: { monthly_amount: 4250 }, after: { monthly_amount: 4400 } })), ['Rent schedule: monthly amount changed from $4,250.00 to $4,400.00']);
  assert.deepEqual(describeChange(row({ entity: 'contact', action: 'create', after: { first_name: 'Pat', last_name: 'Example' } })), ['Contact added: Pat Example']);
  assert.deepEqual(describeChange(row({ entity: 'contact', action: 'link', after: { role: 'property_manager' } })), ['Contact linked as property manager']);
});

test('import rows and things that are not lease changes are left out', () => {
  assert.deepEqual(describeChange(row({ action: 'import', after: { name: 'Maple Court Unit 4' } })), []);
  assert.deepEqual(describeChange(row({ entity: 'import', action: 'import', lease_id: null, after: { table: 'pm_dates', created: 40 } })), []);
  assert.deepEqual(describeChange(row({ entity: 'property', action: 'import', lease_id: null })), []);
  assert.deepEqual(describeChange(row({ entity: 'calendar_feed', action: 'create', lease_id: null })), []);
  assert.deepEqual(describeChange(null), []);
});

test('the week: last 7 days only, grouped per lease, newest first, import noise skipped', () => {
  const history = [
    row({ at: at(0), before: { monthly_base_rent: 4000 }, after: { monthly_base_rent: 4250 } }),
    row({ at: at(2), entity: 'document', action: 'upload', after: { name: 'Estoppel.pdf' } }),
    row({ at: at(1), lease_id: 11, lease_name: 'Harbor Row Pad B', action: 'verify' }),
    row({ at: at(6), lease_id: 11, lease_name: 'Harbor Row Pad B', entity: 'note', action: 'create', after: { body: 'x' } }),
    row({ at: at(7), lease_id: 12, lease_name: 'Old Mill Lot', action: 'verify' }),                 // a week ago to the day: out
    row({ at: at(30), lease_id: 12, lease_name: 'Old Mill Lot', action: 'verify' }),
    row({ at: at(1), lease_id: 13, lease_name: 'Cedar Plaza', action: 'import', after: { name: 'Cedar Plaza' } }),
    row({ at: at(1), lease_id: null, lease_name: null, entity: 'settings', action: 'alert-owners' }),
    row({ at: 'not a time', action: 'verify' }),
  ];
  const w = weekChanges(history, TODAY);
  assert.deepEqual(w.groups.map(g => [g.lease_name, g.lines]), [
    ['Maple Court Unit 4', ['Rent changed from $4,000.00 to $4,250.00', 'Document added: Estoppel.pdf']],
    ['Harbor Row Pad B', ['Marked verified by Alex Rivera', 'Note added']],
    ['Not tied to one lease', ['Default alert owners changed']],
  ]);
  assert.equal(w.total, 5);
  assert.equal(w.more, 0);
  assert.deepEqual(weekChanges([], TODAY), { groups: [], total: 0, shown: 0, more: 0 });
  assert.deepEqual(weekChanges(null, TODAY), { groups: [], total: 0, shown: 0, more: 0 });
});

test('the week is capped at 25 lines with a count of the rest', () => {
  const history = [];
  for (let lease = 1; lease <= 4; lease++) for (let i = 0; i < 10; i++) {
    history.push(row({ at: at(lease, i), lease_id: lease, lease_name: `Sample Lease ${lease}`, before: { monthly_base_rent: 1000 + i }, after: { monthly_base_rent: 2000 + i } }));
  }
  const w = weekChanges(history, TODAY);
  assert.equal(MAX_CHANGE_LINES, 25);
  assert.equal(w.total, 40);
  assert.equal(w.shown, 25);
  assert.equal(w.more, 15);
  assert.deepEqual(w.groups.map(g => g.lines.length), [10, 10, 5]);
  // The same line twice in a week is said once.
  const twice = [row({ lease_id: 1, action: 'verify' }), row({ lease_id: 1, action: 'verify' })];
  assert.equal(weekChanges(twice, TODAY).total, 1);
});
