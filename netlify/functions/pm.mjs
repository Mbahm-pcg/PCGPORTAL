// pm.mjs — Property Management (v23.58; critical-date alerts added in phase 2): leases the company
// pays and leases that pay the company.
//
// Exec / IT only (pm-lib/access.mjs). Every write is validated (pm-lib/clean.mjs) and recorded in
// pm_history with who, when, before and after. Nothing here deletes, and nothing updates pm_history.
//
//   POST { action: 'probe' }                          → { level }   (null = no access; the app hides the tab)
//   POST { action: 'list' }                           → { leases, properties }
//   POST { action: 'lease', id }                      → { lease, property, amendments, rent_steps, dates,
//                                                         clauses, contacts, documents, notes }
//   POST { action: 'saveProperty', property }         → { property }        (with id = update)
//   POST { action: 'saveLease', lease }               → { lease }
//   POST { action: 'saveDate', date }                 → { date }
//   POST { action: 'saveRentStep', rent_step }        → { rent_step }
//   POST { action: 'saveContact', contact, lease_id?, role? } → { contact }
//   POST { action: 'setVerified', id, verified }      → { lease }
//   POST { action: 'addNote', lease_id, body }        → { note }
//   POST { action: 'history', lease_id }              → { history }
//   POST { action: 'acknowledgeDate', id }            → { date }   (status → acknowledged; covers the current warning tier)
//   POST { action: 'unacknowledgeDate', id }          → { date }   (status → open)
//   POST { action: 'setDateOwners', id, user_ids }    → { date }   ([] or null = back to the default owners)
//   POST { action: 'upcomingDates' }                  → { today, dates }  every lease: next 365 days and overdue
//   POST { action: 'alertSettings' }                  → { owner_ids, candidates, mode, shadow_email_set, runs }
//   POST { action: 'setAlertOwners', user_ids }       → { owner_ids }     (active exec / IT accounts only)
//   POST { action: 'alertPreview' }                   → { preview }  what pm-alerts-cron would send now; sends nothing
//   POST { action: 'setDateTiers', id, tiers }        → { date }   one date's own warning days ([] or null = the standard days)
//   POST { action: 'setAlertTiers', major, minor }    → { tiers, tiers_custom }  the standard warning days ([] or null = reset that row)
//   POST { action: 'setMyAlertTiers', tiers }         → { my_tiers }  the caller's own choice of first warnings ([] or null = all of them)
//        alertSettings also returns { tiers, tiers_custom, standard_tiers, me, my_tiers, user_tiers }.
//        saveLease also returns { recomputed } when it moved dates that are set automatically from a lease date
//        (pm-lib/anchors.mjs); saveDate works such a date's deadline out itself.
//   POST { action: 'calendarFeed' }                   → { exists, created_at, last_used_at }  the caller's own calendar link; never the token
//   POST { action: 'createCalendarFeed' }             → { url, replaced }  url = path + token, returned this once only; revokes the old link
//   POST { action: 'revokeCalendarFeed' }             → { revoked }        (the feed itself: pm-calendar.mjs)
//   POST { action: 'search', q }                      → { q, groups: [{ kind, label, results, more }] }  (pm-lib/search.mjs;
//        kind = leases | contacts | clauses; a result = { key, lease_id, title, subtitle, snippet?, open: { tab, clause_id? } })
//   POST { action: 'rentSteps' }                      → { rent_steps }  every live lease's rent schedule, for the rent roll
//   POST { action: 'storeRent' }                      → { months, byStore, unknown }  EXECUTIVES ONLY (not IT): each store's rent by month
//        for the last 13 months, for the rent columns on the Finance P&L (src/pnl-rent.mjs)
//   POST { action: 'views' }                          → { views }  the caller's own saved views of the lease list (pm-lib/views.mjs)
//   POST { action: 'saveView', id?, name, view }      → { view }   view = { q, filters, sort: { key, dir }, columns }; with id = replace
//   POST { action: 'renameView', id, name }           → { view }
//   POST { action: 'deleteView', id }                 → { deleted }   (a saved view is a personal setting: no pm_history row, really removed)
//   POST { action: 'importPrepare', files: { leasesCsv, contactsCsv, datesCsv, clausesCsv, manifest } }
//        → { properties, leases, contacts, dates, clauses, problems, counts } — parses only, writes nothing
//   POST { action: 'import', dryRun?, properties?, leases?, contacts?, dates?, clauses? } → { report }
//        One-time Occupier import (scripts/pm-import.mjs). Safe to re-run: a record that is already
//        here is skipped, never overwritten, so edits made in the portal survive.
import { sql } from './_shared/db.mjs';
import { requireActiveUser } from './auth-lib/require-user.js';
import { ensureTables } from './pm-lib/schema.mjs';
import { pmLevelFresh, pmExecFresh } from './pm-lib/access.mjs';
import { storeMonthlyRent } from '../../src/pnl-rent.mjs';
import { addMonths, monthsFrom } from '../../src/pm-rent-roll.mjs';
import { cleanProperty, cleanLease, cleanDate, cleanContact, cleanRentStep, cleanClause } from './pm-lib/clean.mjs';
import { propertyKey } from './pm-lib/import-map.mjs';
import { buildPayloadFromText } from './pm-lib/import-build.mjs';
import { etDay, ackKey, isAcknowledged, isSettled, upcomingDates, adminsOf, cleanUserIds, alertMode } from './pm-lib/alerts.mjs';
import { tiersFor, dateClass, cleanTiers, tierDefaults, DEFAULT_TIERS, UPCOMING_AHEAD_DAYS } from './pm-lib/alerts.mjs';
import { previewAlerts, loadOwnerIds, loadAdminUsers, DATES_SQL, OWNERS_KEY } from './pm-lib/alerts-run.mjs';
import { loadTierSettings, TIERS_KEY, USER_TIERS_KEY } from './pm-lib/alerts-run.mjs';
import { ANCHOR_FIELDS, recomputeDates, applyAnchor } from './pm-lib/anchors.mjs';
import { feedStatus, createFeed, revokeFeed } from './pm-lib/calendar-feed.mjs';
import { runSearch } from './pm-lib/search.mjs';
import { listViews, saveView, renameView, deleteView } from './pm-lib/views.mjs';

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

