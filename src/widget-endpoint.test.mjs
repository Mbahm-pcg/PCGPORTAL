// End-to-end checks for netlify/functions/widget.mjs with a fake Neon and fake sales data.
import test from 'node:test';
import assert from 'node:assert/strict';
import tokenLib from '../netlify/functions/deal-lib/token.js';

process.env.DEAL_SESSION_SECRET = 'test-secret-for-widget';
const { signToken } = tokenLib;
const { createWidgetHandler } = await import('../netlify/functions/widget.mjs');

const users = new Map([
  [1, { id: 1, user_type: 'executive', district: null, director_districts: null, store_pc: null, active: true, sessions_valid_from: null }],
  [2, { id: 2, user_type: 'dm', district: 1, director_districts: null, store_pc: null, active: true, sessions_valid_from: null }],
  [3, { id: 3, user_type: 'manager', district: 2, director_districts: null, store_pc: '3', active: true, sessions_valid_from: null }],
  [4, { id: 4, user_type: 'vendor', district: null, director_districts: null, store_pc: null, active: true, sessions_valid_from: null }],
  [5, { id: 5, user_type: 'dm', district: 1, director_districts: null, store_pc: null, active: false, sessions_valid_from: null }],
  [6, { id: 6, user_type: 'dm', district: 1, director_districts: null, store_pc: null, active: true, sessions_valid_from: new Date(Date.now() + 60_000).toISOString() }],
]);
// Neon-style tagged template: the last interpolated value is always the user id here.
const revokedDevices = new Set();
// Neon-style tagged template. Routes by the SQL text: the revoke list, else a user lookup by id.
const fakeDb = (strings, ...vals) => {
  const q = strings.join('?');
  if (q.includes('CREATE TABLE')) return Promise.resolve([]);
  if (q.includes('INSERT INTO widget_revoked_devices')) { revokedDevices.add(vals[0]); return Promise.resolve([]); }
  if (q.includes('FROM widget_revoked_devices')) return Promise.resolve(revokedDevices.has(vals[0]) ? [{ '?column?': 1 }] : []);
  const row = users.get(Number(vals[vals.length - 1]));
  return Promise.resolve(row ? [row] : []);
};
const today = {
  busDt: '2026-11-30', asOf: 'x', laborThresholdPct: 23,
  stores: [
    { pc: '1', name: 'Alpha', district: 1, sales: 3000, laborDollars: 600, laborPct: 20, wtdSales: 9000, wtdLastWeekSameDays: 8000, sameTime: null },
    { pc: '3', name: 'Charlie', district: 2, sales: 4000, laborDollars: 800, laborPct: 20, wtdSales: 12000, wtdLastWeekSameDays: null, sameTime: null },
  ],
};
const handler = createWidgetHandler({ db: () => fakeDb, loadToday: async () => today });

const portalToken = (id, userType) => signToken({ kind: 'portal', sub: id, username: `u${id}`, userType }, process.env.DEAL_SESSION_SECRET);
const mint = (token) => handler(new Request('https://x/.netlify/functions/widget', {
  method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'token' }),
}));
const get = (token) => handler(new Request('https://x/.netlify/functions/widget', { headers: token ? { Authorization: `Bearer ${token}` } : {} }));

test('exec: mint a widget key, then read the whole network', async () => {
  const m = await mint(portalToken(1, 'executive'));
  assert.equal(m.status, 200);
  const { token, expiresIn } = await m.json();
  assert.equal(expiresIn, 90 * 24 * 3600);
  const r = await get(token);
  assert.equal(r.status, 200);
  const w = await r.json();
  assert.equal(w.scope.label, 'PCG Network');
  assert.equal(w.sales, 7000);
});

test('DM key only returns their district; manager key only their store', async () => {
  const dm = await (await mint(portalToken(2, 'dm'))).json();
  const wd = await (await get(dm.token)).json();
  assert.equal(wd.scope.label, 'District 1');
  assert.deepEqual(wd.topStores.map((s) => s.pc), ['1']);
  const mgr = await (await mint(portalToken(3, 'manager'))).json();
  const wm = await (await get(mgr.token)).json();
  assert.deepEqual(wm.topStores.map((s) => s.pc), ['3']);
});

