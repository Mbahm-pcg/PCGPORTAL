import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAJOR_TIERS, MINOR_TIERS, etDay, dayDiff, weekday, isDigestDay, alertMode, deadlineOf, dateClass, tiersFor, tierOf,
  ackKey, isAcknowledged, isWatched, dueAlerts, adminsOf, ownersOf, planRecipients, upcomingDates, buildDigest,
  whenPhrase, reasonPhrase, cleanUserIds,
} from './alerts.mjs';

// Made-up records only.
const TODAY = '2027-03-01';
const plus = (n, from = TODAY) => new Date(Date.parse(from + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
const option = (over = {}) => ({ id: 1, lease_id: 10, lease_name: 'Maple Court Unit 4', lease_status: 'active', lease_deleted_at: null,
  type: 'Right to Renew', notice_end: plus(200), effective_date: plus(400), status: 'open', ...over });
const one = (d, state = {}, today = TODAY) => dueAlerts([d], state, today)[0] || null;

test('the tier lists are the ones the owner chose', () => {
  assert.deepEqual(MAJOR_TIERS, [365, 270, 180, 90, 30, 14, 7]);
  assert.deepEqual(MINOR_TIERS, [60, 30, 7]);
});

test('etDay is the Eastern calendar day, not the UTC one', () => {
  assert.equal(etDay(new Date('2027-03-02T03:30:00Z')), '2027-03-01'); // 10:30pm ET the evening before
  assert.equal(etDay(new Date('2027-03-02T05:00:00Z')), '2027-03-02'); // midnight ET (EST)
  assert.equal(etDay(new Date('2027-07-02T03:59:00Z')), '2027-07-01'); // 11:59pm EDT
  assert.equal(etDay(new Date('2027-07-02T04:00:00Z')), '2027-07-02');
});

test('dayDiff counts whole calendar days, across daylight-saving changes and leap days', () => {
  assert.equal(dayDiff('2027-03-01', '2027-03-01'), 0);
  assert.equal(dayDiff('2027-03-13', '2027-03-15'), 2); // clocks change on the 14th
  assert.equal(dayDiff('2027-11-06', '2027-11-08'), 2);
  assert.equal(dayDiff('2028-02-28', '2028-03-01'), 2); // leap year
  assert.equal(dayDiff('2027-03-10', '2027-03-01'), -9);
  assert.equal(dayDiff('2027-03-01', null), null);
  assert.equal(dayDiff('not a date', '2027-03-01'), null);
});

test('the digest goes out on Mondays', () => {
  assert.equal(weekday('2027-03-01'), 1);
  assert.equal(isDigestDay('2027-03-01'), true);
  assert.equal(isDigestDay('2027-03-02'), false);
  assert.equal(isDigestDay('2027-02-28'), false);
});

test('mode: unset is log-only, shadow needs an address, only "true" is live', () => {
  assert.equal(alertMode({}).mode, 'off');
  assert.equal(alertMode({ PM_ALERTS_LIVE: '' }).mode, 'off');
  assert.equal(alertMode({ PM_ALERTS_LIVE: 'true' }).mode, 'live');
  assert.equal(alertMode({ PM_ALERTS_LIVE: 'TRUE ' }).mode, 'live');
  assert.equal(alertMode({ PM_ALERTS_LIVE: 'yes' }).mode, 'off');
  assert.match(alertMode({ PM_ALERTS_LIVE: 'yes' }).note, /not recognised/);
  assert.equal(alertMode({ PM_ALERTS_LIVE: 'shadow' }).mode, 'off');
  assert.match(alertMode({ PM_ALERTS_LIVE: 'shadow' }).note, /PM_ALERTS_SHADOW_EMAIL/);
  assert.equal(alertMode({ PM_ALERTS_LIVE: 'shadow', PM_ALERTS_SHADOW_EMAIL: 'nobody' }).mode, 'off');
  assert.deepEqual(alertMode({ PM_ALERTS_LIVE: 'shadow', PM_ALERTS_SHADOW_EMAIL: 'tester@example.com' }), { mode: 'shadow', shadowEmail: 'tester@example.com', note: null });
});

test('the countdown runs to the notice deadline when there is one', () => {
  assert.equal(deadlineOf({ notice_end: '2027-06-30', effective_date: '2027-12-31' }), '2027-06-30');
  assert.equal(deadlineOf({ notice_end: null, effective_date: '2027-12-31' }), '2027-12-31');
  assert.equal(deadlineOf({ notice_start: '2027-01-01' }), null);
  assert.equal(tierOf(option({ notice_end: plus(80), effective_date: plus(300) }), TODAY).daysLeft, 80);
});

test('which dates get the long warning list', () => {
  assert.equal(dateClass({ type: 'Right to Renew' }), 'major');
  assert.equal(dateClass({ type: 'Lease Expiration' }), 'major');
  assert.equal(dateClass({ type: 'Auto-renewal' }), 'major');
  assert.equal(dateClass({ type: 'Right to Terminate' }), 'major');
  assert.equal(dateClass({ type: 'Insurance certificate', notice_end: '2027-05-01' }), 'major'); // has a notice deadline
  assert.equal(dateClass({ type: 'Rent Deposit Return' }), 'minor');
  assert.equal(dateClass({ type: 'Tax appeal' }), 'minor');
  assert.equal(dateClass({ type: 'Lease Commencement' }), 'event');
  assert.deepEqual(tiersFor({ type: 'Lease Expiration' }), MAJOR_TIERS);
  assert.deepEqual(tiersFor({ type: 'Rent Deposit Return' }), MINOR_TIERS);
  assert.deepEqual(tiersFor({ type: 'Lease Commencement' }), MINOR_TIERS);
});

test("a date's own warning list wins; a broken one falls back to the default", () => {
  assert.deepEqual(tiersFor({ type: 'Lease Expiration', warning_tiers: [45, 120, 45] }), [120, 45]);
  assert.deepEqual(tiersFor({ type: 'Lease Expiration', warning_tiers: ['x', -3, 0] }), MAJOR_TIERS);
  assert.deepEqual(tiersFor({ type: 'Tax appeal', warning_tiers: [] }), MINOR_TIERS);
});

test('tierOf: the smallest tier the date is inside, with both edges of each boundary', () => {
  const at = (n, extra) => tierOf(option({ notice_end: plus(n), ...extra }), TODAY).tierKey;
  assert.equal(at(366), null);
  assert.equal(at(365), '365');
  assert.equal(at(271), '365');
  assert.equal(at(270), '270');
  assert.equal(at(181), '270');
  assert.equal(at(180), '180');
  assert.equal(at(91), '180');
  assert.equal(at(90), '90');
  assert.equal(at(31), '90');
  assert.equal(at(30), '30');
  assert.equal(at(15), '30');
  assert.equal(at(14), '14');
  assert.equal(at(8), '14');
  assert.equal(at(7), '7');
  assert.equal(at(0), '7');
  assert.equal(at(-1), 'overdue');
  const minor = (n) => tierOf({ type: 'Rent Deposit Return', effective_date: plus(n) }, TODAY).tierKey;
  assert.equal(minor(61), null);
  assert.equal(minor(60), '60');
  assert.equal(minor(30), '30');
  assert.equal(minor(7), '7');
  assert.deepEqual(tierOf({ type: 'Tax appeal' }, TODAY), { deadline: null, daysLeft: null, tier: null, tierKey: null });
});

test('first run: a date inside a tier fires once, then stays quiet outside 30 days', () => {
  const d = option({ notice_end: plus(200) });
  const a = one(d);
  assert.equal(a.kind, 'tier');
  assert.equal(a.tierKey, '270');
  assert.equal(a.daysLeft, 200);
  assert.equal(a.sms, false);
  assert.equal(a.escalated, false);
  assert.deepEqual(a.nextState, { deadline: plus(200), alerted_tiers: ['270'], last_alert_on: TODAY, alert_since: TODAY, escalated_on: null });
  // Next day, and three days later: nothing.
  assert.equal(one(d, { 1: a.nextState }, plus(1)), null);
  assert.equal(one(d, { 1: a.nextState }, plus(3)), null);
});

test('a date further out than its largest tier, or with no deadline, does not alert', () => {
  assert.equal(one(option({ notice_end: plus(400) })), null);
  assert.equal(one(option({ notice_end: null, effective_date: null })), null);
});

test('crossing into the next tier fires again', () => {
  const d = option({ notice_end: plus(200) });
  const state = { 1: { deadline: plus(200), alerted_tiers: ['270'], last_alert_on: TODAY, alert_since: TODAY, escalated_on: TODAY } };
  assert.equal(one(d, state, plus(19)), null);        // 181 days left: still the 270 tier
  const a = one(d, state, plus(20));                  // 180 days left
  assert.equal(a.kind, 'tier');
  assert.equal(a.tierKey, '180');
  assert.deepEqual(a.nextState.alerted_tiers, ['270', '180']);
});

test('state works as a Map keyed by id as well as a plain object', () => {
  const d = option({ notice_end: plus(200) });
  const s = { deadline: plus(200), alerted_tiers: ['270'], last_alert_on: TODAY, alert_since: TODAY, escalated_on: TODAY };
  assert.equal(dueAlerts([d], new Map([['1', s]]), plus(1)).length, 0);
});

test('unacknowledged for 7 days: escalates once, to everyone, and stays escalated', () => {
  const d = option({ notice_end: plus(200) });
  const sent = one(d).nextState;
  assert.equal(one(d, { 1: sent }, plus(6)), null);
  const e = one(d, { 1: sent }, plus(7));
  assert.equal(e.kind, 'escalation');
  assert.equal(e.escalated, true);
  assert.equal(e.nextState.escalated_on, plus(7));
  assert.equal(e.nextState.alert_since, TODAY);
  assert.equal(one(d, { 1: e.nextState }, plus(8)), null);   // not again the next day
  // The next tier, still unacknowledged, goes to everyone too.
  const next = one(d, { 1: e.nextState }, plus(20));
  assert.equal(next.kind, 'tier');
  assert.equal(next.escalated, true);
  assert.equal(next.nextState.alert_since, TODAY);
});

test('acknowledging stops repeats and escalation for that tier only', () => {
  const base = option({ notice_end: plus(25) });
  const sent = one(base).nextState;
  assert.equal(one(base).tierKey, '30');
  const acked = { ...base, status: 'acknowledged', acknowledged_at: '2027-03-02T15:00:00Z', acknowledged_key: ackKey(base, plus(1)) };
  assert.equal(ackKey(base, plus(1)), `${plus(25)}:30`);
  assert.equal(isAcknowledged(acked, plus(1)), true);
  assert.equal(one(acked, { 1: sent }, plus(7)), null);    // no weekly repeat, no escalation
  assert.equal(one(acked, { 1: sent }, plus(10)), null);
  // 14 days left: a new tier, the acknowledgement no longer covers it.
  assert.equal(isAcknowledged(acked, plus(11)), false);
  const a = one(acked, { 1: sent }, plus(11));
  assert.equal(a.kind, 'tier');
  assert.equal(a.tierKey, '14');
  assert.equal(a.escalated, false);
  assert.equal(a.nextState.alert_since, plus(11));         // the 7-day clock starts again
  assert.equal(a.nextState.escalated_on, null);
});

test('an acknowledgement clears an earlier escalation; the next tier starts with the owners only', () => {
  const base = option({ notice_end: plus(100) });
  const state = { 1: { deadline: plus(100), alerted_tiers: ['180'], last_alert_on: plus(-9), alert_since: plus(-9), escalated_on: plus(-2) } };
  const acked = { ...base, status: 'acknowledged', acknowledged_at: '2027-03-01T14:00:00Z', acknowledged_key: `${plus(100)}:180` };
  const a = one(acked, state, plus(10));                   // 90 days left
  assert.equal(a.tierKey, '90');
  assert.equal(a.escalated, false);
  assert.equal(a.nextState.alert_since, plus(10));
});

test('status "acknowledged" without a recorded acknowledgement does not silence anything', () => {
  const d = option({ notice_end: plus(25), status: 'acknowledged' });
  assert.equal(isAcknowledged(d, TODAY), false);
  assert.equal(one(d).kind, 'tier');
});

test('an acknowledgement given before the deadline was moved does not cover the new deadline', () => {
  const d = option({ notice_end: plus(25), status: 'acknowledged', acknowledged_at: '2027-02-20T15:00:00Z', acknowledged_key: `${plus(60)}:30` });
  assert.equal(isAcknowledged(d, TODAY), false);
});

test('inside 30 days it repeats every 7 days until someone marks it', () => {
  const d = option({ notice_end: plus(28) });
  const first = one(d);
  assert.equal(first.tierKey, '30');
  assert.equal(one(d, { 1: first.nextState }, plus(6)), null);
  const again = one(d, { 1: first.nextState }, plus(7));   // 21 days left, still the 30 tier
  assert.equal(again.kind, 'repeat');
  assert.equal(again.escalated, true);                     // and it has now been 7 days unacknowledged
  assert.equal(again.nextState.last_alert_on, plus(7));
  assert.equal(one(d, { 1: again.nextState }, plus(13)), null);
  assert.equal(one(d, { 1: again.nextState }, plus(14)).kind, 'tier'); // 14 days left: the 14 tier
});

test('outside 30 days there is no weekly repeat', () => {
  const d = option({ notice_end: plus(80) });
  const state = { 1: { deadline: plus(80), alerted_tiers: ['90'], last_alert_on: plus(-20), alert_since: plus(-20), escalated_on: plus(-13) } };
  assert.equal(one(d, state), null);
});

test('text messages only inside 14 days', () => {
  assert.equal(one(option({ notice_end: plus(15) })).sms, false);
  assert.equal(one(option({ notice_end: plus(14) })).sms, true);
  assert.equal(one(option({ notice_end: plus(0) })).sms, true);
  assert.equal(one(option({ notice_end: plus(-1) })).sms, true);
});

test('overdue: fires the day after, repeats weekly for 30 days, then leaves it to the digest', () => {
  const d = option({ notice_end: plus(-1) });
  const a = one(d, { 1: { deadline: plus(-1), alerted_tiers: ['7'], last_alert_on: plus(-3), alert_since: plus(-3), escalated_on: null } });
  assert.equal(a.kind, 'tier');
  assert.equal(a.tierKey, 'overdue');
  assert.equal(one(d, { 1: a.nextState }, plus(7)).kind, 'repeat');
  assert.equal(one(option({ notice_end: plus(-30) })).tierKey, 'overdue');
  assert.equal(one(option({ notice_end: plus(-31) })), null);
});

test('a commencement that has simply passed never alerts; a coming one does', () => {
  assert.equal(one({ id: 2, lease_id: 10, lease_status: 'active', type: 'Lease Commencement', effective_date: plus(-5), status: 'open' }), null);
  assert.equal(one({ id: 2, lease_id: 10, lease_status: 'committed', type: 'Lease Commencement', effective_date: plus(20), status: 'open' }).tierKey, '30');
});

test('settled dates and dates on dead leases never alert', () => {
  for (const status of ['exercised', 'declined', 'done']) assert.equal(one(option({ notice_end: plus(5), status })), null);
  assert.equal(one(option({ notice_end: plus(5), lease_status: 'expired' })), null);
  assert.equal(one(option({ notice_end: plus(5), lease_status: 'terminated' })), null);
  assert.equal(one(option({ notice_end: plus(5), lease_deleted_at: '2027-01-01T00:00:00Z' })), null);
  assert.equal(isWatched({ lease_id: null, property_id: 3, status: 'open' }), true); // a property's own date
});

test('moving the deadline voids what was sent for the old one', () => {
  const d = option({ notice_end: plus(200) });
  const stale = { 1: { deadline: plus(150), alerted_tiers: ['270', '180'], last_alert_on: plus(-1), alert_since: plus(-30), escalated_on: plus(-20) } };
  const a = one(d, stale);
  assert.equal(a.kind, 'tier');
  assert.equal(a.escalated, false);
  assert.deepEqual(a.nextState, { deadline: plus(200), alerted_tiers: ['270'], last_alert_on: TODAY, alert_since: TODAY, escalated_on: null });
});

test('due alerts come soonest first', () => {
  const due = dueAlerts([option({ id: 1, notice_end: plus(200) }), option({ id: 2, notice_end: plus(3) }), option({ id: 3, notice_end: plus(-2) })], {}, TODAY);
  assert.deepEqual(due.map(a => a.date.id), [3, 2, 1]);
});

// ── Recipients ───────────────────────────────────────────────────────────────────────────────────
const USERS = [
  { id: 1, name: 'Alex Rivera', email: 'alex@example.com', phone: '2155550101', user_type: 'executive', active: true },
  { id: 2, name: 'Jordan Blake', email: 'jordan@example.com', phone: null, user_type: 'executive', active: true },
  { id: 3, name: 'Casey Moore', email: 'casey@example.com', phone: '2155550103', user_type: 'it', active: true },
  { id: 4, name: 'Former Exec', email: 'former@example.com', phone: null, user_type: 'executive', active: false },
  { id: 5, name: 'Store Manager', email: 'mgr@example.com', phone: null, user_type: 'manager', active: true },
];

test('only active exec / IT accounts can ever be recipients', () => {
  assert.deepEqual(adminsOf(USERS).map(u => u.id), [1, 2, 3]);
  assert.deepEqual(cleanUserIds([1, '2', ' 3 ', 'x', null, 2, '1; DROP']), ['1', '2', '3']);
  assert.deepEqual(cleanUserIds('1'), []);
});

test('owners: the default pair, unless the date has its own valid owners', () => {
  const admins = adminsOf(USERS);
  assert.deepEqual(ownersOf({}, ['1', '2'], admins), ['1', '2']);
  assert.deepEqual(ownersOf({ owner_user_ids: ['3'] }, ['1', '2'], admins), ['3']);
  assert.deepEqual(ownersOf({ owner_user_ids: ['4', '5'] }, ['1', '2'], admins), ['1', '2']); // deactivated / not exec: back to default
  assert.deepEqual(ownersOf({}, ['4', '5', '99'], admins), []);
  assert.deepEqual(ownersOf({}, [], admins), []);
});

test('both owners get every alert; an escalated one also reaches the other exec / IT users, nobody else', () => {
  const due = dueAlerts([option({ id: 1, notice_end: plus(200) }), option({ id: 2, notice_end: plus(5) })], {
    2: { deadline: plus(5), alerted_tiers: ['7'], last_alert_on: plus(-7), alert_since: plus(-7), escalated_on: null },
  }, TODAY);
  const plan = planRecipients(due, ['1', '2'], USERS);
  const by = Object.fromEntries(plan.recipients.map(b => [b.user.id, b]));
  assert.deepEqual(Object.keys(by).sort(), ['1', '2', '3']);
  assert.deepEqual(by[1].items.map(a => a.date.id), [2, 1]);
  assert.deepEqual(by[2].items.map(a => a.date.id), [2, 1]);
  assert.deepEqual(by[3].items.map(a => a.date.id), [2]);      // only the escalated one
  assert.equal(by[1].sms, true);
  assert.equal(plan.unowned.length, 0);
});

test('with no owners configured nothing is addressed to anyone', () => {
  const due = dueAlerts([option({ notice_end: plus(5) })], {}, TODAY);
  const plan = planRecipients(due, [], USERS);
  assert.equal(plan.recipients.length, 0);
  assert.equal(plan.unowned.length, 1);
});

// ── Lists ────────────────────────────────────────────────────────────────────────────────────────
test('upcoming dates: the next 365 days and overdue, soonest first, without passed commencements', () => {
  const rows = upcomingDates([
    option({ id: 1, notice_end: plus(365) }),
    option({ id: 2, notice_end: plus(366) }),
    option({ id: 3, notice_end: plus(-400) }),
    option({ id: 4, notice_end: plus(10), status: 'done' }),
    { id: 5, lease_id: 10, lease_status: 'active', type: 'Lease Commencement', effective_date: plus(-900), status: 'open' },
    option({ id: 6, notice_end: plus(10), lease_status: 'expired' }),
  ], TODAY);
  assert.deepEqual(rows.map(r => r.id), [3, 1]);
  assert.equal(rows[0].days_left, -400);
  assert.equal(rows[1].deadline, plus(365));
});

test('weekly digest: due in 90 days, overdue, and the three problem lists', () => {
  const dates = [
    option({ id: 1, notice_end: plus(90) }),
    option({ id: 2, notice_end: plus(91) }),
    option({ id: 3, notice_end: plus(-12) }),
    option({ id: 4, notice_end: plus(-40), status: 'acknowledged' }),
    { id: 5, lease_id: 11, lease_status: 'active', type: 'Rent Deposit Return', effective_date: plus(-3), status: 'open' },
    { id: 6, lease_id: 11, lease_status: 'active', type: 'Lease Commencement', effective_date: plus(-700), status: 'open' },
    option({ id: 7, notice_end: plus(-5), status: 'declined' }),
  ];
  const leases = [
    { id: 10, name: 'Maple Court Unit 4', status: 'active', expiration_date: plus(500), doc_count: 2 },
    { id: 11, name: 'Harbor Row Pad B', status: 'active', expiration_date: plus(-1), doc_count: 0 },
    { id: 12, name: 'Old Mill Lot', status: 'expired', expiration_date: plus(-300), doc_count: 0 },
    { id: 13, name: 'Deleted Place', status: 'active', expiration_date: plus(-300), doc_count: 0, deleted_at: '2027-01-01T00:00:00Z' },
    { id: 14, name: 'Cedar Plaza', status: 'committed', expiration_date: null, doc_count: 0 },
  ];
  const g = buildDigest({ dates, leases, today: TODAY });
  assert.deepEqual(g.dueSoon.map(r => r.id), [1]);
  assert.deepEqual(g.overdue.map(r => r.id), [5, 3, 4]);                    // most recent first
  assert.deepEqual(g.problems.deadlinePassedOpen.map(r => r.id), [3]);      // an option, passed, still open
  assert.deepEqual(g.problems.expiredActive.map(l => l.id), [11]);
  assert.deepEqual(g.problems.noDocuments.map(l => l.id), [11, 14]);
});

test('wording', () => {
  assert.equal(whenPhrase(12), 'in 12 days');
  assert.equal(whenPhrase(1), 'in 1 day');
  assert.equal(whenPhrase(0), 'due today');
  assert.equal(whenPhrase(-1), '1 day overdue');
  assert.equal(whenPhrase(-9), '9 days overdue');
  assert.equal(reasonPhrase({ kind: 'tier', tier: 90, tierKey: '90', escalated: false }), '90-day warning');
  assert.equal(reasonPhrase({ kind: 'tier', tier: 90, tierKey: '90', escalated: true }), '90-day warning (escalated)');
  assert.equal(reasonPhrase({ kind: 'tier', tier: null, tierKey: 'overdue', escalated: false }), 'Deadline passed');
  assert.equal(reasonPhrase({ kind: 'repeat', tier: 30, tierKey: '30', escalated: false }), 'Weekly reminder');
  assert.equal(reasonPhrase({ kind: 'escalation', tier: 90, tierKey: '90', escalated: true }), 'Not acknowledged for 7 days');
});

// ── Editable warning days ────────────────────────────────────────────────────────────────────────
import { DEFAULT_TIERS, cleanTiers, tierDefaults, cleanUserTiers, wantsAlert, describeDates } from './alerts.mjs';

test('cleanTiers: whole numbers 1 to 3650, at most 12, duplicates dropped, largest first', () => {
  assert.deepEqual(cleanTiers([30, 90, '7', 90]), { ok: true, value: [90, 30, 7] });
  assert.deepEqual(cleanTiers(null), { ok: true, value: [] });
  assert.deepEqual(cleanTiers([]), { ok: true, value: [] });
  assert.equal(cleanTiers([1, 3650]).ok, true);
  for (const bad of [[0], [3651], [-5], [1.5], ['ten'], [null], 'x', { 0: 30 }, [[30]], [true]]) assert.equal(cleanTiers(bad).ok, false, JSON.stringify(bad));
  assert.equal(cleanTiers(Array.from({ length: 12 }, (_, i) => i + 1)).ok, true);
  assert.equal(cleanTiers(Array.from({ length: 13 }, (_, i) => i + 1)).ok, false);
});

test('tierDefaults: a saved list wins for its class; anything unusable falls back to the standard days', () => {
  assert.deepEqual(tierDefaults(null), { major: MAJOR_TIERS, minor: MINOR_TIERS });
  assert.deepEqual(tierDefaults({}), { major: MAJOR_TIERS, minor: MINOR_TIERS });
  assert.deepEqual(tierDefaults({ user_ids: ['1'] }), { major: MAJOR_TIERS, minor: MINOR_TIERS });
  assert.deepEqual(tierDefaults({ major: [120, 400, 120], minor: null }), { major: [400, 120], minor: MINOR_TIERS });
  assert.deepEqual(tierDefaults({ major: [], minor: ['x', 0, 45] }), { major: MAJOR_TIERS, minor: [45] });
  assert.deepEqual(DEFAULT_TIERS, { major: MAJOR_TIERS, minor: MINOR_TIERS });
});

test('saved defaults are used by every rule the same way, and a date\'s own list still wins', () => {
  const saved = { major: [120, 45], minor: [20] };
  const d = option({ notice_end: plus(100) });
  const deposit = { id: 2, lease_id: 10, lease_status: 'active', type: 'Rent Deposit Return', effective_date: plus(15), status: 'open' };
  // With nothing saved (or the argument left out) the standard days apply, exactly as before.
  assert.deepEqual(tiersFor(d), MAJOR_TIERS);
  assert.deepEqual(tiersFor(d, undefined), MAJOR_TIERS);
  assert.deepEqual(tiersFor(d, tierDefaults(null)), MAJOR_TIERS);
  assert.equal(tierOf(d, TODAY).tierKey, '180');
  // Saved defaults.
  assert.deepEqual(tiersFor(d, saved), [120, 45]);
  assert.deepEqual(tiersFor(deposit, saved), [20]);
  assert.equal(tierOf(d, TODAY, saved).tierKey, '120');
  assert.equal(ackKey(d, TODAY, saved), `${plus(100)}:120`);
  assert.equal(one(d, {}, TODAY).tierKey, '180');
  assert.equal(dueAlerts([d], {}, TODAY, saved)[0].tierKey, '120');
  assert.equal(dueAlerts([deposit], {}, TODAY, saved)[0].tierKey, '20');
  assert.equal(dueAlerts([deposit], {}, TODAY)[0].tierKey, '30');
  // A date further out than the saved list is not due, though the standard list would have fired.
  assert.equal(dueAlerts([option({ notice_end: plus(300) })], {}, TODAY, saved).length, 0);
  assert.equal(dueAlerts([option({ notice_end: plus(300) })], {}, TODAY).length, 1);
  // The date's own days beat both.
  const own = option({ notice_end: plus(100), warning_tiers: [200, 10] });
  assert.deepEqual(tiersFor(own, saved), [200, 10]);
  assert.equal(dueAlerts([own], {}, TODAY, saved)[0].tierKey, '200');
});

test('an acknowledgement and the "what is due" list agree under saved defaults', () => {
  const saved = { major: [120, 45], minor: [20] };
  const d = option({ notice_end: plus(100), status: 'acknowledged', acknowledged_at: '2027-03-01T15:00:00Z', acknowledged_key: ackKey(option({ notice_end: plus(100) }), TODAY, saved) });
  assert.equal(isAcknowledged(d, TODAY, saved), true);
  assert.equal(dueAlerts([d], {}, TODAY, saved).length, 0);
  assert.equal(describeDates([d], TODAY, saved)[0].acknowledged, true);
  assert.deepEqual(describeDates([d], TODAY, saved)[0].tiers, [120, 45]);
  // The same stored key under the standard days covers a different tier ('180'), so it is not current there.
  assert.equal(isAcknowledged(d, TODAY), false);
  // Next tier under the saved list: the acknowledgement no longer covers it and the alert fires.
  const later = plus(60);
  assert.equal(isAcknowledged(d, later, saved), false);
  assert.equal(dueAlerts([d], {}, later, saved)[0].tierKey, '45');
  // The digest lists by the same days.
  const g = buildDigest({ dates: [d], leases: [], today: TODAY, tierDefaults: saved });
  assert.equal(g.dueSoon.length, 0);
  assert.equal(buildDigest({ dates: [d], leases: [], today: plus(20), tierDefaults: saved }).dueSoon[0].tier, 120);
});

test('cleanUserTiers keeps numeric user ids with a usable list', () => {
  assert.deepEqual(cleanUserTiers({ 1: [30, 90], 2: [], abc: [30], 3: 'x', user_ids: ['1', '2'] }), { 1: [90, 30] });
  assert.deepEqual(cleanUserTiers(null), {});
  assert.deepEqual(cleanUserTiers([[30]]), {});
});

test('a personal choice only holds back first warnings at other day counts', () => {
  const mine = [90, 30, 7];
  assert.equal(wantsAlert({ kind: 'tier', tier: 180, escalated: false }, mine), false);
  assert.equal(wantsAlert({ kind: 'tier', tier: 90, escalated: false }, mine), true);
  assert.equal(wantsAlert({ kind: 'tier', tier: 180, escalated: false }, []), true);        // no choice made
  assert.equal(wantsAlert({ kind: 'tier', tier: 180, escalated: false }, undefined), true);
  assert.equal(wantsAlert({ kind: 'repeat', tier: 14, escalated: false }, mine), true);     // weekly reminder
  assert.equal(wantsAlert({ kind: 'tier', tier: null, tierKey: 'overdue', escalated: false }, mine), true); // deadline passed
  assert.equal(wantsAlert({ kind: 'escalation', tier: 180, escalated: true }, mine), true);
  assert.equal(wantsAlert({ kind: 'tier', tier: 180, escalated: true }, mine), true);       // already escalated
});

test('planRecipients: one owner filtered out still leaves the alert going to the other; all filtered = quiet', () => {
  const USERS2 = [
    { id: 1, name: 'Alex Rivera', user_type: 'executive', active: true },
    { id: 2, name: 'Jordan Blake', user_type: 'executive', active: true },
    { id: 3, name: 'Casey Moore', user_type: 'it', active: true },
  ];
  const due = dueAlerts([option({ id: 1, notice_end: plus(200) }), option({ id: 2, notice_end: plus(80) })], {}, TODAY); // 270-day and 90-day warnings
  const plan = planRecipients(due, ['1', '2'], USERS2, { 1: [90, 30, 7] });
  const got = Object.fromEntries(plan.recipients.map(b => [b.user.name, b.items.map(a => a.date.id)]));
  assert.deepEqual(got, { 'Alex Rivera': [2], 'Jordan Blake': [2, 1] });
  const far = due.find(a => a.date.id === 1);
  assert.deepEqual(far.recipientIds, ['2']);
  assert.deepEqual(far.skippedIds, ['1']);
  assert.equal(plan.quiet.length, 0);
  // Both owners chose days that leave the 270-day warning out: nobody is sent it, and it is listed as quiet.
  const due2 = dueAlerts([option({ id: 1, notice_end: plus(200) })], {}, TODAY);
  const both = planRecipients(due2, ['1', '2'], USERS2, { 1: [90], 2: [30] });
  assert.equal(both.recipients.length, 0);
  assert.deepEqual(both.quiet.map(a => a.date.id), [1]);
  assert.equal(both.unowned.length, 0);
  // Without a fourth argument nothing is filtered (the behaviour before personal choices existed).
  assert.equal(planRecipients(dueAlerts([option({ notice_end: plus(200) })], {}, TODAY), ['1', '2'], USERS2).recipients.length, 2);
});

test('quiet state: the tier counts as handled, but the "nobody acknowledged" clock does not start', () => {
  const a = one(option({ notice_end: plus(200) }));
  assert.deepEqual(a.nextState, { deadline: plus(200), alerted_tiers: ['270'], last_alert_on: TODAY, alert_since: TODAY, escalated_on: null });
  assert.deepEqual(a.quietState, { deadline: plus(200), alerted_tiers: ['270'], last_alert_on: TODAY, alert_since: null, escalated_on: null });
  // Recorded quietly: not offered again, and no escalation eight days on.
  const later = plus(8);
  assert.equal(one(option({ notice_end: plus(200) }), { 1: a.quietState }, later), null);
  // Recorded as sent: eight days on with no acknowledgement it escalates.
  assert.equal(one(option({ notice_end: plus(200) }), { 1: a.nextState }, later).kind, 'escalation');
  // A stretch that was already running keeps its start date.
  const running = one(option({ notice_end: plus(170) }), { 1: { deadline: plus(170), alerted_tiers: ['270'], last_alert_on: plus(-3), alert_since: plus(-3), escalated_on: null } });
  assert.equal(running.kind, 'tier');
  assert.equal(running.quietState.alert_since, plus(-3));
  // Inside 30 days the weekly reminder still comes after a quiet first warning.
  const near = one(option({ notice_end: plus(25) }));
  const week = plus(7);
  const again = one(option({ notice_end: plus(25) }), { 1: near.quietState }, week);
  assert.equal(again.kind, 'repeat');
  assert.equal(again.nextState.alert_since, week);
});

test('weekly digest: leases not yet verified and insurance past its deadline', () => {
  const dates = [
    { id: 1, lease_id: 10, lease_status: 'active', type: 'Insurance Certificate Renewal', effective_date: plus(-4), status: 'open' },
    { id: 2, lease_id: 10, lease_status: 'active', type: 'Tenant insurance due', effective_date: plus(-20), status: 'acknowledged' },
    { id: 3, lease_id: 10, lease_status: 'active', type: 'Insurance Certificate Renewal', effective_date: plus(-9), status: 'done' },      // settled
    { id: 4, lease_id: 10, lease_status: 'active', type: 'Insurance Certificate Renewal', effective_date: plus(12), status: 'open' },       // not due yet
    { id: 5, lease_id: 10, lease_status: 'active', type: 'Tax Appeal Deadline', effective_date: plus(-4), status: 'open' },                // not insurance
    { id: 6, lease_id: 12, lease_status: 'expired', type: 'Insurance Certificate Renewal', effective_date: plus(-4), status: 'open' },      // lease not live
  ];
  const leases = [
    { id: 10, name: 'Maple Court Unit 4', status: 'active', doc_count: 1, verified_at: null },
    { id: 11, name: 'Harbor Row Pad B', status: 'committed', doc_count: 1 },
    { id: 12, name: 'Old Mill Lot', status: 'expired', doc_count: 1, verified_at: null },
    { id: 13, name: 'Deleted Place', status: 'active', doc_count: 1, verified_at: null, deleted_at: '2027-01-01T00:00:00Z' },
    { id: 14, name: 'Cedar Plaza', status: 'active', doc_count: 1, verified_at: '2027-02-01T12:00:00Z' },
  ];
  const g = buildDigest({ dates, leases, today: TODAY });
  assert.deepEqual(g.problems.insuranceExpired.map(r => r.id), [1, 2]);   // most recent first
  assert.deepEqual(g.problems.unverified.map(l => l.id), [10, 11]);
  assert.deepEqual(g.changes, { groups: [], total: 0, shown: 0, more: 0 });
});
