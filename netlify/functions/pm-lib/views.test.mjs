import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanView, cleanFilters, cleanViewName, DEFAULT_COLUMNS, DEFAULT_SORT, VIEW_COLUMNS, MAX_VIEWS_PER_USER,
  listViews, saveView, renameView, deleteView, VIEWS_INSERT_SQL, VIEWS_UPDATE_SQL, VIEWS_RENAME_SQL, VIEWS_DELETE_SQL, VIEWS_COUNT_SQL, VIEWS_LIST_SQL } from './views.mjs';

test('cleanViewName trims, single-spaces and limits the length', () => {
  assert.deepEqual(cleanViewName('  North   stores  '), { ok: true, value: 'North stores' });
  assert.equal(cleanViewName('').ok, false);
  assert.equal(cleanViewName('   ').ok, false);
  assert.equal(cleanViewName(null).ok, false);
  assert.equal(cleanViewName('x'.repeat(60)).ok, true);
  assert.equal(cleanViewName('x'.repeat(61)).ok, false);
});

test('cleanFilters keeps known filters, drops empty and unknown ones', () => {
  const r = cleanFilters({ direction: 'receivable', status: 'active', state: ' PA ', landlord: 'Acme Realty LLC', tag: 'north', ownership: 'owned',
    expFrom: '2027-01-01', expTo: '2027-12-31', rentMin: '1000', rentMax: 5000.5, verified: false, hasDocs: true, needsReview: true,
    expiringWithinDays: 365, noticeWithinDays: 90, q: 'ignored here', somethingElse: 1, city: '' });
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.value, { direction: 'receivable', ownership: 'owned', status: 'active', state: 'PA', landlord: 'Acme Realty LLC', tag: 'north',
    expFrom: '2027-01-01', expTo: '2027-12-31', rentMin: 1000, rentMax: 5000.5, verified: false, hasDocs: true, needsReview: true,
    expiringWithinDays: 365, noticeWithinDays: 90 });
  assert.deepEqual(cleanFilters(null), { value: {}, problems: [] });
  assert.deepEqual(cleanFilters({ direction: '', verified: null, needsReview: false, rentMin: '' }), { value: {}, problems: [] });
});

test('cleanFilters reports values of the wrong kind', () => {
  const bad = (f) => cleanFilters(f).problems;
  assert.deepEqual(bad({ direction: 'sideways' }), ['direction']);
  assert.deepEqual(bad({ expFrom: '12/31/2027' }), ['expFrom']);
  assert.deepEqual(bad({ expTo: '2027-13-45' }), ['expTo']);
  assert.deepEqual(bad({ rentMin: -5 }), ['rentMin']);
  assert.deepEqual(bad({ rentMax: 'lots' }), ['rentMax']);
  assert.deepEqual(bad({ verified: 'yes' }), ['verified']);
  assert.deepEqual(bad({ hasDocs: 0 }), ['hasDocs']);
  assert.deepEqual(bad({ needsReview: 'true' }), ['needsReview']);
  assert.deepEqual(bad({ expiringWithinDays: 0 }), ['expiringWithinDays']);
  assert.deepEqual(bad({ noticeWithinDays: 1.5 }), ['noticeWithinDays']);
  assert.deepEqual(bad({ landlord: 'x'.repeat(201) }), ['landlord']);
  assert.deepEqual(bad({ status: {} }), ['status']);
  assert.deepEqual(bad({ expFrom: '2027-06-01', expTo: '2027-01-01' }), ['expTo']);
  assert.deepEqual(bad({ rentMin: 500, rentMax: 100 }), ['rentMax']);
});

test('cleanView fills in the standard sort and columns', () => {
  const r = cleanView({});
  assert.equal(r.ok, true);
  assert.deepEqual(r.value, { q: '', filters: {}, sort: DEFAULT_SORT, columns: DEFAULT_COLUMNS });
});

test('cleanView keeps the search text, filters, sort and columns, in the list order', () => {
  const r = cleanView({ q: '  main st ', filters: { direction: 'payable' }, sort: { key: 'expiration_date', dir: 'desc' }, columns: ['state', 'name', 'state'], extra: true });
  assert.equal(r.ok, true);
  assert.deepEqual(r.value, { q: 'main st', filters: { direction: 'payable' }, sort: { key: 'expiration_date', dir: 'desc' }, columns: ['name', 'state'] });
  assert.ok(DEFAULT_COLUMNS.every(k => VIEW_COLUMNS.includes(k)));
});

test('cleanView refuses what it cannot store', () => {
  assert.deepEqual(cleanView(null).problems, ['view']);
  assert.deepEqual(cleanView([]).problems, ['view']);
  assert.deepEqual(cleanView({ q: 5 }).problems, ['q']);
  assert.deepEqual(cleanView({ q: 'x'.repeat(201) }).problems, ['q']);
  assert.deepEqual(cleanView({ sort: { key: 'password', dir: 'asc' } }).problems, ['sort']);
  assert.deepEqual(cleanView({ sort: { key: 'name', dir: 'up' } }).problems, ['sort']);
  assert.deepEqual(cleanView({ columns: [] }).problems, ['columns']);
  assert.deepEqual(cleanView({ columns: ['name', 'drop table'] }).problems, ['columns']);
  assert.deepEqual(cleanView({ columns: 'name' }).problems, ['columns']);
  assert.deepEqual(cleanView({ filters: { direction: 'x' }, columns: [] }).problems, ['direction', 'columns']);
  assert.equal(cleanView({ columns: [] }).value, null);
});

