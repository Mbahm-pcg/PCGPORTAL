import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { isToken, newToken, hashToken, feedUrlPath, feedStatus, createFeed, revokeFeed, datesForUser, feedForToken, FEED_PATH } from './calendar-feed.mjs';

// Made-up records only. The database is a small in-memory stand-in that understands just the
// statements calendar-feed.mjs sends; nothing here touches a real database or the network.
const NOW = new Date('2027-03-01T13:15:00Z');
const TODAY = '2027-03-01';
const plus = (n) => new Date(Date.parse(TODAY + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
const USERS = () => [
  { id: 1, name: 'Alex Rivera', email: 'alex@example.com', phone: null, user_type: 'executive', active: true },
  { id: 2, name: 'Jordan Blake', email: 'jordan@example.com', phone: null, user_type: 'executive', active: true },
  { id: 3, name: 'Casey Moore', email: 'casey@example.com', phone: null, user_type: 'it', active: true },
  { id: 5, name: 'Store Manager', email: 'sm@example.com', phone: null, user_type: 'manager', active: true },
];
const date = (id, over = {}) => ({ id, lease_id: 10, lease_name: 'Maple Court Unit 4', lease_status: 'active', lease_deleted_at: null,
  type: 'Right to Renew', notice_end: plus(40), effective_date: plus(220), status: 'open', ...over });

function fakeDb({ users = USERS(), dates = [date(1), date(2, { type: 'Lease Expiration', owner_user_ids: ['3'] })], ownerIds = ['1', '2'] } = {}) {
  const state = { users, dates, ownerIds, tokens: [], history: [], failOn: null, clock: 0, nextId: 1 };
  const tick = () => new Date(NOW.getTime() + (state.clock++) * 1000).toISOString();
  const query = async (text, params = []) => {
    const q = text.replace(/\s+/g, ' ').trim();
    if (state.failOn && state.failOn.test(q)) throw new Error('database is down');
    if (q.startsWith('SELECT id, created_at, last_used_at FROM pm_calendar_tokens'))
      return state.tokens.filter(t => t.user_id === params[0] && !t.revoked_at).slice(-1).map(t => ({ id: t.id, created_at: t.created_at, last_used_at: t.last_used_at }));
    if (q.startsWith('UPDATE pm_calendar_tokens SET revoked_at')) {
      const hit = state.tokens.filter(t => t.user_id === params[0] && !t.revoked_at);
      hit.forEach(t => { t.revoked_at = tick(); });
      return hit.map(t => ({ id: t.id, created_at: t.created_at }));
    }
    if (q.startsWith('INSERT INTO pm_calendar_tokens')) {
      if (state.tokens.some(t => t.token_hash === params[1])) throw Object.assign(new Error('duplicate'), { code: '23505' });
      const row = { id: state.nextId++, user_id: params[0], token_hash: params[1], created_at: tick(), last_used_at: null, revoked_at: null };
      state.tokens.push(row);
      return [{ id: row.id, created_at: row.created_at }];
    }
    if (q.startsWith('INSERT INTO pm_history')) { state.history.push({ entity: 'calendar_feed', entity_id: params[0], action: params[1], before: params[2], after: params[3], user_id: params[4], user_name: params[5] }); return []; }
    if (q.startsWith('SELECT id, user_id FROM pm_calendar_tokens WHERE token_hash'))
      return state.tokens.filter(t => t.token_hash === params[0] && !t.revoked_at).map(t => ({ id: t.id, user_id: t.user_id }));
    if (q.startsWith('SELECT user_type, active FROM users WHERE id::text'))
      return state.users.filter(u => String(u.id) === params[0]).map(u => ({ user_type: u.user_type, active: u.active }));
    if (q.startsWith('UPDATE pm_calendar_tokens SET last_used_at')) { state.tokens.filter(t => t.id === params[0]).forEach(t => { t.last_used_at = tick(); }); return []; }
    if (q.includes('FROM pm_dates d LEFT JOIN pm_leases')) return state.dates.map(r => ({ r }));
    if (q.startsWith('SELECT value FROM pm_settings')) return [{ value: { user_ids: state.ownerIds } }];
    if (q.startsWith('SELECT id, name, email, phone, user_type, active FROM users')) return state.users.filter(u => ['executive', 'it'].includes(u.user_type));
    throw new Error('unexpected statement: ' + q.slice(0, 80));
  };
  return { state, query, transaction: (list) => Promise.all(list) };
}
const ALEX = { id: '1', name: 'Alex Rivera' };
const CASEY = { id: '3', name: 'Casey Moore' };
const tokenOf = (url) => new URL(url, 'https://portal.example').searchParams.get('t');
const summaries = (ics) => ics.replace(/\r\n /g, '').split('\r\n').filter(l => l.startsWith('SUMMARY:'));

test('token helpers: 64 lowercase hex, random, hashed with SHA-256', () => {
  const a = newToken(), b = newToken();
  assert.match(a, /^[0-9a-f]{64}$/);
  assert.notEqual(a, b);
  assert.ok(isToken(a));
  for (const bad of [null, undefined, '', 12, 'abc', a.slice(1), a + '0', a.toUpperCase(), 'g'.repeat(64), ` ${a.slice(1)}`, [a]]) assert.equal(isToken(bad), false);
  assert.equal(hashToken(a), createHash('sha256').update(a).digest('hex'));
  assert.equal(hashToken('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.notEqual(hashToken(a), a);
  assert.equal(feedUrlPath(a), `/.netlify/functions/pm-calendar?t=${a}`);
  assert.equal(FEED_PATH, '/.netlify/functions/pm-calendar');
});

test('create: returns the link once, stores only the hash, writes history without the token', async () => {
  const db = fakeDb();
  assert.deepEqual(await feedStatus(db, '1'), { exists: false, created_at: null, last_used_at: null });
  const made = await createFeed(db, ALEX);
  const token = tokenOf(made.url);
  assert.ok(isToken(token));
  assert.equal(made.replaced, false);
  assert.deepEqual(Object.keys(made).sort(), ['replaced', 'url']);
  assert.equal(db.state.tokens.length, 1);
  assert.equal(db.state.tokens[0].token_hash, hashToken(token));
  assert.equal(db.state.tokens[0].user_id, '1');
  assert.ok(!JSON.stringify(db.state.tokens).includes(token), 'the raw token is stored');
  assert.equal(db.state.history.length, 1);
  assert.equal(db.state.history[0].action, 'create');
  assert.equal(db.state.history[0].user_id, '1');
  assert.ok(!JSON.stringify(db.state.history).includes(token) && !JSON.stringify(db.state.history).includes(hashToken(token)));
  const status = await feedStatus(db, '1');
  assert.equal(status.exists, true);
  assert.ok(status.created_at);
  assert.equal(status.last_used_at, null);
  assert.deepEqual(Object.keys(status).sort(), ['created_at', 'exists', 'last_used_at']);
  // Somebody else has nothing.
  assert.equal((await feedStatus(db, '3')).exists, false);
});

test('replace: the old link stops working, the new one works, one live link per person', async () => {
  const db = fakeDb();
  const first = tokenOf((await createFeed(db, ALEX)).url);
  assert.ok(await feedForToken(db, first, NOW));
  const again = await createFeed(db, ALEX);
  const second = tokenOf(again.url);
  assert.equal(again.replaced, true);
  assert.notEqual(first, second);
  assert.equal(await feedForToken(db, first, NOW), null);
  assert.ok(await feedForToken(db, second, NOW));
  assert.equal(db.state.tokens.filter(t => t.user_id === '1' && !t.revoked_at).length, 1);
  assert.deepEqual(db.state.history.map(h => h.action), ['create', 'replace']);
  // Another person's link is untouched by it.
  const other = tokenOf((await createFeed(db, CASEY)).url);
  await createFeed(db, ALEX);
  assert.ok(await feedForToken(db, other, NOW));
});

test('revoke: the link stops working; revoking nothing changes nothing', async () => {
  const db = fakeDb();
  assert.deepEqual(await revokeFeed(db, ALEX), { revoked: false });
  assert.equal(db.state.history.length, 0);
  const token = tokenOf((await createFeed(db, ALEX)).url);
  assert.deepEqual(await revokeFeed(db, ALEX), { revoked: true });
  assert.equal(await feedForToken(db, token, NOW), null);
  assert.equal((await feedStatus(db, '1')).exists, false);
  assert.deepEqual(db.state.history.map(h => h.action), ['create', 'revoke']);
  assert.deepEqual(await revokeFeed(db, ALEX), { revoked: false });
});

test('feed: malformed and unknown links get nothing, and a malformed one never reaches the database', async () => {
  const db = fakeDb();
  db.state.failOn = /./; // any statement would throw
  for (const bad of [null, '', 'abc', 'Z'.repeat(64), "' OR 1=1 --"]) assert.equal(await feedForToken(db, bad, NOW), null);
  db.state.failOn = null;
  assert.equal(await feedForToken(db, newToken(), NOW), null);
});

test('feed: the role is re-read every time: deactivated, demoted or deleted users get nothing', async () => {
  const db = fakeDb();
  const token = tokenOf((await createFeed(db, ALEX)).url);
  assert.ok(await feedForToken(db, token, NOW));
  const alex = db.state.users.find(u => u.id === 1);
  alex.active = false;
  assert.equal(await feedForToken(db, token, NOW), null);
  alex.active = true; alex.user_type = 'manager';
  assert.equal(await feedForToken(db, token, NOW), null);
  alex.user_type = 'executive';
  assert.ok(await feedForToken(db, token, NOW));
  db.state.users = db.state.users.filter(u => u.id !== 1);
  assert.equal(await feedForToken(db, token, NOW), null);
  // A link that somehow belongs to a non-admin account serves nothing either.
  const sm = newToken();
  db.state.tokens.push({ id: 99, user_id: '5', token_hash: hashToken(sm), created_at: NOW.toISOString(), last_used_at: null, revoked_at: null });
  assert.equal(await feedForToken(db, sm, NOW), null);
});

test('feed: a database error is thrown (fail closed), except the last-used stamp which is best effort', async () => {
  const db = fakeDb();
  const token = tokenOf((await createFeed(db, ALEX)).url);
  for (const stmt of [/FROM pm_calendar_tokens WHERE token_hash/, /FROM users WHERE id::text/, /FROM pm_dates/, /FROM pm_settings/, /user_type IN/]) {
    db.state.failOn = stmt;
    await assert.rejects(() => feedForToken(db, token, NOW), /database is down/);
  }
  const err = console.error; console.error = () => {};
  try {
    db.state.failOn = /SET last_used_at/;
    assert.ok((await feedForToken(db, token, NOW)).startsWith('BEGIN:VCALENDAR'));
    assert.equal(db.state.tokens[0].last_used_at, null);
  } finally { console.error = err; }
  db.state.failOn = null;
  await feedForToken(db, token, NOW);
  assert.ok(db.state.tokens[0].last_used_at);
  assert.ok((await feedStatus(db, '1')).last_used_at);
});

test('feed: only the dates that person owns: a date\'s own owners win, otherwise the default owners', async () => {
  const db = fakeDb(); // defaults: 1 and 2; date 2 belongs to 3 alone
  const alex = await feedForToken(db, tokenOf((await createFeed(db, ALEX)).url), NOW);
  const casey = await feedForToken(db, tokenOf((await createFeed(db, CASEY)).url), NOW);
  assert.deepEqual(summaries(alex), ['SUMMARY:Maple Court Unit 4: Right to Renew']);
  assert.deepEqual(summaries(casey), ['SUMMARY:Maple Court Unit 4: Lease Expiration']);
  assert.ok(alex.includes('X-WR-CALNAME:PCG Property dates'));
});

test('datesForUser', () => {
  const users = USERS();
  const dates = [date(1), date(2, { owner_user_ids: ['3'] }), date(3, { owner_user_ids: ['5'] }), date(4, { owner_user_ids: ['1', '3'] })];
  const idsFor = (id, defaults = ['1', '2']) => datesForUser(dates, id, defaults, users).map(d => d.id);
  assert.deepEqual(idsFor('1'), [1, 3, 4]);   // date 3's only owner is not exec / IT, so it falls back to the defaults
  assert.deepEqual(idsFor(2), [1, 3]);
  assert.deepEqual(idsFor('3'), [2, 4]);
  assert.deepEqual(idsFor('5'), []);          // never a non-admin, even when listed
  assert.deepEqual(idsFor('1', []), [4]);     // no default owners: only dates that name the person
  assert.deepEqual(datesForUser(null, '1', ['1'], users), []);
});
