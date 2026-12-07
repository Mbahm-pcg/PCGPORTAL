// Property Management: the per-user calendar feed link. Used by pm.mjs (create / replace / turn off,
// signed in, exec / IT) and pm-calendar.mjs (the feed itself, where the link is the only credential).
//
// The link carries a random 64-hex token. Only its SHA-256 is stored (pm_calendar_tokens.token_hash),
// so the table alone cannot be turned back into a working link. One live token per user; making a
// new one revokes the old one in the same transaction. Every change is appended to pm_history
// (never the token or its hash).
import { randomBytes, createHash } from 'node:crypto';
import { etDay, adminsOf, ownersOf } from './alerts.mjs';
import { loadOwnerIds, loadAdminUsers, DATES_SQL } from './alerts-run.mjs';
import { buildCalendar } from './ics.mjs';

export const FEED_PATH = '/.netlify/functions/pm-calendar';
export const isToken = (t) => typeof t === 'string' && /^[0-9a-f]{64}$/.test(t);
export const newToken = () => randomBytes(32).toString('hex');
export const hashToken = (t) => createHash('sha256').update(String(t), 'utf8').digest('hex');
export const feedUrlPath = (token) => `${FEED_PATH}?t=${token}`;

const history = (db, by, id, action, before, after) => db.query(
  `INSERT INTO pm_history (entity, entity_id, lease_id, action, before, after, user_id, user_name) VALUES ('calendar_feed', $1, NULL, $2, $3::jsonb, $4::jsonb, $5, $6)`,
  [id ?? null, action, before ? JSON.stringify(before) : null, after ? JSON.stringify(after) : null, by.id, by.name]);
const liveRow = async (db, userId) => (await db.query(
  `SELECT id, created_at, last_used_at FROM pm_calendar_tokens WHERE user_id = $1 AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 1`, [String(userId)]))[0] || null;

/** → { exists, created_at, last_used_at } for one user. Never the token. */
export async function feedStatus(db, userId) {
  const row = await liveRow(db, userId);
  return { exists: !!row, created_at: row?.created_at ?? null, last_used_at: row?.last_used_at ?? null };
}

/** Revoke whatever the user has and make a new link. → { url, replaced } — the only time the token is ever returned. */
export async function createFeed(db, by, makeToken = newToken) {
  const before = await liveRow(db, by.id);
  const token = makeToken();
  if (!isToken(token)) throw new Error('bad token');
  const [, made] = await db.transaction([
    db.query(`UPDATE pm_calendar_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`, [by.id]),
    db.query(`INSERT INTO pm_calendar_tokens (user_id, token_hash) VALUES ($1, $2) RETURNING id, created_at`, [by.id, hashToken(token)]),
  ]);
  await history(db, by, made[0]?.id, before ? 'replace' : 'create', before ? { link: 'on', created_at: before.created_at } : null, { link: 'on' });
  return { url: feedUrlPath(token), replaced: !!before };
}

/** Turn the user's link off. → { revoked } (false = there was nothing to turn off). */
export async function revokeFeed(db, by) {
  const gone = await db.query(`UPDATE pm_calendar_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL RETURNING id, created_at`, [by.id]);
  if (!gone.length) return { revoked: false };
  await history(db, by, gone[0].id, 'revoke', { link: 'on', created_at: gone[0].created_at }, { link: 'off' });
  return { revoked: true };
}

/** The dates one person owns: a date's own owner list wins, otherwise the default owners. */
export function datesForUser(dates, userId, defaultOwnerIds, users) {
  const admins = adminsOf(users);
  const id = String(userId);
  return (dates || []).filter(d => ownersOf(d, defaultOwnerIds, admins).includes(id));
}

/**
 * The feed for a link. → the calendar text, or null when the link is missing, malformed, revoked,
 * or belongs to someone who is no longer an active exec / IT user. The role is re-read on every
 * request. A database error is thrown, not swallowed: the caller must not serve anything (fail closed).
 */
export async function feedForToken(db, token, now = new Date()) {
  if (!isToken(token)) return null;
  const row = (await db.query(`SELECT id, user_id FROM pm_calendar_tokens WHERE token_hash = $1 AND revoked_at IS NULL`, [hashToken(token)]))[0];
  if (!row) return null;
  const user = (await db.query(`SELECT user_type, active FROM users WHERE id::text = $1`, [String(row.user_id)]))[0];
  if (!adminsOf(user ? [user] : []).length) return null;
  const [dates, ownerIds, users] = await Promise.all([
    db.query(DATES_SQL).then(r => r.map(x => x.r)), loadOwnerIds(db), loadAdminUsers(db),
  ]);
  const ics = buildCalendar(datesForUser(dates, row.user_id, ownerIds, users), { today: etDay(now), stamp: now });
  // Best effort, and at most one write every few minutes per link.
  try {
    await db.query(`UPDATE pm_calendar_tokens SET last_used_at = now() WHERE id = $1 AND (last_used_at IS NULL OR last_used_at < now() - interval '5 minutes')`, [row.id]);
  } catch (e) { console.error('[pm-calendar] last_used_at not saved:', e?.message || e); }
  return ics;
}
