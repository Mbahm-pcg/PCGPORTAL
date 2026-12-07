// @ts-check
// Property Management: dates that are set automatically from a lease date ("anchored" dates).
// Pure: no I/O, no dependencies. Tested in anchors.test.mjs. Used by pm.mjs (saveLease, saveDate)
// and by the lease page's date editor (through src/pm-view.mjs, which re-exports the arithmetic).
//
// The rule:
//   • pm_dates.anchor names the lease date a critical date hangs off (clean.mjs DATE_ANCHORS):
//       expiration → expiration_date        commencement → commencement_date
//       rent_commencement → rent_commencement_date        possession → possession_date
//     'none' = a fixed date that nothing moves.
//   • The date's DEADLINE = that lease date + offset_days (negative = before, e.g. -270 = 270 days
//     before). The deadline is notice_end when the row has a notice window (a notice_start or a
//     notice_end), otherwise effective_date. Nothing else on the row moves.
//   • When the lease date changes, the deadline is worked out again, but only for dates that are
//     still open, are not overridden by hand and have an offset. Acknowledged, exercised, declined,
//     done and overridden dates are never touched.

export const ANCHOR_FIELDS = {
  expiration: 'expiration_date',
  commencement: 'commencement_date',
  rent_commencement: 'rent_commencement_date',
  possession: 'possession_date',
};
export const ANCHOR_LABELS = { expiration: 'Expiration', commencement: 'Lease start', rent_commencement: 'Rent start', possession: 'Possession' };

const iso = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);
const isOffset = (n) => Number.isInteger(n) && Math.abs(n) <= 36500;

/** 'YYYY-MM-DD' moved by whole days (negative = earlier); null when it is not a date or the result is out of range. */
export function addDays(day, n) {
  const d = iso(day);
  if (!d || !Number.isInteger(n)) return null;
  const t = new Date(Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) + n * 86400000);
  const y = t.getUTCFullYear();
  if (Number.isNaN(t.getTime()) || y < 1000 || y > 9999) return null;
  return t.toISOString().slice(0, 10);
}

/** Which column holds the deadline: notice_end when the date has a notice window, else effective_date. */
export const deadlineField = (d) => (iso(d?.notice_end) || iso(d?.notice_start) ? 'notice_end' : 'effective_date');

/** Lease date + offset, or null when the anchor is 'none' / unknown, the lease has no such date, or there is no offset. */
export function anchoredDeadline(lease, anchor, offsetDays) {
  const field = ANCHOR_FIELDS[anchor];
  const n = typeof offsetDays === 'string' && /^-?\d+$/.test(offsetDays) ? Number(offsetDays) : offsetDays;
  if (!field || !isOffset(n)) return null;
  return addDays(lease?.[field], n);
}

/** True when the alert job's recompute may move this date. */
export const canRecompute = (d) => !!d && d.status === 'open' && d.manual_override !== true && !!ANCHOR_FIELDS[d.anchor] && isOffset(d.offset_days);

/**
 * What a change to the lease's dates does to its anchored critical dates.
 * @param {object[]} dates        the lease's pm_dates rows
 * @param {object} leaseBefore    the lease as stored
 * @param {object} leaseAfter     the lease as it is about to be saved
 * @returns {{ id: any, type: string, anchor: string, field: 'notice_end' | 'effective_date', before: string | null, after: string }[]}
 *   one entry per date whose deadline moves. A lease date that was cleared moves nothing.
 */
export function recomputeDates(dates, leaseBefore, leaseAfter) {
  const out = [];
  for (const d of dates || []) {
    if (!canRecompute(d)) continue;
    const src = ANCHOR_FIELDS[d.anchor];
    if (iso(leaseBefore?.[src]) === iso(leaseAfter?.[src])) continue;
    const after = anchoredDeadline(leaseAfter, d.anchor, d.offset_days);
    if (!after) continue;
    const field = deadlineField(d);
    const before = iso(d[field]);
    if (before === after) continue;
    out.push({ id: d.id, type: d.type, anchor: d.anchor, field, before, after });
  }
  return out;
}

/**
 * Applied to a date as it is saved (after clean.mjs): keeps an automatic date in step with its
 * rule, and notices when a person has typed over it.
 *   • the rule is new or was changed (anchor / offset), or the override was switched off
 *       → the deadline is set from the lease, whatever was sent
 *   • the rule is unchanged but the person changed the date itself to something else
 *       → manual_override becomes true, so the date is left alone from now on
 * @param {object} value    the cleaned date (clean.mjs cleanDate().value)
 * @param {object | null} before  the stored row, or null for a new date
 * @param {object | null} lease   the lease the date belongs to
 * @returns {{ value: object, problems: string[] }}
 */
export function applyAnchor(value, before, lease) {
  if (!ANCHOR_FIELDS[value?.anchor]) return { value, problems: [] };
  const expected = anchoredDeadline(lease, value.anchor, value.offset_days);
  const field = deadlineField(value);
  const ruleChanged = !before || before.anchor !== value.anchor || before.offset_days !== value.offset_days
    || (before.manual_override === true && value.manual_override !== true);
  const handEdited = !!before && ['notice_end', 'effective_date'].some(k => iso(before[k]) !== iso(value[k]));
  const next = { ...value };
  if (ruleChanged && !next.manual_override) {
    if (value.offset_days === null || value.offset_days === undefined) return { value, problems: ['offset_days'] };
    // No lease, or the lease has no such date to count from.
    if (!expected) return { value, problems: ['anchor'] };
    next[field] = expected;
    if (next.notice_start && next.notice_end && next.notice_end < next.notice_start) return { value, problems: ['notice_end'] };
  } else if (handEdited && iso(value[field]) !== expected) next.manual_override = true;
  return { value: next, problems: [] };
}
