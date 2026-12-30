// PCG Portal — P&L access control (pure helpers, ESM)
// Single source of truth for "who can see the P&L tab" and "who can manage access".
// Identity is matched case-insensitively against a user's username OR email, because
// the same person can appear under multiple usernames / casings in the user store.

// Managers: always allowed to VIEW P&L and the only ones who can MANAGE the allowlist.
export const PNL_MANAGERS = [
  'mike.bahm', 'mike@peoplecapitalgroup.com',
  'ahmed', 'ahmed@peoplecapitalgroup.com',
];

// Default grantees when no pcg_pnl_access_v1 blob exists yet (managers are implicit).
export const DEFAULT_PNL_ALLOWED = ['krunal', 'krunal@raogroupinc.com'];

export const normalizeId = (s) => (s == null ? '' : String(s).trim().toLowerCase());

/** The set of identifiers (username + email, normalized) that represent a user. */
export const pnlIds = (user) =>
  [user && user.username, user && user.email].map(normalizeId).filter(Boolean);

/** Only Mike & Ahmed: can view P&L and manage who else can. */
export const canManagePnlAccess = (user) =>
  pnlIds(user).some((id) => PNL_MANAGERS.includes(id));

/** Can this user view the P&L tab? Managers always; otherwise must be in the allowed list. */
export const canViewPnl = (user, allowed) => {
  if (canManagePnlAccess(user)) return true;
  const list = Array.isArray(allowed) ? allowed.map(normalizeId) : [];
  return pnlIds(user).some((id) => list.includes(id));
};

// ── Server rule for P&L files in shared storage (storage.mjs) ───────────────────────────────────
// Until v24.06 the P&L access list was only applied in the page, so any signed-in user who knew a
// file name could load the figures directly, or add themselves to the list.
export const PNL_ACCESS_KEY = 'pcg_pnl_access_v1';
const PNL_PREFIX = 'pcg_pnl_';

/**
 * What a storage request for `key` needs:
 *   null      not a P&L file: this rule does not apply
 *   'open'    any signed-in user (reading the access list, which the app needs to decide who sees the tab)
 *   'view'    only someone who can view the P&L (reading the figures)
 *   'manage'  only someone who can manage P&L access (saving the access list)
 *   'deny'    nobody through storage (the figures are written by the nightly jobs only; nothing is deleted)
 */
export function pnlStorageRule(key, action) {
  if (typeof key !== 'string' || !key.startsWith(PNL_PREFIX)) return null;
  if (key === PNL_ACCESS_KEY) return action === 'load' ? 'open' : action === 'save' ? 'manage' : 'deny';
  return action === 'load' ? 'view' : 'deny';
}

/** Does `user` ({ username, email }) pass `rule`? `allowed` = the stored list, or anything else for the default. */
export function pnlStorageAllowed(rule, user, allowed) {
  if (rule === null || rule === 'open') return true;
  if (rule === 'manage') return canManagePnlAccess(user);
  if (rule === 'view') return canViewPnl(user, Array.isArray(allowed) ? allowed : DEFAULT_PNL_ALLOWED);
  return false;
}

/** A storage key is canonical when no path segment is empty, '.' or '..', so it cannot name a file by another route. */
export const isCanonicalKey = (key) => typeof key === 'string' && key.length > 0 && !key.split('/').some(seg => seg === '' || seg === '.' || seg === '..');

/** A saved Orion report of the P&L kind carries the same figures, so reading it needs P&L access too. */
export const isPnlReport = (key, stored) => typeof key === 'string' && key.startsWith('analyst/reports/') && !!stored && stored.type === 'pnl';

/**
 * P&L access is matched on username or email, and people can edit their own email. So an account may
 * not be given a username or email that is a P&L manager's or is on the access list, unless a P&L
 * access manager is the one making the change. Identifiers the account already has are not a change.
 * @param {{ caller: object, current: object, next: string[], allowed: any }} o
 */
export function pnlIdentityChangeAllowed({ caller, current, next, allowed }) {
  const list = Array.isArray(allowed) ? allowed : DEFAULT_PNL_ALLOWED;
  const privileged = new Set([...PNL_MANAGERS, ...list.map(normalizeId)]);
  const has = pnlIds(current);
  const gained = (next || []).map(normalizeId).filter(id => id && privileged.has(id) && !has.includes(id));
  return gained.length === 0 || canManagePnlAccess(caller);
}
