// widget.mjs — data for the iPhone app's home-screen / lock-screen sales widget (v23.40).
//
//   POST { action: 'token' }   (Authorization: Bearer <portal session token>)
//     → { token, expiresIn }   A long-lived, READ-ONLY widget key for the signed-in person. The
//       iOS app asks for one right after sign-in and keeps it in the shared Keychain so the widget
//       can refresh on its own (a portal session lasts 12 hours; a widget can't sign itself in).
//       The key's kind is 'portal-widget', so it can never be used as a portal session
//       (require-user.js only accepts kind 'portal'), and this endpoint accepts nothing else.
//
//   POST { action: 'revoke' }   (widget key) → sign out in the app: this device's key stops working
//       on the server (widget_revoked_devices). Other devices of the same person are unaffected.
//   GET ?view=clock             (widget key) → office time clock status for office_staff linked to
//       Paycor: clocked out / on the clock / on a meal, today's punches, worked today, pay period so far,
//       and which buttons are allowed next (src/widget-clock.mjs).
//   POST { action: 'punch', punchType }  (widget key) → a punch from the widget's button. Same gates as
//       office-clock-punch.mjs (office_staff, linked, server time) plus: only the next punch that makes
//       sense is accepted, and it is stored with source 'widget' (or 'siri' when body.source says so).
//   GET ?view=approvals         (widget key) → counts of what's waiting for this person's approval —
//       the very same items as the sign-in popup (approval-inbox.mjs), src/widget-approvals.mjs.
//
//   App Store review (v23.41): usernames in WIDGET_DEMO_USERNAMES get sample data on every view and a
//   practice time clock (widget_demo_punches table — never office_clock_punches, never Paycor), whatever
//   their role. See src/widget-demo.mjs.
//
//   GET [?view=sales]           (Authorization: Bearer <widget key>)
//     → src/widget-summary.mjs buildWidgetSummary(): today's sales, labor %, vs same time last
//       week, week to date and the top stores — for the stores this person may see.
//       Self-renewing: once a key is more than a day old the reply also carries `renewedKey`, a
//       fresh 90-day key the widget saves in place of the old one. A phone that keeps refreshing
//       therefore never has to sign in again; one left unused for 90 days runs out. A renewed key
//       is only ever issued for a key that just passed every check below, so a deactivated or
//       signed-out-everywhere user can't renew their way back in.
//
// Every GET re-reads the person from Neon: a deactivated account, or one signed out everywhere
// (users.sessions_valid_from after the key was issued), stops getting data at once. Role, district
// list and store come from the database on each call too, never from the key, so a role or store
// change applies immediately. Unlike requireActiveUser this fails CLOSED on a DB error — sales
// figures are not served to an unverified key.
import { randomUUID } from 'node:crypto';
import { sql } from './_shared/db.mjs';
import { signToken, verifyToken } from './deal-lib/token.js';
import { requireActiveUser, sessionIsValid } from './auth-lib/require-user.js';
import { execToday } from './exec-lib/exec-data.mjs';
import { parseDistricts } from '../../src/director-scope.mjs';
import { widgetScopeFor, buildWidgetSummary } from '../../src/widget-summary.mjs';
import { clockStatus, punchAllowed, CLOCK_LABELS } from '../../src/widget-clock.mjs';
import { summarizeApprovals } from '../../src/widget-approvals.mjs';
import { payPeriodEndFor, dailyHoursFromPunches } from '../../src/office-clock-lib.mjs';
import { ensurePunchesTable, isLinkedToPaycor, etDateStr } from './office-clock-punch.mjs';
import { collectApprovalItems } from './approval-inbox.mjs';
import { demoUsernames, isDemoUser, demoToday, demoApprovalItems } from '../../src/widget-demo.mjs';

const WIDGET_KIND = 'portal-widget';
const WIDGET_TTL = 90 * 24 * 3600; // 90 days; the app mints a fresh one on every sign-in
const RENEW_AFTER = 24 * 3600;     // renew (sliding 90 days) once a key is a day old
const TODAY_CACHE_MS = 2 * 60 * 1000;

const json = (status, body) => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
});
const headersOf = (request) => Object.fromEntries(request.headers.entries());
const bearerOf = (request) => {
  const h = request.headers.get('authorization') || '';
  return h.startsWith('Bearer ') ? h.slice(7) : '';
};