// A stand-in for the database: records each statement and answers from a queue.
const fakeDb = (answers = []) => {
  const calls = [];
  return { calls, query: async (text, params) => { calls.push({ text, params }); const a = answers.shift(); if (a instanceof Error) throw a; return a ?? []; } };
};
const row = (id, name) => ({ r: { id, name, view: { q: '' }, updated_at: '2026-12-06T00:00:00Z' } });

test('listViews asks only for the caller\'s views', async () => {
  const db = fakeDb([[row(1, 'A'), row(2, 'B')]]);
  assert.deepEqual((await listViews(db, '7')).map(v => v.name), ['A', 'B']);
  assert.equal(db.calls[0].text, VIEWS_LIST_SQL);
  assert.deepEqual(db.calls[0].params, ['7']);
});

test('saveView creates a cleaned view for the caller', async () => {
  const db = fakeDb([[{ n: 3 }], [row(9, 'My view')]]);
  const r = await saveView(db, '7', { name: ' My  view ', view: { q: 'acme', columns: ['name'], junk: 1 } });
  assert.equal(r.status, 200);
  assert.equal(r.body.view.id, 9);
  assert.equal(db.calls[0].text, VIEWS_COUNT_SQL);
  assert.equal(db.calls[1].text, VIEWS_INSERT_SQL);
  assert.equal(db.calls[1].params[0], '7');
  assert.equal(db.calls[1].params[1], 'My view');
  assert.deepEqual(JSON.parse(db.calls[1].params[2]), { q: 'acme', filters: {}, sort: DEFAULT_SORT, columns: ['name'] });
});

test('saveView with an id replaces only the caller\'s own view', async () => {
  const db = fakeDb([[row(4, 'Renamed')]]);
  const r = await saveView(db, '7', { id: 4, name: 'Renamed', view: {} });
  assert.equal(r.status, 200);
  assert.equal(db.calls[0].text, VIEWS_UPDATE_SQL);
  assert.deepEqual(db.calls[0].params.slice(2), [4, '7']);
  // Someone else's view (or one that is gone) updates no row.
  assert.equal((await saveView(fakeDb([[]]), '8', { id: 4, name: 'Mine now', view: {} })).status, 404);
  assert.equal((await saveView(fakeDb(), '7', { id: 'abc', name: 'x', view: {} })).status, 404);
});

test('saveView refuses a bad name, a bad view, too many views and a name already used', async () => {
  const none = fakeDb();
  assert.equal((await saveView(none, '7', { name: '', view: {} })).status, 400);
  const bad = await saveView(none, '7', { name: 'x', view: { columns: [] } });
  assert.equal(bad.status, 400);
  assert.deepEqual(bad.body.problems, ['columns']);
  assert.equal(none.calls.length, 0);
  assert.equal((await saveView(fakeDb([[{ n: MAX_VIEWS_PER_USER }]]), '7', { name: 'x', view: {} })).status, 400);
  const dup = Object.assign(new Error('duplicate key'), { code: '23505' });
  const taken = await saveView(fakeDb([[{ n: 0 }], dup]), '7', { name: 'x', view: {} });
  assert.equal(taken.status, 409);
  assert.deepEqual(taken.body.problems, ['name']);
  await assert.rejects(saveView(fakeDb([[{ n: 0 }], new Error('database down')]), '7', { name: 'x', view: {} }));
});

test('renameView and deleteView are scoped to the caller', async () => {
  const db = fakeDb([[row(4, 'New name')], [{ id: 4 }]]);
  assert.equal((await renameView(db, '7', { id: 4, name: 'New name' })).body.view.name, 'New name');
  assert.equal(db.calls[0].text, VIEWS_RENAME_SQL);
  assert.deepEqual(db.calls[0].params, ['New name', 4, '7']);
  assert.deepEqual((await deleteView(db, '7', { id: 4 })).body, { ok: true, deleted: true });
  assert.equal(db.calls[1].text, VIEWS_DELETE_SQL);
  assert.deepEqual(db.calls[1].params, [4, '7']);
  assert.equal((await renameView(fakeDb([[]]), '8', { id: 4, name: 'x' })).status, 404);
  assert.equal((await deleteView(fakeDb([[]]), '8', { id: 4 })).status, 404);
  assert.equal((await renameView(fakeDb(), '7', { id: 4, name: ' ' })).status, 400);
  assert.equal((await deleteView(fakeDb(), '7', {})).status, 404);
  const dup = Object.assign(new Error('duplicate key'), { code: '23505' });
  assert.equal((await renameView(fakeDb([dup]), '7', { id: 4, name: 'Taken' })).status, 409);
});

test('every saved-view statement names the user as a parameter, never in the text', () => {
  for (const text of [VIEWS_LIST_SQL, VIEWS_COUNT_SQL, VIEWS_INSERT_SQL, VIEWS_UPDATE_SQL, VIEWS_RENAME_SQL, VIEWS_DELETE_SQL]) {
    assert.match(text, /\$\d/);
    if (!text.startsWith('INSERT')) assert.match(text, /t\.user_id = \$\d/);
  }
});
