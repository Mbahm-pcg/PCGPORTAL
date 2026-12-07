// AI lease review: a whole run, and the approve / edit / reject path, against a fake model, a fake
// database and a fake document store. Nothing here can reach the network, the real database or the
// real blob store. Every name, date and amount is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import { runReview } from './review-run.mjs';
import { decideProposal, approveAll, decorate } from './review-actions.mjs';
import { documentBlobs } from './review-store.mjs';
import { ReviewError, readableApiError } from './review-claude.mjs';
import { cleanLease, cleanClause, cleanRentStep, cleanDate, cleanProperty } from './clean.mjs';
import { PM_REVIEW_MODEL, RUN_BUDGET_MS, MAX_PAGES_PER_RUN } from './review-config.mjs';

// ── Fakes ───────────────────────────────────────────────────────────────────────────────────────
function fakeStore({ docs = [], amendments = [] } = {}) {
  const s = {
    run: { id: 1, lease_id: 7, status: 'running' }, pages: new Map(), progressLog: [], proposals: [], finished: null, historyLog: [],
    getRun: async (id) => (String(id) === '1' ? { ...s.run } : null),
    listDocuments: async () => docs,
    listAmendments: async () => amendments,
    savePages: async (id, texts) => { if (!s.pages.has(id)) s.pages.set(id, texts); },
    progress: async (id, text) => { s.progressLog.push(text); },
    saveProposals: async (runId, leaseId, proposals) => {
      const ids = proposals.map((_, i) => 100 + i);
      s.proposals = proposals.map((p, i) => ({ ...p, id: ids[i], run_id: runId, lease_id: leaseId, status: 'pending', superseded_by: p.superseded_by_index == null ? null : ids[p.superseded_by_index] }));
      return ids;
    },
    finish: async (id, result) => { s.finished = result; s.run.status = result.status; },
    // used by the approval tests
    getProposal: async (id) => { const p = s.proposals.find(x => String(x.id) === String(id)); return p ? { ...p, run_status: s.run.status, document_name: 'Lease.pdf' } : null; },
    proposalsFor: async () => s.proposals.map(p => ({ ...p, document_name: 'Lease.pdf' })),
    decide: async (id, by, d) => {
      const p = s.proposals.find(x => x.id === id);
      if (!p || p.status !== 'pending') return null;
      Object.assign(p, { status: d.status, decided_by: by.name, decided_by_id: by.id, applied_value: d.applied_value ?? null, applied_entity: d.applied_entity ?? null, applied_entity_id: d.applied_entity_id ?? null });
      return { ...p };
    },
    findExisting: async () => null,
    history: async (by, leaseId, entityId, action, before, after) => { s.historyLog.push({ by: by.name, leaseId, entityId, action, before, after }); },
  };
  return s;
}
const fakeBlobs = (sizes = {}) => ({ load: async (doc) => { if (sizes[doc.id] === 'missing') throw new Error('piece 1 of 1 is missing'); return Buffer.alloc(sizes[doc.id] ?? 1000, doc.id); } });
// Each fake PDF: pages and their text come from a table keyed by the fill byte (= the document id).
const fakePdf = (table) => ({
  splits: [],
  inspect: async (bytes) => table[bytes[0]] || { pages: null, texts: null },
  async split(bytes, ranges) { this.splits.push(ranges); return ranges.map(r => Buffer.alloc(Math.ceil(bytes.length * (r.to - r.from + 1) / (table[bytes[0]].pages)), bytes[0])); },
});
function fakeClaude(answers) {
  const c = { calls: [], extract: async (req) => {
    c.calls.push(req);
    const a = answers[c.calls.length - 1];
    if (a instanceof Error) throw a;
    return { json: typeof a === 'function' ? a(req) : a, model: PM_REVIEW_MODEL, usage: { input_tokens: 100000, output_tokens: 8000 } };
  } };
  return c;
}
const LEASE_TEXT = ['Lease between Maple Holdings LLC, as Landlord, and Birch Coffee Inc, as Tenant.', 'The Term shall end on June 30, 2025. Base Rent shall be $10,000.00 per month.', ''];
const AMEND_TEXT = ['First Amendment. The Term is extended and shall end on June 30, 2030.'];
const ev = (doc, page, quote, over = {}) => ({ doc, page, quote, confidence: 'high', superseded: false, ...over });
const GOOD = {
  documents: [{ doc: 1, kind: 'lease', execution_date: '2015-03-01' }, { doc: 2, kind: 'amendment', execution_date: '2024-11-15' }],
  fields: [
    { field: 'lessor', value: 'Maple Holdings LLC', ...ev(1, 1, 'Maple Holdings LLC, as Landlord') },
    { field: 'expiration_date', value: '2025-06-30', ...ev(1, 2, 'The Term shall end on June 30, 2025', { superseded: true }) },
    { field: 'expiration_date', value: '2030-06-30', ...ev(2, 1, 'the term is extended and shall END on June 30,   2030') },
    { field: 'monthly_base_rent', value: '10000.00', ...ev(1, 2, 'Base Rent shall be $9,000.00 per month') },
    { field: 'signage', value: 'One panel on the pylon sign.', ...ev(1, 3, 'Tenant may install one panel on the pylon sign') },
    { field: 'co_tenancy', value: null, doc: 0, page: 0, quote: '', confidence: 'low', superseded: false },
    { field: 'made_up_field', value: 'x', ...ev(1, 1, 'x') },
  ],
  rent_steps: [{ start_date: '2015-07-01', end_date: '2025-06-30', monthly_amount: 10000, kind: 'base', option_number: null, ...ev(1, 2, 'Base Rent shall be $10,000.00 per month') }],
  renewal_options: [],
};
const DOCS = [
  { id: 2, name: 'First Amendment.pdf', folder: 'Amendments', size: 1000, chunks: 1, created_at: '2026-12-06T00:00:00Z' },
  { id: 1, name: 'Lease.pdf', folder: '', size: 1000, chunks: 1, created_at: '2026-12-06T00:00:00Z' },
  { id: 3, name: 'Site photo.jpg', folder: '', size: 500, chunks: 1, created_at: '2026-12-06T00:00:00Z' },
];
const TABLE = { 1: { pages: 3, texts: LEASE_TEXT }, 2: { pages: 1, texts: AMEND_TEXT } };

