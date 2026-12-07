// @ts-check
// Property Management · AI lease review: one run, start to finish, for one lease.
//
// Everything it touches is handed in (`store` = database, `blobs` = document store, `claude` = the
// model, `pdf` = PDF reading), so the whole run is tested with fakes and no test can reach a
// database, a blob store or the network.
//
//   1. list the lease's PDFs, oldest first                      (review-plan.mjs orderDocuments)
//   2. open each one, count its pages, keep each page's text    (→ pm_doc_pages, for the quote check)
//   3. cost guard on the real page counts: stop before sending  (review-config.mjs)
//   4. divide into requests. A PDF over the size or page limit is cut into page ranges; documents
//      are never reordered, and later requests are told what the earlier ones found
//   5. send, check every answer against the schema, map each citation back to the stored document
//      and its real page number
//   6. work out which value replaces which, check every quote against its page, store the proposals
//
// A run ends as 'done' or 'failed' with a sentence a person can read. It stores proposals only at the
// very end, so a failed run leaves none behind. It never changes a lease: that takes an approval.
import { SYSTEM_PROMPT, buildContent } from './review-prompt.mjs';
import { extractionSchema, validateExtraction, FIELDS } from './review-fields.mjs';
import { isPdf, orderDocuments, piecesNeeded, pageRanges, packBatches, resolveSuperseded, checkQuote } from './review-plan.mjs';
import { estimateCost, guardReason, costFromUsage, pagesOf,
  MAX_REQUEST_BYTES, MAX_PAGES_PER_REQUEST, MAX_REQUESTS_PER_RUN, RUN_BUDGET_MS, MIN_REQUEST_MS } from './review-config.mjs';

const UNEXPECTED = 'The review failed unexpectedly. Nothing was saved.';
const SCALAR = new Set(FIELDS.map(f => f.key));

/**
 * @param {{
 *   runId: any,
 *   store: { getRun: Function, listDocuments: Function, listAmendments: Function, savePages: Function, progress: Function, saveProposals: Function, finish: Function },
 *   blobs: { load: (doc: any) => Promise<Buffer> },
 *   claude: { extract: (req: { system: string, content: any[], schema: object, timeoutMs: number }) => Promise<{ json: unknown, model?: string, usage?: any }> },
 *   pdf: { inspect: (bytes: Buffer) => Promise<{ pages: number|null, texts: string[]|null }>, split: (bytes: Buffer, ranges: { from: number, to: number }[]) => Promise<Buffer[]> },
 *   now?: () => number, readable?: (e: any) => string, log?: (...a: any[]) => void,
 *   limits?: { maxBytes?: number, maxPages?: number, maxRequests?: number },
 * }} deps
 * @returns {Promise<{ status: 'done' | 'failed', error?: string, proposals?: number }>}
 */
