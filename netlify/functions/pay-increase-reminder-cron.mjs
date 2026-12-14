// pay-increase-reminder-cron.mjs — Tools · Pay Rate Change approval reminders (v22.65).
// While a pay rate change is still waiting for approval, the approver (Admin · Notifications · Pay
// Increase approval — Mike) gets the email + text again once a day (was every 3 hours until v23.78) until it is approved or
// sent back (user, 2026-11-10). Reminders only go out 8am–9pm Eastern; one that comes due
// overnight goes out at 8am instead of waking anyone up.
// Runs every 15 minutes, so a reminder is never more than 15 minutes late.
import { sql } from './_shared/db.mjs';
import { notifyApprovers, notifyOfficeStep } from './pay-increase.mjs';
import { notifyViolationApprovers, ensureNoticeTable, fileUnsignedNotices, notifyUnsigned } from './violation-notice.mjs';
import { notifyMissingHoursApprovers, ensureMissingHoursTable } from './missing-hours.mjs';
import { runSignFollowups } from './violation-sign.mjs';
import { notifyTransferApprovers } from './transfer-notice.mjs';
import { notifyTimeOffApprovers } from './time-off-request.mjs';
import { notifyManagers as notifyCrewManagers, notifyOffice as notifyCrewOffice, ensureTable as ensureCrewTable } from './_shared/crew-time-off-lib.mjs';

export const config = { schedule: '*/15 * * * *' };

// v23.78: every form reminds once a day, not every 3 hours (user, 2026-12-14: too many emails).
const EVERY_HOURS = 24;
const QUIET = { start: 8, end: 21 }; // send between 8:00 and 20:59 ET

function etHour(d = new Date()) {
  return Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', hour12: false }).format(d)) % 24;
}

