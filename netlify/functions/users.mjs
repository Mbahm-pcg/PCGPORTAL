// users.mjs — User management CRUD API.
// list action is public (no auth). All mutations require a valid portal token.
import { getStore } from '@netlify/blobs';
import { sql } from './_shared/db.mjs';
import { parseDistricts, formatDistricts } from '../../src/director-scope.mjs';
import { requireActiveUser } from './auth-lib/require-user.js';
import { pnlIdentityChangeAllowed, PNL_ACCESS_KEY } from '../../src/pnl-access.mjs';
import { hashPassword, validatePasswordComplexity, isSharedDevice } from './auth-lib/passwords.js';
import { paycorPhoneFor, LEADER_ROLES } from './_shared/paycor-phone.mjs';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Content-Type': 'application/json',
};
const reply = (code, obj) => new Response(JSON.stringify(obj), { status: code, headers: cors });
const lc = s => (s == null ? '' : String(s).trim().toLowerCase());

// v24.07: P&L access is matched on username or email, and anyone can edit their own email, so a
// username or email that is a P&L manager's or on the P&L access list can only be given to an
// account by a P&L access manager (src/pnl-access.mjs). Nothing to check → true without any lookup;
// a failed lookup refuses the change.
const PNL_IDENTITY_ERROR = 'That email or username is tied to P&L access. Ask a P&L access manager to make this change.';
async function pnlIdentityOk(db, claims, current, next) {
  const ids = (next || []).map(lc).filter(Boolean);
  if (!ids.length) return true;
  try {
    const blob = await getStore({ name: 'pcg-portal', consistency: 'strong', siteID: process.env.PCG_SITE_ID, token: process.env.PCG_AUTH_TOKEN }).get(PNL_ACCESS_KEY, { type: 'json' });
    const [caller] = claims?.sub != null ? await db`SELECT username, email FROM users WHERE id = ${claims.sub}` : [];
    return pnlIdentityChangeAllowed({ caller: caller || {}, current: current || {}, next: ids, allowed: blob?.data?.allowed });
  } catch (e) { console.warn('[users] P&L identity check failed:', e.message); return false; }
}
const AUDITS_ACCESS_VALUES = new Set([null, 'view', 'full']);

// v22.95: every Admin · Notifications list (ManualNotifyListPanel in app.jsx). Entries added by
// name carry the user's id in emailOwners / phoneOwners; when that user's email / phone changes,
// rewrite their entries here so the server (which sends the alerts) uses the new address at once.
const NOTIFY_LIST_KEYS = ['pcg_fleet_notify_v1', 'pcg_food_license_notify_v1', 'pcg_system_health_notify_v1', 'pcg_minor_timecard_notify_v1', 'pcg_minor_turns18_notify_v1', 'pcg_deposit_summary_notify_v1', 'pcg_deposit_escalation_notify_v1',
  'pcg_weekly_hours_schedule_notify_v1', 'pcg_transfer_notice_notify_v1', 'pcg_pay_increase_notify_v1', 'pcg_pay_increase_approvers_v1',
  'pcg_violation_notice_notify_v1', 'pcg_time_off_notify_v1', 'pcg_violation_approvers_v1', 'pcg_resignation_notify_v1', 'pcg_missing_hours_approvers_v1', 'pcg_pay_increase_office_step_v1', 'pcg_pay_increase_paycor_notify_v1', 'pcg_transfer_approvers_v1', 'pcg_time_off_approvers_v1', 'pcg_leader_termination_notify_v1', 'pcg_leader_termination_it_v1', 'pcg_crew_time_off_office_v1'];
export async function syncNotifyLists(userId, email, phone, store = getStore({ name: 'pcg-portal', siteID: process.env.PCG_SITE_ID, token: process.env.PCG_AUTH_TOKEN })) {
  const uid = String(userId);
  let touched = 0;
  for (const key of NOTIFY_LIST_KEYS) {
    const raw = await store.get(key, { type: 'json' }).catch(() => null);
    if (!raw) continue;
    const wrapped = raw && typeof raw === 'object' && raw.data && typeof raw.data === 'object' && !Array.isArray(raw.data);
    const l = wrapped ? raw.data : raw;
    let changed = false;
    const emails = (l.emails || []).map((e, i) => {
      if (email && String((l.emailOwners || [])[i]) === uid && String(e).toLowerCase() !== String(email).toLowerCase()) { changed = true; return email; }
      return e;
    });
    const phones = (l.phones || []).map((p, i) => {
      if (phone && String((l.phoneOwners || [])[i]) === uid && String(p).replace(/\D/g, '') !== String(phone).replace(/\D/g, '')) { changed = true; return phone; }
      return p;
    });
    if (!changed) continue;
    const next = { ...l, emails, phones, updatedAt: new Date().toISOString(), updatedBy: 'contact sync' };
    await store.setJSON(key, wrapped ? { ...raw, savedAt: new Date().toISOString(), data: next } : next);
    touched++;
  }
  if (touched) console.log(`[users] contact change for user ${uid} applied to ${touched} notify list(s)`);
  return touched;
}

