// src/leader-phones.mjs — rules for "Phone numbers from Paycor" (Admin · Users, v23.69).
// Which accounts are in it, and which Paycor numbers are ticked to be saved.

export const LEADER_TYPES = ['director', 'dm', 'manager'];

export const digitsOf = (p) => {
  const d = String(p || '').replace(/\D/g, '');
  return d.length === 11 && d[0] === '1' ? d.slice(1) : d;
};

/** Active Store Managers, DMs and Directors: Directors first, then DMs, then managers, by name. */
export function leaderList(users) {
  return (users || [])
    .filter(u => u && u.active !== false && LEADER_TYPES.includes(u.userType))
    .sort((a, b) => LEADER_TYPES.indexOf(a.userType) - LEADER_TYPES.indexOf(b.userType) || String(a.name || '').localeCompare(String(b.name || '')));
}

/**
 * What a checked Paycor row means for one account:
 *  'same'     — the portal already has this number
 *  'new'      — the portal has no number; Paycor has one
 *  'change'   — the portal has a different number
 *  'none'     — Paycor had nothing usable
 */
export function compare(current, row) {
  if (!row || !row.found) return 'none';
  const have = digitsOf(current), got = digitsOf(row.phone);
  if (got.length !== 10) return 'none';
  if (have === got) return 'same';
  return have ? 'change' : 'new';
}

/** Ticked to start with: only a new or changed MOBILE number. A home/work number is left for a person to decide (it may not get texts). */
export const preTicked = (current, row) => {
  const c = compare(current, row);
  return (c === 'new' || c === 'change') && !!row.mobile;
};
