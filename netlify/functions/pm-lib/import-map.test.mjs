import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCsv, rowsToObjects, mapLease, mapDate, mapClause, mapContact, propertyKey, contactKey,
  splitTags, CLAUSE_NOT_FOUND } from './import-map.mjs';
import { cleanLease, cleanProperty, cleanDate, cleanClause, cleanContact } from './clean.mjs';

// All values below are made up. No real lease data belongs in this file.
const leaseRow = (over = {}) => ({
  'Name': 'XX_100 Sample Street', 'Address Line One': '100 Sample Street', 'Address Line Two': '', 'City': 'Springfield',
  'State': 'PA', 'ZIP code': '19000', 'Team Size': '0', 'Status': 'Active', 'Description': 'Made-up description.',
  'External Key': '', 'Space Type': 'Retail', 'Area value': '2400.0', 'Area unit': 'SF', 'Term type': 'Fixed',
  'Term length': '120 months', 'Currency': 'USD', 'Monthly Base Rent': '4321.5', 'Monthly Additional Rent': '0.0',
  'Monthly Total Rent': '4321.5', 'Execution date': '2020-01-15', 'Possession Date': '2020-02-01',
  'Lease Commencement': '2020-03-01', 'Lease Expiration': '2030-02-28', 'Rent Commencement': '2020-06-01',
  'Last amended date': '-', 'Lessor name': 'Sample Landlord LLC', 'Lessee name': 'Sample Tenant Inc',
  'Rent structure': 'NNN', 'Security Deposit': '5000.0', 'Tags': '', 'CAM Fees': '', 'Group': 'Sample Group',
  'Owned?': 'No', 'Pie investments 2026': '', 'Pie investments 2026 (2)': '', 'Water': '',
  ...over,
});

test('parseCsv handles commas, doubled quotes and embedded newlines in quoted fields', () => {
  const rows = parseCsv('a,b,c\n"one, two","say ""hi""","line 1\nline 2"\nx,,z\n');
  assert.deepEqual(rows, [['a', 'b', 'c'], ['one, two', 'say "hi"', 'line 1\nline 2'], ['x', '', 'z']]);
});
test('parseCsv handles CRLF, a BOM, no trailing newline and empty input', () => {
  assert.deepEqual(parseCsv('﻿a,b\r\n1,2\r\n3,"4\r\n5"'), [['a', 'b'], ['1', '2'], ['3', '4\r\n5']]);
  assert.deepEqual(parseCsv(''), []);
  assert.deepEqual(parseCsv('a,b\n1,'), [['a', 'b'], ['1', '']]);
  assert.deepEqual(parseCsv('a\n""\n'), [['a'], ['']]);
  assert.deepEqual(parseCsv('a,b\n\n1,2\n'), [['a', 'b'], [''], ['1', '2']]);
});
test('rowsToObjects keys by header and suffixes repeated headers', () => {
  const objs = rowsToObjects([['Name', 'Pie investments 2026', 'Pie investments 2026', 'Pie investments 2026', ' Water '],
    ['L1', 'a', 'b', 'c', 'w'], [''], ['L2', 'd']]);
  assert.deepEqual(objs, [
    { 'Name': 'L1', 'Pie investments 2026': 'a', 'Pie investments 2026 (2)': 'b', 'Pie investments 2026 (3)': 'c', 'Water': 'w' },
    { 'Name': 'L2', 'Pie investments 2026': 'd', 'Pie investments 2026 (2)': '', 'Pie investments 2026 (3)': '', 'Water': '' },
  ]);
  assert.deepEqual(rowsToObjects([]), []);
  assert.deepEqual(rowsToObjects([['Name']]), []);
});
test('parseCsv + rowsToObjects round trip', () => {
  const objs = rowsToObjects(parseCsv('Lease,Description\n"XX_1 Main","First, with ""quotes""\nand a second line"\n'));
  assert.deepEqual(objs, [{ Lease: 'XX_1 Main', Description: 'First, with "quotes"\nand a second line' }]);
});

