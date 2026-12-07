// @ts-check
// pm-lib/search.mjs — Property Management: the one search box (phase 3).
// Looks in lease and property names, addresses, store numbers, landlord and tenant, contacts and
// clause text. Two ways of matching, either one is enough:
//   • every word typed appears somewhere in the record, as part of a word ("acme 3459" finds store 345986);
//   • Postgres full-text search, which also understands word endings ("renewing" finds "renewal").
// The reply is a list of groups, each a list of results of one shape, so another group (document
// text, once its page table exists) is one more query and one more entry in `groups`:
//   { key, lease_id, title, subtitle, snippet?: [{ t, hit }], open: { tab, clause_id? } }
// Words typed by the user only ever travel as query parameters.

export const MIN_QUERY = 2;
const MAX_WORDS = 8;
const LIMITS = { leases: 30, contacts: 60, clauses: 40 };

/** The words to look for: lower case, punctuation at either end removed, at most 8. */
export function searchWords(q) {
  const out = [];
  for (const raw of String(q ?? '').toLowerCase().split(/\s+/)) {
    const w = raw.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '').slice(0, 60);
    if (w && !out.includes(w)) out.push(w);
    if (out.length === MAX_WORDS) break;
  }
  return out;
}
/** The search text as it is used: trimmed, single-spaced, at most 200 characters. '' = too short to search. */
export function cleanQuery(q) {
  const s = typeof q === 'string' ? q.replace(/\s+/g, ' ').trim().slice(0, 200) : '';
  return s.length >= MIN_QUERY && searchWords(s).length ? s : '';
}
/** Makes a word safe inside an ILIKE pattern: % and _ mean themselves. */
export const likeEscape = (w) => String(w).replace(/[\\%_]/g, '\\$&');

/**
 * A short piece of `text` around the first word found, cut on word boundaries, as parts:
 * [{ t: 'the tenant may ', hit: false }, { t: 'assign', hit: true }, …]. null when no word is in the text.
 */
export function snippet(text, words, radius = 110) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  const list = (words || []).filter(Boolean);
  if (!s || !list.length) return null;
  const low = s.toLowerCase();
  let first = -1;
  for (const w of list) { const i = low.indexOf(w); if (i !== -1 && (first === -1 || i < first)) first = i; }
  if (first === -1) return null;
  let from = Math.max(0, first - radius), to = Math.min(s.length, first + radius);
  if (from > 0) { const sp = s.indexOf(' ', from); if (sp !== -1 && sp < first) from = sp + 1; }
  if (to < s.length) { const sp = s.lastIndexOf(' ', to); if (sp > first) to = sp; }
  const piece = s.slice(from, to), lowPiece = piece.toLowerCase();
  // Mark every place any word appears; overlapping marks merge.
  const marks = [];
  for (const w of list) for (let i = lowPiece.indexOf(w); i !== -1; i = lowPiece.indexOf(w, i + w.length)) marks.push([i, i + w.length]);
  marks.sort((a, b) => a[0] - b[0]);
  const spans = [];
  for (const [a, b] of marks) {
    const last = spans[spans.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b); else spans.push([a, b]);
  }
  const parts = [];
  let at = 0;
  const push = (t, hit) => { if (t) parts.push({ t, hit }); };
  for (const [a, b] of spans) {
    push(piece.slice(at, a), false);
    push(piece.slice(a, b), true);
    at = b;
  }
  push(piece.slice(at), false);
  if (from > 0) parts.unshift({ t: '… ', hit: false });
  if (to < s.length) parts.push({ t: ' …', hit: false });
  return parts;
}