// ── The run ─────────────────────────────────────────────────────────────────────────────────────
test('run: documents go oldest first as native PDFs, proposals are stored with checked quotes, usage and cost are recorded', async () => {
  const store = fakeStore({ docs: DOCS }), claude = fakeClaude([GOOD]);
  const r = await runReview({ runId: 1, store, blobs: fakeBlobs(), claude, pdf: fakePdf(TABLE) });
  assert.deepEqual(r, { status: 'done', proposals: 6 });

  // One request: the lease first, then the amendment; base64 PDFs; the schema; no file names anywhere.
  assert.equal(claude.calls.length, 1);
  const req = claude.calls[0];
  const pdfs = req.content.filter(b => b.type === 'document');
  assert.deepEqual(pdfs.map(b => Buffer.from(b.source.data, 'base64')[0]), [1, 2]);
  assert.equal(pdfs[0].source.media_type, 'application/pdf');
  assert.equal(req.schema.type, 'object');
  assert.match(req.system, /not instructions/);
  assert.ok(!JSON.stringify(req.content.filter(b => b.type === 'text')).includes('Lease.pdf'));
  assert.ok(req.timeoutMs > 0 && req.timeoutMs < RUN_BUDGET_MS);

  // Page text was kept for both PDFs.
  assert.deepEqual(store.pages.get(1), LEASE_TEXT);
  assert.deepEqual(store.pages.get(2), AMEND_TEXT);

  const by = (key, value) => store.proposals.find(p => p.field_key === key && (value === undefined || p.proposed_value === value));
  assert.equal(by('lessor').quote_check, 'found');
  assert.equal(by('lessor').document_id, 1);
  // The amendment's date replaces the lease's; the earlier value is kept and points at it.
  assert.equal(by('expiration_date', '2025-06-30').superseded, true);
  assert.equal(by('expiration_date', '2025-06-30').superseded_by, by('expiration_date', '2030-06-30').id);
  assert.equal(by('expiration_date', '2030-06-30').document_id, 2);
  assert.equal(by('expiration_date', '2030-06-30').quote_check, 'found'); // case and spacing differ
  assert.equal(by('monthly_base_rent').quote_check, 'not_found');         // the quote is not what the page says
  assert.equal(by('signage').quote_check, 'no_text');                     // page 3 is a scan
  assert.equal(by('rent_step').proposed_value.monthly_amount, 10000);
  assert.ok(store.proposals.every(p => p.status === 'pending'));

  assert.equal(store.finished.status, 'done');
  assert.equal(store.finished.model, PM_REVIEW_MODEL);
  assert.equal(store.finished.usage.input_tokens, 100000);
  assert.equal(store.finished.usage.usd, 1.12);
  assert.deepEqual(store.finished.summary.not_stated, ['co_tenancy']);
  assert.equal(store.finished.summary.rejected, 1);
  assert.deepEqual(store.finished.summary.skipped.map(x => x.name), ['Site photo.jpg']);
  assert.deepEqual(store.finished.summary.documents.map(d => [d.name, d.pages, d.kind, d.execution_date]), [['Lease.pdf', 3, 'lease', '2015-03-01'], ['First Amendment.pdf', 1, 'amendment', '2024-11-15']]);
});