export async function runReview({ runId, store, blobs, claude, pdf, now = Date.now, readable, log = () => {}, limits = {} }) {
  const L = { maxBytes: MAX_REQUEST_BYTES, maxPages: MAX_PAGES_PER_REQUEST, maxRequests: MAX_REQUESTS_PER_RUN, ...limits };
  const say = readable || ((e) => (e?.readable ? e.message : UNEXPECTED));
  const started = now();
  const calls = [];
  const summary = { documents: [], skipped: [], requests: 0, pages: 0, proposals: 0, not_stated: [], rejected: 0 };
  let model = null;
  const fail = async (error) => {
    await store.finish(runId, { status: 'failed', error, usage: costFromUsage(calls), summary, model });
    return { status: /** @type {'failed'} */ ('failed'), error };
  };

  try {
    const run = await store.getRun(runId);
    if (!run) return { status: 'failed', error: 'not found' };

    // 1. The documents, oldest first.
    const all = await store.listDocuments(run.lease_id);
    summary.skipped = all.filter(d => !isPdf(d)).map(d => ({ document_id: d.id, name: d.name, reason: 'not a PDF' }));
    const pdfs = all.filter(isPdf);
    if (!pdfs.length) return await fail(all.length ? 'None of this lease\'s documents is a PDF, so there was nothing to read.' : 'This lease has no documents to read.');
    const docs = orderDocuments(pdfs, await store.listAmendments(run.lease_id));

    // 2. Open each one. A document that cannot be opened stops the run: a review that silently left
    //    out an amendment would be worse than no review.
    const loaded = [];
    for (const [i, doc] of docs.entries()) {
      await store.progress(runId, `Opening document ${i + 1} of ${docs.length}`);
      let bytes;
      try { bytes = await blobs.load(doc); } catch (e) { log('load failed', doc.id, e?.message || e); return await fail(`Could not open "${doc.name}". Nothing was sent.`); }
      const info = await pdf.inspect(bytes);
      if (info.texts) await store.savePages(doc.id, info.texts);
      loaded.push({ doc, data: bytes, bytes: bytes.length, pages: info.pages ?? pagesOf({ size: bytes.length }).pages, counted: !!info.pages, texts: info.texts });
    }
    summary.pages = loaded.reduce((n, l) => n + l.pages, 0);
    summary.documents = loaded.map(l => ({ document_id: l.doc.id, name: l.doc.name, pages: l.pages, has_text: !!l.texts && l.texts.some(t => t.trim().length > 20), kind: null, execution_date: null }));

    // 3. Cost guard, on what is actually about to be sent.
    const est = estimateCost(loaded.map(l => ({ size: l.bytes, pages: l.pages })));
    const blocked = guardReason(est);
    if (blocked) return await fail(`${blocked} Nothing was sent.`);

    // 4. Divide into requests.
    const parts = [];
    for (const [docIndex, l] of loaded.entries()) {
      let n = piecesNeeded(l.bytes, l.pages, L);
      if (n === 1) { parts.push({ docIndex, data: l.data, bytes: l.bytes, pages: l.pages, offset: 0, range: null, of: l.pages, counted: l.counted }); continue; }
      if (!l.counted) return await fail(`"${l.doc.name}" is too large to send in one piece and could not be divided (it may be damaged or password-protected). Nothing was sent.`);
      let pieces = null;
      for (;;) {
        const ranges = pageRanges(l.pages, n);
        let bufs;
        try { bufs = await pdf.split(l.data, ranges); } catch (e) { log('split failed', l.doc.id, e?.message || e); return await fail(`"${l.doc.name}" is too large to send in one piece and could not be divided (it may be damaged or password-protected). Nothing was sent.`); }
        if (bufs.every(b => b.length <= L.maxBytes)) {
          pieces = ranges.map((r, i) => ({ docIndex, data: bufs[i], bytes: bufs[i].length, pages: r.to - r.from + 1, offset: r.from - 1, range: r, of: l.pages, counted: true }));
          break;
        }
        if (n >= l.pages) break; // already one page per piece, and one of them is still too big
        n = Math.min(l.pages, n * 2);
      }
      if (!pieces) return await fail(`"${l.doc.name}" has a page that is too large to send. Nothing was sent.`);
      parts.push(...pieces);
      l.data = null;
    }
    const batches = packBatches(parts, L);
    if (batches.length > L.maxRequests) return await fail(`These documents are too long to read in one review (${summary.pages} pages). Nothing was sent.`);

    // 5. Send, check, map back.
    const schema = extractionSchema();
    const items = [];
    const meta = docs.map(() => ({ kind: null, execution_date: null }));
    const notStated = new Set();
    for (const [bi, batch] of batches.entries()) {
      const left = RUN_BUDGET_MS - (now() - started);
      if (left < MIN_REQUEST_MS) return await fail('The review ran out of time before every document was read. Nothing was saved.');
      await store.progress(runId, batches.length > 1 ? `Reading the documents (part ${bi + 1} of ${batches.length})` : 'Reading the documents');
      const earlier = items.filter(x => SCALAR.has(x.field_key) && !x.superseded).map(x => ({ field: x.field_key, value: x.value }));
      const content = buildContent(
        batch.map(p => ({ note: p.range ? `pages ${p.range.from} to ${p.range.to} of one ${p.of}-page document, cut into pieces because of its size` : '', data: p.data.toString('base64') })),
        { index: bi, total: batches.length, earlier });
      let res;
      try { res = await claude.extract({ system: SYSTEM_PROMPT, content, schema, timeoutMs: left - 20000 }); }
      catch (e) { if (e?.usage) calls.push(e.usage); log('request failed', e?.name, e?.status, e?.message); return await fail(say(e)); }
      summary.requests++;
      if (res.usage) calls.push({ model: res.model, ...res.usage });
      model = res.model || model;

      const v = validateExtraction(res.json, { docCount: batch.length });
      if (!v.ok) return await fail(`${v.error} Nothing was saved.`);
      summary.rejected += v.rejected.length;
      for (const k of v.not_stated) notStated.add(k);
      for (const d of v.documents) {
        const m = meta[batch[d.doc - 1].docIndex];
        m.kind = m.kind || d.kind; m.execution_date = m.execution_date || d.execution_date;
      }
      const place = (x, field_key, value) => {
        const part = batch[x.doc - 1];
        // A page past the end of the file that was sent is a citation we cannot trust.
        if (part.counted && x.page > part.pages) { summary.rejected++; return; }
        items.push({ field_key, value, doc_index: part.docIndex, page: x.page + part.offset, quote: x.quote, confidence: x.confidence, superseded: x.superseded });
      };
      for (const x of v.fields) place(x, x.field, x.value);
      for (const x of v.rent_steps) place(x, 'rent_step', x.value);
      for (const x of v.renewal_options) place(x, 'renewal_option', x.value);
      for (const p of batch) p.data = null;
    }

    // 6. Which value stands, is each quote on its page, store.
    const resolved = resolveSuperseded(items, meta);
    const proposals = resolved.map(p => {
      const texts = loaded[p.doc_index].texts;
      return {
        field_key: p.field_key, item_key: p.item_key, proposed_value: p.value, document_id: docs[p.doc_index].id, page: p.page,
        quote: p.quote, confidence: p.confidence, quote_check: checkQuote(p.quote, texts ? texts[p.page - 1] : null),
        superseded: p.superseded, superseded_by_index: p.superseded_by_index,
      };
    });
    const found = new Set(items.map(x => x.field_key));
    summary.not_stated = [...notStated].filter(k => !found.has(k));
    summary.proposals = proposals.length;
    summary.documents.forEach((d, i) => { d.kind = meta[i].kind; d.execution_date = meta[i].execution_date; });
    await store.saveProposals(runId, run.lease_id, proposals);
    await store.finish(runId, { status: 'done', error: null, usage: costFromUsage(calls), summary, model });
    return { status: 'done', proposals: proposals.length };
  } catch (e) {
    log('run failed', e?.message || e);
    try { return await fail(say(e)); } catch (e2) { log('could not record the failure', e2?.message || e2); return { status: 'failed', error: UNEXPECTED }; }
  }
}