test('roles without a widget are refused a key', async () => {
  assert.equal((await mint(portalToken(4, 'vendor'))).status, 403);
});

test('a widget key is not a portal session, and a portal session is not a widget key', async () => {
  const { token } = await (await mint(portalToken(1, 'executive'))).json();
  assert.equal((await mint(token)).status, 401, 'widget key must not mint more keys');
  assert.equal((await get(portalToken(1, 'executive'))).status, 401, 'portal token must not read widget data');
  assert.equal((await get('')).status, 401);
  assert.equal((await get(token + 'x')).status, 401);
});

test('self-renewing key: a day-old key gets a fresh 90-day key back; a new one does not', async () => {
  const fresh = signToken({ kind: 'portal-widget', sub: 1, did: `dev-1` }, process.env.DEAL_SESSION_SECRET);
  assert.equal((await (await get(fresh)).json()).renewedKey, undefined);

  const old = signToken({ kind: 'portal-widget', sub: 1, did: `dev-1` }, process.env.DEAL_SESSION_SECRET,
    { nowMs: Date.now() - 2 * 24 * 3600_000, ttlSeconds: 90 * 24 * 3600 });
  const w = await (await get(old)).json();
  assert.ok(w.renewedKey, 'expected a renewed key');
  const claims = tokenLib.verifyToken(w.renewedKey, process.env.DEAL_SESSION_SECRET);
  assert.equal(claims.kind, 'portal-widget');
  assert.equal(claims.sub, 1);
  assert.ok(claims.exp - Math.floor(Date.now() / 1000) > 89 * 24 * 3600, 'renewed key must run a full 90 days');
  assert.equal((await get(w.renewedKey)).status, 200, 'renewed key must work');
  assert.equal((await mint(w.renewedKey)).status, 401, 'renewed key is still not a portal session');
});

test('a revoked user cannot renew', async () => {
  const k6 = signToken({ kind: 'portal-widget', sub: 6, did: `dev-6` }, process.env.DEAL_SESSION_SECRET, { nowMs: Date.now() - 2 * 24 * 3600_000 });
  const r = await get(k6);
  assert.equal(r.status, 401);
  assert.equal((await r.json()).renewedKey, undefined);
});

test('deactivated or signed-out-everywhere users stop getting data', async () => {
  const k5 = signToken({ kind: 'portal-widget', sub: 5, did: `dev-5` }, process.env.DEAL_SESSION_SECRET);
  assert.equal((await get(k5)).status, 401);
  const k6 = signToken({ kind: 'portal-widget', sub: 6, did: `dev-6` }, process.env.DEAL_SESSION_SECRET, { nowMs: Date.now() - 3600_000 });
  assert.equal((await get(k6)).status, 401);
});

