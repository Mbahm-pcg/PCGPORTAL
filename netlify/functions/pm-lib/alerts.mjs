// @ts-check
// Property Management: critical-date alert rules. Pure: no I/O, no clock of its own, no dependencies
// outside pm-lib (changes.mjs, also pure, words the "what changed this week" list).
// Tested in alerts.test.mjs; used by alerts-run.mjs (the daily job and the in-portal preview).
import { weekChanges } from './changes.mjs';
//
// Dates are ISO 'YYYY-MM-DD' strings in US Eastern terms and are only ever compared as whole days,
// so a deadline can't slip a day around midnight UTC.
//
// The rules (owner decisions, 2026-12-06):
//   • An alert counts down to the notice deadline where the date has one, otherwise its effective date.
//   • Options, expirations, terminations and anything with a notice deadline warn at 365, 270, 180, 90,
//     30, 14 and 7 days. Smaller deadlines warn at 60, 30 and 7. A date's own warning_tiers win.
//   • Each (date, tier) fires once. Inside 30 days an unacknowledged date repeats every 7 days.
//   • Unacknowledged for 7 days → the other exec / IT users are added until someone acknowledges.
//   • An acknowledgement covers the tier it was given in. The next tier alerts again.
//   • Text messages only inside 14 days.

export const MAJOR_TIERS = [365, 270, 180, 90, 30, 14, 7];
export const MINOR_TIERS = [60, 30, 7];
/** The standard warning days per class. Saved defaults (pm_settings 'alert_tiers') are passed in over these. */
export const DEFAULT_TIERS = Object.freeze({ major: MAJOR_TIERS, minor: MINOR_TIERS });
export const MAX_TIERS = 12;
export const MAX_TIER_DAYS = 3650;
export const REPEAT_WITHIN_DAYS = 30;
export const REPEAT_EVERY_DAYS = 7;
export const ESCALATE_AFTER_DAYS = 7;
export const SMS_WITHIN_DAYS = 14;
/** A date this far past its deadline stops alerting day to day; it stays in the weekly digest. */
export const OVERDUE_ALERT_DAYS = 30;
export const DIGEST_AHEAD_DAYS = 90;
export const UPCOMING_AHEAD_DAYS = 365;
const SETTLED = new Set(['exercised', 'declined', 'done']);
const LIVE_LEASE = new Set(['active', 'committed']);

// ── Days ─────────────────────────────────────────────────────────────────────────────────────────
const iso = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);
const dayNumber = (d) => Math.round(Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / 86400000);

/** Today as 'YYYY-MM-DD' on the US Eastern calendar. */
export function etDay(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}
/** Whole days from `from` to `to` (negative = `to` is earlier); null when either is not a date. */
export function dayDiff(from, to) {
  const a = iso(from), b = iso(to);
  return a && b ? dayNumber(b) - dayNumber(a) : null;
}
/** 0 = Sunday … 6 = Saturday, for an ISO day. */
export function weekday(day) {
  const d = iso(day);
  return d ? new Date(Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10))).getUTCDay() : null;
}
export const isDigestDay = (day) => weekday(day) === 1;

// ── Mode switch (env PM_ALERTS_LIVE) ─────────────────────────────────────────────────────────────
/**
 * unset / anything else → 'off' (log only), 'shadow' → everything to PM_ALERTS_SHADOW_EMAIL only,
 * 'true' → 'live'. Shadow without an address falls back to off.
 * @returns {{ mode: 'off' | 'shadow' | 'live', shadowEmail: string | null, note: string | null }}
 */
export function alertMode(env = {}) {
  const flag = String(env.PM_ALERTS_LIVE || '').trim().toLowerCase();
  const shadowEmail = String(env.PM_ALERTS_SHADOW_EMAIL || '').trim() || null;
  if (flag === 'true') return { mode: 'live', shadowEmail: null, note: null };
  if (flag === 'shadow') {
    if (shadowEmail && /^[^\s@]+@[^\s@]+$/.test(shadowEmail)) return { mode: 'shadow', shadowEmail, note: null };
    return { mode: 'off', shadowEmail: null, note: 'shadow mode needs PM_ALERTS_SHADOW_EMAIL; running log-only' };
  }
  return { mode: 'off', shadowEmail: null, note: flag ? `PM_ALERTS_LIVE="${flag}" is not recognised; running log-only` : null };
}