// execToday reads ~90 blobs; widgets for many people refresh on their own schedule, so share one
// build per warm instance for a couple of minutes (the source data only changes every 30 minutes).
let todayCache = { at: 0, data: null };
async function cachedToday() {
  if (todayCache.data && Date.now() - todayCache.at < TODAY_CACHE_MS) return todayCache.data;
  const data = await execToday();
  if (!data?.error) todayCache = { at: Date.now(), data };
  return data;
}

// Per-device revocation (v23.40, security review): every key carries a device id (`did`) that stays the
// same through renewals. Signing out in the app sends POST {action:'revoke'}, which records that device
// id here, so the key stops working on the server too — not just deleted from the phone. Other phones of
// the same person keep working; "sign out everywhere" (users.sessions_valid_from) still stops them all.
let _revokedReady = false;
async function ensureRevokedTable(db) {
  if (_revokedReady) return;
  await db`CREATE TABLE IF NOT EXISTS widget_revoked_devices (
    device_id  text PRIMARY KEY,
    user_id    integer NOT NULL,
    revoked_at timestamptz NOT NULL DEFAULT now()
  )`;
  _revokedReady = true;
}

const signWidgetKey = (claims, secret) =>
  signToken({ kind: WIDGET_KIND, sub: claims.sub, username: claims.username, did: claims.did }, secret, { ttlSeconds: WIDGET_TTL });

async function mintToken(request, db, demoList) {
  const claims = await requireActiveUser({ headers: headersOf(request) }, db);
  if (!claims || claims.sub == null) return json(401, { error: 'unauthorized' });
  const role = claims.realUserType || claims.userType;
  // Don't hand out a key to someone who could never see a widget (the demo account always can).
  const probe = widgetScopeFor({ role, districts: ['x'], storePC: 'x' });
  if (!probe && !isDemoUser(claims.username, demoList)) return json(403, { error: 'no-widget' });
  const secret = process.env.DEAL_SESSION_SECRET;
  if (!secret) return json(500, { error: 'not configured' });
  const token = signWidgetKey({ sub: claims.sub, username: claims.username, did: randomUUID() }, secret);
  return json(200, { token, expiresIn: WIDGET_TTL });
}

// Verifies a widget key and re-reads the person from Neon. Returns { claims, row, secret } or a Response.
async function authWidgetKey(request, db, demoList) {
  const secret = process.env.DEAL_SESSION_SECRET;
  if (!secret) return json(500, { error: 'not configured' });
  const claims = verifyToken(bearerOf(request), secret);
  if (!claims || claims.kind !== WIDGET_KIND || claims.sub == null || typeof claims.did !== 'string' || !claims.did) {
    return json(401, { error: 'unauthorized' });
  }
  let row;
  try {
    await ensureRevokedTable(db);
    const revoked = await db`SELECT 1 FROM widget_revoked_devices WHERE device_id = ${claims.did}`;
    if (revoked.length) return json(401, { error: 'unauthorized' });
    const rows = await db`SELECT username, user_type, district, director_districts, store_pc, active, sessions_valid_from
                          FROM users WHERE id = ${claims.sub}`;
    row = rows[0];
  } catch {
    return json(503, { error: 'try again' });
  }
  if (!row || row.active === false || !sessionIsValid(claims, row.sessions_valid_from)) {
    return json(401, { error: 'unauthorized' });
  }
  // Demo is decided by the username in the database, not the key.
  return { claims, row, secret, demo: isDemoUser(row.username, demoList) };
}

// Sign out in the app: stop this device's key on the server. Needs only a genuine (signed, unexpired)
// widget key — a deactivated user can still revoke their own device. Idempotent.
async function revokeKey(request, db) {
  const secret = process.env.DEAL_SESSION_SECRET;
  if (!secret) return json(500, { error: 'not configured' });
  const claims = verifyToken(bearerOf(request), secret);
  if (!claims || claims.kind !== WIDGET_KIND || claims.sub == null || typeof claims.did !== 'string' || !claims.did) {
    return json(401, { error: 'unauthorized' });
  }
  try {
    await ensureRevokedTable(db);
    await db`INSERT INTO widget_revoked_devices (device_id, user_id) VALUES (${claims.did}, ${claims.sub})
             ON CONFLICT (device_id) DO NOTHING`;
  } catch {
    return json(503, { error: 'try again' });
  }
  return json(200, { ok: true });
}

