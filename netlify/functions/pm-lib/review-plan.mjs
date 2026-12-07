// @ts-check
// Property Management · AI lease review: the rules. Quote checking, document order, how documents
// are divided into requests, which value replaces which, what "approve all" may touch, and where an
// approved value is written. Pure: no I/O.
import { isoDate } from './clean.mjs';
import { fieldDef, groupLabel, FIELDS } from './review-fields.mjs';
import { MAX_REQUEST_BYTES, MAX_PAGES_PER_REQUEST } from './review-config.mjs';

// ── Quote check ─────────────────────────────────────────────────────────────────────────────────
/** Letters and digits only, lower case: spacing, line breaks, case, hyphens and punctuation never matter. */
export const normalizeText = (s) => String(s ?? '').normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const MIN_QUOTE = 8;       // shorter than this would "match" almost any page
const MIN_PAGE_TEXT = 20;  // less than this on a page = an image with no text behind it

/**
 * Does the quote appear on the cited page?
 * @param {string} quote
 * @param {string|null|undefined} pageText  text of the cited page; null/undefined = we have no text for it
 * @returns {'found' | 'not_found' | 'no_text'}  no_text = a scanned page, which cannot be checked
 */
export function checkQuote(quote, pageText) {
  const page = normalizeText(pageText);
  if (page.length < MIN_PAGE_TEXT) return 'no_text';
  const q = normalizeText(quote);
  if (q.length < MIN_QUOTE) return 'not_found';
  return page.includes(q) ? 'found' : 'not_found';
}

// ── Document order: oldest first ────────────────────────────────────────────────────────────────
const LATER = /amend|addend|modif|extension|extend|renewal|assign|estoppel|supplement|rider|consent|snda|notice|letter/i;
const ORDINALS = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth'];
export const isPdf = (doc) => /\.pdf$/i.test(String(doc?.name || ''));