const ENTITIES = {
  property:  { table: 'pm_properties', clean: cleanProperty },
  lease:     { table: 'pm_leases',     clean: cleanLease },
  date:      { table: 'pm_dates',      clean: cleanDate },
  rent_step: { table: 'pm_rent_steps', clean: cleanRentStep },
  contact:   { table: 'pm_contacts',   clean: cleanContact },
  clause:    { table: 'pm_clauses',    clean: cleanClause },   // written only by an approved AI review proposal
};
// pm-review.mjs applies an approved proposal through this file's own save, so it follows the same rules as a manual edit.
export { save, readLease };
// Changing any of these on a verified lease means it has to be checked against the documents again.
const TERM_FIELDS = ['execution_date', 'possession_date', 'commencement_date', 'rent_commencement_date', 'expiration_date', 'monthly_base_rent'];

// Plain objects go to jsonb columns as JSON text; arrays (tags) and everything else go as they are.
const param = (v) => (v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date) ? JSON.stringify(v) : v);
const stable = (v) => JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map(key => [key, x[key]])) : x));
const same = (a, b) => stable(a ?? null) === stable(b ?? null);

// Rows come back through to_jsonb so dates are 'YYYY-MM-DD' strings and money is a number, always.
const rowsOf = async (db, text, params = []) => (await db.query(text, params)).map(x => x.r);
const isId = (v) => /^[1-9]\d{0,17}$/.test(String(v ?? ''));
const liveLease = async (db, id) => { const l = await byId(db, 'pm_leases', id); return l && !l.deleted_at ? l : null; };
const byId = async (db, table, id) => !isId(id) ? null : (await rowsOf(db, `SELECT to_jsonb(t) AS r FROM ${table} t WHERE t.id = $1`, [id]))[0] || null;

function insertQuery(db, table, value, by, tail = '') {
  const cols = [...Object.keys(value), 'updated_by'];
  const params = [...Object.values(value).map(param), by.name];
  return db.query(`INSERT INTO ${table} AS t (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}) ${tail} RETURNING to_jsonb(t) AS r`, params);
}
const historyQuery = (db, by, entity, row, action, before, after, leaseId) => db.query(
  `INSERT INTO pm_history (entity, entity_id, lease_id, action, before, after, user_id, user_name) VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7, $8)`,
  [entity, row?.id ?? null, leaseId ?? null, action, before ? JSON.stringify(before) : null, after ? JSON.stringify(after) : null, by.id, by.name]);
const leaseIdFor = (entity, row) => (entity === 'lease' ? row.id : row.lease_id ?? null);

// Dates set automatically from a lease date (pm-lib/anchors.mjs).
const ANCHOR_ERRORS = {
  anchor: 'This lease does not have that date yet, so there is nothing to count from. Enter it on the Summary tab first, or use a fixed date.',
  offset_days: 'Enter how many days before or after.',
  notice_end: 'That would put the notice deadline before the day the notice opens.',
};
// Move one date and write its history row, together. The WHERE repeats the "never touch" rule, so a
// date that was acknowledged, settled or overridden a moment ago is left alone and gets no history row.
const moveQuery = (db, by, m) => db.query(
  `WITH u AS (UPDATE pm_dates t SET ${m.field === 'notice_end' ? 'notice_end' : 'effective_date'} = $1::date, updated_at = now(), updated_by = $2
              WHERE t.id = $3 AND t.status = 'open' AND t.manual_override = false AND t.anchor = $4 RETURNING t.id, t.lease_id)
   INSERT INTO pm_history (entity, entity_id, lease_id, action, before, after, user_id, user_name)
   SELECT 'date', u.id, u.lease_id, 'recompute', $5::jsonb, $6::jsonb, $7, $8 FROM u`,
  [m.after, by.name, m.id, m.anchor, JSON.stringify({ [m.field]: m.before }), JSON.stringify({ [m.field]: m.after, anchor: m.anchor }), by.id, by.name]);

