// _shared/tax-pdf.mjs — the signed W-4 / W-9 PDFs (v23.52; two documents since v23.53, user 2026-12-04:
// "before they open the form they get a page that they have to sign … this and the W-4 will be saved").
//   1. The attestation: the statement they signed first (word for word), "Employee Name (typed)",
//      their signature (drawn or typed, as an image), and the date / time (Eastern).
//   2. The form: page 1 of the official IRS form (_shared/irs-forms.mjs, from irs.gov) filled in, with
//      the same signature on its signature line.
// The SSN / TIN appears only in the IRS boxes of the form; the attestation shows it masked.
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { W4_PDF_B64, W9_PDF_B64 } from './irs-forms.mjs';
import { w4PdfFields, w9PdfFields, W4_ATTEST, W9_ATTEST, maskTin } from '../../../src/tax-forms.mjs';

const etStamp = (d) => d.toLocaleString('en-US', { timeZone: 'America/New_York', month: '2-digit', day: '2-digit', year: 'numeric', hour: 'numeric', minute: '2-digit' }) + ' ET';
const etDate = (d) => d.toLocaleDateString('en-US', { timeZone: 'America/New_York', month: '2-digit', day: '2-digit', year: 'numeric' });
const pngBytes = (dataUrl) => Buffer.from(String(dataUrl).replace(/^data:image\/png;base64,/, ''), 'base64');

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
// the signature image, scaled to fit a box (keeps its shape)
function fit(img, maxW, maxH) {
  const k = Math.min(maxW / img.width, maxH / img.height, 1);
  return { width: img.width * k, height: img.height * k };
}

/** The attestation they signed first. */
async function attestationPdf(kind, v, { signedAt, formId }) {
  const out = await PDFDocument.create();
  out.setTitle(kind === 'w4' ? 'Electronic Signature and Attestation - Form W-4' : 'Electronic Signature and Certification - Form W-9');
  const reg = await out.embedFont(StandardFonts.Helvetica);
  const bold = await out.embedFont(StandardFonts.HelveticaBold);
  const page = out.addPage([612, 792]);
  let y = 740;
  const line = (t, { f = reg, s = 10, gap = 14, x = 54, c = rgb(0.1, 0.1, 0.1) } = {}) => { for (const l of wrap(t, f, s, 612 - x - 54)) { page.drawText(l, { x, y, size: s, font: f, color: c }); y -= gap; } };
  line(kind === 'w4' ? 'ELECTRONIC SIGNATURE AND ATTESTATION - FORM W-4' : 'ELECTRONIC SIGNATURE AND CERTIFICATION - FORM W-9', { f: bold, s: 13, gap: 22 });
  line('By typing my name and clicking "Sign and Submit," I acknowledge and agree to the following:', { gap: 18 });
  (kind === 'w4' ? W4_ATTEST : W9_ATTEST).forEach(([h, t], i) => {
    String(t).split('\n').forEach((part, j) => line(j ? part : `${i + 1}. ${h}. ${part}`, { s: 9.5, gap: 12.5, x: j ? 72 : 54 })); // (1)–(4) on their own lines
    y -= 5;
  });
  y -= 14;
  const field = (label, value) => { page.drawText(label, { x: 54, y, size: 10, font: bold }); page.drawText(String(value || ''), { x: 230, y, size: 10, font: reg }); page.drawLine({ start: { x: 228, y: y - 3 }, end: { x: 520, y: y - 3 }, thickness: 0.5, color: rgb(0.6, 0.6, 0.6) }); y -= 24; };
  field(kind === 'w4' ? 'Employee Name (typed):' : 'Name (typed):', v.signedName);
  if (kind === 'w9') field('Title (if signing for an entity):', v.title || '');
  // the signature itself — its own taller row, so a big drawn signature never reaches the line above
  y -= 18;
  page.drawText(kind === 'w4' ? 'Employee Signature:' : 'Signature:', { x: 54, y, size: 10, font: bold });
  if (v.signature) {
    const img = await out.embedPng(pngBytes(v.signature));
    const d = fit(img, 260, 32);
    page.drawImage(img, { x: 230, y: y - 6, width: d.width, height: d.height });
  }
  page.drawLine({ start: { x: 228, y: y - 9 }, end: { x: 520, y: y - 9 }, thickness: 0.5, color: rgb(0.6, 0.6, 0.6) });
  y -= 34;
  field('Date:', etStamp(signedAt));
  y -= 6;
  line(`Signed electronically through the PCG Portal from a private link sent to the person named above. Accompanies Form ${kind === 'w4' ? 'W-4' : 'W-9'} #${formId} (taxpayer number ${maskTin(kind === 'w4' ? v.ssn : v.tin)}), signed at the same time.`, { s: 8.5, gap: 11, c: rgb(0.4, 0.4, 0.4) });
  return Buffer.from(await out.save());
}

/** The filled official IRS form (page 1) with the signature on its line. */
async function formPdf(kind, v, { signedAt }) {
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
  const reg = await out.embedFont(StandardFonts.Helvetica);
  if (v.signature) {
    const img = await out.embedPng(pngBytes(v.signature));
    const d = fit(img, 230, 24);
    p1.drawImage(img, { x: map.sign.x, y: map.sign.y - 4, width: d.width, height: d.height });
  } else {
    const sig = await out.embedFont(StandardFonts.HelveticaOblique);
    p1.drawText(`/s/ ${v.signedName}`, { x: map.sign.x, y: map.sign.y, size: 11, font: sig, color: rgb(0.05, 0.1, 0.45) });
  }
  p1.drawText(etDate(signedAt), { x: map.sign.dateX, y: map.sign.dateY, size: 10, font: reg, color: rgb(0.05, 0.1, 0.45) });
  return Buffer.from(await out.save());
}

/**
 * @param {'w4'|'w9'} kind
 * @param {any} v   cleaned values (cleanW4 / cleanW9), incl. signature (PNG data URL)
 * @returns {Promise<{ form: Buffer, attestation: Buffer }>}
 */
export async function buildTaxPdfs(kind, v, meta) {
  const [form, attestation] = await Promise.all([formPdf(kind, v, meta), attestationPdf(kind, v, meta)]);
  return { form, attestation };
}