export default async () => {
  const h = etHour();
  if (h < QUIET.start || h >= QUIET.end) return new Response('quiet hours');
  const db = sql();
  try {
    await db`ALTER TABLE pay_increase_forms ADD COLUMN IF NOT EXISTS reminded_at timestamptz`;
    await db`ALTER TABLE pay_increase_forms ADD COLUMN IF NOT EXISTS reminder_count integer NOT NULL DEFAULT 0`;
  } catch (e) { console.log('[pay-increase-reminder] table not ready yet:', e.message); return new Response('no table'); }
  const due = await db`SELECT * FROM pay_increase_forms WHERE status = 'pending'
    AND COALESCE(reminded_at, created_at) <= now() - make_interval(hours => ${EVERY_HOURS}) ORDER BY created_at`;
  let sent = 0;
  for (const row of due) {
    try { await notifyApprovers(db, row, { reminder: true }); sent++; }
    catch (e) { console.error('[pay-increase-reminder]', row.id, e.message); }
  }
  if (due.length) console.log(`[pay-increase-reminder] ${sent}/${due.length} reminder(s) sent`);
  // v23.1: approved pay rate changes still waiting on the office step (Roxy) — same daily reminders.
  try {
    await db`ALTER TABLE pay_increase_forms ADD COLUMN IF NOT EXISTS office_reminded_at timestamptz`;
    const oDue = await db`SELECT * FROM pay_increase_forms WHERE status = 'office'
      AND COALESCE(office_reminded_at, decided_at, created_at) <= now() - make_interval(hours => ${EVERY_HOURS}) ORDER BY decided_at`;
    for (const row of oDue) {
      try { await notifyOfficeStep(db, row, { reminder: true }); sent++; }
      catch (e) { console.error('[pay-increase-office-reminder]', row.id, e.message); }
    }
    if (oDue.length) console.log(`[pay-increase-office-reminder] ${oDue.length} reminder(s)`);
  } catch (e) { console.error('[pay-increase-office-reminder]', e.message); }
  // v22.81: Violation Notices waiting for approval (Sam) get the same daily reminders.
  try {
    await ensureNoticeTable(db);
    const vDue = await db`SELECT * FROM violation_notices WHERE status = 'pending'
      AND COALESCE(reminded_at, pending_at, created_at) <= now() - make_interval(hours => ${EVERY_HOURS}) ORDER BY created_at`;
    for (const row of vDue) {
      try { await notifyViolationApprovers(db, row, { reminder: true }); sent++; }
      catch (e) { console.error('[violation-reminder]', row.id, e.message); }
    }
    if (vDue.length) console.log(`[violation-reminder] ${vDue.length} violation notice reminder(s)`);
    // v23.84: notices the employee didn't sign, waiting on HR to file them or send them to a witness.
    const uDue = await db`SELECT * FROM violation_notices WHERE status = 'hr_unsigned' AND deleted_at IS NULL
      AND COALESCE(reminded_at, hr_unsigned_at) <= now() - make_interval(hours => ${EVERY_HOURS}) ORDER BY hr_unsigned_at`;
    for (const row of uDue) {
      try { await notifyUnsigned(db, row, { reminder: true }); sent++; }
      catch (e) { console.error('[violation-unsigned-reminder]', row.id, e.message); }
    }
  } catch (e) { console.error('[violation-reminder]', e.message); }
  // v22.89: Missing Hours waiting for approval (Ella). v23.78: once a day.
  try {
    await ensureMissingHoursTable(db);
    const mDue = await db`SELECT * FROM missing_hours_forms WHERE status = 'pending' AND deleted_at IS NULL
      AND COALESCE(reminded_at, created_at) <= now() - make_interval(hours => ${EVERY_HOURS}) ORDER BY created_at`;
    for (const row of mDue) {
      try { await notifyMissingHoursApprovers(db, row, { reminder: true }); sent++; }
      catch (e) { console.error('[missing-hours-reminder]', row.id, e.message); }
    }
    if (mDue.length) console.log(`[missing-hours-reminder] ${mDue.length} reminder(s)`);
  } catch (e) { console.error('[missing-hours-reminder]', e.message); }
  // v23.22: Transfer Notices and Time Off Requests waiting for approval (Mike) — same daily reminders.
  for (const [table, notify, tag] of [['transfer_notices', notifyTransferApprovers, 'transfer'], ['time_off_requests', notifyTimeOffApprovers, 'timeoff']]) {
    try {
      const due = table === 'transfer_notices'
        ? await db`SELECT * FROM transfer_notices WHERE status = 'pending' AND COALESCE(reminded_at, created_at) <= now() - make_interval(hours => ${EVERY_HOURS}) ORDER BY created_at`
        : await db`SELECT * FROM time_off_requests WHERE status = 'pending' AND COALESCE(reminded_at, created_at) <= now() - make_interval(hours => ${EVERY_HOURS}) ORDER BY created_at`;
      for (const row of due) {
        try { await notify(db, row, { reminder: true }); sent++; }
        catch (e) { console.error(`[${tag}-reminder]`, row.id, e.message); }
      }
      if (due.length) console.log(`[${tag}-reminder] ${due.length} reminder(s)`);
    } catch (e) { console.log(`[${tag}-reminder] not ready yet:`, e.message); }
  }
  // v23.30: Crew Time Off waiting on the store manager or the office — same daily reminders.
  try {
    await ensureCrewTable(db);
    const cDue = await db`SELECT * FROM crew_time_off WHERE status IN ('manager', 'office')
      AND COALESCE(reminded_at, submitted_at, created_at) <= now() - make_interval(hours => ${EVERY_HOURS}) ORDER BY submitted_at`;
    for (const row of cDue) {
      try { await (row.status === 'office' ? notifyCrewOffice : notifyCrewManagers)(db, row, { reminder: true }); sent++; }
      catch (e) { console.error('[crew-time-off-reminder]', row.id, e.message); }
    }
    if (cDue.length) console.log(`[crew-time-off-reminder] ${cDue.length} reminder(s)`);
  } catch (e) { console.log('[crew-time-off-reminder] not ready yet:', e.message); }
  // v22.91: signing links opened 24h+ ago but not signed → one reminder; links running out → tell the sender.
  try { const f = await runSignFollowups(db); if (f.reminded || f.warned) console.log('[sign-followups]', JSON.stringify(f)); }
  catch (e) { console.error('[sign-followups]', e.message); }
  // v23.79: Violation Notices the employee didn't sign within 3 days of approval → filed as "Did not sign".
  try { const u = await fileUnsignedNotices(db); if (u.due) console.log('[violation-no-response]', JSON.stringify(u)); }
  catch (e) { console.error('[violation-no-response]', e.message); }
  return new Response(`ok ${sent}`);
};