// Idempotent column add — matches the codebase's self-managing-schema pattern
// (see audits.mjs ensureTables). Module-level once-flag so a warm lambda only
// issues the ALTER once. Belt-and-suspenders with the same ALTER in audits.mjs's
// ensureTables(), since a fresh deploy could hit either function first.
let _auditsColumnEnsured = false;
async function ensureAuditsColumn(db) {
  if (_auditsColumnEnsured) return;
  try {
    await db`ALTER TABLE users ADD COLUMN IF NOT EXISTS audits_access text`;
    _auditsColumnEnsured = true;
  } catch (err) {
    // best-effort — SELECTs below will surface any real DB problem through
    // the handler's existing catch, with CORS headers intact. A transient
    // ALTER failure here must not 500 the public pre-auth `list` action.
    console.warn('ensureAuditsColumn failed (continuing):', err?.message || err);
  }
}

// Same deploy-ordering guard, for the manager-sync `paycor_employee_id` column: a fresh
// deploy of this function can land before db-migrate.mjs's matching ALTER is manually
// triggered, and without this the `list`/`create` SELECTs below (which already name the
// column) would 500 the whole users list instead of degrading gracefully.
let _paycorEmployeeIdColumnEnsured = false;
async function ensurePaycorEmployeeIdColumn(db) {
  if (_paycorEmployeeIdColumnEnsured) return;
  try {
    await db`ALTER TABLE users ADD COLUMN IF NOT EXISTS paycor_employee_id text`;
    _paycorEmployeeIdColumnEnsured = true;
  } catch (err) {
    console.warn('ensurePaycorEmployeeIdColumn failed (continuing):', err?.message || err);
  }
}

// Office Hourly Time Clock: mirrors paycor_employee_id's existing pattern above. A
// user can punch once both fields are set — that's the entire enablement, no
// separate flag (see feedback_role_based_feature_access memory: visibility is a
// role-level Access Matrix concern, handled in app.jsx/Task 8, not here).
let _paycorDepartmentIdColumnEnsured = false;
async function ensurePaycorDepartmentIdColumn(db) {
  if (_paycorDepartmentIdColumnEnsured) return;
  try {
    await db`ALTER TABLE users ADD COLUMN IF NOT EXISTS paycor_department_id text`;
    _paycorDepartmentIdColumnEnsured = true;
  } catch (err) {
    console.warn('ensurePaycorDepartmentIdColumn failed (continuing):', err?.message || err);
  }
}

// Same pattern again, for the Profile modal's notification toggles. Confirmed
// real (2026-10-05): these had NO backing column at all — the client sent a
// value, this function accepted it, but it only ever lived in that one
// request/response's in-memory `notifUpdate` merge, never reaching Neon or
// portal-auth's own SELECTs. Toggle it, close the modal, log back in (or open
// on another device) and it was silently back to the default every time —
// which is exactly what "doesn't get saved" looks like from the outside.
// Defaults mirror the client's own fallback logic (app.jsx ProfileModal):
// email on by default, SMS/push off by default.
let _notifyColumnsEnsured = false;
async function ensureNotifyColumns(db) {
  if (_notifyColumnsEnsured) return;
  try {
    await db`ALTER TABLE users ADD COLUMN IF NOT EXISTS email_notify boolean NOT NULL DEFAULT true`;
    await db`ALTER TABLE users ADD COLUMN IF NOT EXISTS sms_notify boolean NOT NULL DEFAULT false`;
    await db`ALTER TABLE users ADD COLUMN IF NOT EXISTS push_notify boolean NOT NULL DEFAULT false`;
    // v22.16: other names a DM goes by in Locations ("Jayshilkumar Patel" for Jay Patel),
    // comma-separated. District Alignment's Apply to live matches on these.
    await db`ALTER TABLE users ADD COLUMN IF NOT EXISTS aliases text`;
    // v22.34: a Director of Operations' districts, "3,9" (src/director-scope.mjs).
    await db`ALTER TABLE users ADD COLUMN IF NOT EXISTS director_districts text`;
    _notifyColumnsEnsured = true;
  } catch (err) {
    console.warn('ensureNotifyColumns failed (continuing):', err?.message || err);
  }
}

