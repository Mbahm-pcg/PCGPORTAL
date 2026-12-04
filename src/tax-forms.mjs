// @ts-check
// src/tax-forms.mjs — W-4 (employees) and W-9 (vendors), v23.52 (user 2026-12-04). Pure rules, shared
// by the form page (src/tax-forms-form-ui.jsx), the server (netlify/functions/tax-forms*.mjs) and the
// PDF filler (_shared/tax-pdf.mjs); tested in src/tax-forms.test.mjs.
//
// The SSN / TIN is typed by the person themselves. It only ever lives in the encrypted form values and
// the encrypted / Drive PDF — everywhere else (lists, emails, logs, audit) it's masked to ***-**-1234.

/* The attestations — word for word as the user wrote them (2026-12-04). A "
" starts its own line
   (the W-9 certification's (1)–(4)), in the page and in the PDF. */
export const W4_ATTEST = [
  ['Perjury Statement', 'Under penalties of perjury, I declare that this certificate, to the best of my knowledge and belief, is true, correct, and complete.'],
  ['Verification', 'I have personally reviewed all information entered on this Form W-4, including my name, address, Social Security number, filing status, and any adjustments, dependents, or additional withholding, and I confirm it is accurate.'],
  ['My Own Entries', 'I completed this form myself. No one from the Company advised me on how to complete it, and I understand the Company cannot provide tax advice. Any questions about my withholding should be directed to a tax professional or the IRS (www.irs.gov/W4App).'],
  ['Electronic Signature', 'I consent to sign this form electronically. I understand my electronic signature has the same legal force and effect as my handwritten signature, and that I am the person identified on this form.'],
  ['Responsibility for Accuracy', 'I understand that providing false information may subject me to penalties under federal law, and that I am responsible for submitting a new Form W-4 if my tax situation changes.'],
  ['Effect on Payroll', 'I authorize the Company to withhold federal income tax from my wages based on the information provided, and I understand this form remains in effect until I submit a new one.'],
];
export const W9_ATTEST = [
  ['Certification', 'Under penalties of perjury, I certify that:\n(1) The number shown on this form is my correct taxpayer identification number (or I am waiting for a number to be issued to me); and\n(2) I am not subject to backup withholding because: (a) I am exempt from backup withholding, or (b) I have not been notified by the Internal Revenue Service (IRS) that I am subject to backup withholding as a result of a failure to report all interest or dividends, or (c) the IRS has notified me that I am no longer subject to backup withholding; and\n(3) I am a U.S. citizen or other U.S. person; and\n(4) The FATCA code(s) entered on this form (if any) indicating that I am exempt from FATCA reporting is correct.'],
  ['Backup Withholding Notice', 'If the IRS has notified me that I am currently subject to backup withholding, I have indicated that on this form and item (2) above does not apply to me.'],
  ['Verification', 'I have personally reviewed all information entered on this Form W-9, including the legal name, business name (if any), federal tax classification, address, and taxpayer identification number, and I confirm it is accurate and matches IRS records.'],
  ['Authority to Sign', 'I am the person or an authorized representative of the entity named on this form, and I have the authority to sign and submit it.'],
  ['My Own Entries', 'I completed this form myself. The Company did not advise me on how to complete it and cannot provide tax advice. Questions should be directed to a tax professional or the IRS.'],
  ['Electronic Signature', 'I consent to sign this form electronically. I understand my electronic signature has the same legal force and effect as my handwritten signature.'],
  ['Responsibility for Accuracy', 'I understand that providing false information may subject me to civil and criminal penalties under federal law, that an incorrect name/TIN combination may result in backup withholding on payments to me, and that I must submit a new Form W-9 if any of this information changes.'],
  ['Use of Information', 'I understand the Company will rely on this form to report payments to the IRS, including on Form 1099 where required.'],
];

export const W4_FILING = [['single', 'Single or Married filing separately'], ['mfj', 'Married filing jointly or Qualifying surviving spouse'], ['hoh', 'Head of household']];
export const W9_CLASSES = [['individual', 'Individual / sole proprietor'], ['c_corp', 'C corporation'], ['s_corp', 'S corporation'], ['partnership', 'Partnership'], ['trust', 'Trust / estate'], ['llc', 'LLC'], ['other', 'Other']];