const START = '<<<', STOP = '>>>';
/** Postgres ts_headline text ('the <<<renewal>>> term') → the same parts shape; null when nothing is marked. */
export function headlineParts(h) {
  const s = String(h ?? '');
  if (!s.includes(START)) return null;
  const parts = [];
  for (const chunk of s.split(START)) {
    const end = chunk.indexOf(STOP);
    if (parts.length === 0 && end === -1) { if (chunk) parts.push({ t: chunk, hit: false }); continue; }
    if (end === -1) { parts.push({ t: chunk, hit: false }); continue; }
    if (end > 0) parts.push({ t: chunk.slice(0, end), hit: true });
    if (chunk.length > end + STOP.length) parts.push({ t: chunk.slice(end + STOP.length), hit: false });
  }
  return parts.some(p => p.hit) ? parts : null;
}

// $1 = the words as a JSON array of ILIKE-escaped text, $2 = the search text as typed.
const everyWord = (hay) => `NOT EXISTS (SELECT 1 FROM jsonb_array_elements_text($1::jsonb) AS w(word) WHERE ${hay} NOT ILIKE '%' || w.word || '%')`;

const LEASE_HAY = `concat_ws(' ', l.name, l.suite, l.lessor, l.lessee, p.name, p.address, p.city, p.state, p.zip, p.pc_number)`;
export const SEARCH_LEASES_SQL = `
  SELECT jsonb_build_object('lease_id', l.id, 'name', l.name, 'direction', l.direction, 'status', l.status, 'lessor', l.lessor,
    'lessee', l.lessee, 'property_name', p.name, 'address', p.address, 'city', p.city, 'state', p.state, 'pc_number', p.pc_number) AS r
  FROM pm_leases l JOIN pm_properties p ON p.id = l.property_id
  WHERE l.deleted_at IS NULL
    AND (${everyWord(LEASE_HAY)} OR to_tsvector('simple', ${LEASE_HAY}) @@ websearch_to_tsquery('simple', $2))
  ORDER BY lower(l.name), l.id LIMIT ${LIMITS.leases + 1}`;

const CONTACT_HAY = `concat_ws(' ', c.first_name, c.last_name, c.company, c.email)`;
export const SEARCH_CONTACTS_SQL = `
  SELECT jsonb_build_object('contact_id', c.id, 'first_name', c.first_name, 'last_name', c.last_name, 'company', c.company,
    'email', c.email, 'role', lc.role, 'lease_id', l.id, 'lease_name', l.name) AS r
  FROM pm_contacts c JOIN pm_lease_contacts lc ON lc.contact_id = c.id
  JOIN pm_leases l ON l.id = lc.lease_id
  WHERE l.deleted_at IS NULL
    AND (${everyWord(CONTACT_HAY)} OR to_tsvector('simple', ${CONTACT_HAY}) @@ websearch_to_tsquery('simple', $2))
  ORDER BY lower(concat_ws(' ', c.company, c.last_name, c.first_name)), c.id, lower(l.name), l.id LIMIT ${LIMITS.contacts + 1}`;

// The same expression as the pm_clauses_fts index in schema.mjs, so the full-text half can use it.
export const CLAUSE_TSV = `to_tsvector('english', coalesce(c.title, '') || ' ' || coalesce(c.summary, '') || ' ' || coalesce(c.body, ''))`;
const CLAUSE_HAY = `concat_ws(' ', c.title, c.summary, c.body)`;
export const SEARCH_CLAUSES_SQL = `
  SELECT jsonb_build_object('clause_id', c.id, 'lease_id', l.id, 'lease_name', l.name, 'type', c.type, 'section', c.section,
    'title', c.title, 'summary', c.summary, 'body', c.body,
    'headline', ts_headline('english', ${CLAUSE_HAY}, websearch_to_tsquery('english', $2), 'StartSel=${START}, StopSel=${STOP}, MaxWords=34, MinWords=14, MaxFragments=1')) AS r
  FROM pm_clauses c JOIN pm_leases l ON l.id = c.lease_id
  WHERE l.deleted_at IS NULL
    AND (${CLAUSE_TSV} @@ websearch_to_tsquery('english', $2) OR ${everyWord(CLAUSE_HAY)})
  ORDER BY ts_rank(${CLAUSE_TSV}, websearch_to_tsquery('english', $2)) DESC, lower(l.name), c.id LIMIT ${LIMITS.clauses + 1}`;