// Sliding 90 days: a key more than a day old gets a fresh one back on any successful read.
function withRenewal(data, { claims, secret }) {
  const ageSec = Math.floor(Date.now() / 1000) - (Number(claims.iat) || 0);
  if (ageSec >= RENEW_AFTER) {
    data.renewedKey = signWidgetKey(claims, secret); // same device id, so a revoke still covers it
  }
  return data;
}

const districtsOf = (row) => (row.user_type === 'director' ? parseDistricts(row.director_districts) : (row.district != null ? [row.district] : []));

async function salesView(auth, loadToday) {
  const { row } = auth;
  if (auth.demo) {
    const data = buildWidgetSummary(demoToday(), { kind: 'all' });
    data.scope.label = 'Sample data';
    data.demo = true;
    return json(200, withRenewal(data, auth));
  }
  const scope = widgetScopeFor({ role: row.user_type, districts: districtsOf(row), storePC: row.store_pc });
  if (!scope) return json(403, { error: 'no-widget' });
  const data = buildWidgetSummary(await loadToday(), scope);
  if (data.error) return json(503, data);
  return json(200, withRenewal(data, auth));
}

// ── Office time clock ─────────────────────────────────────────────────────────────────────────────
// Only office_staff linked to Paycor — the same two gates as office-clock-punch.mjs, re-checked live.
async function clockState(clock, db, userId) {
  const today = await clock.todayPunches(db, userId);
  const now = new Date();
  const status = clockStatus(today, now);
  // Pay period so far: completed days from the portal's own day math + today's running total.
  const todayEt = etDateStr(now);
  const period = await clock.periodPunches(db, userId);
  const earlier = dailyHoursFromPunches(period.filter((p) => etDateStr(new Date(p.capturedAt)) !== todayEt))
    .reduce((a, d) => a + (Number(d.totalMinutes) || 0), 0);
  return { linked: true, ...status, periodMinutes: earlier + status.workedMinutesToday, periodEnd: payPeriodEndFor(todayEt) };
}

async function clockView(auth, db, clock) {
  if (auth.row.user_type !== 'office_staff' && !auth.demo) return json(403, { error: 'no-clock' });
  if (!(await clock.linked(db, auth.claims.sub))) return json(200, withRenewal({ linked: false }, auth));
  return json(200, withRenewal(await clockState(clock, db, auth.claims.sub), auth));
}

async function widgetPunch(auth, db, clock, punchType, source = 'widget') {
  if (auth.row.user_type !== 'office_staff' && !auth.demo) return json(403, { error: 'no-clock' });
  if (!CLOCK_LABELS[punchType]) return json(400, { error: 'invalid punchType' });
  if (!(await clock.linked(db, auth.claims.sub))) return json(409, { error: 'not linked to Paycor yet — contact IT' });
  // Never out of order from a widget (no double clock-in, no meal end without a meal start).
  if (!punchAllowed(punchType, await clock.todayPunches(db, auth.claims.sub))) {
    return json(409, { error: 'out-of-order', state: await clockState(clock, db, auth.claims.sub) });
  }
  await clock.insertPunch(db, auth.claims.sub, punchType, source);
  return json(200, { ok: true, ...(await clockState(clock, db, auth.claims.sub)) });
}

const defaultClock = {
  linked: (db, id) => isLinkedToPaycor(db, id),
  async todayPunches(db, id) {
    await ensurePunchesTable(db);
    const rows = await db`SELECT punch_type, captured_at FROM office_clock_punches
      WHERE user_id = ${id}
        AND captured_at >= (date_trunc('day', now() AT TIME ZONE 'America/New_York') AT TIME ZONE 'America/New_York')
      ORDER BY captured_at ASC`;
    return rows.map((r) => ({ punchType: r.punch_type, capturedAt: new Date(r.captured_at).toISOString() }));
  },
  async periodPunches(db, id) {
    await ensurePunchesTable(db);
    const periodEnd = payPeriodEndFor(etDateStr(new Date()));
    const rows = await db`SELECT punch_type, captured_at FROM office_clock_punches
      WHERE user_id = ${id} AND pay_period_end = ${periodEnd} ORDER BY captured_at ASC`;
    return rows.map((r) => ({ punchType: r.punch_type, capturedAt: new Date(r.captured_at).toISOString() }));
  },
  async insertPunch(db, id, punchType, source = 'widget') {
    await ensurePunchesTable(db);
    // Server time, same pay-period rule as office-clock-punch.mjs. source 'widget' / 'siri' so IT can
    // see in review where it came from (iPhone widget button, or Siri / Action Button / Control Center).
    const capturedAt = new Date();
    await db`INSERT INTO office_clock_punches (user_id, punch_type, captured_at, pay_period_end, source, paycor_status)
             VALUES (${id}, ${punchType}, ${capturedAt.toISOString()}, ${payPeriodEndFor(etDateStr(capturedAt))}, ${source}, 'unsent')`;
  },
};