const str = (s, n = 120) => String(s ?? '').trim().slice(0, n);
export const digitsOf = (s) => String(s ?? '').replace(/\D/g, '');
/** A plausible SSN / ITIN: 9 digits, not 000 / 666 / all-zero groups (ITINs start with 9). */
export function isSsn(s) {
  const d = digitsOf(s);
  return d.length === 9 && d.slice(0, 3) !== '000' && d.slice(0, 3) !== '666' && d.slice(3, 5) !== '00' && d.slice(5) !== '0000';
}
export const isEin = (s) => { const d = digitsOf(s); return d.length === 9 && d.slice(0, 2) !== '00'; };
/** ***-**-1234 — the only form a TIN is ever shown or logged in. */
export const maskTin = (s) => { const d = digitsOf(s); return d.length >= 4 ? `***-**-${d.slice(-4)}` : '***-**-****'; };
export const fmtSsn = (s) => { const d = digitsOf(s); return d.length === 9 ? `${d.slice(0, 3)}-${d.slice(3, 5)}-${d.slice(5)}` : d; };
export const fmtEin = (s) => { const d = digitsOf(s); return d.length === 9 ? `${d.slice(0, 2)}-${d.slice(2)}` : d; };
/** "$1,200" / "1200.5" → 1200.5; blank → 0; nonsense → NaN */
export const money = (s) => { const t = String(s ?? '').replace(/[$,\s]/g, ''); return t === '' ? 0 : (/^\d+(\.\d{1,2})?$/.test(t) ? Number(t) : NaN); };
const amt = (n) => (n ? n.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 }) : '');
/** v23.53: the signature from the attestation page — a PNG (typed or drawn), checked and size-capped. */
export const isSignaturePng = (s) => typeof s === 'string' && s.length < 400000 && /^data:image\/png;base64,[A-Za-z0-9+/]+=*$/.test(s);
const sig = (s) => (isSignaturePng(s) ? s : '');
const isEmail = (s) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(s || '').trim());

/* ── W-4 ─────────────────────────────────────────────────────────────────────────────────────── */
export function cleanW4(f = {}) {
  return {
    firstName: str(f.firstName, 60), lastName: str(f.lastName, 60), ssn: digitsOf(f.ssn).slice(0, 9),
    address: str(f.address, 120), cityStateZip: str(f.cityStateZip, 120),
    filing: W4_FILING.some(([k]) => k === f.filing) ? f.filing : '',
    twoJobs: f.twoJobs === true,
    children: Math.max(0, Math.min(20, Math.floor(Number(f.children) || 0))),   // qualifying children under 17
    otherDependents: Math.max(0, Math.min(20, Math.floor(Number(f.otherDependents) || 0))),
    otherCredits: str(f.otherCredits, 20), otherIncome: str(f.otherIncome, 20), deductions: str(f.deductions, 20), extraWithholding: str(f.extraWithholding, 20),
    exempt: f.exempt === true,
    signedName: str(f.signedName, 120), agreed: f.agreed === true, signature: sig(f.signature),
  };
}
// 2026 Form W-4 Step 3: $2,200 per qualifying child under 17, $500 per other dependent.
export const W4_CHILD = 2200, W4_OTHER_DEP = 500;
export const w4Step3 = (v) => ({ a: v.children * W4_CHILD, b: v.otherDependents * W4_OTHER_DEP, total: v.children * W4_CHILD + v.otherDependents * W4_OTHER_DEP + (money(v.otherCredits) || 0) });
export function w4Problems(v) {
  const out = [];
  if (!v.firstName) out.push('First name'); if (!v.lastName) out.push('Last name');
  if (!isSsn(v.ssn)) out.push('Social Security number (9 digits)');
  if (!v.address) out.push('Address'); if (!v.cityStateZip) out.push('City, state and ZIP');
  if (!v.filing) out.push('Filing status (Step 1c)');
  for (const [k, label] of [['otherCredits', 'Other credits (Step 3)'], ['otherIncome', 'Other income 4(a)'], ['deductions', 'Deductions 4(b)'], ['extraWithholding', 'Extra withholding 4(c)']]) if (Number.isNaN(money(v[k]))) out.push(`${label}: a dollar amount`);
  if (!v.signedName) out.push('Your typed name');
  if (!v.signature) out.push('Your signature');
  if (!v.agreed) out.push('Tick the box to agree to the statements');
  return out;
}
const W4P = 'topmostSubform[0].Page1[0].';
/** Which box each answer goes in on the 2026 IRS W-4 (page 1). */
export function w4PdfFields(v) {
  const s3 = w4Step3(v);
  return {
    text: {
      [W4P + 'Step1a[0].f1_01[0]']: v.firstName, [W4P + 'Step1a[0].f1_02[0]']: v.lastName,
      [W4P + 'Step1a[0].f1_03[0]']: v.address, [W4P + 'Step1a[0].f1_04[0]']: v.cityStateZip,
      [W4P + 'f1_05[0]']: fmtSsn(v.ssn),
      [W4P + 'Step3_ReadOrder[0].f1_06[0]']: amt(s3.a), [W4P + 'Step3_ReadOrder[0].f1_07[0]']: amt(s3.b), [W4P + 'f1_08[0]']: amt(s3.total),
      [W4P + 'f1_09[0]']: amt(money(v.otherIncome)), [W4P + 'f1_10[0]']: amt(money(v.deductions)), [W4P + 'f1_11[0]']: amt(money(v.extraWithholding)),
    },
    check: [
      ...(v.filing === 'single' ? [W4P + 'c1_1[0]'] : v.filing === 'mfj' ? [W4P + 'c1_1[1]'] : v.filing === 'hoh' ? [W4P + 'c1_1[2]'] : []),
      ...(v.twoJobs ? [W4P + 'c1_2[0]'] : []), ...(v.exempt ? [W4P + 'c1_3[0]'] : []),
    ],
    sign: { x: 110, y: 92, dateX: 470, dateY: 92 }, // just above "Employee's signature" / "Date"
  };
}