// ── One date ─────────────────────────────────────────────────────────────────────────────────────
/** The day the countdown runs to: the notice deadline if there is one, else the effective date. */
export const deadlineOf = (d) => iso(d?.notice_end) || iso(d?.effective_date) || null;

/**
 * 'event'  - something that simply happens (commencement, possession): warned about ahead, never "overdue"
 * 'major'  - an option, expiration, termination or anything with a notice deadline
 * 'minor'  - every other deadline (deposit return, insurance, tax appeal, permits…)
 */
export function dateClass(d) {
  const type = String(d?.type || '');
  if (/commencement|possession/i.test(type)) return 'event';
  if (iso(d?.notice_end) || /renew|option|expir|terminat|purchase|refusal|rofr|rofo|notice/i.test(type)) return 'major';
  return 'minor';
}

// ── Warning days ─────────────────────────────────────────────────────────────────────────────────
const usableTiers = (v) => [...new Set((Array.isArray(v) ? v : []).map(Number).filter(n => Number.isInteger(n) && n > 0 && n <= MAX_TIER_DAYS))].sort((a, b) => b - a);

/**
 * Check a list of warning days typed by a person: whole numbers 1 to 3650, at most 12 of them.
 * → { ok: true, value } with duplicates dropped and the largest first ([] for null or an empty list),
 *   or { ok: false } when anything in it is not usable.
 */
export function cleanTiers(raw) {
  if (raw === null || raw === undefined) return { ok: true, value: [] };
  if (!Array.isArray(raw) || raw.length > 60) return { ok: false, value: [] };
  const out = [];
  for (const x of raw) {
    const n = typeof x === 'number' ? x : (typeof x === 'string' && /^\d{1,4}$/.test(x.trim()) ? Number(x.trim()) : NaN);
    if (!Number.isInteger(n) || n < 1 || n > MAX_TIER_DAYS) return { ok: false, value: [] };
    if (!out.includes(n)) out.push(n);
  }
  if (out.length > MAX_TIERS) return { ok: false, value: [] };
  return { ok: true, value: out.sort((a, b) => b - a) };
}

/**
 * The warning days in force for the two classes: what is saved (pm_settings 'alert_tiers',
 * { major, minor }) where it holds a usable list, otherwise the standard ones.
 * @returns {{ major: number[], minor: number[] }}
 */
export function tierDefaults(saved) {
  const major = usableTiers(saved?.major), minor = usableTiers(saved?.minor);
  return { major: major.length ? major : MAJOR_TIERS, minor: minor.length ? minor : MINOR_TIERS };
}

/** Per-person choices (pm_settings 'alert_user_tiers', { [userId]: number[] }) → the usable ones only. */
export function cleanUserTiers(saved) {
  const out = {};
  for (const [id, list] of Object.entries(saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {})) {
    const tiers = usableTiers(list);
    if (/^\d{1,18}$/.test(id) && tiers.length) out[id] = tiers;
  }
  return out;
}

/**
 * The warning tiers for a date, largest first: its own list if it has a usable one, else the default
 * for its class. `defaults` is the saved { major, minor } (tierDefaults); left out = the standard ones.
 */
export function tiersFor(d, defaults = DEFAULT_TIERS) {
  const own = usableTiers(d?.warning_tiers);
  if (own.length) return own;
  const cls = dateClass(d) === 'major' ? 'major' : 'minor';
  const set = usableTiers(defaults?.[cls]);
  return set.length ? set : usableTiers(DEFAULT_TIERS[cls]);
}

/**
 * Where a date stands today.
 * tierKey: the smallest tier the date is inside ('90'), 'overdue' once the deadline has passed, or
 * null when it is further out than its largest tier (or has no deadline).
 * @returns {{ deadline: string | null, daysLeft: number | null, tier: number | null, tierKey: string | null }}
 */
export function tierOf(d, today, defaults = DEFAULT_TIERS) {
  const deadline = deadlineOf(d);
  const daysLeft = deadline ? dayDiff(today, deadline) : null;
  if (daysLeft === null) return { deadline, daysLeft: null, tier: null, tierKey: null };
  if (daysLeft < 0) return { deadline, daysLeft, tier: null, tierKey: 'overdue' };
  const inside = tiersFor(d, defaults).filter(t => daysLeft <= t);
  const tier = inside.length ? inside[inside.length - 1] : null;
  return { deadline, daysLeft, tier, tierKey: tier === null ? null : String(tier) };
}

