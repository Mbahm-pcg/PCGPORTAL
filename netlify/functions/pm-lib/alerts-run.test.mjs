import test from 'node:test';
import assert from 'node:assert/strict';
import { planRun, deliverAlerts, deliverDigest, buildAlertEmail, buildDigestEmail, runAlerts, previewAlerts } from './alerts-run.mjs';

// Made-up records only. Every channel is a recorder: nothing here can send anything.
const NOW = new Date('2027-03-01T13:15:00Z'); // Monday 8:15am ET
const TODAY = '2027-03-01';
const plus = (n) => new Date(Date.parse(TODAY + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
const USERS = [
  { id: 1, name: 'Alex Rivera', email: 'alex@example.com', phone: '2155550101', user_type: 'executive', active: true },
  { id: 2, name: 'Jordan Blake', email: 'jordan@example.com', phone: null, user_type: 'executive', active: true },
  { id: 3, name: 'Casey Moore', email: 'casey@example.com', phone: '2155550103', user_type: 'it', active: true },
  { id: 4, name: 'Former Exec', email: 'former@example.com', phone: '2155550104', user_type: 'executive', active: false },
];
const date = (id, days, over = {}) => ({ id, lease_id: 10, lease_name: 'Maple Court <Unit 4>', lease_status: 'active', lease_deleted_at: null,
  type: 'Right to Renew', notice_end: plus(days), effective_date: plus(days + 180), status: 'open', ...over });
const LEASES = [{ id: 10, name: 'Maple Court <Unit 4>', status: 'active', expiration_date: plus(600), doc_count: 0, deleted_at: null }];
const inputs = (over = {}) => ({ dates: [date(1, 200), date(2, 10)], leases: LEASES, state: new Map(), ownerIds: ['1', '2'], users: USERS, ...over });

function recorder() {
  const calls = { email: [], push: [], sms: [], bell: [] };
  return {
    calls,
    channels: {
      sendHtmlEmail: async (to, subject, html) => { calls.email.push({ to, subject, html }); return true; },
      sendPush: async (store, ids, title, body, tag, url) => { calls.push.push({ ids, title, body, tag, url }); return { sent: ids.length }; },
      sendSms: async (numbers, message) => { calls.sms.push({ numbers, message }); return { sent: numbers.length }; },
      bell: async (ids, message, tag, type) => { calls.bell.push({ ids, message, tag, type }); },
    },
  };
}

test('plan: both owners get both dates; without owners nobody gets anything', () => {
  const p = planRun(inputs(), TODAY);
  assert.equal(p.due.length, 2);
  assert.deepEqual(p.recipients.map(b => b.user.name).sort(), ['Alex Rivera', 'Jordan Blake']);
  assert.deepEqual(p.ownerUsers.map(u => u.id), [1, 2]);
  const none = planRun(inputs({ ownerIds: [] }), TODAY);
  assert.equal(none.recipients.length, 0);
  assert.equal(none.unowned.length, 2);
  // A deactivated account, or one that is no longer exec / IT, is not an owner.
  assert.equal(planRun(inputs({ ownerIds: ['4', '77'] }), TODAY).owners.length, 0);
  // Without default owners even a date with its own owner sends nothing.
  const own = planRun(inputs({ ownerIds: [], dates: [date(1, 10, { owner_user_ids: ['3'] })] }), TODAY);
  assert.equal(own.recipients.length, 0);
});

test('the alert email escapes lease text and lists every date', () => {
  const p = planRun(inputs(), TODAY);
  const { subject, html } = buildAlertEmail(p.recipients[0].items);
  assert.match(subject, /^Property dates: Maple Court <Unit 4>: Right to Renew in 10 days \+1 more$/);
  assert.ok(html.includes('Maple Court &lt;Unit 4&gt;'));
  assert.ok(!html.includes('<Unit 4>'));
  assert.ok(html.includes('14-day warning') && html.includes('270-day warning'));
  assert.ok(html.includes(`${plus(10).slice(5, 7)}/${plus(10).slice(8, 10)}/${plus(10).slice(0, 4)}`));
});

test('live: email + push + bell to each owner; a text only for dates inside 14 days and only with a number', async () => {
  const r = recorder();
  const p = planRun(inputs(), TODAY);
  const out = await deliverAlerts(p, { mode: 'live', channels: r.channels, blobStore: {} });
  assert.deepEqual(r.calls.email.map(e => e.to).sort(), [['alex@example.com'], ['jordan@example.com']]);
  assert.deepEqual(r.calls.push.map(x => x.ids).sort(), [['1'], ['2']]);
  assert.deepEqual(r.calls.bell.map(x => x.ids).sort(), [['1'], ['2']]);
  assert.equal(r.calls.bell[0].type, 'property');
  assert.equal(r.calls.sms.length, 1);                      // Jordan has no number
  assert.deepEqual(r.calls.sms[0].numbers, ['2155550101']);
  assert.match(r.calls.sms[0].message, /1 lease date inside 14 days/);
  assert.ok(!/in 200 days/.test(r.calls.sms[0].message));
  assert.deepEqual(out.delivered.map(a => a.date.id), [2, 1]);
  assert.equal(out.emailed, 2);
});

test('live: no text at all when nothing is inside 14 days', async () => {
  const r = recorder();
  await deliverAlerts(planRun(inputs({ dates: [date(1, 200), date(2, 15)] }), TODAY), { mode: 'live', channels: r.channels, blobStore: {} });
  assert.equal(r.calls.sms.length, 0);
  assert.equal(r.calls.email.length, 2);
});

test('live: an alert whose email fails is not recorded as sent', async () => {
  const r = recorder();
  r.channels.sendHtmlEmail = async () => false;
  const out = await deliverAlerts(planRun(inputs(), TODAY), { mode: 'live', channels: r.channels, blobStore: {} });
  assert.equal(out.delivered.length, 0);
  assert.equal(out.emailed, 0);
});

test('shadow: everything goes to the shadow address only, labelled, with no push, bell or text', async () => {
  const r = recorder();
  const out = await deliverAlerts(planRun(inputs(), TODAY), { mode: 'shadow', shadowEmail: 'tester@example.com', channels: r.channels, blobStore: {} });
  assert.equal(r.calls.email.length, 2);
  for (const e of r.calls.email) {
    assert.deepEqual(e.to, ['tester@example.com']);
    assert.match(e.subject, /^\[SHADOW\] /);
    assert.match(e.html, /SHADOW MODE\. Would really go to: (Alex Rivera &lt;alex@example\.com&gt;|Jordan Blake &lt;jordan@example\.com&gt;)/);
  }
  assert.ok(r.calls.email.some(e => /no mobile number on file/.test(e.html)));
  assert.equal(r.calls.push.length + r.calls.bell.length + r.calls.sms.length, 0);
  assert.equal(out.delivered.length, 2);
});

test('any other mode delivers nothing', async () => {
  const r = recorder();
  const out = await deliverAlerts(planRun(inputs(), TODAY), { mode: 'off', channels: r.channels });
  assert.equal(r.calls.email.length + r.calls.push.length + r.calls.bell.length + r.calls.sms.length, 0);
  assert.equal(out.delivered.length, 0);
  assert.equal(await deliverDigest(planRun(inputs(), TODAY), { mode: 'off', channels: r.channels }), false);
  assert.equal(r.calls.email.length, 0);
});

test('digest: one email to the default owners; shadow sends it to the shadow address', async () => {
  const p = planRun(inputs({ dates: [date(1, 200), date(2, 10), date(3, -4)] }), TODAY);
  const { subject, html } = buildDigestEmail(p.digest, TODAY);
  assert.equal(subject, 'Property Management weekly digest: 1 due in 90 days, 1 overdue');
  assert.ok(html.includes('Due in the next 90 days (1)') && html.includes('Overdue (1)'));
  assert.ok(html.includes('Option or notice deadline passed, status still open (1)'));
  assert.ok(html.includes('Lease with no documents (1)') && html.includes('still marked active (0)'));
  assert.ok(!html.includes('<Unit 4>'));
  const live = recorder();
  assert.equal(await deliverDigest(p, { mode: 'live', channels: live.channels }), true);
  assert.deepEqual(live.calls.email.map(e => e.to), [['alex@example.com', 'jordan@example.com']]);
  const shadow = recorder();
  await deliverDigest(p, { mode: 'shadow', shadowEmail: 'tester@example.com', channels: shadow.channels });
  assert.deepEqual(shadow.calls.email.map(e => e.to), [['tester@example.com']]);
  assert.match(shadow.calls.email[0].html, /Would really go to: Alex Rivera &lt;alex@example\.com&gt;; Jordan Blake/);
});

// ── The whole job against a stand-in database ────────────────────────────────────────────────────
function fakeDb({ dates = [date(1, 200), date(2, 10)], ownerIds = ['1', '2'], state = [], digestSent = false, settings = {}, history = [] } = {}) {
  const writes = [];
  const db = {
    writes,
    query: async (text, params = []) => {
      if (/^\s*(CREATE|ALTER)/i.test(text)) return [];
      if (/FROM pm_history h/.test(text)) return history.map(r => ({ r }));
      if (/SELECT key, value FROM pm_settings/.test(text)) return Object.entries(settings).filter(([key]) => params[0].includes(key)).map(([key, value]) => ({ key, value }));
      if (/FROM pm_dates d LEFT JOIN/.test(text)) return dates.map(r => ({ r }));
      if (/FROM pm_leases l/.test(text)) return LEASES.map(r => ({ r }));
      if (/FROM pm_date_alerts/.test(text)) return state.filter(s => s.mode === params[0]).map(r => ({ r }));
      if (/FROM pm_settings/.test(text)) return ownerIds ? [{ value: { user_ids: ownerIds } }] : [];
      if (/FROM users/.test(text)) return USERS;
      if (/SELECT 1 FROM pm_alert_runs/.test(text)) return digestSent ? [{}] : [];
      if (/^\s*INSERT INTO (pm_date_alerts|pm_alert_runs)/.test(text)) { writes.push({ table: /INSERT INTO (\w+)/.exec(text)[1], params }); return []; }
      throw new Error('unexpected query: ' + text.slice(0, 60));
    },
    transaction: async (qs) => Promise.all(qs),
  };
  return db;
}
const run = (db, env, r, log = []) => runAlerts({ db, env, now: NOW, channels: r.channels, blobStore: {}, log: (m) => log.push(m) });

test('job, variable unset: logs what it would send, sends nothing, records no alert as sent', async () => {
  const db = fakeDb(), r = recorder(), log = [];
  const out = await run(db, {}, r, log);
  assert.equal(out.mode, 'off');
  assert.equal(out.due, 2);
  assert.equal(r.calls.email.length + r.calls.push.length + r.calls.bell.length + r.calls.sms.length, 0);
  assert.equal(db.writes.filter(w => w.table === 'pm_date_alerts').length, 0);
  assert.ok(log.some(l => /\(log-only\) would alert: date 2 .*in 10 days.*with text → Alex Rivera, Jordan Blake/.test(l)));
  assert.ok(log.some(l => /would send the weekly digest to Alex Rivera, Jordan Blake/.test(l)));
  assert.ok(db.writes.every(w => w.table === 'pm_alert_runs' && w.params[3] === false)); // run log only, marked not sent
});

test('job, owners not configured: sends nothing in live mode and says so', async () => {
  const db = fakeDb({ ownerIds: null }), r = recorder(), log = [];
  const out = await run(db, { PM_ALERTS_LIVE: 'true' }, r, log);
  assert.equal(out.owners_configured, false);
  assert.equal(r.calls.email.length + r.calls.push.length + r.calls.bell.length + r.calls.sms.length, 0);
  assert.equal(db.writes.filter(w => w.table === 'pm_date_alerts').length, 0);
  assert.ok(log.some(l => /owners are not configured/.test(l)));
});

test('job, live: sends, records each date under mode live, and sends the Monday digest once', async () => {
  const db = fakeDb(), r = recorder();
  const out = await run(db, { PM_ALERTS_LIVE: 'true' }, r);
  assert.equal(out.mode, 'live');
  assert.equal(out.emailed, 2);
  assert.equal(out.recorded, 2);
  const state = db.writes.filter(w => w.table === 'pm_date_alerts');
  assert.deepEqual(state.map(w => [w.params[0], w.params[1], w.params[2], w.params[3], w.params[4]]), [
    [2, 'live', plus(10), '["14"]', TODAY], [1, 'live', plus(200), '["270"]', TODAY],
  ]);
  assert.equal(r.calls.email.length, 3);                    // two alert emails + the digest
  assert.match(r.calls.email[2].subject, /weekly digest/);
  assert.equal(out.digest.sent, true);
  // Run again the same Monday with the state written: nothing new, digest not repeated.
  const again = fakeDb({ digestSent: true, state: state.map(w => ({ date_id: w.params[0], mode: 'live', deadline: w.params[2], alerted_tiers: JSON.parse(w.params[3]), last_alert_on: w.params[4], alert_since: w.params[5], escalated_on: w.params[6] })) });
  const r2 = recorder();
  const out2 = await run(again, { PM_ALERTS_LIVE: 'true' }, r2);
  assert.equal(out2.due, 0);
  assert.equal(r2.calls.email.length, 0);
  assert.equal(out2.digest, 'already sent today');
});

test('job, shadow: only the shadow address is written to, and the record is kept apart from live', async () => {
  const liveState = [{ date_id: 1, mode: 'live', deadline: plus(200), alerted_tiers: ['270'], last_alert_on: TODAY, alert_since: TODAY, escalated_on: null }];
  const db = fakeDb({ state: liveState }), r = recorder();
  const out = await run(db, { PM_ALERTS_LIVE: 'shadow', PM_ALERTS_SHADOW_EMAIL: 'tester@example.com' }, r);
  assert.equal(out.mode, 'shadow');
  assert.equal(out.due, 2);                                 // the live record does not count against shadow
  assert.ok(r.calls.email.length >= 2 && r.calls.email.every(e => e.to.length === 1 && e.to[0] === 'tester@example.com'));
  assert.equal(r.calls.push.length + r.calls.bell.length + r.calls.sms.length, 0);
  assert.ok(db.writes.filter(w => w.table === 'pm_date_alerts').every(w => w.params[1] === 'shadow'));
});

test('job on a Tuesday sends no digest', async () => {
  const db = fakeDb(), r = recorder();
  const out = await runAlerts({ db, env: { PM_ALERTS_LIVE: 'true' }, now: new Date('2027-03-02T13:15:00Z'), channels: r.channels, blobStore: {}, log: () => {} });
  assert.equal(out.digest, null);
  assert.ok(r.calls.email.every(e => !/digest/.test(e.subject)));
});

test('preview: says what would go out and to whom, and touches nothing', async () => {
  const db = fakeDb();
  const p = await previewAlerts({ db, env: {}, now: NOW });
  assert.equal(p.mode, 'off');
  assert.equal(p.day, TODAY);
  assert.equal(p.owners_configured, true);
  assert.equal(p.is_digest_day, true);
  assert.deepEqual(p.items.map(i => [i.date_id, i.days_left, i.reason, i.channels.includes('text'), i.recipients]), [
    [2, 10, '14-day warning', true, ['Alex Rivera', 'Jordan Blake']], [1, 200, '270-day warning', false, ['Alex Rivera', 'Jordan Blake']],
  ]);
  assert.deepEqual(p.recipients.map(x => [x.name, x.has_phone, x.count]), [['Alex Rivera', true, 2], ['Jordan Blake', false, 2]]);
  assert.equal(JSON.stringify(p).includes('2155550101'), false); // no phone numbers leave the server
  assert.equal(p.digest.no_documents.length, 1);
  assert.equal(db.writes.length, 0);
});

// ── Warning days, personal choices, links, the push count, the digest additions ──────────────────
test('plan: saved warning days decide what is due; nothing saved = the standard days', () => {
  assert.deepEqual(planRun(inputs(), TODAY).due.map(a => a.tierKey), ['14', '270']);
  assert.deepEqual(planRun(inputs({ tierDefaults: null, userTiers: null }), TODAY).due.map(a => a.tierKey), ['14', '270']);
  const p = planRun(inputs({ tierDefaults: { major: [250, 12], minor: [20] } }), TODAY);
  assert.deepEqual(p.due.map(a => a.tierKey), ['12', '250']);
  assert.deepEqual(planRun(inputs({ tierDefaults: { major: [100], minor: [20] } }), TODAY).due.map(a => a.date.id), [2]);
});

test('live: one owner filtered a warning out; the other gets it and the date is still recorded as sent', async () => {
  const r = recorder();
  const p = planRun(inputs({ userTiers: { 1: [90, 30, 14, 7] } }), TODAY);     // Alex: no 270-day warnings
  assert.deepEqual(Object.fromEntries(p.recipients.map(b => [b.user.name, b.items.map(a => a.date.id)])), { 'Alex Rivera': [2], 'Jordan Blake': [2, 1] });
  const out = await deliverAlerts(p, { mode: 'live', channels: r.channels, blobStore: {} });
  assert.deepEqual(out.delivered.map(a => a.date.id), [2, 1]);
  assert.ok(!r.calls.email.find(e => e.to[0] === 'alex@example.com').html.includes('270-day warning'));
  assert.ok(r.calls.email.find(e => e.to[0] === 'jordan@example.com').html.includes('270-day warning'));
});

test('job, live: a warning every owner filtered out is sent to nobody, recorded as handled, and does not start the escalation clock', async () => {
  const db = fakeDb({ settings: { alert_user_tiers: { 1: [14], 2: [14] } } }), r = recorder();
  const out = await run(db, { PM_ALERTS_LIVE: 'true' }, r);
  assert.equal(out.due, 2);
  assert.equal(out.quiet, 1);
  assert.equal(out.recorded, 2);
  assert.ok(r.calls.email.filter(e => !/digest/.test(e.subject)).every(e => !e.html.includes('270-day warning') && e.html.includes('14-day warning')));
  const state = db.writes.filter(w => w.table === 'pm_date_alerts').map(w => w.params);
  // date 2 (14-day warning, delivered): the unacknowledged stretch starts today. date 1 (270, quiet): it does not.
  assert.deepEqual(state.map(pm => [pm[0], pm[3], pm[4], pm[5]]), [[2, '["14"]', TODAY, TODAY], [1, '["270"]', TODAY, null]]);
});

test('job: saved default warning days are read from the settings table', async () => {
  const db = fakeDb({ settings: { alert_tiers: { major: [250, 12], minor: null } } }), r = recorder();
  const p = await previewAlerts({ db, env: {}, now: NOW });
  assert.deepEqual(p.items.map(i => i.reason), ['12-day warning', '250-day warning']);
  const filtered = await previewAlerts({ db: fakeDb({ settings: { alert_user_tiers: { 2: [14] } } }), env: {}, now: NOW });
  assert.deepEqual(filtered.items.map(i => [i.date_id, i.recipients, i.skipped]), [[2, ['Alex Rivera', 'Jordan Blake'], []], [1, ['Alex Rivera'], ['Jordan Blake']]]);
  assert.equal(r.calls.email.length, 0);
});

test('links open Property Management, on the lease itself where there is one', async () => {
  const r = recorder();
  const p = planRun(inputs(), TODAY);
  await deliverAlerts(p, { mode: 'live', channels: r.channels, blobStore: {} });
  assert.ok(r.calls.push.every(x => x.url === '/property?lease=10'));
  assert.ok(r.calls.email[0].html.includes('href="https://uop.peoplecapitalgroup.com/property?lease=10"'));
  assert.ok(r.calls.email[0].html.includes('href="https://uop.peoplecapitalgroup.com/property"'));
  assert.match(r.calls.sms[0].message, /Open https:\/\/uop\.peoplecapitalgroup\.com\/property\?lease=10$/);
  // Dates on two leases: the Property Management screen, not one lease.
  const r2 = recorder();
  await deliverAlerts(planRun(inputs({ dates: [date(1, 200), date(2, 10, { lease_id: 11 })] }), TODAY), { mode: 'live', channels: r2.channels, blobStore: {} });
  assert.ok(r2.calls.push.every(x => x.url === '/property'));
  // A date that hangs off a property, not a lease: no lease link, and nothing odd in the address.
  const r3 = recorder();
  await deliverAlerts(planRun(inputs({ dates: [{ id: 9, lease_id: null, property_id: 3, property_name: 'Sample Parcel', type: 'Tax Appeal Deadline', effective_date: plus(5), status: 'open' }] }), TODAY), { mode: 'live', channels: r3.channels, blobStore: {} });
  assert.ok(r3.calls.push.every(x => x.url === '/property'));
  assert.ok(!r3.calls.email[0].html.includes('?lease='));
});

test('the push count is the devices reached, whatever shape the sender answers in, plus how many people were tried', async () => {
  const count = async (answer) => {
    const r = recorder();
    r.channels.sendPush = async () => answer;
    const out = await deliverAlerts(planRun(inputs(), TODAY), { mode: 'live', channels: r.channels, blobStore: {} });
    return [out.pushed, out.push_tried];
  };
  assert.deepEqual(await count({ sent: 2 }), [4, 2]);
  assert.deepEqual(await count({ sent: 0 }), [0, 2]);      // nobody has a device signed up: tried, none reached
  assert.deepEqual(await count(true), [2, 2]);
  assert.deepEqual(await count(3), [6, 2]);
  assert.deepEqual(await count(undefined), [0, 2]);
  const db = fakeDb(), r = recorder();
  const out = await run(db, { PM_ALERTS_LIVE: 'true' }, r);
  assert.equal(out.pushed, 2);
  assert.equal(out.push_tried, 2);
  const daily = db.writes.find(w => w.table === 'pm_alert_runs' && w.params[1] === 'daily');
  assert.equal(JSON.parse(daily.params[4]).pushed, 2);
});

test('digest email: what changed this week, leases not yet checked, insurance past its deadline', () => {
  const leases = Array.from({ length: 13 }, (_, i) => ({ id: 20 + i, name: `Sample Lease ${i + 1} <x>`, status: 'active', expiration_date: plus(600), doc_count: 1, verified_at: i === 0 ? '2027-02-01T00:00:00Z' : null, deleted_at: null }));
  const dates = [date(1, 200), { id: 7, lease_id: 20, lease_name: 'Sample Lease 1 <x>', lease_status: 'active', type: 'Insurance Certificate Renewal', effective_date: plus(-3), status: 'open' }];
  const history = [
    { id: 1, at: '2027-02-27T15:00:00Z', entity: 'lease', entity_id: 20, lease_id: 20, lease_name: 'Sample Lease 1 <x>', action: 'update', before: { monthly_base_rent: 4000 }, after: { monthly_base_rent: 4250 }, user_name: 'Alex Rivera' },
    { id: 2, at: '2027-02-26T15:00:00Z', entity: 'lease', entity_id: 20, lease_id: 20, lease_name: 'Sample Lease 1 <x>', action: 'import', after: { name: 'x' }, user_name: 'Alex Rivera' },
  ];
  const p = planRun(inputs({ dates, leases, history }), TODAY);
  assert.equal(p.digest.problems.unverified.length, 12);
  assert.deepEqual(p.digest.problems.insuranceExpired.map(x => x.id), [7]);
  const { html } = buildDigestEmail(p.digest, TODAY);
  assert.ok(html.includes('Insurance past its deadline (1)'));
  assert.ok(html.includes('Lease details not yet checked against the documents (12)'));
  assert.ok(html.includes('Sample Lease 11 &lt;x&gt;') && !html.includes('Sample Lease 12 &lt;x&gt;'));   // the first 10 names
  assert.ok(html.includes('and 2 more'));
  assert.ok(html.includes('What changed this week (1)'));
  assert.ok(html.includes('Rent changed from $4,000.00 to $4,250.00'));
  assert.ok(!html.includes('<x>'));
  // Nothing to say: each section still reads "None."
  const empty = buildDigestEmail(planRun(inputs({ leases: [{ ...LEASES[0], verified_at: '2027-01-01T00:00:00Z' }] }), TODAY).digest, TODAY).html;
  assert.ok(empty.includes('What changed this week (0)') && empty.includes('Insurance past its deadline (0)'));
});

test('preview carries the new digest groups', async () => {
  const p = await previewAlerts({ db: fakeDb({ history: [{ id: 1, at: '2027-02-27T15:00:00Z', entity: 'lease', entity_id: 10, lease_id: 10, lease_name: 'Maple Court <Unit 4>', action: 'verify', user_name: 'Alex Rivera' }] }), env: {}, now: NOW });
  assert.equal(p.digest.unverified_count, 1);
  assert.deepEqual(p.digest.unverified.map(l => l.lease_id), [10]);
  assert.deepEqual(p.digest.insurance_expired, []);
  assert.deepEqual(p.digest.changes.groups[0].lines, ['Marked verified by Alex Rivera']);
});