// ── Time clock + approvals views ─────────────────────────────────────────────────────────────────
users.set(7, { id: 7, user_type: 'office_staff', district: null, director_districts: null, store_pc: null, active: true, sessions_valid_from: null });
users.set(8, { id: 8, user_type: 'office_staff', district: null, director_districts: null, store_pc: null, active: true, sessions_valid_from: null });
const punches = new Map([[7, []]]);
const fakeClock = {
  linked: async (_db, id) => id === 7,
  todayPunches: async (_db, id) => punches.get(id) || [],
  periodPunches: async (_db, id) => punches.get(id) || [],
  insertPunch: async (_db, id, punchType, source) => { punches.get(id).push({ punchType, capturedAt: new Date().toISOString(), source }); },
};
const seenAuthed = [];
const clockHandler = createWidgetHandler({
  db: () => fakeDb, loadToday: async () => today, clock: fakeClock,
  loadApprovals: async (_db, authed) => { seenAuthed.push(authed); return authed.sub === 1 ? [{ kind: 'pay', at: new Date(Date.now() - 4 * 3600e3).toISOString() }, { kind: 'timeoff', at: new Date().toISOString() }] : []; },
});
const key = (id) => signToken({ kind: 'portal-widget', sub: id, did: `dev-id` }, process.env.DEAL_SESSION_SECRET);
const view = (id, v) => clockHandler(new Request(`https://x/.netlify/functions/widget?view=${v}`, { headers: { Authorization: `Bearer ${key(id)}` } }));
const punch = (id, punchType, source) => clockHandler(new Request('https://x/.netlify/functions/widget', {
  method: 'POST', headers: { Authorization: `Bearer ${key(id)}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'punch', punchType, source }),
}));

test('clock: linked office staff see their status and can punch in order; out-of-order is refused', async () => {
  const s0 = await (await view(7, 'clock')).json();
  assert.equal(s0.state, 'out');
  assert.deepEqual(s0.nextActions, ['clock_in']);
  assert.equal((await punch(7, 'clock_out')).status, 409, 'clock out before clock in is refused');
  const r1 = await punch(7, 'clock_in');
  assert.equal(r1.status, 200);
  assert.equal((await r1.json()).state, 'in');
  assert.equal((await punch(7, 'clock_in')).status, 409, 'no double clock-in');
  assert.equal(punches.get(7).length, 1);
  assert.equal(punches.get(7)[0].source, 'widget');
});

test('clock: not office staff → no clock; unlinked office staff → linked:false and no punching', async () => {
  assert.equal((await view(1, 'clock')).status, 403);
  assert.equal((await punch(2, 'clock_in')).status, 403);
  assert.deepEqual(await (await view(8, 'clock')).json(), { linked: false });
  assert.equal((await punch(8, 'clock_in')).status, 409);
  assert.equal((await punch(7, 'lunch')).status, 400);
});

test('clock + approvals refuse bad keys like the sales view', async () => {
  const bad = (v) => clockHandler(new Request(`https://x/.netlify/functions/widget?view=${v}`, { headers: { Authorization: 'Bearer nope' } }));
  assert.equal((await bad('clock')).status, 401);
  assert.equal((await bad('approvals')).status, 401);
  const k5 = signToken({ kind: 'portal-widget', sub: 5, did: `dev-5` }, process.env.DEAL_SESSION_SECRET); // deactivated
  const r = await clockHandler(new Request('https://x/.netlify/functions/widget', { method: 'POST', headers: { Authorization: `Bearer ${k5}`, 'Content-Type': 'application/json' }, body: '{"action":"punch","punchType":"clock_in"}' }));
  assert.equal(r.status, 401);
});

test('approvals: counts for this person, scoped the same way as the sign-in popup', async () => {
  const a = await (await view(1, 'approvals')).json();
  assert.equal(a.total, 2);
  assert.equal(a.overdue, 1);
  assert.deepEqual(a.byKind.map((k) => k.kind).sort(), ['pay', 'timeoff']);
  const dm = await (await view(2, 'approvals')).json();
  assert.equal(dm.total, 0);
  const dmAuthed = seenAuthed.find((x) => x.sub === 2);
  assert.equal(dmAuthed.userType, 'dm');
  assert.deepEqual(dmAuthed.districts, [1]);
});

test('clock: a Siri punch is stored as siri; unknown sources fall back to widget', async () => {
  punches.set(7, []);
  assert.equal((await punch(7, 'clock_in', 'siri')).status, 200);
  assert.equal(punches.get(7)[0].source, 'siri');
  assert.equal((await punch(7, 'clock_out', 'portal-admin-edit')).status, 200);
  assert.equal(punches.get(7)[1].source, 'widget');
  assert.equal((await punch(7, 'meal_start')).status, 409, 'no meals from the widget or Siri');
});

test('revoke: sign out stops this device key on the server, and renewals keep the same device', async () => {
  const { token } = await (await mint(portalToken(1, 'executive'))).json();
  assert.equal((await get(token)).status, 200);
  const rv = (t) => handler(new Request('https://x/.netlify/functions/widget', {
    method: 'POST', headers: { Authorization: `Bearer ${t}`, 'Content-Type': 'application/json' }, body: '{"action":"revoke"}',
  }));
  assert.equal((await rv(token)).status, 200);
  assert.equal((await get(token)).status, 401, 'revoked key must stop working');
  assert.equal((await rv(token)).status, 200, 'revoking twice is fine');
  // another device of the same person is unaffected
  const { token: other } = await (await mint(portalToken(1, 'executive'))).json();
  assert.equal((await get(other)).status, 200);
  // a renewed key carries the same device id, so revoking covers it
  const old = signToken({ kind: 'portal-widget', sub: 1, did: 'dev-renew' }, process.env.DEAL_SESSION_SECRET,
    { nowMs: Date.now() - 2 * 24 * 3600_000, ttlSeconds: 90 * 24 * 3600 });
  const { renewedKey } = await (await get(old)).json();
  assert.equal(tokenLib.verifyToken(renewedKey, process.env.DEAL_SESSION_SECRET).did, 'dev-renew');
  assert.equal((await rv(old)).status, 200);
  assert.equal((await get(renewedKey)).status, 401, 'renewed key of a revoked device must stop too');
  // junk can't revoke anything, and a key without a device id is not accepted
  assert.equal((await rv('nope')).status, 401);
  const noDid = signToken({ kind: 'portal-widget', sub: 1 }, process.env.DEAL_SESSION_SECRET);
  assert.equal((await get(noDid)).status, 401);
});

// ── App Store review demo account (v23.41) ────────────────────────────────────────────────────────
test('demo account: sample data on every view; practice clock never touches real punches', async () => {
  users.set(9, { id: 9, username: 'u9', user_type: 'vendor', district: null, director_districts: null, store_pc: null, active: true, sessions_valid_from: null });
  const practice = [];
  const realInserts = [];
  const demoHandler = createWidgetHandler({
    db: () => fakeDb, demoList: new Set(['u9']),
    loadToday: async () => { throw new Error('demo must not read real sales'); },
    loadApprovals: async () => { throw new Error('demo must not read real approvals'); },
    clock: { ...fakeClock, insertPunch: async (...a) => { realInserts.push(a); } },
    practiceClock: {
      linked: async () => true,
      todayPunches: async () => practice,
      periodPunches: async () => practice,
      insertPunch: async (_db, _id, punchType) => { practice.push({ punchType, capturedAt: new Date().toISOString() }); },
    },
  });
  // A vendor would normally get no key; the demo account does.
  const m = await demoHandler(new Request('https://x/.netlify/functions/widget', {
    method: 'POST', headers: { Authorization: `Bearer ${portalToken(9, 'vendor')}`, 'Content-Type': 'application/json' }, body: '{"action":"token"}',
  }));
  assert.equal(m.status, 200);
  const { token } = await m.json();
  const g = (v) => demoHandler(new Request(`https://x/.netlify/functions/widget?view=${v}`, { headers: { Authorization: `Bearer ${token}` } }));
  const sales = await (await g('sales')).json();
  assert.equal(sales.scope.label, 'Sample data');
  assert.equal(sales.demo, true);
  assert.ok(sales.topStores.every((s) => s.name.startsWith('Sample Store')));
  const appr = await (await g('approvals')).json();
  assert.equal(appr.total, 5);
  assert.equal((await g('clock')).status, 200);
  const p = await demoHandler(new Request('https://x/.netlify/functions/widget', {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: '{"action":"punch","punchType":"clock_in"}',
  }));
  assert.equal(p.status, 200);
  assert.equal((await p.json()).state, 'in');
  assert.equal(practice.length, 1);
  assert.equal(realInserts.length, 0, 'a demo punch must never reach office_clock_punches');
});

test('demo list: only exact usernames from the env var, case-insensitive; others unchanged', async () => {
  const { demoUsernames, isDemoUser } = await import('./widget-demo.mjs');
  const list = demoUsernames(' AppReview , other ');
  assert.ok(isDemoUser('appreview', list));
  assert.ok(isDemoUser('OTHER', list));
  assert.ok(!isDemoUser('appreview2', list));
  assert.ok(!isDemoUser('', list));
  assert.equal(demoUsernames(undefined).size, 0);
  // vendor user 4 (not on any list) is still refused a key by the normal handler
  assert.equal((await mint(portalToken(4, 'vendor'))).status, 403);
});