/** What an acknowledgement given today is stamped with: the deadline and the tier it covers. */
export function ackKey(d, today, defaults = DEFAULT_TIERS) {
  const t = tierOf(d, today, defaults);
  return t.deadline ? `${t.deadline}:${t.tierKey ?? 'none'}` : null;
}
/** True while the acknowledgement on the date still covers where the date stands today. */
export function isAcknowledged(d, today, defaults = DEFAULT_TIERS) {
  return d?.status === 'acknowledged' && !!d.acknowledged_at && !!d.acknowledged_key && d.acknowledged_key === ackKey(d, today, defaults);
}
export const isSettled = (d) => SETTLED.has(d?.status);
/** A date is watched when it is not settled and its lease (if it has one) is live. */
export function isWatched(d) {
  if (isSettled(d)) return false;
  if (d?.lease_id == null) return true;
  return !d.lease_deleted_at && LIVE_LEASE.has(d.lease_status);
}

// ── What is due to fire today ────────────────────────────────────────────────────────────────────
const cleanState = (s, deadline) => {
  // State recorded against an older deadline is void: a moved deadline starts over.
  const ok = s && iso(s.deadline) === deadline;
  return {
    alerted_tiers: ok && Array.isArray(s.alerted_tiers) ? s.alerted_tiers.map(String) : [],
    last_alert_on: ok ? iso(s.last_alert_on) : null,
    alert_since: ok ? iso(s.alert_since) : null,
    escalated_on: ok ? iso(s.escalated_on) : null,
  };
};

/**
 * @param {object[]} dates   pm_dates rows (with lease_status / lease_deleted_at when they belong to a lease)
 * @param {Map<string, object> | Record<string, object>} stateById  what has already been sent, per date id
 * @param {string} today     ISO day, US Eastern
 * @param {{ major: number[], minor: number[] }} [defaults]  the saved warning days (tierDefaults)
 * @returns {{ date: object, deadline: string, daysLeft: number, tier: number | null, tierKey: string,
 *             kind: 'tier' | 'repeat' | 'escalation', escalated: boolean, sms: boolean, nextState: object, quietState: object }[]}
 *   kind 'tier' = first alert for this tier; 'repeat' = the weekly reminder inside 30 days;
 *   'escalation' = nothing else is due today, but it has now gone 7 days unacknowledged.
 *   escalated = the other exec / IT users are included.
 *   quietState = what to record when the warning was due but every recipient had chosen not to get
 *   it: the tier counts as handled, but the 7-day "nobody acknowledged" clock does not start.
 */
export function dueAlerts(dates, stateById, today, defaults = DEFAULT_TIERS) {
  const get = (id) => (stateById instanceof Map ? stateById.get(String(id)) : stateById?.[String(id)]);
  const out = [];
  for (const d of dates || []) {
    if (!isWatched(d)) continue;
    const t = tierOf(d, today, defaults);
    if (t.deadline === null || t.tierKey === null) continue;
    if (t.daysLeft < 0 && (dateClass(d) === 'event' || t.daysLeft < -OVERDUE_ALERT_DAYS)) continue;
    if (isAcknowledged(d, today, defaults)) continue;

    const s = cleanState(get(d.id), t.deadline);
    const isNewTier = !s.alerted_tiers.includes(t.tierKey);
    const sinceLast = s.last_alert_on ? dayDiff(s.last_alert_on, today) : null;
    const isRepeat = !isNewTier && t.daysLeft <= REPEAT_WITHIN_DAYS && sinceLast !== null && sinceLast >= REPEAT_EVERY_DAYS;

    // The unacknowledged stretch. It starts over when someone acknowledged after it began.
    const ackDay = d.acknowledged_at ? etDay(new Date(d.acknowledged_at)) : null;
    const fresh = !s.alert_since || (ackDay !== null && ackDay >= s.alert_since);
    let since = fresh ? null : s.alert_since;
    let escalatedOn = fresh ? null : s.escalated_on;
    const waited = since ? dayDiff(since, today) : null;
    const escalateNow = !escalatedOn && waited !== null && waited >= ESCALATE_AFTER_DAYS;

    if (!isNewTier && !isRepeat && !escalateNow) continue;
    const sinceBefore = since;
    if (!since) since = today;
    if (escalateNow) escalatedOn = today;
    const alerted = [...new Set([...s.alerted_tiers, t.tierKey])];
    out.push({
      date: d, deadline: t.deadline, daysLeft: t.daysLeft, tier: t.tier, tierKey: t.tierKey,
      kind: isNewTier ? 'tier' : isRepeat ? 'repeat' : 'escalation',
      escalated: !!escalatedOn,
      sms: t.daysLeft <= SMS_WITHIN_DAYS,
      nextState: {
        deadline: t.deadline,
        alerted_tiers: alerted,
        last_alert_on: today, alert_since: since, escalated_on: escalatedOn,
      },
      quietState: { deadline: t.deadline, alerted_tiers: alerted, last_alert_on: today, alert_since: sinceBefore, escalated_on: escalatedOn },
    });
  }
  return out.sort((a, b) => a.daysLeft - b.daysLeft || String(a.date.lease_name || '').localeCompare(String(b.date.lease_name || '')));
}