test('mapLease maps a leased (payable) row', () => {
  const { property, lease, propertyKey: key } = mapLease(leaseRow(), 12345);
  assert.deepEqual(property, { name: '100 Sample Street, Springfield', address: '100 Sample Street', city: 'Springfield',
    state: 'PA', zip: '19000', ownership: 'leased' });
  assert.equal(key, propertyKey(property));
  assert.equal(lease.name, 'XX_100 Sample Street');
  assert.equal(lease.occupier_id, '12345');
  assert.equal(lease.direction, 'payable');
  assert.equal(lease.status, 'active');
  assert.equal(lease.description, 'Made-up description.');
  assert.equal(lease.space_type, 'Retail');
  assert.equal(lease.term_type, 'Fixed');
  assert.equal(lease.rent_structure, 'NNN');
  assert.equal(lease.sqft, 2400);
  assert.equal(lease.execution_date, '2020-01-15');
  assert.equal(lease.possession_date, '2020-02-01');
  assert.equal(lease.commencement_date, '2020-03-01');
  assert.equal(lease.rent_commencement_date, '2020-06-01');
  assert.equal(lease.expiration_date, '2030-02-28');
  assert.equal(lease.monthly_base_rent, 4321.5);
  assert.equal(lease.security_deposit, 5000);
  assert.equal(lease.lessor, 'Sample Landlord LLC');
  assert.equal(lease.lessee, 'Sample Tenant Inc');
  assert.deepEqual(lease.tags, []);
  assert.equal('property_id' in lease, false);
});
test('mapLease: an owned row is receivable / owned', () => {
  const { property, lease } = mapLease(leaseRow({ 'Owned?': 'Yes' }), '7');
  assert.equal(lease.direction, 'receivable');
  assert.equal(property.ownership, 'owned');
  assert.equal(mapLease(leaseRow({ 'Owned?': ' yes ' }), '7').lease.direction, 'receivable');
  assert.equal(mapLease(leaseRow({ 'Owned?': '' }), '7').lease.direction, 'payable');
});
test('mapLease: status is lowercased', () => {
  for (const [given, want] of [['Active', 'active'], ['Expired', 'expired'], ['Committed', 'committed']])
    assert.equal(mapLease(leaseRow({ Status: given }), 1).lease.status, want);
});
test('mapLease: the 0.1 area placeholder becomes a null sqft', () => {
  assert.equal(mapLease(leaseRow({ 'Area value': '0.1' }), 1).lease.sqft, null);
  assert.equal(mapLease(leaseRow({ 'Area value': '1' }), 1).lease.sqft, null);
  assert.equal(mapLease(leaseRow({ 'Area value': '' }), 1).lease.sqft, null);
  assert.equal(mapLease(leaseRow({ 'Area value': '1.5' }), 1).lease.sqft, 1.5);
});
test('mapLease: rents of 0 and 1 stay as given; a blank deposit is null', () => {
  assert.equal(mapLease(leaseRow({ 'Monthly Base Rent': '0.0' }), 1).lease.monthly_base_rent, 0);
  assert.equal(mapLease(leaseRow({ 'Monthly Base Rent': '1.0' }), 1).lease.monthly_base_rent, 1);
  assert.equal(mapLease(leaseRow({ 'Security Deposit': '' }), 1).lease.security_deposit, null);
});
test('mapLease: blank dates are null, the "-" placeholder is blank, junk is passed through for the cleaner to flag', () => {
  const { lease } = mapLease(leaseRow({ 'Execution date': '', 'Lease Expiration': '-', 'Possession Date': 'sometime', 'Monthly Base Rent': 'tbd' }), 1);
  assert.equal(lease.execution_date, null);
  assert.equal(lease.expiration_date, null);
  assert.equal(lease.possession_date, 'sometime');
  assert.equal(lease.monthly_base_rent, 'tbd');
  assert.deepEqual(cleanLease({ ...lease, property_id: 1 }).problems.sort(), ['monthly_base_rent', 'possession_date']);
});
test('splitTags splits on ; newline and the export\'s ", Capital" separator, not on commas inside a tag', () => {
  assert.deepEqual(splitTags('Note - Entry starting on more recent term/agreement; Review - Estimated/Placeholder Term Dates'),
    ['Note - Entry starting on more recent term/agreement', 'Review - Estimated/Placeholder Term Dates']);
  assert.deepEqual(splitTags('Note - Entry starting on more recent term/agreement, Review - Estimated/Placeholder Term Dates'),
    ['Note - Entry starting on more recent term/agreement', 'Review - Estimated/Placeholder Term Dates']);
  assert.deepEqual(splitTags('Alpha\nBeta\r\nAlpha'), ['Alpha', 'Beta']);
  assert.deepEqual(splitTags('Review - rent, taxes and insurance; Other'), ['Review - rent, taxes and insurance', 'Other']);
  assert.deepEqual(splitTags('  '), []);
  assert.deepEqual(splitTags(undefined), []);
  assert.deepEqual(mapLease(leaseRow({ Tags: 'One - a; Two - b' }), 1).lease.tags, ['One - a', 'Two - b']);
});
test('mapLease: every remaining non-empty column lands in custom', () => {
  const { lease } = mapLease(leaseRow({ 'CAM Fees': 'Tenant pays pro rata', 'Pie investments 2026 (2)': 'yes' }), 1);
  assert.deepEqual(lease.custom, { 'Team Size': '0', 'Area unit': 'SF', 'Term length': '120 months', 'Currency': 'USD',
    'Monthly Additional Rent': '0.0', 'Monthly Total Rent': '4321.5', 'Group': 'Sample Group',
    'CAM Fees': 'Tenant pays pro rata', 'Pie investments 2026 (2)': 'yes' });
  // "-" is Occupier's blank, so `Last amended date` only appears when it holds a real value.
  assert.equal(mapLease(leaseRow({ 'Last amended date': '2023-05-01' }), 1).lease.custom['Last amended date'], '2023-05-01');
});
test('mapLease: address line two is appended; ZIP header casing does not matter', () => {
  const row = leaseRow({ 'Address Line Two': 'Suite 4' });
  assert.equal(mapLease(row, 1).property.address, '100 Sample Street, Suite 4');
  assert.equal(mapLease(row, 1).property.name, '100 Sample Street, Springfield');
  const alt = leaseRow(); delete alt['ZIP code']; alt['ZIP Code'] = '19001';
  assert.equal(mapLease(alt, 1).property.zip, '19001');
  assert.equal('ZIP Code' in mapLease(alt, 1).lease.custom, false);
});
test('mapLease output passes the cleaners once the caller adds property_id', () => {
  const { property, lease } = mapLease(leaseRow({ Tags: 'One - a, Two - b' }), 99);
  assert.deepEqual(cleanProperty(property).problems, []);
  const r = cleanLease({ ...lease, property_id: 3 });
  assert.deepEqual(r.problems, []);
  assert.equal(r.value.occupier_id, '99');
  assert.deepEqual(r.value.tags, ['One - a', 'Two - b']);
  assert.equal(r.value.custom['Term length'], '120 months');
  assert.equal(mapLease(leaseRow(), undefined).lease.occupier_id, null);
});