/** Create or update one record. → { status, body } */
async function save(db, by, entity, input) {
  const { table, clean } = ENTITIES[entity];
  if (!input || typeof input !== 'object') return { status: 400, body: { error: 'nothing to save' } };
  const before = input.id ? await byId(db, table, input.id) : null;
  if (input.id && (!before || before.deleted_at)) return { status: 404, body: { error: 'not found' } };
  // The validators return every column, so an update starts from the stored record.
  const checked = clean(before ? { ...before, ...input } : input);
  if (!checked.ok) return { status: 400, body: { error: 'Some fields need fixing.', problems: checked.problems } };
  const value = checked.value;
  // A date set automatically from a lease date: its deadline is worked out here, and a date typed
  // over by hand is marked so the lease can no longer move it (pm-lib/anchors.mjs).
  if (entity === 'date' && ANCHOR_FIELDS[value.anchor]) {
    const fixed = applyAnchor(value, before, value.lease_id ? await liveLease(db, value.lease_id) : null);
    if (fixed.problems.length) return { status: 400, body: { error: ANCHOR_ERRORS[fixed.problems[0]] || 'Some fields need fixing.', problems: fixed.problems } };
    Object.assign(value, fixed.value);
  }

  if (!before) {
    const row = (await insertQuery(db, table, value, by))[0].r;
    await historyQuery(db, by, entity, row, 'create', null, value, leaseIdFor(entity, row));
    return { status: 200, body: { ok: true, [entity]: row } };
  }
  const changed = Object.keys(value).filter(k => !same(value[k], before[k]));
  if (!changed.length) return { status: 200, body: { ok: true, [entity]: before, unchanged: true } };
  // Cleared in the same UPDATE (not from the copy read above), so a "verified" set by someone
  // else a moment ago cannot survive a change to the terms.
  const termChange = entity === 'lease' && changed.some(k => TERM_FIELDS.includes(k));
  const unverify = termChange && !!before.verified_at;
  const sets = changed.map((k, i) => `${k} = $${i + 1}`);
  const params = changed.map(k => param(value[k]));
  params.push(by.name, before.id);
  // A lease date moved: the open dates that are set automatically from it move with it.
  const moves = entity === 'lease' && changed.some(k => Object.values(ANCHOR_FIELDS).includes(k))
    ? recomputeDates(await rowsOf(db, `SELECT to_jsonb(t) AS r FROM pm_dates t WHERE t.lease_id = $1 AND t.anchor <> 'none'`, [before.id]), before, value) : [];
  const update = () => db.query(
    `UPDATE ${table} t SET ${sets.join(', ')}, updated_at = now(), updated_by = $${params.length - 1}${termChange ? ', verified_at = NULL, verified_by = NULL' : ''}
     WHERE t.id = $${params.length} RETURNING to_jsonb(t) AS r`, params);
  const pick = (o) => Object.fromEntries(changed.map(k => [k, o[k] ?? null]));
  const history = (r) => historyQuery(db, by, entity, r, 'update', pick(before), { ...pick(value), ...(unverify ? { verified: false } : {}) }, leaseIdFor(entity, r));
  if (moves.length) {
    // One transaction: the lease, its history row, then each moved date with a history row of its own.
    const done = await db.transaction([update(), history(before), ...moves.map(m => moveQuery(db, by, m))]);
    return { status: 200, body: { ok: true, [entity]: done[0][0].r, recomputed: moves } };
  }
  const row = (await update())[0].r;
  await history(row);
  return { status: 200, body: { ok: true, [entity]: row } };
}

const LIST_SQL = `
  SELECT to_jsonb(l) || jsonb_build_object(
    'property_name', p.name, 'address', p.address, 'city', p.city, 'state', p.state, 'zip', p.zip,
    'pc_number', p.pc_number, 'ownership', p.ownership,
    'doc_count', (SELECT count(*) FROM pm_documents d WHERE d.lease_id = l.id AND d.deleted_at IS NULL AND d.status = 'ready'),
    'next_date', (SELECT LEAST(min(CASE WHEN d.notice_end >= td.d THEN d.notice_end END), min(CASE WHEN d.effective_date >= td.d THEN d.effective_date END))
                  FROM pm_dates d WHERE d.lease_id = l.id AND d.status = 'open'),
    'next_notice', (SELECT min(d.notice_end) FROM pm_dates d WHERE d.lease_id = l.id AND d.status = 'open' AND d.notice_end >= td.d)
  ) AS r
  FROM pm_leases l JOIN pm_properties p ON p.id = l.property_id
  CROSS JOIN (SELECT (now() AT TIME ZONE 'America/New_York')::date AS d) td
  WHERE l.deleted_at IS NULL ORDER BY lower(l.name)`;

// Every live lease's rent schedule in one read, for the rent roll by month (src/pm-rent-roll.mjs).
const RENT_STEPS_SQL = `
  SELECT jsonb_build_object('id', s.id, 'lease_id', s.lease_id, 'start_date', s.start_date, 'end_date', s.end_date,
    'monthly_amount', s.monthly_amount, 'kind', s.kind) AS r
  FROM pm_rent_steps s JOIN pm_leases l ON l.id = s.lease_id
  WHERE l.deleted_at IS NULL ORDER BY s.lease_id, s.start_date, s.id`;