// ── Who hears about it ───────────────────────────────────────────────────────────────────────────
const ids = (v) => [...new Set((Array.isArray(v) ? v : []).map(x => String(x ?? '').trim()).filter(x => /^\d{1,18}$/.test(x)))];
export const cleanUserIds = ids;

/** Only active exec / IT accounts ever receive anything. `users` rows: { id, user_type, active }. */
export function adminsOf(users) {
  return (users || []).filter(u => u && u.active !== false && (u.user_type === 'executive' || u.user_type === 'it'));
}

/**
 * The owners of one date: its own list when it has one that still holds an active exec / IT user,
 * otherwise the default owners. Ids only, as strings; [] means nobody is configured.
 */
export function ownersOf(d, defaultOwnerIds, admins) {
  const allowed = new Set((admins || []).map(u => String(u.id)));
  const own = ids(d?.owner_user_ids).filter(id => allowed.has(id));
  return own.length ? own : ids(defaultOwnerIds).filter(id => allowed.has(id));
}

/**
 * A person's own choice of warning days ("only send me first warnings at 90, 30 and 7").
 * It only ever holds back the FIRST alert for a warning tier that is not on their list. Weekly
 * reminders inside 30 days, a passed deadline and anything escalated always reach them.
 * `myTiers` empty or missing = no choice made = everything.
 */
export function wantsAlert(a, myTiers) {
  const mine = usableTiers(myTiers);
  if (!mine.length) return true;
  if (a?.kind !== 'tier' || a.escalated || a.tier === null || a.tier === undefined) return true;
  return mine.includes(Number(a.tier));
}

/**
 * Turn the due alerts into one bundle per person.
 * @param {Record<string, number[]>} [userTiers]  per-person warning days (cleanUserTiers); {} = nobody chose
 * @returns {{ recipients: { user: object, items: object[], sms: boolean }[], unowned: object[], quiet: object[] }}
 *   unowned = alerts with no owner to send to (owners not configured); nothing is sent for those.
 *   quiet   = alerts every recipient chose not to get: nothing is sent, but they are recorded
 *             (with quietState) so the same warning is not offered again tomorrow.
 *   Each alert gets recipientIds (who hears it) and skippedIds (who chose not to).
 */
export function planRecipients(due, defaultOwnerIds, users, userTiers = {}) {
  const admins = adminsOf(users);
  const byId = new Map(admins.map(u => [String(u.id), u]));
  const bundles = new Map();
  const unowned = [];
  const quiet = [];
  for (const a of due || []) {
    const owners = ownersOf(a.date, defaultOwnerIds, admins);
    if (!owners.length) { unowned.push(a); continue; }
    const everyone = a.escalated ? [...new Set([...owners, ...admins.map(u => String(u.id))])] : owners;
    const to = everyone.filter(id => wantsAlert(a, userTiers?.[id]));
    a.recipientIds = to;
    a.skippedIds = everyone.filter(id => !to.includes(id));
    if (!to.length) { quiet.push(a); continue; }
    for (const id of to) {
      if (!bundles.has(id)) bundles.set(id, { user: byId.get(id), items: [], sms: false });
      const b = bundles.get(id);
      b.items.push(a);
      if (a.sms) b.sms = true;
    }
  }
  return { recipients: [...bundles.values()], unowned, quiet };
}

