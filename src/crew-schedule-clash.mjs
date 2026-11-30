// @ts-check
// src/crew-schedule-clash.mjs — Crew Time Off × the posted schedule (v23.42, user 2026-11-30): a crew
// member's time off is approved, then the manager posts the schedule and puts them on a shift by
// accident → tell the manager. Pure rules only (tested); the Paycor read and the alerts live in
// netlify/functions/_shared/crew-schedule-clash.mjs.
//
// Every time here is an Eastern wall-clock string "YYYY-MM-DDTHH:MM", so plain string comparison
// orders them. The time off runs from its start date + start time up to the back-to-work date + its
// start time; a shift clashes when it overlaps that at all (a shift ending exactly when the time off
// starts, or starting exactly when they're back, does not).

/** Paycor shift time → Eastern wall clock. With an offset / Z it is converted; without one it already is. */
export function etWall(s) {
  const str = String(s || '');
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(str)) return null;
  if (!/(Z|[+-]\d{2}:?\d{2})$/.test(str)) return str.slice(0, 16);
  const d = new Date(str);
  if (isNaN(d.getTime())) return null;
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(d).map(x => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

/** The approved time off as an Eastern window, or null when the form's dates are unusable. */
export function offWindow(v) {
  const d = /^\d{4}-\d{2}-\d{2}$/, t = /^\d{2}:\d{2}$/;
  if (!d.test(String(v?.startDate || ''))) return null;
  const start = `${v.startDate}T${t.test(String(v.startTime || '')) ? v.startTime : '00:00'}`;
  let end = d.test(String(v?.returnDate || '')) ? `${v.returnDate}T${t.test(String(v.returnTime || '')) ? v.returnTime : '00:00'}` : null;
  // no usable return, or it isn't after the start: the whole start day
  if (!end || end <= start) end = `${nextDay(v.startDate)}T00:00`;
  return { start, end };
}
export const nextDay = (iso, n = 1) => new Date(Date.parse(iso + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10);

const normName = (s) => String(s || '').toLowerCase().replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim();
/** Is this shift the crew member's? Paycor's employee ID first (shifts and employee records share it), the name as a backup. */
export function isTheirs(shift, req) {
  if (shift?.employeeId && req?.employeeId && String(shift.employeeId) === String(req.employeeId)) return true;
  const a = normName(shift?.employeeName), b = normName(req?.employeeName);
  return !!a && a === b;
}

/** A Paycor scheduling shift → { employeeId, employeeName, start, end } in Eastern wall clock (null if unusable). */
export function shiftOf(s) {
  const start = etWall(s?.startDateTime || s?.StartDateTime), end = etWall(s?.endDateTime || s?.EndDateTime);
  if (!start || !end) return null;
  const employeeName = s.employeeName || s.EmployeeName || (s.firstName && s.lastName ? `${s.firstName} ${s.lastName}` : '') || '';
  return { employeeId: s.employeeId || s.EmployeeId || null, employeeName, start, end };
}

/**
 * The posted shifts that fall inside one approved time off.
 * @param {{ employeeId?: any, employeeName?: string, values: any }} req
 * @param {any[]} shifts   raw Paycor shifts for the store
 * @param {string} [nowEt] skip shifts already over
 */
export function clashesFor(req, shifts, nowEt = '') {
  const w = offWindow(req.values);
  if (!w) return [];
  const seen = new Set();
  const out = [];
  for (const raw of shifts || []) {
    const s = shiftOf(raw);
    if (!s || !isTheirs(s, req)) continue;
    if (!(s.start < w.end && s.end > w.start)) continue;
    if (nowEt && s.end <= nowEt) continue;
    const k = s.start + '|' + s.end;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ start: s.start, end: s.end });
  }
  return out.sort((a, b) => (a.start < b.start ? -1 : 1));
}

const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const clock = (hm) => { const [h, m] = hm.split(':').map(Number); return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };
/** "Tue 12/2, 6:00 AM–2:00 PM" */
export function shiftText(sh) {
  const [d, t] = sh.start.split('T'); const [, et] = sh.end.split('T');
  const day = DOW[new Date(d + 'T12:00:00Z').getUTCDay()];
  return `${day} ${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}, ${clock(t)}–${clock(et)}`;
}

/**
 * Who hears about one clash this run (the user's rule, 2026-11-30): the manager the first time; if
 * it's still on the schedule a day later, or the shift is within a day, the manager again plus the DM —
 * once. Nothing after that.
 * @returns {'manager' | 'manager+dm' | null}
 */
export function nextAlert({ firstAt, dmAt }, shiftStartEt, nowEt, nowMs) {
  const soon = shiftStartEt <= etPlusHours(nowEt, 24);
  if (!firstAt) return soon ? 'manager+dm' : 'manager';
  if (dmAt) return null;
  if (soon || nowMs - new Date(firstAt).getTime() >= 24 * 3600e3) return 'manager+dm';
  return null;
}
export function etPlusHours(nowEt, h) {
  const ms = Date.parse(nowEt + ':00Z') + h * 3600e3; // wall-clock arithmetic (DST-safe enough for "a day")
  return new Date(ms).toISOString().slice(0, 16);
}

/** The alert's words. */
export function clashText({ employeeName, storeName, shifts, values }, { reminder = false } = {}) {
  const list = shifts.map(shiftText).join('; ');
  const off = `${usd(values.startDate)} to ${usd(values.returnDate)}`;
  return `${reminder ? 'Still on the schedule: ' : ''}${employeeName} (${storeName}) is on the posted schedule ${list}, but their time off ${off} was approved. Take them off the schedule in Paycor or talk to them.`;
}
const usd = (iso) => { const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? `${Number(m[2])}/${Number(m[3])}` : String(iso || ''); };