async function readLease(db, id) {
  const lease = await byId(db, 'pm_leases', id);
  if (!lease || lease.deleted_at) return null;
  const kids = (table, order, where = 't.lease_id = $1') => rowsOf(db, `SELECT to_jsonb(t) AS r FROM ${table} t WHERE ${where} ORDER BY ${order}`, [lease.id]);
  const [property, amendments, rent_steps, dates, clauses, documents, notes, contacts] = await Promise.all([
    byId(db, 'pm_properties', lease.property_id),
    kids('pm_amendments', 't.execution_date NULLS LAST, t.id'),
    kids('pm_rent_steps', 't.start_date, t.id'),
    kids('pm_dates', 'COALESCE(t.notice_end, t.effective_date) NULLS LAST, t.id'),
    kids('pm_clauses', 't.type NULLS LAST, t.id'),
    kids('pm_documents', 't.folder, lower(t.name)', `t.lease_id = $1 AND t.deleted_at IS NULL AND t.status = 'ready'`),
    kids('pm_notes', 't.created_at DESC'),
    rowsOf(db, `SELECT to_jsonb(c) || jsonb_build_object('role', lc.role) AS r FROM pm_lease_contacts lc JOIN pm_contacts c ON c.id = lc.contact_id
                WHERE lc.lease_id = $1 ORDER BY lower(COALESCE(c.company, c.last_name, ''))`, [lease.id]),
  ]);
  const today = etDay();
  const { defaults } = await loadTierSettings(db);
  // tiers = the warning days in force for the date (its own, or the standard ones for its kind).
  const shown = dates.map(x => ({ ...x, ack_current: isAcknowledged(x, today, defaults), tiers: tiersFor(x, defaults), date_class: dateClass(x) }));
  return { lease, property, amendments, rent_steps, dates: shown, clauses, contacts, documents, notes };
}

// ── Critical-date alerts: acknowledge, owners, settings ──────────────────────────────────────────
// A date that hangs off a deleted lease is not there as far as the screen is concerned.
async function liveDate(db, id) {
  const d = await byId(db, 'pm_dates', id);
  if (!d) return null;
  return d.lease_id == null || (await liveLease(db, d.lease_id)) ? d : null;
}
const updateDate = async (db, by, id, sets, params) => (await db.query(
  `UPDATE pm_dates t SET ${sets}, updated_at = now(), updated_by = $${params.length + 1} WHERE t.id = $${params.length + 2} RETURNING to_jsonb(t) AS r`,
  [...params, by.name, id]))[0].r;

async function acknowledge(db, by, id, on) {
  const before = await liveDate(db, id);
  if (!before) return { status: 404, body: { error: 'not found' } };
  const today = etDay();
  if (!on) {
    if (before.status !== 'acknowledged') return { status: 200, body: { ok: true, date: { ...before, ack_current: false }, unchanged: true } };
    const date = await updateDate(db, by, before.id, `status = 'open', acknowledged_at = NULL, acknowledged_by = NULL, acknowledged_by_id = NULL, acknowledged_key = NULL`, []);
    await historyQuery(db, by, 'date', date, 'unacknowledge', { status: 'acknowledged', acknowledged_by: before.acknowledged_by ?? null }, { status: 'open' }, date.lease_id);
    return { status: 200, body: { ok: true, date: { ...date, ack_current: false } } };
  }
  if (isSettled(before)) return { status: 400, body: { error: `This date is already marked ${before.status}.` } };
  // The same warning days the alert job uses, so the acknowledgement covers the warning the job sees.
  const { defaults } = await loadTierSettings(db);
  const key = ackKey(before, today, defaults);
  if (!key) return { status: 400, body: { error: 'This date has no deadline to acknowledge.' } };
  if (isAcknowledged(before, today, defaults)) return { status: 200, body: { ok: true, date: { ...before, ack_current: true }, unchanged: true } };
  const date = await updateDate(db, by, before.id, `status = 'acknowledged', acknowledged_at = now(), acknowledged_by = $1, acknowledged_by_id = $2, acknowledged_key = $3`, [by.name, by.id, key]);
  await historyQuery(db, by, 'date', date, 'acknowledge', { status: before.status }, { status: 'acknowledged', covers: key }, date.lease_id);
  return { status: 200, body: { ok: true, date: { ...date, ack_current: true } } };
}

/** → the ids as strings when every one is an active exec / IT account, else null. */
async function checkedOwners(db, raw) {
  if (!Array.isArray(raw) || raw.length > 20) return null;
  const want = cleanUserIds(raw);
  if (want.length !== new Set(raw.map(x => String(x ?? '').trim())).size) return null;
  const allowed = new Set(adminsOf(await loadAdminUsers(db)).map(u => String(u.id)));
  return want.every(id => allowed.has(id)) ? want : null;
}
const BAD_OWNERS = { status: 400, body: { error: 'Owners must be active executive or IT accounts.', problems: ['user_ids'] } };