test('propertyKey: two tenants at the same address share a key', () => {
  const a = mapLease(leaseRow({ 'Name': 'AA_Tenant One', 'Address Line One': '4462 Easton Avenue', 'City': 'Bethlehem', 'ZIP code': '18020' }), 1);
  const b = mapLease(leaseRow({ 'Name': 'BB_Tenant Two', 'Address Line One': '4462  easton avenue.', 'City': 'BETHLEHEM', 'ZIP code': '18020', 'Owned?': 'Yes' }), 2);
  assert.equal(a.propertyKey, b.propertyKey);
  assert.equal(a.propertyKey, '4462 easton avenue|bethlehem|pa|18020');
  assert.equal(propertyKey({ address: ' 12 N. Front St., ', city: "O'Hara", state: 'pa', zip: '19000-1234' }), '12 n front st|ohara|pa|19000');
  assert.notEqual(propertyKey({ address: '1 A St', city: 'X', state: 'PA', zip: '19000' }), propertyKey({ address: '1 A St', city: 'X', state: 'NJ', zip: '19000' }));
  assert.equal(propertyKey({}), '|||');
});

const dateRow = (over = {}) => ({
  'Lease': 'XX_100 Sample Street', 'Lease Expiration Date': '2030-02-28', 'Type': 'Right to Renew',
  'Address Line One': '100 Sample Street', 'City': 'Springfield', 'State': 'PA', 'ZIP Code': '19000', 'Country': 'US',
  'Description': 'Tenant may renew for one 5-year term.', 'Time Left': '3 years', 'Notice Start': '2029-02-28',
  'Notice End': '2029-08-31', 'Effective date': '2030-03-01', 'Next Steps': '', 'Status': 'unactioned', 'Clauses': '',
  ...over,
});
test('mapDate maps a critical date', () => {
  const d = mapDate(dateRow());
  assert.equal(d.lease_name, 'XX_100 Sample Street');
  assert.equal(d.type, 'Right to Renew');
  assert.equal(d.description, 'Tenant may renew for one 5-year term.');
  assert.equal(d.next_steps, null);
  assert.equal(d.notice_start, '2029-02-28');
  assert.equal(d.notice_end, '2029-08-31');
  assert.equal(d.effective_date, '2030-03-01');
  assert.equal(d.status, 'open');
  assert.match(d.import_key, /^occ:[0-9a-f]{40}$/);
  assert.deepEqual(cleanDate({ ...d, lease_id: 5 }).problems, []);
  assert.equal(mapDate(dateRow({ 'Effective date': '', 'Next Steps': ' Call landlord ' })).effective_date, null);
  assert.equal(mapDate(dateRow({ 'Next Steps': ' Call landlord ' })).next_steps, 'Call landlord');
});
test('mapDate import_key is stable for identical rows and changes with notice_end', () => {
  const a = mapDate(dateRow()), b = mapDate(dateRow({ 'Time Left': '2 years, 11 months' }));
  assert.equal(a.import_key, b.import_key);
  assert.notEqual(a.import_key, mapDate(dateRow({ 'Notice End': '2029-09-30' })).import_key);
  assert.notEqual(a.import_key, mapDate(dateRow({ 'Lease': 'YY_Other' })).import_key);
  assert.notEqual(a.import_key, mapDate(dateRow({ 'Type': 'Right to Terminate' })).import_key);
  assert.notEqual(a.import_key, mapDate(dateRow({ 'Description': 'Different.' })).import_key);
  assert.equal(a.import_key, mapDate(dateRow({ 'Lease': ' XX_100 Sample Street ', 'Notice End': '8/31/2029' })).import_key);
});
test('mapDate returns null without a lease or a type; other statuses fall back to open', () => {
  assert.equal(mapDate(dateRow({ Lease: ' ' })), null);
  assert.equal(mapDate(dateRow({ Type: '' })), null);
  assert.equal(mapDate(dateRow({ Status: 'Done' })).status, 'done');
  assert.equal(mapDate(dateRow({ Status: 'whatever' })).status, 'open');
});

