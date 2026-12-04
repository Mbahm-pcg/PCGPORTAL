import { test } from 'node:test';
import assert from 'node:assert/strict';
const PNG = 'data:image/png;base64,iVBORw0KGgo=';
import { isSignaturePng, attestProblems, isSsn, isEin, maskTin, money, cleanW4, w4Problems, w4Step3, w4PdfFields, cleanW9, w9Problems, w9PdfFields, W4_ATTEST, W9_ATTEST } from './tax-forms.mjs';

test('SSN / EIN checks and masking', () => {
  assert.ok(isSsn('123-45-6789'));
  for (const bad of ['000-12-3456', '666-12-3456', '123-00-4567', '123-45-0000', '12345678', 'abc']) assert.ok(!isSsn(bad), bad);
  assert.ok(isEin('12-3456789')); assert.ok(!isEin('00-1234567'));
  assert.equal(maskTin('123456789'), '***-**-6789');
  assert.equal(maskTin(''), '***-**-****');
});

test('money: blank is 0, nonsense is NaN', () => {
  assert.equal(money(''), 0); assert.equal(money('$1,200.50'), 1200.5); assert.ok(Number.isNaN(money('12abc')));
});

test('W-4: what is still needed, Step 3 math, boxes', () => {
  assert.deepEqual(w4Problems(cleanW4({})).slice(0, 3), ['First name', 'Last name', 'Social Security number (9 digits)']);
  const v = cleanW4({ firstName: 'Jane A', lastName: 'Doe', ssn: '123-45-6789', address: '1 Main St', cityStateZip: 'Philadelphia, PA 19103', filing: 'hoh', children: 2, otherDependents: 1, extraWithholding: '$25', signedName: 'Jane A Doe', agreed: true, signature: PNG });
  assert.deepEqual(w4Problems(v), []);
  assert.deepEqual(w4Step3(v), { a: 4400, b: 500, total: 4900 });
  const f = w4PdfFields(v);
  assert.equal(f.text['topmostSubform[0].Page1[0].f1_05[0]'], '123-45-6789');
  assert.equal(f.text['topmostSubform[0].Page1[0].f1_08[0]'], '4,900');
  assert.equal(f.text['topmostSubform[0].Page1[0].f1_11[0]'], '25');
  assert.deepEqual(f.check, ['topmostSubform[0].Page1[0].c1_1[2]']);
  assert.ok(w4Problems(cleanW4({ ...v, deductions: 'lots' })).includes('Deductions 4(b): a dollar amount'));
});

test('W-9: classification, SSN vs EIN boxes', () => {
  const base = { name: 'Acme LLC', taxClass: 'llc', llcClass: 's', address: '2 Market St', cityStateZip: 'Philadelphia, PA 19106', tinType: 'ein', tin: '12-3456789', signedName: 'Bill Smith', title: 'Owner', agreed: true, signature: PNG };
  const v = cleanW9(base);
  assert.deepEqual(w9Problems(v), []);
  const f = w9PdfFields(v);
  assert.equal(f.text['topmostSubform[0].Page1[0].f1_14[0]'], '12');
  assert.equal(f.text['topmostSubform[0].Page1[0].f1_15[0]'], '3456789');
  assert.equal(f.text['topmostSubform[0].Page1[0].Boxes3a-b_ReadOrder[0].f1_03[0]'], 'S');
  assert.deepEqual(f.check, ['topmostSubform[0].Page1[0].Boxes3a-b_ReadOrder[0].c1_1[5]']);
  assert.ok(w9Problems(cleanW9({ ...base, taxClass: 'llc', llcClass: '' })).includes('LLC tax classification (C, S or P)'));
  const ind = w9PdfFields(cleanW9({ ...base, taxClass: 'individual', tinType: 'ssn', tin: '123456789' }));
  assert.deepEqual([ind.text['topmostSubform[0].Page1[0].f1_11[0]'], ind.text['topmostSubform[0].Page1[0].f1_13[0]']], ['123', '6789']);
});

test('the attestations are the user’s text', () => {
  assert.equal(W4_ATTEST.length, 6); assert.equal(W9_ATTEST.length, 8);
  assert.match(W4_ATTEST[0][1], /^Under penalties of perjury/);
  assert.match(W9_ATTEST[7][1], /Form 1099/);
});

test('Access: W-4 / W-9 starts switched off for managers, DMs and Directors until turned on', async () => {
  const { accessAllowed, accessToggleValue } = await import('./access-defaults.mjs');
  assert.equal(accessAllowed({}, 'executive', 'tools-hub', 'tax-forms'), true);
  assert.equal(accessAllowed({}, 'manager', 'tools-hub', 'tax-forms'), false);
  assert.equal(accessAllowed({ manager: { 'tools-hub:tax-forms': true } }, 'manager', 'tools-hub', 'tax-forms'), true);
  assert.equal(accessAllowed({}, 'manager', 'tools-hub', 'crew-time-off'), true);          // others unchanged
  assert.equal(accessToggleValue({}, 'manager', 'tools-hub:tax-forms'), true);              // switch on → saved true
  assert.equal(accessToggleValue({ manager: { 'tools-hub:tax-forms': true } }, 'manager', 'tools-hub:tax-forms'), undefined); // back to default off
  assert.equal(accessToggleValue({}, 'manager', 'tools-hub:crew-time-off'), false);         // normal switch off
});

test('v23.53 signature: a real PNG only; the attestation step needs name + signature + box', () => {
  assert.ok(isSignaturePng(PNG));
  for (const bad of ['', 'data:image/svg+xml;base64,PHN2Zz4=', 'javascript:alert(1)', 'data:image/png;base64,' + 'A'.repeat(400001)]) assert.ok(!isSignaturePng(bad));
  assert.deepEqual(attestProblems(cleanW4({})), ['Your typed name', 'Your signature', 'Tick the box to agree']);
  assert.deepEqual(attestProblems(cleanW4({ signedName: 'Jane', signature: PNG, agreed: true })), []);
  assert.ok(w4Problems(cleanW4({ signedName: 'Jane', agreed: true })).includes('Your signature'));
});