async function setDateOwners(db, by, id, raw) {
  const before = await liveDate(db, id);
  if (!before) return { status: 404, body: { error: 'not found' } };
  const want = await checkedOwners(db, raw ?? []);
  if (!want) return BAD_OWNERS;
  const next = want.length ? want : null; // nobody picked = the default owners
  if (same(next, before.owner_user_ids ?? null)) return { status: 200, body: { ok: true, date: before, unchanged: true } };
  const date = await updateDate(db, by, before.id, `owner_user_ids = $1::jsonb`, [next ? JSON.stringify(next) : null]);
  await historyQuery(db, by, 'date', date, 'owners', { owner_user_ids: before.owner_user_ids ?? null }, { owner_user_ids: next }, date.lease_id);
  return { status: 200, body: { ok: true, date } };
}

async function setAlertOwners(db, by, raw) {
  const want = await checkedOwners(db, raw);
  if (!want) return BAD_OWNERS;
  const before = await loadOwnerIds(db);
  if (same(want, before)) return { status: 200, body: { ok: true, owner_ids: before, unchanged: true } };
  await db.query(`INSERT INTO pm_settings (key, value, updated_by) VALUES ($1, $2::jsonb, $3)
                  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now(), updated_by = EXCLUDED.updated_by`,
    [OWNERS_KEY, JSON.stringify({ user_ids: want }), by.name]);
  await historyQuery(db, by, 'settings', null, 'alert-owners', { user_ids: before }, { user_ids: want }, null);
  return { status: 200, body: { ok: true, owner_ids: want } };
}

// ── Warning days: the standard ones, one date's own, one person's own ────────────────────────────
const BAD_TIERS = { status: 400, body: { error: 'Warning days must be whole numbers from 1 to 3650, with at most 12 of them.', problems: ['tiers'] } };

async function setDateTiers(db, by, id, raw) {
  const before = await liveDate(db, id);
  if (!before) return { status: 404, body: { error: 'not found' } };
  const checked = cleanTiers(raw);
  if (!checked.ok) return BAD_TIERS;
  const next = checked.value.length ? checked.value : null; // nothing picked = the standard days
  if (same(next, before.warning_tiers ?? null)) return { status: 200, body: { ok: true, date: before, unchanged: true } };
  const date = await updateDate(db, by, before.id, `warning_tiers = $1::jsonb`, [next ? JSON.stringify(next) : null]);
  await historyQuery(db, by, 'date', date, 'tiers', { warning_tiers: before.warning_tiers ?? null }, { warning_tiers: next }, date.lease_id);
  return { status: 200, body: { ok: true, date } };
}

/** The standard warning days for big and smaller deadlines. A row left empty, or equal to the built-in list, is stored as "standard". */
async function setAlertTiers(db, by, body) {
  const major = cleanTiers(body.major), minor = cleanTiers(body.minor);
  if (!major.ok || !minor.ok) return BAD_TIERS;
  const custom = (list, standard) => (list.length && !same(list, standard) ? list : null);
  const next = { major: custom(major.value, DEFAULT_TIERS.major), minor: custom(minor.value, DEFAULT_TIERS.minor) };
  const view = (v) => ({ tiers: tierDefaults(v), tiers_custom: { major: !!v.major, minor: !!v.minor } });
  const before = (await loadTierSettings(db)).saved;
  if (same(next, before)) return { status: 200, body: { ok: true, ...view(before), unchanged: true } };
  await db.query(`INSERT INTO pm_settings (key, value, updated_by) VALUES ($1, $2::jsonb, $3)
                  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now(), updated_by = EXCLUDED.updated_by`,
    [TIERS_KEY, JSON.stringify(next), by.name]);
  await historyQuery(db, by, 'settings', null, 'alert-tiers', before, next, null);
  return { status: 200, body: { ok: true, ...view(next) } };
}

/** The caller's own choice: "only send me first warnings at these day counts". Never anyone else's. */
async function setMyAlertTiers(db, by, raw) {
  const checked = cleanTiers(raw);
  if (!checked.ok || !/^\d{1,18}$/.test(by.id)) return BAD_TIERS;
  const next = checked.value.length ? checked.value : null; // nothing picked = every warning
  const before = (await loadTierSettings(db)).userTiers[by.id] || null;
  if (same(next, before)) return { status: 200, body: { ok: true, my_tiers: before, unchanged: true } };
  // Only this person's entry is touched, in one statement, so two people saving at once cannot undo each other.
  if (next) await db.query(`INSERT INTO pm_settings (key, value, updated_by) VALUES ($1, jsonb_build_object($2::text, $3::jsonb), $4)
                            ON CONFLICT (key) DO UPDATE SET value = pm_settings.value || EXCLUDED.value, updated_at = now(), updated_by = EXCLUDED.updated_by`,
    [USER_TIERS_KEY, by.id, JSON.stringify(next), by.name]);
  else await db.query(`UPDATE pm_settings SET value = value - $2::text, updated_at = now(), updated_by = $3 WHERE key = $1`, [USER_TIERS_KEY, by.id, by.name]);
  await historyQuery(db, by, 'settings', null, 'my-alert-tiers', { tiers: before }, { tiers: next }, null);
  return { status: 200, body: { ok: true, my_tiers: next } };
}