const join = (list, sep = ' · ') => list.filter(Boolean).join(sep);
const ROLE_LABELS = { landlord: 'Landlord', tenant: 'Tenant', property_manager: 'Property manager', broker: 'Broker', attorney: 'Attorney', other: 'Contact' };

/** One lease row → a result. */
export function leaseResult(r) {
  const paysUs = r.direction === 'receivable';
  const other = paysUs ? r.lessee : r.lessor;
  return {
    key: `lease-${r.lease_id}`, lease_id: r.lease_id, title: r.name,
    subtitle: join([paysUs ? 'Pays us' : 'We pay', other && `${paysUs ? 'Tenant' : 'Landlord'}: ${other}`, join([r.address, r.city, r.state], ', '),
      r.pc_number && `Store ${r.pc_number}`, r.status && r.status !== 'active' && r.status]),
    open: { tab: 'Summary' },
  };
}
/** One contact-on-a-lease row → a result. */
export function contactResult(r) {
  const person = join([r.first_name, r.last_name], ' ');
  return {
    key: `contact-${r.contact_id}-${r.lease_id}`, lease_id: r.lease_id, title: join([person, r.company]) || r.email || 'Contact',
    subtitle: join([`${ROLE_LABELS[r.role] || 'Contact'} on ${r.lease_name}`, r.email]),
    open: { tab: 'Contacts' },
  };
}
/** The opening of a text, unmarked: what a clause hit shows when the matching words cannot be pointed at. */
export function lead(text, max = 220) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!s) return null;
  if (s.length <= max) return [{ t: s, hit: false }];
  const sp = s.lastIndexOf(' ', max);
  return [{ t: `${s.slice(0, sp > 0 ? sp : max)} …`, hit: false }];
}
/** One clause row → a result, with a short piece of its text and the matching words marked. */
export function clauseResult(r, words) {
  const parts = snippet(r.body, words) || snippet(r.summary, words) || snippet(r.title, words) || headlineParts(r.headline) || lead(r.body || r.summary) || [];
  return {
    key: `clause-${r.clause_id}`, lease_id: r.lease_id, title: r.lease_name,
    subtitle: join([r.type, r.title, r.section && `Section ${r.section}`]),
    snippet: parts,
    open: { tab: 'Clauses', clause_id: r.clause_id },
  };
}

const cut = (rows, limit) => ({ rows: rows.slice(0, limit), more: rows.length > limit });

/** → { q, groups: [{ kind, label, results, more }] }. An empty `q` in the reply means the text was too short to search. */
export async function runSearch(db, raw) {
  const q = cleanQuery(raw);
  if (!q) return { q: '', groups: [] };
  const words = searchWords(q);
  const params = [JSON.stringify(words.map(likeEscape)), q];
  const rowsOf = async (text) => (await db.query(text, params)).map(x => x.r);
  const [leases, contacts, clauses] = await Promise.all([rowsOf(SEARCH_LEASES_SQL), rowsOf(SEARCH_CONTACTS_SQL), rowsOf(SEARCH_CLAUSES_SQL)]);
  const l = cut(leases, LIMITS.leases), c = cut(contacts, LIMITS.contacts), k = cut(clauses, LIMITS.clauses);
  return {
    q,
    groups: [
      { kind: 'leases', label: 'Leases', results: l.rows.map(leaseResult), more: l.more },
      { kind: 'contacts', label: 'Contacts', results: c.rows.map(contactResult), more: c.more },
      { kind: 'clauses', label: 'Clause text', results: k.rows.map(r => clauseResult(r, words)), more: k.more },
      // Document text goes here once its page table exists: { kind: 'documents', label: 'Documents', … }.
    ],
  };
}
