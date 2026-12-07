import test from 'node:test';
import assert from 'node:assert/strict';
import { searchWords, cleanQuery, likeEscape, snippet, headlineParts, lead, leaseResult, contactResult, clauseResult, runSearch,
  SEARCH_LEASES_SQL, SEARCH_CONTACTS_SQL, SEARCH_CLAUSES_SQL, CLAUSE_TSV } from './search.mjs';

test('searchWords lower-cases, strips punctuation at the ends and keeps at most 8 different words', () => {
  assert.deepEqual(searchWords('  Acme, LLC  '), ['acme', 'llc']);
  assert.deepEqual(searchWords('#3459 "Main St."'), ['3459', 'main', 'st']);
  assert.deepEqual(searchWords("O'Brien 123-125 a&b"), ["o'brien", '123-125', 'a&b']);
  assert.deepEqual(searchWords('main MAIN Main'), ['main']);
  assert.deepEqual(searchWords('--- ,, !!'), []);
  assert.equal(searchWords('a b c d e f g h i j k').length, 8);
  assert.deepEqual(searchWords(null), []);
});

test('cleanQuery needs at least two characters and one real word', () => {
  assert.equal(cleanQuery('  main   street '), 'main street');
  assert.equal(cleanQuery('a'), '');
  assert.equal(cleanQuery('--'), '');
  assert.equal(cleanQuery(42), '');
  assert.equal(cleanQuery('x'.repeat(500)).length, 200);
});

test('likeEscape makes % _ and \\ mean themselves', () => {
  assert.equal(likeEscape('100%'), '100\\%');
  assert.equal(likeEscape('a_b'), 'a\\_b');
  assert.equal(likeEscape('a\\b'), 'a\\\\b');
  assert.equal(likeEscape('plain'), 'plain');
});

test('snippet cuts a short piece around the first match and marks every word found', () => {
  const text = `${'Opening words that are not interesting. '.repeat(6)}The Tenant may assign this lease with consent, and any assignment needs notice. ${'Closing words go on. '.repeat(10)}`;
  const parts = snippet(text, ['assign', 'consent']);
  assert.equal(parts[0].t, '… ');
  assert.equal(parts.at(-1).t, ' …');
  assert.deepEqual(parts.filter(p => p.hit).map(p => p.t), ['assign', 'consent', 'assign']);
  const joined = parts.map(p => p.t).join('');
  assert.ok(joined.length < 260);
  assert.ok(text.replace(/\s+/g, ' ').includes(joined.replace(/^… | …$/g, '')));
});

test('snippet handles short text, case, overlaps and no match', () => {
  assert.deepEqual(snippet('Renewal Option', ['renew']), [{ t: 'Renew', hit: true }, { t: 'al Option', hit: false }]);
  assert.deepEqual(snippet('abcabc', ['abc', 'bca']), [{ t: 'abcabc', hit: true }]);
  assert.equal(snippet('Nothing here', ['zebra']), null);
  assert.equal(snippet('', ['a']), null);
  assert.equal(snippet(null, ['a']), null);
  assert.equal(snippet('text', []), null);
});

test('headlineParts reads the marks Postgres puts round matched words', () => {
  assert.deepEqual(headlineParts('the <<<renewal>>> term and <<<renewals>>>'), [
    { t: 'the ', hit: false }, { t: 'renewal', hit: true }, { t: ' term and ', hit: false }, { t: 'renewals', hit: true }]);
  assert.deepEqual(headlineParts('<<<Rent>>> is due'), [{ t: 'Rent', hit: true }, { t: ' is due', hit: false }]);
  assert.equal(headlineParts('nothing marked'), null);
  assert.equal(headlineParts(null), null);
});

test('lead shows the opening of a text, cut at a word', () => {
  assert.deepEqual(lead('Short text'), [{ t: 'Short text', hit: false }]);
  assert.equal(lead(''), null);
  const long = lead('word '.repeat(100), 22);
  assert.equal(long[0].t, 'word word word word …');
});

test('results say in plain words what was found and where to open it', () => {
  assert.deepEqual(leaseResult({ lease_id: 5, name: 'ABCD_Main St', direction: 'payable', status: 'active', lessor: 'Acme Realty LLC', lessee: 'Example Donuts LLC',
    address: '100 Main St', city: 'Springfield', state: 'PA', pc_number: '123456' }), {
    key: 'lease-5', lease_id: 5, title: 'ABCD_Main St', subtitle: 'We pay · Landlord: Acme Realty LLC · 100 Main St, Springfield, PA · Store 123456', open: { tab: 'Summary' } });
  assert.equal(leaseResult({ lease_id: 6, name: 'Sublet', direction: 'receivable', status: 'expired', lessee: 'Sample Tenant Inc' }).subtitle, 'Pays us · Tenant: Sample Tenant Inc · expired');
  assert.deepEqual(contactResult({ contact_id: 3, first_name: 'Pat', last_name: 'Example', company: 'Acme Realty LLC', email: 'pat@example.com', role: 'property_manager', lease_id: 5, lease_name: 'ABCD_Main St' }), {
    key: 'contact-3-5', lease_id: 5, title: 'Pat Example · Acme Realty LLC', subtitle: 'Property manager on ABCD_Main St · pat@example.com', open: { tab: 'Contacts' } });
  assert.equal(contactResult({ contact_id: 4, email: 'office@example.com', role: 'odd', lease_id: 5, lease_name: 'L' }).title, 'office@example.com');
});