async function alertSettings(db, by) {
  const [owner_ids, users, runs, tiers] = await Promise.all([
    loadOwnerIds(db), loadAdminUsers(db),
    rowsOf(db, `SELECT to_jsonb(t) AS r FROM pm_alert_runs t ORDER BY t.at DESC LIMIT 10`),
    loadTierSettings(db),
  ]);
  const { mode, shadowEmail, note } = alertMode(process.env);
  return {
    owner_ids, mode, mode_note: note, shadow_email_set: !!shadowEmail, runs,
    // Warning days: what is in force, which rows were changed from the standard, and each person's own choice.
    tiers: tiers.defaults, tiers_custom: { major: !!tiers.saved.major, minor: !!tiers.saved.minor }, standard_tiers: DEFAULT_TIERS,
    me: by.id, my_tiers: tiers.userTiers[by.id] || null, user_tiers: tiers.userTiers,
    // Phone numbers stay on the server; the screen only needs to know whether a text can reach the person.
    candidates: adminsOf(users).map(u => ({ id: String(u.id), name: u.name, email: u.email || null, user_type: u.user_type, has_phone: !!u.phone })),
  };
}

// ── Occupier import ──────────────────────────────────────────────────────────────────────────────
const BATCH = 80;
async function runBatched(db, queries) {
  const out = [];
  for (let i = 0; i < queries.length; i += BATCH) out.push(...await db.transaction(queries.slice(i, i + BATCH)));
  return out;
}