// "Jayshilkumar Patel, Jay" → trimmed, de-duplicated, comma-separated; empty → null.
function cleanAliases(v) {
  const list = String(v ?? '').split(/[,\n]/).map(x => x.trim().replace(/\s+/g, ' ')).filter(Boolean);
  const seen = new Set();
  const out = list.filter(x => { const k = x.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
  return out.length ? out.join(', ').slice(0, 300) : null;
}

// Map a DB row (snake_case) to a client-safe object (camelCase). Never includes
// password_hash or two_factor_secret.
function toClient(row) {
  if (!row) return null;
  return {
    id:                 row.id,
    username:           row.username,
    name:               row.name,
    email:              row.email,
    phone:              row.phone,
    role:               row.role,
    userType:           row.user_type,
    district:           row.district,
    districts:          parseDistricts(row.director_districts),
    storePC:            row.store_pc,
    active:             row.active,
    darkMode:           row.dark_mode,
    avatarUrl:          row.avatar_url,
    googleId:           row.google_id,
    lastLogin:          row.last_login,
    createdAt:          row.created_at,
    initials:           row.initials,
    isAdmin:            row.is_admin,
    mustSetup:          row.must_setup,
    region:             row.region,
    twoFactorRequired:  row.two_factor_required,
    twoFactorEnabled:   row.two_factor_enabled,
    mustChange:         row.must_change,
    locked:             row.locked,
    failedAttempts:     row.failed_attempts,
    auditsAccess:       row.audits_access ?? null,
    paycorEmployeeId:   row.paycor_employee_id ?? null,
    paycorDepartmentId: row.paycor_department_id ?? null,
    emailNotify:        row.email_notify ?? true,
    smsNotify:          row.sms_notify ?? false,
    pushNotify:         row.push_notify ?? false,
    aliases:            row.aliases ?? '',
  };
}

function isFullAdmin(claims) {
  return claims?.userType === 'executive' || claims?.userType === 'it';
}
function canManage(claims, targetUserType) {
  if (isFullAdmin(claims)) return true;
  // auditor carries audit-module powers — only executive/it may assign it
  // (mirrors the audits_access grant rule).
  if (claims?.userType === 'office_staff') return !['executive', 'it', 'auditor'].includes(targetUserType);
  return false;
}

export default async (request) => {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });

  const eventShim = { headers: { authorization: request.headers.get('authorization') || '', cookie: request.headers.get('cookie') || '' } };

  const db = sql();
  // Ensure the audits_access column exists before any SELECT/INSERT/UPDATE below
  // names it — belt-and-suspenders with the identical ALTER in audits.mjs's
  // ensureTables(), since a fresh deploy could hit either function first.
  await ensureAuditsColumn(db);
  await ensurePaycorEmployeeIdColumn(db);
  await ensurePaycorDepartmentIdColumn(db);
  await ensureNotifyColumns(db);
  const url = new URL(request.url);
  // requireActiveUser (not plain requireUser) so a revoked/deactivated session can't perform
  // user CRUD until its token expires. null = unauthenticated (the public `list` is still allowed).
  const claims = await requireActiveUser(eventShim, db);

  let body = {};
  if (request.method === 'POST') {
    try { body = await request.json(); } catch { return reply(400, { error: 'invalid JSON' }); }
  }

  const action = request.method === 'GET'
    ? (url.searchParams.get('action') || 'list')
    : (body.action || 'list');

  try {
    // ── LIST — public, returns safe fields only (no password_hash, no two_factor_secret) ──
    if (action === 'list') {
      const rows = await db`
        SELECT id, username, name, email, phone, role, user_type, district, store_pc,
               active, dark_mode, avatar_url, google_id, last_login, created_at,
               initials, is_admin, must_setup, region,
               two_factor_required, two_factor_enabled, must_change, locked, failed_attempts,
               audits_access, paycor_employee_id, paycor_department_id,
               email_notify, sms_notify, push_notify, aliases, director_districts
        FROM users ORDER BY id
      `;
      return reply(200, rows.map(toClient));
    }

    // All mutations require auth
    if (!claims) return reply(401, { error: 'unauthorized' });

    // ── CREATE ──────────────────────────────────────────────────────────────────
    if (action === 'create') {
      if (!canManage(claims, null)) return reply(403, { error: 'forbidden' });
      const u = body.user || {};
      if (!u.username || !u.name || !u.userType) return reply(400, { error: 'username, name, userType required' });
      if (!canManage(claims, u.userType)) return reply(403, { error: 'cannot create users of this role' });
      if (u.userType === 'director' && !parseDistricts(u.districts).length) return reply(400, { error: 'A Director of Operations needs at least one district.' });

      // audits_access grant: validate the value, and only executive/it may hand out a
      // non-null grant. A create payload that omits the field, or explicitly sends
      // null (the default), needs no elevated permission.
      if (Object.prototype.hasOwnProperty.call(u, 'auditsAccess')) {
        if (!AUDITS_ACCESS_VALUES.has(u.auditsAccess)) return reply(400, { error: 'invalid auditsAccess' });
        if (u.auditsAccess !== null && !isFullAdmin(claims)) return reply(403, { error: 'only executive/IT can change audits access' });
      }

      const username = lc(u.username);
      if (!(await pnlIdentityOk(db, claims, {}, [u.username, u.email]))) return reply(409, { error: PNL_IDENTITY_ERROR });
      // Enforce password complexity on create — except for shared devices (store tablets/kiosks).
      if (u.password && !isSharedDevice(u.userType)) {
        const v = validatePasswordComplexity(String(u.password));
        if (!v.ok) return reply(400, { error: v.message });
      }
      const passwordHash = u.password ? hashPassword(String(u.password)) : null;
      // Store tablets are shared-device logins with a fixed password that stays
      // logged in — never force first-login setup or a password change on them.
      const forceSetup = u.userType !== 'store_tablet';

      const [row] = await db`
        INSERT INTO users (
          username, name, email, phone, role, user_type, district, store_pc,
          active, dark_mode, initials, is_admin, must_setup, region,
          password_hash, must_change, two_factor_required, audits_access,
          paycor_employee_id, aliases, director_districts, created_at, updated_at
        ) VALUES (
          ${username}, ${u.name}, ${lc(u.email) || null}, ${u.phone || null},
          ${u.role || null}, ${u.userType}, ${u.district ?? null},
          ${u.storePC ? String(u.storePC) : null},
          ${u.active !== false}, ${u.darkMode || false},
          ${u.initials || null}, ${u.isAdmin || false}, ${forceSetup},
          ${u.region || 'PA'}, ${passwordHash}, ${forceSetup},
          ${u.twoFactorRequired || false}, ${u.auditsAccess ?? null},
          ${u.paycorEmployeeId || null}, ${cleanAliases(u.aliases)}, ${u.userType === 'director' ? formatDistricts(u.districts) : null}, now(), now()
        )
        ON CONFLICT (username) DO NOTHING
        RETURNING id
      `;
      if (!row) return reply(409, { error: 'username already exists' });

      // v23.69 (user, 2026-12-07): a new Store Manager / DM / Director saved without a phone gets
      // their number from Paycor, mobile first (their Paycor link, else one exact active name match).
      // Best-effort and capped at 12 s: Paycor being slow or not finding them never fails the save.
      let phoneFromPaycor = null;
      if (!u.phone && LEADER_ROLES.includes(u.userType)) {
        try {
          const r = await Promise.race([
            paycorPhoneFor(db, { name: u.name, paycorEmployeeId: u.paycorEmployeeId }),
            new Promise(res => setTimeout(() => res({ found: false, why: 'Paycor took too long' }), 12000)),
          ]);
          if (r.found) {
            await db`UPDATE users SET phone = ${r.phone}, updated_at = now() WHERE id = ${row.id} AND (phone IS NULL OR phone = '')`;
            phoneFromPaycor = { phone: r.phone, type: r.type, mobile: !!r.mobile };
          } else phoneFromPaycor = { why: r.why };
        } catch (e) { phoneFromPaycor = { why: 'Paycor did not answer' }; }
      }

      const [created] = await db`
        SELECT id, username, name, email, phone, role, user_type, district, store_pc,
               active, dark_mode, avatar_url, google_id, last_login, created_at,
               initials, is_admin, must_setup, region,
               two_factor_required, two_factor_enabled, must_change, locked, failed_attempts,
               audits_access, paycor_employee_id, paycor_department_id,
               email_notify, sms_notify, push_notify, aliases, director_districts
        FROM users WHERE id = ${row.id}
      `;
      return reply(201, { user: toClient(created), phoneFromPaycor });
    }

    // ── UPDATE ──────────────────────────────────────────────────────────────────
    if (action === 'update') {
      const { id, patch } = body;
      if (!id || !patch) return reply(400, { error: 'id and patch required' });

      const [target] = await db`SELECT id, username, user_type, email, phone, audits_access, paycor_employee_id, paycor_department_id, director_districts FROM users WHERE id = ${id}`;
      if (!target) return reply(404, { error: 'user not found' });
      // Any authenticated user may update their OWN contact info (the profile
      // modal every role uses) even when their role wouldn't otherwise pass
      // canManage — e.g. a DM/manager/construction/maintenance/vendor/auditor
      // editing their own email/phone (and now their own notification prefs —
      // these are exactly as self-scoped as email/phone, added 2026-10-05
      // alongside giving them a real column at all). Restricted to a safe
      // field whitelist so this can't be used to self-promote a role or
      // reactivate a locked account.
      const SELF_EDIT_FIELDS = new Set(['email', 'phone', 'emailNotify', 'smsNotify', 'pushNotify']);
      const isSelfEdit = claims && String(claims.sub) === String(id) && Object.keys(patch).every(k => SELF_EDIT_FIELDS.has(k));
      if (!isSelfEdit && !canManage(claims, target.user_type)) return reply(403, { error: 'forbidden' });
      if (patch.userType && !canManage(claims, patch.userType)) return reply(403, { error: 'cannot assign this role' });
      // v22.34: a Director must always keep at least one district (no districts would leave
      // them with no scope). Checked against the role they'll have after this save.
      if ((patch.userType || target.user_type) === 'director') {
        const next = Object.prototype.hasOwnProperty.call(patch, 'districts') ? parseDistricts(patch.districts) : parseDistricts(target.director_districts);
        if (!next.length) return reply(400, { error: 'A Director of Operations needs at least one district.' });
      }

      // Username changes need their own uniqueness check (same rule `create` enforces
      // via ON CONFLICT) — the main UPDATE below only ever narrows to this one row, so
      // a duplicate would otherwise only surface as a generic 500 from the DB's unique
      // constraint instead of a clear 409.
      {
        const changed = [];
        if (patch.email != null && lc(patch.email) !== lc(target.email)) changed.push(patch.email);
        if (patch.username != null && lc(patch.username) !== lc(target.username)) changed.push(patch.username);
        if (!(await pnlIdentityOk(db, claims, target, changed))) return reply(409, { error: PNL_IDENTITY_ERROR });
      }
      if (patch.username != null) {
        const newUsername = lc(patch.username);
        if (newUsername && newUsername !== lc(target.username)) {
          const [dupe] = await db`SELECT id FROM users WHERE username = ${newUsername} AND id != ${id}`;
          if (dupe) return reply(409, { error: 'username already exists' });
        }
      }

      // audits_access grant: validate the value; only executive/it may change it. A
      // patch that omits the field entirely (office_staff editing unrelated fields)
      // must keep working, so this only rejects when the payload actually changes
      // the stored value — comparing against target.audits_access, not just presence.
      const auditsAccessProvided = Object.prototype.hasOwnProperty.call(patch, 'auditsAccess');
      if (auditsAccessProvided) {
        if (!AUDITS_ACCESS_VALUES.has(patch.auditsAccess)) return reply(400, { error: 'invalid auditsAccess' });
        if (patch.auditsAccess !== (target.audits_access ?? null) && !isFullAdmin(claims)) {
          return reply(403, { error: 'only executive/IT can change audits access' });
        }
      }

      // Paycor identity (Office Hourly Time Clock): linking an existing account to
      // Paycor — paycor_employee_id + paycor_department_id — is the entire punch
      // enablement, no separate flag. Same gate as audits_access above: only
      // executive/IT may change either field; a patch that omits both, or
      // resubmits their current (unchanged) values, needs no elevated permission.
      const paycorEmployeeIdProvided = Object.prototype.hasOwnProperty.call(patch, 'paycorEmployeeId');
      const paycorDepartmentIdProvided = Object.prototype.hasOwnProperty.call(patch, 'paycorDepartmentId');
      let nextPaycorEmployeeId, nextPaycorDepartmentId;
      if (paycorEmployeeIdProvided || paycorDepartmentIdProvided) {
        nextPaycorEmployeeId = paycorEmployeeIdProvided ? (patch.paycorEmployeeId || null) : (target.paycor_employee_id ?? null);
        nextPaycorDepartmentId = paycorDepartmentIdProvided ? (patch.paycorDepartmentId || null) : (target.paycor_department_id ?? null);
        const paycorChanged = nextPaycorEmployeeId !== (target.paycor_employee_id ?? null) || nextPaycorDepartmentId !== (target.paycor_department_id ?? null);
        if (paycorChanged && !isFullAdmin(claims)) {
          return reply(403, { error: 'only executive/IT can change Paycor identity' });
        }
      }

      // Hash and apply password change separately. Complexity is enforced unless the
      // user is (or is becoming) a shared device (store tablet/kiosk).
      if (patch.password) {
        const effType = patch.userType || target.user_type;
        if (!isSharedDevice(effType)) {
          const v = validatePasswordComplexity(String(patch.password));
          if (!v.ok) return reply(400, { error: v.message });
        }
        await db`UPDATE users SET password_hash = ${hashPassword(String(patch.password))}, must_change = true, updated_at = now() WHERE id = ${id}`;
      }

      // Applied separately from the COALESCE block below because COALESCE can't
      // distinguish "not provided" from "explicitly set to null" — and an explicit
      // null here means "revoke the grant," which must actually take effect.
      if (auditsAccessProvided) {
        await db`UPDATE users SET audits_access = ${patch.auditsAccess ?? null}, updated_at = now() WHERE id = ${id}`;
      }

      // Same reasoning as audits_access above: computed up front (not COALESCE) so
      // either field can be explicitly nulled to unlink, while the field left out of
      // the patch keeps its current value instead of being clobbered to null.
      if (paycorEmployeeIdProvided || paycorDepartmentIdProvided) {
        await db`
          UPDATE users SET
            paycor_employee_id   = ${nextPaycorEmployeeId},
            paycor_department_id = ${nextPaycorDepartmentId},
            updated_at = now()
          WHERE id = ${id}
        `;
      }

      await db`
        UPDATE users SET
          username            = COALESCE(${patch.username != null ? lc(patch.username) : null}, username),
          name                = COALESCE(${patch.name ?? null}, name),
          email               = COALESCE(${patch.email != null ? lc(patch.email) : null}, email),
          phone               = COALESCE(${patch.phone ?? null}, phone),
          role                = COALESCE(${patch.role ?? null}, role),
          user_type           = COALESCE(${patch.userType ?? null}, user_type),
          -- v22.5: an explicit district: null / '' clears it (DM "Unassigned"); omitting the key keeps it.
          district            = CASE WHEN ${Object.prototype.hasOwnProperty.call(patch, 'district')} THEN ${patch.district != null && patch.district !== '' ? Number(patch.district) : null} ELSE district END,
          -- v22.0: an explicit storePC: null / '' clears the store ("Unassigned"); omitting the key keeps it.
          store_pc            = CASE WHEN ${Object.prototype.hasOwnProperty.call(patch, 'storePC')} THEN ${patch.storePC != null && patch.storePC !== '' ? String(patch.storePC) : null} ELSE store_pc END,
          active              = COALESCE(${patch.active ?? null}, active),
          dark_mode           = COALESCE(${patch.darkMode ?? null}, dark_mode),
          initials            = COALESCE(${patch.initials ?? null}, initials),
          is_admin            = COALESCE(${patch.isAdmin ?? null}, is_admin),
          must_setup          = COALESCE(${patch.mustSetup ?? null}, must_setup),
          region              = COALESCE(${patch.region ?? null}, region),
          two_factor_required = COALESCE(${patch.twoFactorRequired ?? null}, two_factor_required),
          email_notify        = COALESCE(${patch.emailNotify ?? null}, email_notify),
          sms_notify          = COALESCE(${patch.smsNotify ?? null}, sms_notify),
          push_notify         = COALESCE(${patch.pushNotify ?? null}, push_notify),
          aliases             = CASE WHEN ${Object.prototype.hasOwnProperty.call(patch, 'aliases')} THEN ${cleanAliases(patch.aliases)} ELSE aliases END,
          director_districts  = CASE WHEN ${Object.prototype.hasOwnProperty.call(patch, 'districts')} THEN ${formatDistricts(patch.districts)} ELSE director_districts END,
          updated_at          = now()
        WHERE id = ${id}
      `;

      const [updated] = await db`
        SELECT id, username, name, email, phone, role, user_type, district, store_pc,
               active, dark_mode, avatar_url, google_id, last_login, created_at,
               initials, is_admin, must_setup, region,
               two_factor_required, two_factor_enabled, must_change, locked, failed_attempts,
               audits_access, paycor_employee_id, paycor_department_id,
               email_notify, sms_notify, push_notify, aliases, director_districts
        FROM users WHERE id = ${id}
      `;
      // v22.95: a changed email / phone follows this person onto every notify / approver list
      // they were added to by name — right now, server-side. Before, the lists only caught up
      // when someone opened that list's tab in Admin, so alerts in between went to the old
      // address (payroll typo, 2026-11-13). Best-effort: never fails the save.
      if ((updated.email || '') !== (target.email || '') || (updated.phone || '') !== (target.phone || '')) {
        try { await syncNotifyLists(id, updated.email, updated.phone); }
        catch (e) { console.error('[users] notify-list sync', e.message); }
      }
      return reply(200, { user: toClient(updated) });
    }

    // ── TOGGLE ACTIVE ───────────────────────────────────────────────────────────
    if (action === 'toggle-active') {
      const { id } = body;
      if (!id) return reply(400, { error: 'id required' });
      const [target] = await db`SELECT id, user_type, active FROM users WHERE id = ${id}`;
      if (!target) return reply(404, { error: 'user not found' });
      if (!canManage(claims, target.user_type)) return reply(403, { error: 'forbidden' });
      await db`UPDATE users SET active = ${!target.active}, updated_at = now() WHERE id = ${id}`;
      const [updated] = await db`
        SELECT id, username, name, email, phone, role, user_type, district, store_pc,
               active, dark_mode, avatar_url, google_id, last_login, created_at,
               initials, is_admin, must_setup, region,
               two_factor_required, two_factor_enabled, must_change, locked, failed_attempts,
               audits_access
        FROM users WHERE id = ${id}
      `;
      return reply(200, { user: toClient(updated) });
    }

    // ── UNLOCK — clear a failed-attempt lockout. IT admin ONLY (per policy). ──────
    if (action === 'unlock') {
      if (claims.userType !== 'it') return reply(403, { error: 'only IT admins can unlock accounts' });
      const { id } = body;
      if (!id) return reply(400, { error: 'id required' });
      const [target] = await db`SELECT id FROM users WHERE id = ${id}`;
      if (!target) return reply(404, { error: 'user not found' });
      await db`UPDATE users SET locked = false, failed_attempts = 0, updated_at = now() WHERE id = ${id}`;
      const [updated] = await db`
        SELECT id, username, name, email, phone, role, user_type, district, store_pc,
               active, dark_mode, avatar_url, google_id, last_login, created_at,
               initials, is_admin, must_setup, region,
               two_factor_required, two_factor_enabled, must_change, locked, failed_attempts,
               audits_access
        FROM users WHERE id = ${id}
      `;
      return reply(200, { user: toClient(updated) });
    }

    // ── DELETE ──────────────────────────────────────────────────────────────────
    if (action === 'delete') {
      if (!isFullAdmin(claims)) return reply(403, { error: 'only admins can delete users' });
      const { id } = body;
      if (!id) return reply(400, { error: 'id required' });
      const [target] = await db`SELECT id, user_type FROM users WHERE id = ${id}`;
      if (!target) return reply(404, { error: 'user not found' });
      if (!canManage(claims, target.user_type)) return reply(403, { error: 'forbidden' });
      // Null out nullable FK references before hard delete (best-effort — ignore if columns don't exist)
      await db`UPDATE tickets SET assigned_to = NULL WHERE assigned_to = ${id}`.catch(() => {});
      await db`UPDATE notifications SET recipient_id = NULL WHERE recipient_id = ${id}`.catch(() => {});
      await db`DELETE FROM users WHERE id = ${id}`;
      return reply(200, { ok: true });
    }

    return reply(400, { error: `unknown action: ${action}` });

  } catch (e) {
    console.error('users.mjs error:', e);
    return reply(500, { error: 'server error' });
  }
};