test('a clause result carries a marked snippet and opens the Clauses tab at that clause', () => {
  const r = clauseResult({ clause_id: 8, lease_id: 5, lease_name: 'ABCD_Main St', type: 'Assignment', title: 'Assignment and subletting', section: '12.1',
    body: 'The Tenant may not assign this lease without consent.', summary: null, headline: '' }, ['assign']);
  assert.equal(r.key, 'clause-8');
  assert.equal(r.title, 'ABCD_Main St');
  assert.equal(r.subtitle, 'Assignment · Assignment and subletting · Section 12.1');
  assert.deepEqual(r.open, { tab: 'Clauses', clause_id: 8 });
  assert.deepEqual(r.snippet.filter(p => p.hit).map(p => p.t), ['assign']);
  // A word-ending match only Postgres found: its own marks are used.
  const stem = clauseResult({ clause_id: 9, lease_id: 5, lease_name: 'L', body: 'Two renewal terms of five years.', headline: 'Two <<<renewal>>> terms of five years.' }, ['renewing']);
  assert.deepEqual(stem.snippet.filter(p => p.hit).map(p => p.t), ['renewal']);
  // Nothing to point at: the opening of the clause, unmarked.
  assert.deepEqual(clauseResult({ clause_id: 10, lease_id: 5, lease_name: 'L', body: 'Plain text.', headline: 'Plain text.' }, ['zzz']).snippet, [{ t: 'Plain text.', hit: false }]);
  assert.deepEqual(clauseResult({ clause_id: 11, lease_id: 5, lease_name: 'L' }, ['zzz']).snippet, []);
});

test('runSearch sends the words as parameters and groups the results by kind', async () => {
  const calls = [];
  const db = { query: async (text, params) => {
    calls.push({ text, params });
    if (text === SEARCH_LEASES_SQL) return [{ r: { lease_id: 1, name: 'ABCD_Main St', direction: 'payable', status: 'active' } }];
    if (text === SEARCH_CONTACTS_SQL) return [];
    return Array.from({ length: 41 }, (_, i) => ({ r: { clause_id: i + 1, lease_id: 1, lease_name: 'ABCD_Main St', body: '100% of the rent', headline: '' } }));
  } };
  const out = await runSearch(db, "  100%  rent'; DROP TABLE pm_leases;-- ");
  assert.equal(out.q, "100% rent'; DROP TABLE pm_leases;--");
  assert.deepEqual(out.groups.map(g => [g.kind, g.label, g.results.length, g.more]), [['leases', 'Leases', 1, false], ['contacts', 'Contacts', 0, false], ['clauses', 'Clause text', 40, true]]);
  assert.equal(calls.length, 3);
  for (const c of calls) {
    assert.deepEqual(JSON.parse(c.params[0]), ['100', 'rent', 'drop', 'table', 'pm\\_leases']);
    assert.equal(c.params[1], out.q);
    assert.ok(!c.text.includes('DROP'));
  }
});

test('runSearch does not touch the database for text that is too short', async () => {
  const db = { query: async () => { throw new Error('should not run'); } };
  assert.deepEqual(await runSearch(db, 'a'), { q: '', groups: [] });
  assert.deepEqual(await runSearch(db, undefined), { q: '', groups: [] });
});

test('the search statements only read, take two parameters and skip deleted leases', () => {
  for (const text of [SEARCH_LEASES_SQL, SEARCH_CONTACTS_SQL, SEARCH_CLAUSES_SQL]) {
    assert.match(text.trim(), /^SELECT/);
    assert.doesNotMatch(text, /\b(INSERT|UPDATE|DELETE|DROP|ALTER)\b/);
    assert.match(text, /l\.deleted_at IS NULL/);
    assert.match(text, /\$1::jsonb/);
    assert.match(text, /\$2/);
    assert.doesNotMatch(text, /\$3/);
    assert.match(text, /LIMIT \d+$/);
  }
  assert.ok(SEARCH_CLAUSES_SQL.includes(CLAUSE_TSV));
});
