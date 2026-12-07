// Property Management · AI lease review: reading a stored PDF. Page text comes from pdf-parse and
// page-range splitting from pdf-lib, both already dependencies of the portal (kb-sync.mjs, tax-pdf.mjs).
// The runner takes these through an injected `pdf` object, so tests use a fake.
import { PDFDocument } from 'pdf-lib';

const MAX_PAGE_CHARS = 200000;
// Postgres text cannot hold NUL, and scanner output is full of stray control characters.
const tidy = (s) => String(s || '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]+/g, ' ').slice(0, MAX_PAGE_CHARS);

/**
 * How many pages a PDF has and the text on each one.
 * @param {Buffer} bytes
 * @returns {Promise<{ pages: number|null, texts: string[]|null }>}  texts[i] = page i+1 ('' for a scanned
 *   page with no text behind it); texts = null when the text could not be read at all.
 */
export async function inspectPdf(bytes) {
  let pages = null, texts = null;
  try {
    const { default: pdfParse } = await import('pdf-parse');
    const found = [];
    const parsed = await pdfParse(bytes, {
      pagerender: async (page) => {
        const content = await page.getTextContent({ normalizeWhitespace: true, disableCombineTextItems: false });
        const text = content.items.map(i => i.str).join(' ');
        if (Number.isInteger(page.pageIndex)) found[page.pageIndex] = text;
        return text;
      },
    });
    pages = parsed.numpages || null;
    if (pages) texts = Array.from({ length: pages }, (_, i) => tidy(found[i]));
  } catch { /* fall through to a plain page count */ }
  if (!pages) {
    try { pages = (await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false })).getPageCount() || null; } catch { pages = null; }
  }
  return { pages, texts };
}

/**
 * Cut a PDF into page ranges.
 * @param {Buffer} bytes
 * @param {{ from: number, to: number }[]} ranges  1-based, inclusive
 * @returns {Promise<Buffer[]>}
 */
export async function splitPdf(bytes, ranges) {
  const src = await PDFDocument.load(bytes, { updateMetadata: false });
  const out = [];
  for (const r of ranges) {
    const part = await PDFDocument.create();
    const idx = Array.from({ length: r.to - r.from + 1 }, (_, i) => r.from - 1 + i);
    for (const page of await part.copyPages(src, idx)) part.addPage(page);
    out.push(Buffer.from(await part.save()));
  }
  return out;
}