// ── Weekly digest and the "Upcoming dates" list ──────────────────────────────────────────────────
/** One row per watched date with a deadline, for lists: days left, tier, class, acknowledged or not. */
export function describeDates(dates, today, defaults = DEFAULT_TIERS) {
  const rows = [];
  for (const d of dates || []) {
    if (!isWatched(d)) continue;
    const t = tierOf(d, today, defaults);
    if (t.deadline === null) continue;
    rows.push({ ...d, deadline: t.deadline, days_left: t.daysLeft, tier: t.tier, tiers: tiersFor(d, defaults), date_class: dateClass(d), acknowledged: isAcknowledged(d, today, defaults) });
  }
  return rows.sort((a, b) => a.days_left - b.days_left);
}

/** Watched dates due within `ahead` days, plus overdue ones (events that have simply passed are left out). */
export function upcomingDates(dates, today, ahead = UPCOMING_AHEAD_DAYS, defaults = DEFAULT_TIERS) {
  return describeDates(dates, today, defaults).filter(r => (r.days_left < 0 ? r.date_class !== 'event' : r.days_left <= ahead));
}

/**
 * @param {{ dates: object[], leases: object[], today: string, tierDefaults?: object, history?: object[] }} input
 *   leases: { id, name, status, expiration_date, doc_count, verified_at, deleted_at }
 *   history: the recent pm_history rows (with lease_name / date_type), for "What changed this week"
 * @returns {{ dueSoon: object[], overdue: object[], changes: ReturnType<typeof weekChanges>, total: number,
 *   problems: { expiredActive: object[], noDocuments: object[], deadlinePassedOpen: object[], unverified: object[], insuranceExpired: object[] } }}
 *   unverified = live leases nobody has checked against the documents yet.
 *   insuranceExpired = an insurance date past its deadline that nobody has marked done.
 */
export function buildDigest({ dates, leases, today, tierDefaults: defaults = DEFAULT_TIERS, history = [] }) {
  const rows = describeDates(dates, today, defaults);
  const dueSoon = rows.filter(r => r.days_left >= 0 && r.days_left <= DIGEST_AHEAD_DAYS);
  const overdue = rows.filter(r => r.days_left < 0 && r.date_class !== 'event').sort((a, b) => b.days_left - a.days_left);
  const live = (leases || []).filter(l => !l.deleted_at);
  const expiredActive = live.filter(l => l.status === 'active' && iso(l.expiration_date) && dayDiff(today, l.expiration_date) < 0);
  const noDocuments = live.filter(l => LIVE_LEASE.has(l.status) && Number(l.doc_count || 0) === 0);
  const deadlinePassedOpen = overdue.filter(r => r.date_class === 'major' && r.status === 'open');
  const unverified = live.filter(l => LIVE_LEASE.has(l.status) && !l.verified_at);
  const insuranceExpired = rows.filter(r => r.days_left < 0 && /insur/i.test(String(r.type || ''))).sort((a, b) => b.days_left - a.days_left);
  const problems = { expiredActive, noDocuments, deadlinePassedOpen, unverified, insuranceExpired };
  return { dueSoon, overdue, problems, changes: weekChanges(history, today), total: dueSoon.length + overdue.length + expiredActive.length + noDocuments.length };
}

// ── Wording ──────────────────────────────────────────────────────────────────────────────────────
export const fmtDay = (v) => { const d = iso(v); return d ? `${d.slice(5, 7)}/${d.slice(8, 10)}/${d.slice(0, 4)}` : ''; };
export function whenPhrase(daysLeft) {
  if (daysLeft === null || daysLeft === undefined) return '';
  if (daysLeft < 0) return `${-daysLeft} day${daysLeft === -1 ? '' : 's'} overdue`;
  if (daysLeft === 0) return 'due today';
  return `in ${daysLeft} day${daysLeft === 1 ? '' : 's'}`;
}
export function reasonPhrase(a) {
  const base = a.kind === 'repeat' ? 'Weekly reminder' : a.kind === 'escalation' ? 'Not acknowledged for 7 days'
    : a.tierKey === 'overdue' ? 'Deadline passed' : `${a.tier}-day warning`;
  return a.escalated && a.kind !== 'escalation' ? `${base} (escalated)` : base;
}