/** A date written in a file name (2021-03-15, 3-15-2021, 03.15.2021) → 'YYYY-MM-DD', else null. */
export function dateFromName(name) {
  const s = String(name || '');
  let m = /(?<!\d)(\d{4})[-_.](\d{1,2})[-_.](\d{1,2})(?!\d)/.exec(s);
  if (m) return isoDate(`${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`);
  m = /(?<!\d)(\d{1,2})[-_.](\d{1,2})[-_.](\d{4})(?!\d)/.exec(s);
  return m ? isoDate(`${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`) : null;
}
function ordinalOf(name) {
  const s = String(name || '').toLowerCase();
  const word = ORDINALS.findIndex(w => s.includes(w));
  if (word >= 0) return word + 1;
  const m = /(?:^|[^a-z0-9])(\d{1,2})(?:st|nd|rd|th)(?![a-z0-9])/.exec(s) || /(?:amendment|addendum|modification|extension)\s*(?:no\.?|#)?\s*(\d{1,2})(?!\d)/.exec(s);
  return m ? Number(m[1]) : null;
}
/**
 * Oldest to newest, as well as names and folders can tell: the lease itself, then amendments and
 * other later papers in numbered then dated order, then by when they were stored. The model is also
 * asked for each document's own date, and `resolveSuperseded` goes by those when every document has one.
 * @param {{ id: any, name?: string, folder?: string, created_at?: string }[]} docs
 * @param {{ document_id?: any, execution_date?: string|null }[]} [amendments]
 */
export function orderDocuments(docs, amendments = []) {
  const amended = new Map((amendments || []).filter(a => a?.document_id != null && a.execution_date).map(a => [String(a.document_id), isoDate(String(a.execution_date))]));
  const keyed = (docs || []).map(d => {
    const label = `${d.folder || ''} ${d.name || ''}`;
    const linked = amended.get(String(d.id)) || null;
    return {
      d, later: linked || LATER.test(label) ? 1 : 0, ordinal: ordinalOf(d.name) ?? 999,
      date: linked || dateFromName(d.name) || '9999-12-31', stored: String(d.created_at || ''), id: Number(d.id) || 0,
    };
  });
  keyed.sort((a, b) => a.later - b.later || a.ordinal - b.ordinal || a.date.localeCompare(b.date) || a.stored.localeCompare(b.stored) || a.id - b.id);
  return keyed.map(k => k.d);
}

// ── Dividing documents into requests ────────────────────────────────────────────────────────────
/**
 * Page ranges to cut one PDF into `count` pieces of near-equal length. → [{ from, to }] (1-based, inclusive)
 */
export function pageRanges(pages, count) {
  const n = Math.max(1, Math.min(count, pages));
  const out = [];
  for (let i = 0; i < n; i++) {
    const from = Math.floor((i * pages) / n) + 1, to = Math.floor(((i + 1) * pages) / n);
    if (to >= from) out.push({ from, to });
  }
  return out;
}
/** How many pieces a PDF must be cut into to fit the limits, going by size and page count alone. 1 = as it is. */
export function piecesNeeded(bytes, pages, limits = {}) {
  const maxBytes = limits.maxBytes ?? MAX_REQUEST_BYTES, maxPages = limits.maxPages ?? MAX_PAGES_PER_REQUEST;
  return Math.max(1, Math.ceil(bytes / maxBytes), Math.ceil((pages || 1) / maxPages));
}
/**
 * Fill requests in order, never reordering: a request closes when the next piece would push it past
 * the size or page limit.
 * @param {{ bytes: number, pages: number }[]} parts
 * @returns {any[][]}
 */
export function packBatches(parts, limits = {}) {
  const maxBytes = limits.maxBytes ?? MAX_REQUEST_BYTES, maxPages = limits.maxPages ?? MAX_PAGES_PER_REQUEST;
  const batches = [];
  let cur = [], bytes = 0, pages = 0;
  for (const p of parts) {
    if (cur.length && (bytes + p.bytes > maxBytes || pages + p.pages > maxPages)) { batches.push(cur); cur = []; bytes = 0; pages = 0; }
    cur.push(p); bytes += p.bytes; pages += p.pages;
  }
  if (cur.length) batches.push(cur);
  return batches;
}

// ── Which value replaces which ──────────────────────────────────────────────────────────────────
/**
 * Rank of each document, oldest = 0. The order they were sent in, unless the model read a date in
 * every one of them, in which case the documents' own dates decide.
 * @param {{ execution_date?: string|null }[]} docs  in the order they were sent
 */
export function docRanks(docs) {
  const idx = docs.map((_, i) => i);
  if (docs.length && docs.every(d => d && d.execution_date)) idx.sort((a, b) => String(docs[a].execution_date).localeCompare(String(docs[b].execution_date)) || a - b);
  const rank = new Array(docs.length);
  idx.forEach((docIndex, r) => { rank[docIndex] = r; });
  return rank;
}
/** What makes two proposals "the same term": the field, or for list items the period / option they describe. */
export function itemKey(p) {
  if (p.field_key === 'rent_step') return `rent_step:${p.value.start_date}:${p.value.kind}`;
  if (p.field_key === 'renewal_option') return `renewal_option:${p.value.option_number}`;
  return p.field_key;
}
/**
 * Spec point 5: later documents win, and the value they replace is kept and marked.
 * Within one term the value from the newest document stands (unless the model marked even that one
 * as replaced, for example a clause a later amendment deletes); every other one is superseded and
 * points at it.
 * @param {{ field_key: string, value: any, doc_index: number, superseded?: boolean }[]} items  doc_index = position in `docs`
 * @param {{ execution_date?: string|null }[]} docs
 * @returns the same items with item_key, superseded and superseded_by_index (index into the returned array, or null)
 */
export function resolveSuperseded(items, docs) {
  const rank = docRanks(docs);
  const out = items.map(p => ({ ...p, item_key: itemKey(p), superseded: !!p.superseded, superseded_by_index: null }));
  const groups = new Map();
  out.forEach((p, i) => { if (!groups.has(p.item_key)) groups.set(p.item_key, []); groups.get(p.item_key).push(i); });
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    // Newest document first; inside one document a value not marked as replaced beats one that is.
    const sorted = [...members].sort((a, b) => (rank[out[b].doc_index] ?? -1) - (rank[out[a].doc_index] ?? -1) || Number(out[a].superseded) - Number(out[b].superseded) || a - b);
    const winner = sorted[0];
    // The newest value keeps the model's own mark: a term a later document deletes outright has no successor.
    for (const i of sorted.slice(1)) { out[i].superseded = true; out[i].superseded_by_index = winner; }
  }
  return out;
}

