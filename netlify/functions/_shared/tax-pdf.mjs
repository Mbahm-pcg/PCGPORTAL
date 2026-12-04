// _shared/tax-pdf.mjs — the signed W-4 / W-9 PDF (v23.52). Fills page 1 of the official IRS form
// (_shared/irs-forms.mjs, from irs.gov), prints the typed signature + date on its signature line, and
// adds an "Electronic signature record" page: the attestation the person agreed to (word for word),
// their typed name, when they signed (Eastern), the form id. The SSN / TIN appears only in the IRS
// boxes — the record page shows it masked.
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { W4_PDF_B64, W9_PDF_B64 } from './irs-forms.mjs';
import { w4PdfFields, w9PdfFields, W4_ATTEST, W9_ATTEST, maskTin } from '../../../src/tax-forms.mjs';

const etStamp = (d) => d.toLocaleString('en-US', { timeZone: 'America/New_York', month: '2-digit', day: '2-digit', year: 'numeric', hour: 'numeric', minute: '2-digit' }) + ' ET';
const etDate = (d) => d.toLocaleDateString('en-US', { timeZone: 'America/New_York', month: '2-digit', day: '2-digit', year: 'numeric' });

function wrap(text, font, size, width) {
  const lines = [];
  let line = '';
  for (const w of String(text).split(/\s+/)) {
    const next = line ? `${line} ${w}` : w;
    if (font.widthOfTextAtSize(next, size) > width && line) { lines.push(line); line = w; } else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

/**
 * @param {'w4'|'w9'} kind
 * @param {any} v          cleaned values (cleanW4 / cleanW9)
 * @param {{ signedAt: Date, formId: any, requestedBy?: string }} meta
 * @returns {Promise<Buffer>}
 */
export async function buildTaxPdf(kind, v, { signedAt, formId, requestedBy = '' }) {
  const src = await PDFDocument.load(Buffer.from(kind === 'w4' ? W4_PDF_B64 : W9_PDF_B64, 'base64'));
  const map = kind === 'w4' ? w4PdfFields(v) : w9PdfFields(v);
  const form = src.getForm();
  for (const [name, val] of Object.entries(map.text)) form.getTextField(name).setText(String(val || ''));
  for (const name of map.check) form.getCheckBox(name).check();
  form.flatten();

  const out = await PDFDocument.create();
  out.setTitle(kind === 'w4' ? 'Form W-4 (signed electronically)' : 'Form W-9 (signed electronically)');
  const [p1] = await out.copyPages(src, [0]);
  out.addPage(p1);
  const sig = await out.embedFont(StandardFonts.HelveticaOblique);
  const reg = await out.embedFont(StandardFonts.Helvetica);
  const bold = await out.embedFont(StandardFonts.HelveticaBold);
  p1.drawText(`/s/ ${v.signedName}`, { x: map.sign.x, y: map.sign.y, size: 11, font: sig, color: rgb(0.05, 0.1, 0.45) });
  p1.drawText(etDate(signedAt), { x: map.sign.dateX, y: map.sign.dateY, size: 10, font: reg, color: rgb(0.05, 0.1, 0.45) });

  // The electronic signature record
  const page = out.addPage([612, 792]);
  let y = 740;
  const line = (t, { f = reg, s = 10, gap = 14, x = 54, c = rgb(0.1, 0.1, 0.1) } = {}) => { for (const l of wrap(t, f, s, 612 - x - 54)) { page.drawText(l, { x, y, size: s, font: f, color: c }); y -= gap; } };
  line(kind === 'w4' ? 'ELECTRONIC SIGNATURE AND ATTESTATION - FORM W-4' : 'ELECTRONIC SIGNATURE AND CERTIFICATION - FORM W-9', { f: bold, s: 13, gap: 22 });
  line('By typing my name and clicking "Sign and Submit," I acknowledge and agree to the following:', { gap: 18 });
  (kind === 'w4' ? W4_ATTEST : W9_ATTEST).forEach(([h, t], i) => { line(`${i + 1}. ${h}. ${t}`, { s: 9.5, gap: 12.5 }); y -= 5; });
  y -= 10;
  const rows = [
    [kind === 'w4' ? 'Employee name (typed)' : 'Name (typed)', v.signedName],
    ...(kind === 'w9' && v.title ? [['Title', v.title]] : []),
    ['Signed', etStamp(signedAt)],
    [kind === 'w4' ? 'Social Security number' : 'Taxpayer identification number', maskTin(kind === 'w4' ? v.ssn : v.tin)],
    ['Form', `PCG Portal ${kind === 'w4' ? 'W-4' : 'W-9'} #${formId}${requestedBy ? ` (sent by ${requestedBy})` : ''}`],
  ];
  for (const [k, val] of rows) { page.drawText(`${k}:`, { x: 54, y, size: 10, font: bold }); page.drawText(String(val || ''), { x: 230, y, size: 10, font: reg }); y -= 16; }
  y -= 8;
  line('Signed electronically through the PCG Portal by the person named above, from a private link sent to them. The full taxpayer number appears only on the IRS form (page 1).', { s: 8.5, gap: 11, c: rgb(0.4, 0.4, 0.4) });
  return Buffer.from(await out.save());
}
