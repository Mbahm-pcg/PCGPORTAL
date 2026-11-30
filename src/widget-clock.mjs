// widget-clock.mjs — the office time clock as the iPhone widget shows it (v23.40). Pure + testable.
//
// From one person's punches today (office_clock_punches, oldest first) works out where they are —
// clocked out / on the clock / on a meal — which buttons make sense next, and how long they've
// worked today counting the shift that's still running. The widget's buttons and the server's
// widget punch both use nextActions, so a widget can never send an out-of-order punch (two clock-ins,
// a meal end with no meal start).

export const CLOCK_LABELS = {
  clock_in: 'Clock in',
  meal_start: 'Start meal',
  meal_end: 'End meal',
  clock_out: 'Clock out',
};

// PCG office staff don't take recorded meals (user, 2026-11-30): the widget and Siri only offer
// Clock in / Clock out. A meal started on the portal's own Time Clock screen is still understood —
// it shows as "On meal" with End meal, so nobody gets stuck.
const NEXT = {
  out: ['clock_in'],
  in: ['clock_out'],
  meal: ['meal_end'],
};

/**
 * @param punches  [{ punchType, capturedAt }] for today, any order
 * @param now      Date (injectable for tests)
 */
export function clockStatus(punches, now = new Date()) {
  const sorted = [...(punches || [])]
    .filter((p) => p && CLOCK_LABELS[p.punchType] && p.capturedAt)
    .sort((a, b) => new Date(a.capturedAt) - new Date(b.capturedAt));

  let state = 'out';
  let segStart = null;   // when the current worked stretch began
  let shiftStart = null; // first clock-in of the shift still open
  let workedMs = 0;
  let since = null;      // time of the punch that put them in the current state

  for (const p of sorted) {
    const t = new Date(p.capturedAt).getTime();
    if (p.punchType === 'clock_in' && state === 'out') {
      state = 'in'; segStart = t; shiftStart = t; since = t;
    } else if (p.punchType === 'meal_start' && state === 'in') {
      workedMs += t - segStart; state = 'meal'; segStart = null; since = t;
    } else if (p.punchType === 'meal_end' && state === 'meal') {
      state = 'in'; segStart = t; since = t;
    } else if (p.punchType === 'clock_out' && state !== 'out') {
      if (state === 'in') workedMs += t - segStart;
      state = 'out'; segStart = null; shiftStart = null; since = t;
    }
    // Anything out of order is ignored here — it stays in the punch list for IT to fix in review.
  }
  if (state === 'in' && segStart != null) workedMs += Math.max(0, now.getTime() - segStart);

  const iso = (ms) => (ms == null ? null : new Date(ms).toISOString());
  return {
    state,
    since: iso(since),
    shiftStart: iso(shiftStart),
    // While on the clock the widget runs its own live timer from this instant: now − workedSoFar.
    workedMinutesToday: Math.floor(workedMs / 60000),
    workedSecondsToday: Math.floor(workedMs / 1000),
    nextActions: NEXT[state],
    punches: sorted.map((p) => ({ punchType: p.punchType, label: CLOCK_LABELS[p.punchType], capturedAt: new Date(p.capturedAt).toISOString() })),
  };
}

/** Is this punch allowed right now, given today's punches? */
export function punchAllowed(punchType, punches, now = new Date()) {
  return clockStatus(punches, now).nextActions.includes(punchType);
}