// ── Approvals ───────────────────────────────────────────────────────────────────────────────────
/**
 * Spec point 7. Dates, rent, money and options: one at a time, by a person, never in bulk.
 * So is anything written onto the lease or property record itself (landlord, tenant, suite, square
 * feet, owner, parcel…). A document is untrusted input: text planted in a PDF could steer the model
 * into proposing a wrong party with a genuine quote from elsewhere on the page, and the quote check
 * only proves the quote exists, not that it supports the value. Only terms that are filed as their
 * own clause rows (new, labelled as AI-read, changing nothing else) may go through "approve all".
 */
export function isManualOnly(fieldKey) {
  const def = fieldDef(fieldKey);
  return !def || def.manual === true || def.to !== 'clause';
}
/**
 * May "approve all" take this proposal? → null when it may, otherwise the reason it is left for a person.
 * @param {{ field_key: string, status?: string, superseded?: boolean, quote_check?: string, confidence?: string, differs?: boolean }} p
 */
export function bulkBlockReason(p) {
  if (!p || p.status !== 'pending') return 'already decided';
  if (isManualOnly(p.field_key)) return 'names, dates, rent and options are approved one at a time';
  if (p.superseded) return 'replaced by a later document';
  if (p.quote_check !== 'found') return p.quote_check === 'no_text' ? 'scanned page, the quote could not be checked' : 'the quote was not found on the page';
  if (p.confidence !== 'high') return 'confidence is not high';
  if (p.differs === false) return 'already matches the record';
  return null;
}

const CLAUSE_KEY = (leaseId, key) => `ai:${leaseId}:${key}`;
const optionText = (o) => [
  o.term_months ? `Term: ${o.term_months} months.` : null,
  o.notice_method ? `Notice: ${o.notice_method}` : null,
  o.rent_terms ? `Rent: ${o.rent_terms}` : null,
].filter(Boolean).join(' ') || null;

/**
 * Where an approved value goes. → { entity, find, input } for pm.mjs `save`, the same path a manual
 * edit takes. `find` says how to look for a record to update instead of adding a second one.
 * @param {{ field_key: string }} proposal
 * @param {any} value  the typed value being applied (the proposed one, or a person's edit)
 * @param {{ lease: any, source?: { document?: string|null, page?: number|null } }} ctx
 */