/* ── W-9 ─────────────────────────────────────────────────────────────────────────────────────── */
export function cleanW9(f = {}) {
  const tinType = f.tinType === 'ein' ? 'ein' : 'ssn';
  return {
    name: str(f.name, 120), businessName: str(f.businessName, 120),
    taxClass: W9_CLASSES.some(([k]) => k === f.taxClass) ? f.taxClass : '',
    llcClass: ['C', 'S', 'P'].includes(String(f.llcClass || '').toUpperCase()) ? String(f.llcClass).toUpperCase() : '',
    otherClass: str(f.otherClass, 80), foreignPartners: f.foreignPartners === true,
    exemptPayee: str(f.exemptPayee, 4), fatca: str(f.fatca, 4),
    address: str(f.address, 120), cityStateZip: str(f.cityStateZip, 120), accounts: str(f.accounts, 80),
    tinType, tin: digitsOf(f.tin).slice(0, 9),
    signedName: str(f.signedName, 120), title: str(f.title, 80), agreed: f.agreed === true, signature: sig(f.signature),
  };
}
export function w9Problems(v) {
  const out = [];
  if (!v.name) out.push('Name (line 1)');
  if (!v.taxClass) out.push('Federal tax classification (line 3a)');
  if (v.taxClass === 'llc' && !v.llcClass) out.push('LLC tax classification (C, S or P)');
  if (v.taxClass === 'other' && !v.otherClass) out.push('Other classification (say which)');
  if (!v.address) out.push('Address'); if (!v.cityStateZip) out.push('City, state and ZIP');
  if (v.tinType === 'ein' ? !isEin(v.tin) : !isSsn(v.tin)) out.push(v.tinType === 'ein' ? 'Employer identification number (9 digits)' : 'Social Security number (9 digits)');
  if (!v.signedName) out.push('Your typed name');
  if (!v.signature) out.push('Your signature');
  if (!v.agreed) out.push('Tick the box to agree to the statements');
  return out;
}
const W9P = 'topmostSubform[0].Page1[0].';
const W9B = W9P + 'Boxes3a-b_ReadOrder[0].';
const W9_CLASS_BOX = { individual: 0, c_corp: 1, s_corp: 2, partnership: 3, trust: 4, llc: 5, other: 6 };
/** Which box each answer goes in on the IRS W-9 (Rev. March 2024, page 1). */
export function w9PdfFields(v) {
  const t = digitsOf(v.tin);
  return {
    text: {
      [W9P + 'f1_01[0]']: v.name, [W9P + 'f1_02[0]']: v.businessName,
      [W9B + 'f1_03[0]']: v.taxClass === 'llc' ? v.llcClass : '', [W9B + 'f1_04[0]']: v.taxClass === 'other' ? v.otherClass : '',
      [W9P + 'f1_05[0]']: v.exemptPayee, [W9P + 'f1_06[0]']: v.fatca,
      [W9P + 'Address_ReadOrder[0].f1_07[0]']: v.address, [W9P + 'Address_ReadOrder[0].f1_08[0]']: v.cityStateZip,
      [W9P + 'f1_10[0]']: v.accounts,
      ...(v.tinType === 'ssn'
        ? { [W9P + 'f1_11[0]']: t.slice(0, 3), [W9P + 'f1_12[0]']: t.slice(3, 5), [W9P + 'f1_13[0]']: t.slice(5, 9) }
        : { [W9P + 'f1_14[0]']: t.slice(0, 2), [W9P + 'f1_15[0]']: t.slice(2, 9) }),
    },
    check: [W9B + `c1_1[${W9_CLASS_BOX[v.taxClass] ?? 0}]`, ...(v.foreignPartners ? [W9B + 'c1_2[0]'] : [])].filter(() => !!v.taxClass),
    sign: { x: 150, y: 199, dateX: 410, dateY: 199 }, // beside "Signature of U.S. person" / "Date"
  };
}

/** v23.53: the attestation page (step 1) is complete — typed name, signature, the box ticked (+ title for a W-9 entity, optional). */
export const attestProblems = (v) => [...(!v.signedName ? ['Your typed name'] : []), ...(!v.signature ? ['Your signature'] : []), ...(!v.agreed ? ['Tick the box to agree'] : [])];

/** The staff screens' request form: who it's for. */
export function requestProblems(r) {
  const out = [];
  if (!str(r.name)) out.push('Name');
  if (!isEmail(r.email)) out.push('Email');
  return out;
}
