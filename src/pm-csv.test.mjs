import test from 'node:test';
import assert from 'node:assert/strict';
import { csvCell, toCsv, leaseRows, leasesCsv, csvFileName } from './pm-csv.mjs';

const TODAY = '2026-12-06';
const lease = (o = {}) => ({
  id: 1, name: 'ABCD_Main St', direction: 'payable', status: 'active', address: '100 Main St', city: 'Springfield', state: 'PA',
  lessor: 'Acme Realty LLC', lessee: 'Example Donuts LLC', monthly_base_rent: '5000.00', expiration_date: '2030-12-31',
  doc_count: 2, verified_at: '2026-12-01T00:00:00Z', tags: [], ...o,
});

test('csvCell quotes commas, quotes and line breaks, and nothing else', () => {
  assert.equal(csvCell('plain text'), 'plain text');
  assert.equal(csvCell('Acme Realty, LLC'), '"Acme Realty, LLC"');
  assert.equal(csvCell('The "Corner" lot'), '"The ""Corner"" lot"');
  assert.equal(csvCell('line one\nline two'), '"line one\nline two"');
  assert.equal(csvCell('a\r\nb'), '"a\r\nb"');
  assert.equal(csvCell(''), '');
  assert.equal(csvCell(null), '');
  assert.equal(csvCell(undefined), '');
});

test('csvCell writes numbers plainly, negative ones included', () => {
  assert.equal(csvCell(5000), '5000');
  assert.equal(csvCell(1234.5), '1234.5');
  assert.equal(csvCell(0), '0');
  assert.equal(csvCell(-250.75), '-250.75');
  assert.equal(csvCell(NaN), '');
  assert.equal(csvCell(Infinity), '');
});

test('csvCell stops text from running as a spreadsheet formula', () => {
  assert.equal(csvCell('=SUM(A1:A9)'), "'=SUM(A1:A9)");
  assert.equal(csvCell('+1 215 555 0100'), "'+1 215 555 0100");
  assert.equal(csvCell('-250'), "'-250");
  assert.equal(csvCell('@handle'), "'@handle");
  assert.equal(csvCell('\tcmd'), "'\tcmd");
  assert.equal(csvCell('=HYPERLINK("http://example.com","x")'), `"'=HYPERLINK(""http://example.com"",""x"")"`);
  assert.equal(csvCell('=1,2'), `"'=1,2"`);
  assert.equal(csvCell('a=b'), 'a=b');
  assert.equal(csvCell('100 - 200 Main St'), '100 - 200 Main St');
});

test('toCsv joins rows with Windows line ends', () => {
  assert.equal(toCsv([['A', 'B'], [1, 'x, y'], [null, '=z']]), 'A,B\r\n1,"x, y"\r\n,\'=z\r\n');
  assert.equal(toCsv([]), '\r\n');
});

test('leaseRows has a header and only the columns asked for, dates as MM/DD/YYYY', () => {
  const rows = leaseRows([lease(), lease({ id: 2, name: '=Evil, Inc', monthly_base_rent: null, expiration_date: null, verified_at: null, doc_count: 0 })],
    ['name', 'monthly_base_rent', 'expiration_date', 'verified', 'not_a_column'], TODAY);
  assert.deepEqual(rows, [
    ['Lease', 'Monthly rent', 'Expires', 'Verified'],
    ['ABCD_Main St', 5000, '12/31/2030', 'Yes'],
    ['=Evil, Inc', null, '', 'No'],
  ]);
  assert.equal(leasesCsv([lease({ name: '=Evil, Inc' })], ['name', 'monthly_base_rent', 'expiration_date'], TODAY),
    'Lease,Monthly rent,Expires\r\n"\'=Evil, Inc",5000,12/31/2030\r\n');
});

test('leaseRows with no leases is just the header', () => {
  assert.deepEqual(leaseRows([], ['name', 'flags'], TODAY), [['Lease', 'Flags']]);
});

test('csvFileName is safe to save', () => {
  assert.equal(csvFileName('Leases', TODAY), 'Leases 2026-12-06.csv');
  assert.equal(csvFileName('North/South: "stores"', TODAY), 'North South stores 2026-12-06.csv');
  assert.equal(csvFileName('', ''), 'export.csv');
});