const clauseRow = (over = {}) => ({
  'Lease': 'XX_100 Sample Street', 'Address Line One': '100 Sample Street', 'Clause Type': 'Parking',
  'Section': 'Lease - Article 4, Section 4.1', 'Title': '', 'Source Document': '', 'Page Number': '',
  'Description': '4.1 Tenant has the non-exclusive use of the lot.\nNo overnight parking.', 'Summary': '', 'Lessor': 'Sample Landlord LLC',
  ...over,
});
test('mapClause maps a clause', () => {
  const c = mapClause(clauseRow({ 'Title': 'Parking', 'Source Document': 'lease.pdf', 'Page Number': '12', 'Summary': 'Shared lot.' }));
  assert.deepEqual({ ...c, import_key: null }, { lease_name: 'XX_100 Sample Street', type: 'Parking',
    section: 'Lease - Article 4, Section 4.1', title: 'Parking',
    body: '4.1 Tenant has the non-exclusive use of the lot.\nNo overnight parking.', summary: 'Shared lot.',
    source_document: 'lease.pdf', page: '12', import_key: null });
  assert.match(c.import_key, /^occ:[0-9a-f]{40}$/);
  assert.deepEqual(cleanClause({ ...c, lease_id: 5 }).problems, []);
  assert.equal(mapClause(clauseRow()).title, null);
});
test('mapClause skips clauses Occupier did not find, and empty ones', () => {
  assert.equal(CLAUSE_NOT_FOUND, 'Occupier did not find this clause during abstraction.');
  assert.equal(mapClause(clauseRow({ Description: 'Occupier did not find this clause during abstraction.' })), null);
  assert.equal(mapClause(clauseRow({ Description: '  Occupier did not find this clause during abstraction. \n' })), null);
  assert.equal(mapClause(clauseRow({ Description: '' })), null);
  assert.equal(mapClause(clauseRow({ Description: ' \n ' })), null);
  assert.equal(mapClause(clauseRow({ Lease: '' })), null);
});
test('mapClause import_key is stable and covers lease, type, section, title and body', () => {
  const k = mapClause(clauseRow()).import_key;
  assert.equal(mapClause(clauseRow({ Lessor: 'Someone Else' })).import_key, k);
  for (const over of [{ Lease: 'YY' }, { 'Clause Type': 'Taxes' }, { Section: 'S2' }, { Title: 'T' }, { Description: 'Other text.' }])
    assert.notEqual(mapClause(clauseRow(over)).import_key, k);
  assert.notEqual(k, mapDate(dateRow()).import_key);
});