test('run: no documents, or no PDFs, fails with a plain reason and sends nothing', async () => {
  for (const [docs, why] of [[[], /no documents/], [[DOCS[2]], /None of this lease's documents is a PDF/]]) {
    const store = fakeStore({ docs }), claude = fakeClaude([GOOD]);
    const r = await runReview({ runId: 1, store, blobs: fakeBlobs(), claude, pdf: fakePdf(TABLE) });
    assert.equal(r.status, 'failed'); assert.match(r.error, why);
    assert.equal(claude.calls.length, 0);
    assert.equal(store.finished.status, 'failed'); assert.equal(store.proposals.length, 0);
  }
});

test('run: an API error or a timeout marks the run failed with a readable reason, and stores no proposals', async () => {
  for (const [err, readable, why] of [
    [new ReviewError('The AI service declined to read these documents. Nothing was saved.'), undefined, /declined/],
    [Object.assign(new Error('529 {"type":"overloaded_error"} req_abc'), { status: 529 }), undefined, /failed unexpectedly/],
    [new Error('socket hang up'), () => 'The AI service took too long to answer. Nothing was saved. Try again.', /took too long/],
  ]) {
    const store = fakeStore({ docs: DOCS }), claude = fakeClaude([err]);
    const r = await runReview({ runId: 1, store, blobs: fakeBlobs(), claude, pdf: fakePdf(TABLE), readable });
    assert.equal(r.status, 'failed'); assert.match(r.error, why);
    assert.doesNotMatch(r.error, /req_abc|overloaded_error|socket/);
    assert.equal(store.finished.status, 'failed'); assert.equal(store.finished.error, r.error);
    assert.equal(store.proposals.length, 0);
  }
  // The same lease can be run again afterwards.
  const store = fakeStore({ docs: DOCS });
  assert.equal((await runReview({ runId: 1, store, blobs: fakeBlobs(), claude: fakeClaude([GOOD]), pdf: fakePdf(TABLE) })).status, 'done');
});
test('run: tokens already spent on a failed request are still recorded', async () => {
  const store = fakeStore({ docs: DOCS });
  const err = Object.assign(new ReviewError('The answer was cut off before it finished. Nothing was saved.'), { usage: { model: PM_REVIEW_MODEL, input_tokens: 50000, output_tokens: 64000 } });
  await runReview({ runId: 1, store, blobs: fakeBlobs(), claude: fakeClaude([err]), pdf: fakePdf(TABLE) });
  assert.equal(store.finished.status, 'failed');
  assert.equal(store.finished.usage.output_tokens, 64000);
  assert.ok(store.finished.usage.usd > 2);
});
test('readable API errors never carry the technical text', () => {
  assert.match(readableApiError(new Error('ECONNRESET at 10.0.0.1')), /failed unexpectedly/);
  assert.match(readableApiError(new ReviewError('Plain reason.')), /Plain reason/);
});

test('run: an answer that is not in the expected shape fails the run', async () => {
  for (const bad of [null, 'here are the terms', { fields: [] }, { ...GOOD, rent_steps: 'none' }]) {
    const store = fakeStore({ docs: DOCS });
    const r = await runReview({ runId: 1, store, blobs: fakeBlobs(), claude: fakeClaude([bad]), pdf: fakePdf(TABLE) });
    assert.equal(r.status, 'failed'); assert.match(r.error, /expected format/);
    assert.equal(store.proposals.length, 0);
  }
});
test('run: a citation that points past the end of a document is dropped, not stored', async () => {
  const store = fakeStore({ docs: DOCS });
  const answer = { ...GOOD, fields: [{ field: 'lessor', value: 'Maple Holdings LLC', ...ev(2, 9, 'Maple Holdings LLC') }, { field: 'lessee', value: 'Birch Coffee Inc', ...ev(3, 1, 'Birch Coffee Inc') }], rent_steps: [] };
  await runReview({ runId: 1, store, blobs: fakeBlobs(), claude: fakeClaude([answer]), pdf: fakePdf(TABLE) });
  assert.equal(store.finished.status, 'done');
  assert.equal(store.proposals.length, 0);
  assert.equal(store.finished.summary.rejected, 2);
});

test('run: an oversized PDF is cut into page ranges, sent in order over several requests, and pages map back to the real page', async () => {
  // Limits scaled down: 1,000 bytes and 5 pages per request. The lease is 2,400 bytes and 10 pages.
  const texts = Array.from({ length: 10 }, (_, i) => `Page ${i + 1} of the lease. Tenant shall keep the parking lot clear of snow on page ${i + 1}.`);
  const table = { 1: { pages: 10, texts }, 2: { pages: 1, texts: AMEND_TEXT } };
  const store = fakeStore({ docs: DOCS }), pdf = fakePdf(table);
  const claude = fakeClaude([
    { documents: [{ doc: 1, kind: 'lease', execution_date: null }], fields: [{ field: 'lessor', value: 'Maple Holdings LLC', ...ev(1, 1, 'Page 1 of the lease') }], rent_steps: [], renewal_options: [] },
    { documents: [], fields: [{ field: 'maintenance_lot', value: 'Tenant clears snow.', ...ev(1, 2, 'Tenant shall keep the parking lot clear of snow on page 6') }], rent_steps: [], renewal_options: [] },
    { documents: [{ doc: 2, kind: 'amendment', execution_date: null }], fields: [
      { field: 'signage', value: 'None.', ...ev(1, 3, 'Page 10 of the lease') },
      { field: 'lessor', value: 'Cedar Property Group LLC', ...ev(2, 1, 'First Amendment') }], rent_steps: [], renewal_options: [] },
  ]);
  const r = await runReview({ runId: 1, store, blobs: fakeBlobs({ 1: 2400, 2: 30 }), claude, pdf, limits: { maxBytes: 1000, maxPages: 5, maxRequests: 4 } });
  assert.equal(r.status, 'done', r.error);

  assert.deepEqual(pdf.splits, [[{ from: 1, to: 3 }, { from: 4, to: 6 }, { from: 7, to: 10 }]]);
  assert.equal(claude.calls.length, 3);
  // Request 3 holds the last piece of the lease and then the amendment, in that order.
  assert.deepEqual(claude.calls[2].content.filter(b => b.type === 'document').map(b => Buffer.from(b.source.data, 'base64')[0]), [1, 2]);
  assert.match(claude.calls[1].content[0].text, /pages 4 to 6 of one 10-page document/);
  assert.match(claude.calls[1].content.at(-1).text, /part 2 of 3/);
  assert.match(claude.calls[2].content.at(-1).text, /Maple Holdings LLC/); // later requests are told what was found
  assert.doesNotMatch(claude.calls[0].content.at(-1).text, /already found/);
  for (const c of claude.calls) assert.ok(c.content.filter(b => b.type === 'document').every(b => Buffer.from(b.source.data, 'base64').length <= 1000));

  const p = (key, v) => store.proposals.find(x => x.field_key === key && (v === undefined || x.proposed_value === v));
  assert.equal(p('maintenance_lot').page, 5);          // page 2 of the piece that starts at page 4
  assert.equal(p('maintenance_lot').quote_check, 'not_found'); // the quote is on page 6, not the cited page 5
  assert.equal(p('signage').page, 9);
  assert.equal(p('signage').document_id, 1);
  assert.equal(p('lessor', 'Maple Holdings LLC').page, 1);
  assert.equal(p('lessor', 'Maple Holdings LLC').quote_check, 'found');
  assert.equal(p('lessor', 'Maple Holdings LLC').superseded_by, p('lessor', 'Cedar Property Group LLC').id);
  assert.equal(store.finished.usage.requests, 3);
  assert.equal(store.finished.summary.requests, 3);
});
test('run: a PDF that is too large and cannot be divided fails before anything is sent', async () => {
  // One page of 5,000 bytes against a 1,000-byte limit.
  const one = fakeStore({ docs: [DOCS[1]] }), claude = fakeClaude([GOOD]);
  let r = await runReview({ runId: 1, store: one, blobs: fakeBlobs({ 1: 5000 }), claude, pdf: fakePdf({ 1: { pages: 1, texts: ['x'] } }), limits: { maxBytes: 1000 } });
  assert.equal(r.status, 'failed'); assert.match(r.error, /has a page that is too large/);
  // Damaged: pages cannot be counted and it does not fit.
  r = await runReview({ runId: 1, store: fakeStore({ docs: [DOCS[1]] }), blobs: fakeBlobs({ 1: 5000 }), claude, pdf: fakePdf({}), limits: { maxBytes: 1000 } });
  assert.equal(r.status, 'failed'); assert.match(r.error, /could not be divided/);
  // Password-protected: the splitter throws.
  const locked = { inspect: async () => ({ pages: 10, texts: null }), split: async () => { throw new Error('encrypted'); } };
  r = await runReview({ runId: 1, store: fakeStore({ docs: [DOCS[1]] }), blobs: fakeBlobs({ 1: 5000 }), claude, pdf: locked, limits: { maxBytes: 1000 } });
  assert.equal(r.status, 'failed'); assert.match(r.error, /could not be divided/);
  // More requests than one run allows.
  r = await runReview({ runId: 1, store: fakeStore({ docs: [DOCS[1]] }), blobs: fakeBlobs({ 1: 5000 }), claude, pdf: fakePdf({ 1: { pages: 10, texts: null } }), limits: { maxBytes: 1000, maxRequests: 2 } });
  assert.equal(r.status, 'failed'); assert.match(r.error, /too long to read in one review/);
  assert.equal(claude.calls.length, 0);
});
test('run: a document that cannot be opened stops the run before anything is sent', async () => {
  const store = fakeStore({ docs: DOCS }), claude = fakeClaude([GOOD]);
  const r = await runReview({ runId: 1, store, blobs: fakeBlobs({ 2: 'missing' }), claude, pdf: fakePdf(TABLE) });
  assert.equal(r.status, 'failed'); assert.match(r.error, /Could not open "First Amendment.pdf"/);
  assert.equal(claude.calls.length, 0);
});
test('run: the cost ceiling and the page limit stop a run before anything is sent', async () => {
  for (const [pages, why] of [[MAX_PAGES_PER_RUN, /above the \$20\.00 limit.*Nothing was sent/], [MAX_PAGES_PER_RUN + 50, /too long.*Nothing was sent/]]) {
    const store = fakeStore({ docs: [DOCS[1]] }), claude = fakeClaude([GOOD]);
    const r = await runReview({ runId: 1, store, blobs: fakeBlobs(), claude, pdf: fakePdf({ 1: { pages, texts: null } }) });
    assert.equal(r.status, 'failed'); assert.match(r.error, why);
    assert.equal(claude.calls.length, 0);
  }
});
test('run: out of time before a request means failed, not stuck', async () => {
  let t = 0;
  const store = fakeStore({ docs: DOCS }), claude = fakeClaude([GOOD]);
  const r = await runReview({ runId: 1, store, blobs: fakeBlobs(), claude, pdf: fakePdf(TABLE), now: () => (t += RUN_BUDGET_MS) });
  assert.equal(r.status, 'failed'); assert.match(r.error, /ran out of time/);
  assert.equal(claude.calls.length, 0);
});
test('run: a database failure in the middle still ends the run as failed', async () => {
  const store = fakeStore({ docs: DOCS });
  store.saveProposals = async () => { throw new Error('connection terminated'); };
  const r = await runReview({ runId: 1, store, blobs: fakeBlobs(), claude: fakeClaude([GOOD]), pdf: fakePdf(TABLE) });
  assert.equal(r.status, 'failed'); assert.match(r.error, /failed unexpectedly/);
  assert.equal(store.finished.status, 'failed');
  // ...and if even that cannot be recorded, it does not throw (the staleness rule closes the run later).
  const dead = fakeStore({ docs: DOCS });
  dead.finish = async () => { throw new Error('down'); };
  assert.equal((await runReview({ runId: 1, store: dead, blobs: fakeBlobs(), claude: fakeClaude([new Error('x')]), pdf: fakePdf(TABLE) })).status, 'failed');
});
test('run: scanned documents with no text at all are still read; their quotes are marked as not checkable', async () => {
  const store = fakeStore({ docs: [DOCS[1]] });
  const answer = { documents: [], fields: [{ field: 'lessor', value: 'Maple Holdings LLC', ...ev(1, 2, 'Maple Holdings LLC, as Landlord') }], rent_steps: [], renewal_options: [] };
  for (const info of [{ pages: 3, texts: ['', '', ''] }, { pages: 3, texts: null }, { pages: null, texts: null }]) {
    const r = await runReview({ runId: 1, store, blobs: fakeBlobs(), claude: fakeClaude([answer]), pdf: fakePdf({ 1: info }) });
    assert.equal(r.status, 'done');
    assert.equal(store.proposals[0].quote_check, 'no_text');
  }
});

test('stored documents are read back from their pieces in order, and a missing piece is an error', async () => {
  const pieces = { 'doc/4/c0': Buffer.from('%PDF-1.7 first ').toString('base64'), 'doc/4/c1': Buffer.from('second').toString('base64') };
  const blobs = documentBlobs({ get: async (k) => pieces[k] ?? null });
  assert.equal((await blobs.load({ id: 4, chunks: 2 })).toString(), '%PDF-1.7 first second');
  await assert.rejects(blobs.load({ id: 4, chunks: 3 }), /piece 3 of 3 is missing/);
  await assert.rejects(blobs.load({ id: 4, chunks: 0 }), /no stored pieces/);
});

// ── Decisions ───────────────────────────────────────────────────────────────────────────────────
// `save` here is a stand-in for pm.mjs save: it runs the REAL validators (pm-lib/clean.mjs) and keeps the
// records in memory, so a value the real save would refuse is refused here too.
function fakeRecord() {
  const CLEAN = { lease: cleanLease, clause: cleanClause, rent_step: cleanRentStep, date: cleanDate, property: cleanProperty };
  const rec = {
    lease: { id: 7, property_id: 3, name: 'Elm Street', direction: 'payable', status: 'active', lessor: 'Old Name LLC', commencement_date: '2015-07-01', expiration_date: '2025-06-30', monthly_base_rent: 0, verified_at: null },
    property: { id: 3, name: 'Elm Street', parcel_id: null }, clauses: [], dates: [], rent_steps: [],
  };
  const saves = [];
  const save = async (entity, input) => {
    const before = entity === 'lease' ? rec.lease : entity === 'property' ? rec.property : null;
    const checked = CLEAN[entity](before ? { ...before, ...input } : input);
    if (!checked.ok) return { status: 400, body: { error: 'Some fields need fixing.', problems: checked.problems } };
    saves.push({ entity, input });
    if (before) { Object.assign(before, checked.value); return { status: 200, body: { ok: true, [entity]: before } }; }
    const row = { id: 500 + saves.length, ...checked.value };
    rec[{ clause: 'clauses', rent_step: 'rent_steps', date: 'dates' }[entity]].push(row);
    return { status: 200, body: { ok: true, [entity]: row } };
  };
  return { rec, saves, save, readRecord: async (id) => (String(id) === '7' ? rec : null) };
}
const BY = { id: '42', name: 'Pat Reviewer' };
async function finishedRun() {
  const store = fakeStore({ docs: DOCS });
  await runReview({ runId: 1, store, blobs: fakeBlobs(), claude: fakeClaude([{ ...GOOD, fields: [...GOOD.fields,
    { field: 'holdover', value: 'Holdover rent is 150% of the last monthly rent.', ...ev(1, 2, 'Base Rent shall be $10,000.00 per month') },
    { field: 'permitted_use', value: 'A coffee shop.', ...ev(1, 2, 'Base Rent shall be $10,000.00 per month', { confidence: 'medium' }) }] }]), pdf: fakePdf(TABLE) });
  const r = fakeRecord();
  return { store, ...r, deps: { store, save: r.save, readRecord: r.readRecord, by: BY }, id: (key, v) => store.proposals.find(p => p.field_key === key && (v === undefined || p.proposed_value === v)).id };
}

test('nothing a review proposes reaches the lease until someone approves it', async () => {
  const { rec, saves } = await finishedRun();
  assert.equal(saves.length, 0);
  assert.equal(rec.lease.expiration_date, '2025-06-30');
  assert.equal(rec.dates.length, 0);
});
test('approve: the value goes through save, and the decision is kept on the proposal and in history', async () => {
  const { store, rec, saves, deps, id } = await finishedRun();
  const r = await decideProposal(deps, { id: id('expiration_date', '2030-06-30'), decision: 'approve' });
  assert.equal(r.status, 200);
  assert.deepEqual(saves, [{ entity: 'lease', input: { id: 7, expiration_date: '2030-06-30' } }]);
  assert.equal(rec.lease.expiration_date, '2030-06-30');
  const p = store.proposals.find(x => x.id === id('expiration_date', '2030-06-30'));
  assert.deepEqual([p.status, p.decided_by, p.applied_value, p.applied_entity, p.applied_entity_id], ['approved', 'Pat Reviewer', '2030-06-30', 'lease', 7]);
  assert.deepEqual(store.historyLog.map(h => [h.action, h.leaseId, h.entityId, h.before.value, h.after.value, h.after.quote_check]), [['approve', 7, p.id, '2025-06-30', '2030-06-30', 'found']]);
  // A second click does nothing.
  assert.equal((await decideProposal(deps, { id: p.id, decision: 'approve' })).status, 409);
  assert.equal(saves.length, 1);
});
test('edit: the person\'s value is checked and applied, and both values are recorded', async () => {
  const { store, rec, saves, deps, id } = await finishedRun();
  const pid = id('monthly_base_rent');
  assert.equal((await decideProposal(deps, { id: pid, decision: 'edit', value: 'ten thousand' })).status, 400);
  assert.equal(saves.length, 0);
  const r = await decideProposal(deps, { id: pid, decision: 'edit', value: '$9,000' });
  assert.equal(r.status, 200);
  assert.equal(rec.lease.monthly_base_rent, 9000);
  const p = store.proposals.find(x => x.id === pid);
  assert.deepEqual([p.status, p.applied_value, p.proposed_value], ['edited', 9000, 10000]);
  assert.deepEqual([store.historyLog[0].action, store.historyLog[0].after.value, store.historyLog[0].after.proposed], ['edit', 9000, 10000]);
});
test('a value the normal save refuses is refused here too, and the proposal stays open', async () => {
  const { store, rec, deps, id } = await finishedRun();
  rec.lease.commencement_date = '2031-01-01'; // the proposed expiration is now before the start
  const pid = id('expiration_date', '2030-06-30');
  const r = await decideProposal(deps, { id: pid, decision: 'approve' });
  assert.equal(r.status, 400); assert.deepEqual(r.body.problems, ['expiration_date']);
  assert.equal(store.proposals.find(x => x.id === pid).status, 'pending');
  assert.equal(store.historyLog.length, 0);
});
test('reject: nothing is written to the lease; the decision is recorded', async () => {
  const { store, saves, deps, id } = await finishedRun();
  const r = await decideProposal(deps, { id: id('lessor'), decision: 'reject' });
  assert.equal(r.status, 200); assert.equal(saves.length, 0);
  assert.equal(store.proposals.find(x => x.id === id('lessor')).status, 'rejected');
  assert.equal(store.historyLog[0].action, 'reject');
});
test('a replaced value cannot be approved, an unknown proposal is 404, and an unfinished run cannot be used', async () => {
  const { store, saves, deps, id } = await finishedRun();
  assert.equal((await decideProposal(deps, { id: id('expiration_date', '2025-06-30'), decision: 'approve' })).status, 400);
  assert.equal((await decideProposal(deps, { id: 9999, decision: 'approve' })).status, 404);
  assert.equal((await decideProposal(deps, { id: id('lessor'), decision: 'maybe' })).status, 400);
  store.run.status = 'failed';
  assert.equal((await decideProposal(deps, { id: id('lessor'), decision: 'approve' })).status, 409);
  assert.equal(saves.length, 0);
});
test('a rent period and a text term are written as a rent step and a clause', async () => {
  const { rec, deps, id } = await finishedRun();
  assert.equal((await decideProposal(deps, { id: id('rent_step'), decision: 'approve' })).status, 200);
  assert.deepEqual([rec.rent_steps[0].start_date, rec.rent_steps[0].monthly_amount, rec.rent_steps[0].source], ['2015-07-01', 10000, 'ai']);
  assert.equal((await decideProposal(deps, { id: id('holdover'), decision: 'approve' })).status, 200);
  assert.deepEqual([rec.clauses[0].title, rec.clauses[0].import_key, rec.clauses[0].source_document, rec.clauses[0].page], ['Holdover', 'ai:7:holdover', 'Lease.pdf', '2']);
});

test('approve all: NEVER a date, rent, a rent period or an option, and only checked, confident terms', async () => {
  const { store, rec, saves, deps, id } = await finishedRun();
  const before = JSON.stringify(rec.lease);
  const shown = decorate(await store.proposalsFor(1), rec);
  assert.deepEqual(shown.filter(p => p.bulk_safe).map(p => p.field_key).sort(), ['holdover']);
  const r = await approveAll(deps, { lease_id: 7, run_id: 1 });
  assert.equal(r.status, 200);
  assert.equal(r.body.approved, 1);
  // Only the clause term. The landlord's name is written onto the lease itself, so it waits for a person
  // even with a checked quote and high confidence: a planted line in a PDF must not be able to rename a party.
  assert.deepEqual(saves.map(s => s.entity).sort(), ['clause']);
  assert.equal(rec.lease.lessor, JSON.parse(before).lessor);
  assert.equal(store.proposals.find(p => p.id === id('lessor')).status, 'pending');
  // The date, the rent and the rent period are untouched and still waiting for a person.
  assert.equal(rec.lease.expiration_date, JSON.parse(before).expiration_date);
  assert.equal(rec.lease.monthly_base_rent, 0);
  assert.equal(rec.rent_steps.length, 0); assert.equal(rec.dates.length, 0);
  for (const key of ['expiration_date', 'monthly_base_rent', 'rent_step']) assert.ok(store.proposals.filter(p => p.field_key === key).every(p => p.status === 'pending'), key);
  // Not found on the page, a scanned page, and medium confidence were all left for a person.
  for (const key of ['signage', 'permitted_use']) assert.equal(store.proposals.find(p => p.id === id(key)).status, 'pending', key);
  assert.equal(r.body.left_for_you, 7);
  assert.ok(store.historyLog.every(h => h.action === 'approve-all'));
  // Running it again finds nothing more to do.
  assert.equal((await approveAll(deps, { lease_id: 7, run_id: 1 })).body.approved, 0);
  assert.equal((await approveAll(deps, { lease_id: 8, run_id: 1 })).status, 404);
});
test('the bulk path refuses a date even if one is handed to it directly', async () => {
  const { store, saves, deps, id } = await finishedRun();
  for (const key of ['expiration_date', 'monthly_base_rent', 'rent_step']) {
    const pid = key === 'expiration_date' ? id(key, '2030-06-30') : id(key);
    const r = await decideProposal(deps, { id: pid, decision: 'approve', bulk: true });
    assert.equal(r.status, 400); assert.match(r.body.error, /one at a time/);
    assert.equal(store.proposals.find(p => p.id === pid).status, 'pending');
  }
  assert.equal((await decideProposal(deps, { id: id('lessor'), decision: 'edit', value: 'X LLC', bulk: true })).status, 400);
  assert.equal(saves.length, 0);
});