export function applyPlan(proposal, value, { lease, source = {} }) {
  const def = fieldDef(proposal.field_key);
  if (!def) return null;
  const leaseId = lease.id;
  if (def.to === 'rent_step') return {
    entity: 'rent_step', find: { by: 'rent_step', start_date: value.start_date, kind: value.kind },
    input: { lease_id: leaseId, start_date: value.start_date, end_date: value.end_date, monthly_amount: value.monthly_amount, kind: value.kind, option_number: value.option_number, source: 'ai' },
  };
  if (def.to === 'renewal_option') {
    const key = CLAUSE_KEY(leaseId, `renewal_option:${value.option_number}`);
    const title = `Renewal option ${value.option_number}`;
    // With a notice date it belongs on the Dates tab (and can warn people); without one it is only a term to read.
    if (value.notice_start || value.notice_end) return {
      entity: 'date', find: { by: 'import_key', import_key: key },
      input: { lease_id: leaseId, type: title, description: optionText(value), notice_start: value.notice_start, notice_end: value.notice_end, import_key: key },
    };
    return { entity: 'clause', find: { by: 'import_key', import_key: key },
      input: { lease_id: leaseId, type: groupLabel('options'), title, body: optionText(value) || title, source_document: source.document || null, page: source.page ? String(source.page) : null, import_key: key } };
  }
  const [kind, target] = String(def.to).split(':');
  if (kind === 'lease') return { entity: 'lease', find: { by: 'id', id: leaseId }, input: { id: leaseId, [target]: value } };
  if (kind === 'property') return { entity: 'property', find: { by: 'id', id: lease.property_id }, input: { id: lease.property_id, [target]: value } };
  const key = CLAUSE_KEY(leaseId, def.key);
  if (kind === 'date') return { entity: 'date', find: { by: 'import_key', import_key: key }, input: { lease_id: leaseId, type: target, effective_date: value, import_key: key } };
  return { entity: 'clause', find: { by: 'import_key', import_key: key },
    input: { lease_id: leaseId, type: groupLabel(def.group), title: def.label, body: String(value), source_document: source.document || null, page: source.page ? String(source.page) : null, import_key: key } };
}

const sameValue = (a, b) => {
  if (a === null || a === undefined || a === '') return b === null || b === undefined || b === '';
  if (typeof a === 'number' || typeof b === 'number') return Number(a) === Number(b);
  return String(a).trim() === String(b ?? '').trim();
};
/**
 * What the record holds today for the term a proposal is about, and whether the proposal changes it.
 * @param {{ field_key: string, proposed_value: any }} p
 * @param {{ lease: any, property?: any, clauses?: any[], dates?: any[], rent_steps?: any[] }} rec
 * @returns {{ current: any, differs: boolean }}
 */
export function currentValue(p, rec) {
  const def = fieldDef(p.field_key);
  const v = p.proposed_value;
  if (!def || v === null || v === undefined) return { current: null, differs: false };
  const lease = rec.lease || {};
  const byKey = (rows, key) => (rows || []).find(r => r.import_key === key) || null;
  if (def.to === 'rent_step') {
    const hit = (rec.rent_steps || []).find(s => s.start_date === v.start_date && s.kind === v.kind) || null;
    const current = hit && { start_date: hit.start_date, end_date: hit.end_date ?? null, monthly_amount: hit.monthly_amount, kind: hit.kind, option_number: hit.option_number ?? null };
    return { current, differs: !current || ['end_date', 'monthly_amount', 'option_number'].some(k => !sameValue(current[k], v[k])) };
  }
  if (def.to === 'renewal_option') {
    const key = CLAUSE_KEY(lease.id, `renewal_option:${v.option_number}`);
    const date = byKey(rec.dates, key), clause = byKey(rec.clauses, key);
    if (date) return { current: { option_number: v.option_number, notice_start: date.notice_start ?? null, notice_end: date.notice_end ?? null, description: date.description ?? null },
      differs: !sameValue(date.notice_start, v.notice_start) || !sameValue(date.notice_end, v.notice_end) || !sameValue(date.description, optionText(v)) };
    if (clause) return { current: { option_number: v.option_number, description: clause.body }, differs: !!(v.notice_start || v.notice_end) || !sameValue(clause.body, optionText(v) || `Renewal option ${v.option_number}`) };
    return { current: null, differs: true };
  }
  const [kind, target] = String(def.to).split(':');
  let current = null;
  if (kind === 'lease') current = lease[target] ?? null;
  else if (kind === 'property') current = rec.property?.[target] ?? null;
  else if (kind === 'date') current = byKey(rec.dates, CLAUSE_KEY(lease.id, def.key))?.effective_date ?? null;
  else current = byKey(rec.clauses, CLAUSE_KEY(lease.id, def.key))?.body ?? null;
  return { current, differs: !sameValue(current, v) };
}

/** Field keys in the order the screen shows them. */
export const FIELD_ORDER = [...FIELDS.map(f => f.key), 'rent_step', 'renewal_option'];
