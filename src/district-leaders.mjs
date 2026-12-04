// @ts-check
// src/district-leaders.mjs — who leads a person's district (v23.55, user 2026-12-04: "if the manager from
// Bustleton calls out, after it's approved by Mike, it should go directly to their DM and DO … same for
// the other districts"). Pure; tested in src/district-leaders.test.mjs; used by time-off-request.mjs.
//
//   a store manager → the DM(s) of their store's district + every Director covering that district
//   a DM            → the Director(s) covering their district
//   anyone else     → nobody (a Director's / office's own time off: Mike already sees it when approving)
import { parseDistricts } from './director-scope.mjs';

/**
 * @param {{ id?: any, user_type?: string, store_pc?: any, district?: any }} person   the requester's users row
 * @param {Array<{ id: any, user_type?: string, district?: any, director_districts?: any, active?: boolean }>} users
 * @param {Array<{ pc: any, district: any }>} stores
 * @returns {{ district: number | null, dms: any[], directors: any[] }}
 */
export function districtLeadersFor(person, users, stores) {
  const type = person?.user_type;
  let district = null;
  if (type === 'manager') district = Number(stores.find(s => String(s.pc) === String(person.store_pc))?.district) || null;
  else if (type === 'dm') district = Number(person.district) || null;
  if (!district) return { district: null, dms: [], directors: [] };
  const live = users.filter(u => u.active !== false && String(u.id) !== String(person.id));
  const dms = type === 'manager' ? live.filter(u => u.user_type === 'dm' && Number(u.district) === district) : [];
  const directors = live.filter(u => u.user_type === 'director' && parseDistricts(u.director_districts).includes(district));
  return { district, dms, directors };
}

/** @type {(hm: any) => string} */
const clock = (hm) => { const m = /^(\d{1,2}):(\d{2})/.exec(String(hm || '')); if (!m) return ''; const h = Number(m[1]); return `${((h + 11) % 12) + 1}:${m[2]} ${h < 12 ? 'AM' : 'PM'}`; };
/** @type {(iso: any) => string} */
const day = (iso) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || '')); if (!m) return String(iso || ''); const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], 12)); return `${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getUTCDay()]} ${+m[2]}/${+m[3]}`; };
/**
 * The DM / DO notice: who, which store, when they're out and when they're back, hours, who approved.
 * Never the TYPE of leave (it can be medical — that stays with HR).
 * @param {{ employee_name?: string, start_date?: string, start_time?: string, return_date?: string, return_time?: string, total_hours?: any }} row
 * @param {string} [store]
 * @param {string} [approvedBy]
 */
export function timeOffNotice(row, store, approvedBy) {
  const from = `${day(row.start_date)}${row.start_time ? ` ${clock(row.start_time)}` : ''}`;
  const back = `${day(row.return_date)}${row.return_time ? ` ${clock(row.return_time)}` : ''}`;
  const who = `${row.employee_name || 'Someone'}${store ? ` (${store})` : ''}`;
  return {
    title: `Time off approved: ${who}`,
    line: `Time off approved: ${who} is off from ${from}, back ${back} (${Number(row.total_hours) || 0} h). Approved by ${approvedBy || 'Mike'}.`,
  };
}