async function runImport(db, by, body) {
  const dry = !!body.dryRun;
  const report = {};
  const tally = (name) => (report[name] = { received: 0, created: 0, skipped: 0, invalid: [], unmatched: [] });
  const bad = (t, label, problems) => t.invalid.push({ record: String(label || '').slice(0, 120), problems });

  // Properties, matched on a normalized address.
  const propIds = new Map();
  for (const p of await rowsOf(db, `SELECT to_jsonb(t) AS r FROM pm_properties t WHERE t.deleted_at IS NULL`)) propIds.set(propertyKey(p), p.id);
  const pendingProps = new Set(); // dry run: would exist after a real run
  if (Array.isArray(body.properties)) {
    const t = tally('properties');
    for (const p of body.properties) {
      t.received++;
      const c = cleanProperty(p);
      if (!c.ok) { bad(t, p?.name, c.problems); continue; }
      const key = propertyKey(c.value);
      if (propIds.has(key) || pendingProps.has(key)) { t.skipped++; continue; }
      if (dry) { pendingProps.add(key); t.created++; continue; }
      const row = (await insertQuery(db, 'pm_properties', c.value, by))[0].r;
      await historyQuery(db, by, 'property', row, 'import', null, c.value, null);
      propIds.set(key, row.id); t.created++;
    }
  }

  // Leases, matched on their Occupier id.
  const leases = await rowsOf(db, `SELECT jsonb_build_object('id', t.id, 'name', t.name, 'occupier_id', t.occupier_id, 'direction', t.direction, 'deleted_at', t.deleted_at) AS r FROM pm_leases t`);
  const byOcc = new Map(leases.filter(l => l.occupier_id).map(l => [String(l.occupier_id), l]));
  const pendingLeases = [];
  if (Array.isArray(body.leases)) {
    const t = tally('leases');
    for (const l of body.leases) {
      t.received++;
      const { propertyKey: key, ...rest } = l || {};
      if (!rest.occupier_id) { bad(t, rest.name, ['occupier_id']); continue; }
      if (byOcc.has(String(rest.occupier_id))) { t.skipped++; continue; }
      const pid = propIds.get(key) ?? (dry && pendingProps.has(key) ? 1 : null);
      if (pid == null) { t.unmatched.push(String(rest.name || '').slice(0, 120)); continue; }
      const c = cleanLease({ ...rest, property_id: pid });
      if (!c.ok) { bad(t, rest.name, c.problems); continue; }
      if (dry) { pendingLeases.push({ id: -1, name: c.value.name, direction: c.value.direction }); t.created++; continue; }
      const row = (await insertQuery(db, 'pm_leases', c.value, by))[0].r;
      await historyQuery(db, by, 'lease', row, 'import', null, c.value, row.id);
      leases.push(row); byOcc.set(String(row.occupier_id), row); t.created++;
    }
  }

  // Children find their lease by name; a name carried by two leases matches nothing.
  const byName = new Map();
  for (const l of [...leases.filter(x => !x.deleted_at), ...pendingLeases]) byName.set(l.name, byName.has(l.name) ? null : l);
  const leaseFor = (name) => byName.get(String(name || '').trim()) || null;

  if (Array.isArray(body.contacts)) {
    const t = tally('contacts');
    const keys = body.contacts.map(x => x?.contact?.import_key).filter(Boolean);
    const have = new Map((await db.query(`SELECT id, import_key FROM pm_contacts WHERE import_key = ANY($1)`, [keys])).map(r => [r.import_key, r.id]));
    const links = [];
    for (const x of body.contacts) {
      t.received++;
      const c = cleanContact(x?.contact);
      const label = x?.contact?.company || x?.contact?.last_name;
      if (!c.ok || !c.value.import_key) { bad(t, label, c.ok ? ['import_key'] : c.problems); continue; }
      const targets = (x.leaseNames || []).map(n => ({ n, lease: leaseFor(n) }));
      for (const m of targets) if (!m.lease) t.unmatched.push(String(m.n).slice(0, 120));
      let id = have.get(c.value.import_key);
      if (id) t.skipped++;
      else if (dry) t.created++;
      else { id = (await insertQuery(db, 'pm_contacts', c.value, by))[0].r.id; have.set(c.value.import_key, id); t.created++; }
      if (!dry && id) for (const m of targets) if (m.lease) links.push(db.query(
        `INSERT INTO pm_lease_contacts (lease_id, contact_id, role) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
        [m.lease.id, id, m.lease.direction === 'receivable' ? 'tenant' : 'landlord']));
    }
    if (links.length) await runBatched(db, links);
  }

  for (const [name, table, clean] of [['dates', 'pm_dates', cleanDate], ['clauses', 'pm_clauses', cleanClause]]) {
    if (!Array.isArray(body[name])) continue;
    const t = tally(name);
    const keys = body[name].map(x => x?.import_key).filter(Boolean);
    const have = new Set((await db.query(`SELECT import_key FROM ${table} WHERE import_key = ANY($1)`, [keys])).map(r => r.import_key));
    const inserts = [];
    for (const x of body[name]) {
      t.received++;
      const { lease_name, ...rest } = x || {};
      const lease = leaseFor(lease_name);
      if (!lease) { t.unmatched.push(String(lease_name || '').slice(0, 120)); continue; }
      const c = clean({ ...rest, lease_id: lease.id === -1 ? 1 : lease.id });
      if (!c.ok || !c.value.import_key) { bad(t, `${lease_name}: ${rest.type || ''}`, c.ok ? ['import_key'] : c.problems); continue; }
      if (have.has(c.value.import_key)) { t.skipped++; continue; }
      have.add(c.value.import_key); t.created++;
      if (!dry) inserts.push(insertQuery(db, table, c.value, by, 'ON CONFLICT (import_key) DO NOTHING'));
    }
    if (inserts.length) {
      await runBatched(db, inserts);
      await historyQuery(db, by, 'import', null, 'import', null, { table, created: inserts.length }, null);
    }
  }
  return report;
}

export default async (request) => {
  if (request.method !== 'POST') return json(405, { error: 'method' });
  const db = sql();
  const authed = await requireActiveUser({ headers: Object.fromEntries(request.headers.entries()) }, db);
  if (!authed) return json(401, { error: 'unauthorized' });
  let level;
  try { level = await pmLevelFresh(db, authed); }
  catch (e) { console.error('[pm] access check failed', e?.message || e); return json(503, { error: 'Property Management is unavailable right now. Try again in a minute.' }); }
  let body; try { body = await request.json(); } catch { return json(400, { error: 'bad json' }); }
  if (body?.action === 'probe') return json(200, { ok: true, level });
  if (!level) return json(403, { error: 'forbidden' });
  const by = { id: String(authed.sub), name: authed.name || authed.username || '' };
  const done = (r) => json(r.status, r.body);

  try {
    await ensureTables(db);
    switch (body.action) {
      case 'list': {
        const [leases, properties] = await Promise.all([
          rowsOf(db, LIST_SQL),
          rowsOf(db, `SELECT to_jsonb(t) AS r FROM pm_properties t WHERE t.deleted_at IS NULL ORDER BY lower(t.name)`),
        ]);
        return json(200, { ok: true, leases, properties });
      }
      case 'lease': {
        const found = await readLease(db, body.id);
        return found ? json(200, { ok: true, ...found }) : json(404, { error: 'not found' });
      }
      case 'saveProperty': return done(await save(db, by, 'property', body.property));
      case 'saveLease':    return done(await save(db, by, 'lease', body.lease));
      case 'saveDate':     return done(await save(db, by, 'date', body.date));
      case 'saveRentStep': return done(await save(db, by, 'rent_step', body.rent_step));
      case 'saveContact': {
        // The lease is checked BEFORE the contact is saved, so a bad lease leaves nothing behind.
        if (body.lease_id != null && !(await liveLease(db, body.lease_id))) return json(404, { error: 'lease not found' });
        const r = await save(db, by, 'contact', body.contact);
        if (r.status === 200 && body.lease_id) {
          const role = ['landlord', 'tenant', 'property_manager', 'broker', 'attorney', 'other'].includes(body.role) ? body.role : 'landlord';
          await db.query(`INSERT INTO pm_lease_contacts (lease_id, contact_id, role) VALUES ($1, $2, $3)
                          ON CONFLICT (lease_id, contact_id) DO UPDATE SET role = EXCLUDED.role`, [body.lease_id, r.body.contact.id, role]);
          await historyQuery(db, by, 'contact', r.body.contact, 'link', null, { role }, body.lease_id);
        }
        return done(r);
      }
      case 'setVerified': {
        if (typeof body.verified !== 'boolean') return json(400, { error: 'verified must be true or false' });
        const before = await liveLease(db, body.id);
        if (!before) return json(404, { error: 'not found' });
        const on = body.verified;
        if (on === !!before.verified_at) return json(200, { ok: true, lease: before, unchanged: true });
        const lease = (await db.query(
          `UPDATE pm_leases t SET verified_at = ${on ? 'now()' : 'NULL'}, verified_by = $1, updated_at = now(), updated_by = $2 WHERE t.id = $3 RETURNING to_jsonb(t) AS r`,
          [on ? by.name : null, by.name, before.id]))[0].r;
        await historyQuery(db, by, 'lease', lease, on ? 'verify' : 'unverify', { verified: !!before.verified_at }, { verified: on }, lease.id);
        return json(200, { ok: true, lease });
      }
      case 'addNote': {
        const text = String(body.body || '').trim().slice(0, 20000);
        if (!text) return json(400, { error: 'The note is empty.' });
        if (!(await liveLease(db, body.lease_id))) return json(404, { error: 'lease not found' });
        const note = (await insertQuery(db, 'pm_notes', { lease_id: body.lease_id, body: text, author: by.name }, by))[0].r;
        await historyQuery(db, by, 'note', note, 'create', null, { body: text.slice(0, 500) }, note.lease_id);
        return json(200, { ok: true, note });
      }
      case 'acknowledgeDate':   return done(await acknowledge(db, by, body.id, true));
      case 'unacknowledgeDate': return done(await acknowledge(db, by, body.id, false));
      case 'setDateOwners':     return done(await setDateOwners(db, by, body.id, body.user_ids));
      case 'setAlertOwners':    return done(await setAlertOwners(db, by, body.user_ids));
      case 'setDateTiers':      return done(await setDateTiers(db, by, body.id, body.tiers));
      case 'setAlertTiers':     return done(await setAlertTiers(db, by, body));
      case 'setMyAlertTiers':   return done(await setMyAlertTiers(db, by, body.tiers));
      case 'alertSettings':     return json(200, { ok: true, ...(await alertSettings(db, by)) });
      case 'alertPreview':      return json(200, { ok: true, preview: await previewAlerts({ db }) });
      // The caller's own calendar link (pm-lib/calendar-feed.mjs). History is written there.
      case 'calendarFeed':       return json(200, { ok: true, ...(await feedStatus(db, by.id)) });
      case 'createCalendarFeed': return json(200, { ok: true, ...(await createFeed(db, by)) });
      case 'revokeCalendarFeed': return json(200, { ok: true, ...(await revokeFeed(db, by)) });
      case 'upcomingDates': {
        const today = etDay();
        const [all, tiers] = await Promise.all([rowsOf(db, DATES_SQL), loadTierSettings(db)]);
        return json(200, { ok: true, today, dates: upcomingDates(all, today, UPCOMING_AHEAD_DAYS, tiers.defaults) });
      }
      // Phase 3: search and views. Saved views are the caller's own (by.id), never anyone else's.
      case 'search':     return json(200, { ok: true, ...(await runSearch(db, body.q)) });
      case 'rentSteps':  return json(200, { ok: true, rent_steps: await rowsOf(db, RENT_STEPS_SQL) });
      case 'storeRent': {
        if (!(await pmExecFresh(db, authed))) return json(403, { error: 'forbidden' });
        const today = etDay();
        const months = monthsFrom(addMonths(today.slice(0, 7), -12), 13); // a week or a year to date can reach back into last year
        const [leases, steps] = await Promise.all([rowsOf(db, LIST_SQL), rowsOf(db, RENT_STEPS_SQL)]);
        return json(200, { ok: true, months, ...storeMonthlyRent(leases, steps, months, today) });
      }
      case 'views':      return json(200, { ok: true, views: await listViews(db, by.id) });
      case 'saveView':   return done(await saveView(db, by.id, body));
      case 'renameView': return done(await renameView(db, by.id, body));
      case 'deleteView': return done(await deleteView(db, by.id, body));
      case 'history':
        if (!isId(body.lease_id)) return json(404, { error: 'not found' });
        return json(200, { ok: true, history: await rowsOf(db, `SELECT to_jsonb(t) AS r FROM pm_history t WHERE t.lease_id = $1 ORDER BY t.at DESC, t.id DESC LIMIT 500`, [body.lease_id]) });
      case 'importPrepare': {
        // Reads the export files' text and hands back the records to import. Writes nothing.
        const f = body.files || {};
        if (![f.leasesCsv, f.contactsCsv, f.datesCsv, f.clausesCsv].every(x => typeof x === 'string')) return json(400, { error: 'The four export files are required.' });
        return json(200, { ok: true, ...buildPayloadFromText(f) });
      }
      case 'import':
        return json(200, { ok: true, dryRun: !!body.dryRun, report: await runImport(db, by, body) });
      default:
        return json(400, { error: 'unknown action' });
    }
  } catch (e) {
    // A reference to a record that is not there, or a duplicate of a unique value: the caller's
    // mistake, said plainly, with nothing from the database in the message.
    if (e?.code === '23503') return json(400, { error: 'That refers to a property or lease that does not exist.' });
    if (e?.code === '23505') return json(409, { error: 'A record with that identifier already exists.' });
    console.error('[pm]', body?.action, e?.message || e);
    return json(500, { error: 'server error' });
  }
};