const contactRow = (over = {}) => ({
  'Email': 'pat@example.com', 'First Name': 'Pat', 'Last Name': 'Example', 'Lease Name': 'XX_100 Sample Street',
  'Address Line One': '1 Office Plaza', 'Address Line Two': 'Suite 200', 'City': 'Springfield', 'State': 'NJ',
  'ZIP Code': '08000', 'Country': 'US', 'Company': 'Sample Landlord LLC', 'Mobile Phone': '', 'Work Phone': '215-555-0100',
  'Job Title': 'Manager', ...over,
});
test('mapContact maps a contact and its lease link', () => {
  const { contact, leaseNames } = mapContact(contactRow({ Email: ' Pat@Example.com ' }));
  assert.deepEqual(leaseNames, ['XX_100 Sample Street']);
  assert.deepEqual({ ...contact, import_key: null }, { first_name: 'Pat', last_name: 'Example', company: 'Sample Landlord LLC',
    job_title: 'Manager', email: 'pat@example.com', mobile_phone: null, work_phone: '215-555-0100',
    address: '1 Office Plaza, Suite 200', city: 'Springfield', state: 'NJ', zip: '08000', import_key: null });
  assert.match(contact.import_key, /^occ:[0-9a-f]{40}$/);
  assert.deepEqual(cleanContact(contact).problems, []);
  assert.equal(cleanContact(contact).value.zip, '08000');
});
test('contacts are one per email, or per first|last|company when email is blank', () => {
  const key = (over) => mapContact(contactRow(over)).contact.import_key;
  // Same email: one contact, whatever else differs.
  assert.equal(key({}), key({ 'Email': 'PAT@EXAMPLE.COM', 'First Name': 'Patricia', 'Lease Name': 'YY_Other', 'Company': 'Other Co' }));
  assert.notEqual(key({}), key({ Email: 'sam@example.com' }));
  // No email: first|last|company, case and spacing ignored.
  const noEmail = { Email: '' };
  assert.equal(key(noEmail), key({ ...noEmail, 'First Name': ' pat', 'Last Name': 'EXAMPLE', 'Company': 'Sample  Landlord LLC', 'Job Title': 'Owner' }));
  assert.notEqual(key(noEmail), key({ ...noEmail, Company: 'Another LLC' }));
  assert.notEqual(key(noEmail), key({}));
  // Company-only rows are still contacts.
  const companyOnly = mapContact(contactRow({ 'Email': '', 'First Name': '', 'Last Name': '' }));
  assert.equal(companyOnly.contact.first_name, null);
  assert.deepEqual(cleanContact(companyOnly.contact).problems, []);
  assert.equal(contactKey({ email: 'A@b.co' }), 'email:a@b.co');
  assert.equal(contactKey({ first_name: 'A', last_name: 'B', company: 'C' }), 'name:a|b|c');
});
test('mapContact: nothing to identify the contact gives a null contact; a blank lease gives no link', () => {
  const r = mapContact(contactRow({ 'Email': '', 'First Name': '', 'Last Name': '', 'Company': ' ' }));
  assert.equal(r.contact, null);
  assert.deepEqual(r.leaseNames, ['XX_100 Sample Street']);
  assert.deepEqual(mapContact(contactRow({ 'Lease Name': '' })).leaseNames, []);
});
test('mappers tolerate missing columns', () => {
  const { property, lease } = mapLease({ Name: 'Only a name' }, 1);
  assert.equal(lease.name, 'Only a name');
  assert.equal(lease.direction, 'payable');
  assert.equal(lease.status, null);
  assert.deepEqual(lease.custom, {});
  assert.equal(property.name, null);
  assert.equal(mapDate({}), null);
  assert.equal(mapClause({}), null);
  assert.equal(mapContact({}).contact, null);
});
