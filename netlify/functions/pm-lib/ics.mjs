// @ts-check
// Property Management: the calendar feed (RFC 5545 iCalendar text). Pure: no I/O and no clock of its
// own. Tested in ics.test.mjs; served by pm-calendar.mjs.
//
// One all-day event per critical date, on the day its countdown runs to (the notice deadline where
// there is one, otherwise the effective date). Settled dates and dates on leases that are no longer
// live are left out, the same way the alerts leave them out. Overdue dates stay for 30 days.
import { deadlineOf, dayDiff, isWatched, isAcknowledged, fmtDay } from './alerts.mjs';

export const CALENDAR_NAME = 'PCG Property dates';
export const OVERDUE_KEEP_DAYS = 30;
const UID_HOST = 'uop.peoplecapitalgroup.com';
const encoder = new TextEncoder();

/** Escape a TEXT value: backslash, semicolon, comma, and line breaks. Other control characters are dropped. */
export function escapeText(v) {
  return String(v ?? '')
    .replace(/\r\n?|\n/g, '\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ')
    .replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');
}

/** Fold one content line so no physical line is longer than 75 octets (a multi-byte character is never split). */
export function foldLine(line) {
  if (encoder.encode(line).length <= 75) return line;
  const out = [];
  let cur = '', size = 0, limit = 75;
  for (const ch of line) {
    const n = encoder.encode(ch).length;
    if (size + n > limit) { out.push(cur); cur = ''; size = 0; limit = 74; } // continuation lines start with one space
    cur += ch; size += n;
  }
  out.push(cur);
  return out.join('\r\n ');
}

const compact = (day) => day.replace(/-/g, '');
const nextDay = (day) => new Date(Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10)) + 86400000).toISOString().slice(0, 10);
/** A Date (or anything Date can read) as a UTC DATE-TIME, e.g. 20270301T131500Z; null when unreadable. */
export function utcStamp(v) {
  const t = v instanceof Date ? v : new Date(v ?? NaN);
  return Number.isNaN(t.getTime()) ? null : t.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}
const oneLine = (s, max) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const where = (d) => oneLine(d.lease_name || d.property_name || 'Property', 120);

/** The dates that belong in the feed, soonest first: watched, with a deadline, not more than 30 days overdue. */
export function feedDates(dates, today) {
  const rows = [];
  for (const d of dates || []) {
    if (!d || d.id == null || !isWatched(d)) continue;
    const deadline = deadlineOf(d);
    const daysLeft = deadline ? dayDiff(today, deadline) : null;
    if (daysLeft === null || daysLeft < -OVERDUE_KEEP_DAYS) continue;
    rows.push({ date: d, deadline, daysLeft });
  }
  return rows.sort((a, b) => a.daysLeft - b.daysLeft || Number(a.date.id) - Number(b.date.id));
}

export const eventUid = (d) => `pm-date-${d.id}@${UID_HOST}`;
export const eventSummary = (d) => `${where(d)}: ${oneLine(d.type || 'Date', 80)}`;

export function eventDescription(d, today) {
  const noticeEnd = fmtDay(d.notice_end), noticeStart = fmtDay(d.notice_start), effective = fmtDay(d.effective_date);
  const status = isAcknowledged(d, today) ? 'acknowledged' : d.status === 'acknowledged' ? 'open' : (d.status || 'open');
  const lines = [
    `Type: ${oneLine(d.type || 'Date', 200)}`,
    d.description ? `Description: ${String(d.description).trim().slice(0, 2000)}` : null,
    noticeEnd ? 'This event is on the notice deadline.' : 'This event is on the effective date.',
    effective ? `Effective date: ${effective}` : null,
    noticeEnd ? `Notice window: ${noticeStart ? `${noticeStart} to ${noticeEnd}` : `ends ${noticeEnd}`}` : null,
    `Status: ${status}`,
    d.next_steps ? `Next steps: ${String(d.next_steps).trim().slice(0, 2000)}` : null,
  ];
  return lines.filter(Boolean).join('\n');
}

/**
 * @param {object[]} dates  pm_dates rows as DATES_SQL returns them (with lease_name / lease_status / lease_deleted_at)
 * @param {{ today: string, stamp: Date | string }} when  today = ISO day, US Eastern; stamp = "generated at"
 * @returns {string} the whole VCALENDAR, CRLF line endings, lines folded at 75 octets
 */
export function buildCalendar(dates, { today, stamp }) {
  const generated = utcStamp(stamp);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(today)) || !generated) throw new Error('buildCalendar needs today and stamp');
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//People Capital Group//Property Management//EN',
    'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    `NAME:${escapeText(CALENDAR_NAME)}`, `X-WR-CALNAME:${escapeText(CALENDAR_NAME)}`,
    'REFRESH-INTERVAL;VALUE=DURATION:PT1H', 'X-PUBLISHED-TTL:PT1H',
  ];
  for (const { date: d, deadline } of feedDates(dates, today)) {
    // DTSTAMP is when the record last changed where that is known, so an unchanged date reads as unchanged.
    const changed = utcStamp(d.updated_at) || generated;
    lines.push(
      'BEGIN:VEVENT', `UID:${eventUid(d)}`, `DTSTAMP:${changed}`, `LAST-MODIFIED:${changed}`,
      `DTSTART;VALUE=DATE:${compact(deadline)}`, `DTEND;VALUE=DATE:${compact(nextDay(deadline))}`,
      `SUMMARY:${escapeText(eventSummary(d))}`, `DESCRIPTION:${escapeText(eventDescription(d, today))}`,
      'TRANSP:TRANSPARENT', 'END:VEVENT',
    );
  }
  lines.push('END:VCALENDAR');
  return lines.map(foldLine).join('\r\n') + '\r\n';
}