// Practice clock for the demo account: always "linked", punches kept apart from real ones.
let _demoPunchesReady = false;
async function ensureDemoPunchesTable(db) {
  if (_demoPunchesReady) return;
  await db`CREATE TABLE IF NOT EXISTS widget_demo_punches (
    id          serial PRIMARY KEY,
    user_id     integer NOT NULL,
    punch_type  text NOT NULL,
    captured_at timestamptz NOT NULL DEFAULT now()
  )`;
  _demoPunchesReady = true;
}
export const demoClock = {
  linked: async () => true,
  async todayPunches(db, id) {
    await ensureDemoPunchesTable(db);
    const rows = await db`SELECT punch_type, captured_at FROM widget_demo_punches
      WHERE user_id = ${id}
        AND captured_at >= (date_trunc('day', now() AT TIME ZONE 'America/New_York') AT TIME ZONE 'America/New_York')
      ORDER BY captured_at ASC`;
    return rows.map((r) => ({ punchType: r.punch_type, capturedAt: new Date(r.captured_at).toISOString() }));
  },
  async periodPunches(db, id) {
    await ensureDemoPunchesTable(db);
    const rows = await db`SELECT punch_type, captured_at FROM widget_demo_punches
      WHERE user_id = ${id} AND captured_at >= now() - interval '14 days' ORDER BY captured_at ASC`;
    return rows.map((r) => ({ punchType: r.punch_type, capturedAt: new Date(r.captured_at).toISOString() }));
  },
  async insertPunch(db, id, punchType) {
    await ensureDemoPunchesTable(db);
    await db`INSERT INTO widget_demo_punches (user_id, punch_type) VALUES (${id}, ${punchType})`;
  },
};

// ── Approvals ───────────────────────────────────────────────────────────────────────────────────
// Exactly what the sign-in popup shows this person (approval-inbox.mjs collectApprovalItems).
async function approvalsView(auth, db, loadApprovals) {
  const { row, claims } = auth;
  const real = row.user_type;
  const districts = districtsOf(row);
  const authed = {
    sub: claims.sub, realUserType: real, userType: real === 'director' ? 'dm' : real,
    district: real === 'director' ? (districts[0] ?? null) : row.district, districts,
  };
  const items = auth.demo ? demoApprovalItems() : await loadApprovals(db, authed);
  return json(200, withRenewal(summarizeApprovals(items), auth));
}

// Dependencies are injectable for tests (src/widget-endpoint.test.mjs); production uses Neon + blobs.
export function createWidgetHandler({ db = () => sql(), loadToday = cachedToday, clock = defaultClock, practiceClock = demoClock, loadApprovals = collectApprovalItems, demoList = null } = {}) {
  return async (request) => {
    const conn = db();
    const demos = demoList || demoUsernames(); // read per request so an env change applies at once
    const clockFor = (auth) => (auth.demo ? practiceClock : clock);
    if (request.method === 'GET') {
      const auth = await authWidgetKey(request, conn, demos);
      if (auth instanceof Response) return auth;
      const view = new URL(request.url).searchParams.get('view') || 'sales';
      if (view === 'sales') return salesView(auth, loadToday);
      if (view === 'clock') return clockView(auth, conn, clockFor(auth));
      if (view === 'approvals') return approvalsView(auth, conn, loadApprovals);
      return json(400, { error: 'unknown view' });
    }
    if (request.method === 'POST') {
      let body = {};
      try { body = await request.json(); } catch { /* empty body */ }
      if (body.action === 'token') return mintToken(request, conn, demos);
      if (body.action === 'revoke') return revokeKey(request, conn);
      if (body.action === 'punch') {
        const auth = await authWidgetKey(request, conn, demos);
        if (auth instanceof Response) return auth;
        // Only these two labels are ever stored; anything else is treated as the widget.
        const source = body.source === 'siri' ? 'siri' : 'widget';
        return widgetPunch(auth, conn, clockFor(auth), body.punchType, source);
      }
      return json(400, { error: 'unknown action' });
    }
    return json(405, { error: 'method not allowed' });
  };
}

export default createWidgetHandler();
