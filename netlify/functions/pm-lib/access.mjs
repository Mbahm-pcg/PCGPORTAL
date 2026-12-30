// @ts-check
// Property Management is exec / IT only (user decision 2026-12-06).
const ADMINS = new Set(['executive', 'it']);
export function pmLevel(claims) {
  if (!claims) return null;
  return ADMINS.has(claims.realUserType || claims.userType) ? 'admin' : null;
}

/**
 * The check the functions use. The role in a session token can be up to 12 hours old, and the
 * shared session check lets a request through when the database is briefly unreachable. Lease
 * data is confidential, so here the role and active flag are re-read on every request and a
 * database error is NOT swallowed: the caller turns it into a 503 (fail closed).
 * @returns {Promise<'admin' | null>}
 */
export async function pmLevelFresh(db, claims) {
  if (!pmLevel(claims)) return null;
  const rows = await db`SELECT user_type, active FROM users WHERE id = ${claims.sub}`;
  const u = rows[0];
  if (!u || u.active === false) return null;
  return ADMINS.has(u.user_type) ? 'admin' : null;
}

/**
 * Executives only, not IT (user decision 2026-12-29): store rent on the P&L. Same fresh, fail-closed
 * check as pmLevelFresh: the role and active flag are re-read from the database on every request.
 * @returns {Promise<boolean>}
 */
export async function pmExecFresh(db, claims) {
  if (!claims || (claims.realUserType || claims.userType) !== 'executive') return false;
  const rows = await db`SELECT user_type, active FROM users WHERE id = ${claims.sub}`;
  const u = rows[0];
  return !!u && u.active !== false && u.user_type === 'executive';
}
