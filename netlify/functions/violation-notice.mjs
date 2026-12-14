// violation-notice.mjs — data for Tools · Violation Notice (v22.72; remote signing + approval v22.81).
//
// Flow (user, 2026-11-11): the supervisor fills in and signs → the employee and witness sign, either
// on the spot or later from an emailed link (violation-sign.mjs) → once everyone has signed it waits
// for APPROVAL: the approver (Admin · Notifications · Violation Notice approval — Sam) gets an email +
// text + push → approved: the final PDF is filed ONCE in the "Violation Notices" Shared Drive
// (VIOLATION_DRIVE_FOLDER_ID, folder per store) and Admin · Notifications · Violation Notice is
// alerted. Sent back → the supervisor is told why. Like Pay Rate Change.
//
//   GET                  → { stores, employees, myName, canApprove, listView, pending?, waiting?, complete? }
//   GET ?pdf=<id>        → the latest PDF (approvers / exec / IT, and the person who made it)
//   POST { values, employeeId, pdf, remoteSign? }  submit (status 'awaiting_signatures' or 'pending')
//   POST { action:'approve', id }                  approver: file in Drive + alert the list
//   POST { action:'reject', id, note }             approver: send back to the supervisor
//
// Everyone can open it (user, 2026-11-10); who they can pick is scoped here, server-side:
//   DM / Director → their districts;  manager / store_tablet → their store;  exec / IT / office → all.
// Texts never carry a link (Textbelt refuses links on this account) — the email does.
import { mayDecide, minusSubmitter } from './_shared/form-approval.mjs';
import { getStore } from '@netlify/blobs';
import { createHash } from 'node:crypto';
import { sql } from './_shared/db.mjs';
import { requireActiveUser, claimDistricts } from './auth-lib/require-user.js';
import { STORES, ALL_STORES } from './tips-report-cron-background.mjs';
import { syncDistricts, refreshStoreList } from './_shared/store-status.mjs';
import { loadRoster, saveToDrive, emailWithPdf } from './transfer-notice.mjs';
import { sendSms, sendPush, sendHtmlEmail } from './_shared/channels.mjs';
import { createSignRequest, ensureSignTable, signProgress, stampInPerson, stampRefused, stampFooter, stampWitnessName, stampHrApproval, stampNoResponse, stampWitnessOutcome } from './violation-sign.mjs';
import { missingViolationFields, violationFingerprint, violationFileName, violationAlertText, violationEmailHtml, withTerminated } from '../../src/violation-notice.mjs';
import { auditForm } from './_shared/audit.mjs';
import { loadTerminations } from './terminations-lib/run.mjs';

// v23.14: who can be written up — the store's active Paycor roster plus people terminated there in
// the last 12 months (the Terminations report's daily Paycor list), tagged terminated.
async function violationRoster() {
  const [roster, term] = await Promise.all([loadRoster(), loadTerminations().catch(() => null)]);
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
  return { ...roster, stores: withTerminated(roster.stores, term?.rows, today) };
}

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
const blobs = () => getStore({ name: 'pcg-portal', siteID: process.env.PCG_SITE_ID, token: process.env.PCG_AUTH_TOKEN });
const NOTIFY_KEY = 'pcg_violation_notice_notify_v1';
const APPROVERS_KEY = 'pcg_violation_approvers_v1';
const PORTAL = 'https://uop.peoplecapitalgroup.com';
const storeOf = (pc) => STORES.find(s => String(s.pc) === String(pc));
const isSig = (s) => typeof s === 'string' && /^data:image\/png;base64,/.test(s) && s.length > 200 && s.length < 600000;
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

async function readList(key) {
  const raw = await blobs().get(key, { type: 'json' }).catch(() => null);
  const l = raw?.data ?? raw ?? {};
  return {
    emails: (l.emails || []).filter(Boolean), phones: (l.phones || []).filter(Boolean),
    ids: [...new Set([...(l.emailOwners || []), ...(l.phoneOwners || [])].filter(id => id != null).map(String))],
  };
}

// Who approves: named people on the approval list; nobody named yet → every executive.
async function approvers(db) {
  const l = await readList(APPROVERS_KEY);
  if (l.ids.length) return l;
  const execs = await db`SELECT id, email, phone FROM users WHERE active IS NOT FALSE AND user_type = 'executive'`;
  return { ids: execs.map(e => String(e.id)), emails: [...new Set([...l.emails, ...execs.map(e => e.email).filter(Boolean)])], phones: [...new Set([...l.phones, ...execs.map(e => e.phone).filter(Boolean)])] };
}

async function bell(b, ids, message, tag) {
  if (!ids.length) return;
  try {
    const cur = await b.get('pcg_notifications_v1', { type: 'json' });
    const arr = Array.isArray(cur) ? cur : (cur?.data || []);
    const entry = { id: `violation_${tag}_${Date.now()}`, type: 'violation_notice', message, onlyFor: ids.map(String), read: false, createdAt: new Date().toISOString() };
    await b.setJSON('pcg_notifications_v1', { savedAt: new Date().toISOString(), data: [entry, ...arr].slice(0, 500) });
  } catch (e) { console.warn('[violation-notice] bell write failed', e.message); }
}

// The Violation Notice alert list (after approval): email with the PDF, text, push, bell.
async function sendAlerts(v, storeName, submittedBy, driveLink, fileName, pdf, clientId) {
  const b = blobs();
  const l = await readList(NOTIFY_KEY);
  const t = violationAlertText(v, storeName, submittedBy);
  const [emailed, sms, push] = await Promise.all([
    l.emails.length ? emailWithPdf(l.emails, t.title, violationEmailHtml(v, storeName, submittedBy, driveLink, clientId), fileName, pdf) : false,
    l.phones.length ? sendSms(l.phones, t.sms, { reason: 'Violation Notice: notify list' }) : { sent: 0 },
    l.ids.length ? sendPush(b, l.ids, t.title, t.line, 'violation-notice') : { sent: 0 },
  ]);
  await bell(b, l.ids, t.line, 'filed');
  return { recipients: l.emails.length + l.phones.length + l.ids.length, emailed: !!emailed, texted: sms.sent || 0, pushed: push.sent || 0 };
}

// One person (the supervisor who made it): push + bell + email. Never throws.
export async function tellMaker(db, row, title, line) {
  try {
    const u = (await db`SELECT id, email FROM users WHERE id = ${row.submitted_by}`)[0];
    if (!u) return;
    const b = blobs();
    await Promise.all([sendPush(b, [String(u.id)], title, line, `violation-${row.id}`), u.email ? sendHtmlEmail([u.email], title, `<p style="font-family:Arial,sans-serif;font-size:14px">${esc(line)}</p>`) : null]);
    await bell(b, [u.id], line, 'maker');
  } catch (e) { console.error('[violation-notice] tell maker', e.message); }
}

// Email + text + push + bell to the approvers about one notice now waiting (a stored row). Used when
// it becomes pending and, once a day (v23.78) while it still is, by pay-increase-reminder-cron.mjs.
export async function notifyViolationApprovers(db, row, { reminder = false } = {}) {
  const appr = await minusSubmitter(db, await approvers(db), row.submitted_by); // v23.45: never the person who sent it
  const store = storeOf(row.pc);
  const link = `${PORTAL}/?violation=${row.id}`;
  const waited = reminder ? Math.max(1, Math.round((Date.now() - Date.parse(row.pending_at || row.created_at)) / 3600e3)) : 0;
  const what = `a Violation Notice for ${row.employee_name} (${store?.name || 'PC ' + row.pc}) from ${row.submitted_by_name || 'a supervisor'}`;
  const title = reminder ? `Reminder: violation notice waiting for approval (${waited} h)` : `Violation notice to approve: ${row.employee_name}`;
  const line = reminder ? `${what[0].toUpperCase() + what.slice(1)} is still waiting for your approval (${waited} h).` : `${what[0].toUpperCase() + what.slice(1)} is waiting for your approval.`;
  const b = blobs();
  await Promise.all([
    appr.emails.length ? sendHtmlEmail(appr.emails, title, `<div style="font-family:Arial,sans-serif;font-size:14px;color:#222"><p>${esc(line)}</p>
<p><a href="${esc(link)}" style="display:inline-block;background:#FF671F;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none;font-weight:bold">Review and approve</a></p>
<p style="color:#666">Or open the portal: Tools, then Violation Notice.</p></div>`) : null,
    // No link in the text — Textbelt refuses links on this account; the email has it.
    appr.phones.length ? sendSms(appr.phones, `PCG: ${line} Check your email or open the portal (Tools > Violation Notice) to review it.`, { reason: reminder ? 'Approval reminder: Violation Notice' : 'Approval request: Violation Notice' }) : null,
    !reminder && appr.ids.length ? sendPush(b, appr.ids, title, line, `violation-${row.id}`) : null,
  ]);
  if (!reminder) await bell(b, appr.ids, line, 'request');
  await db`UPDATE violation_notices SET reminded_at = now(), reminder_count = reminder_count + ${reminder ? 1 : 0} WHERE id = ${row.id}`;
  return new Set([...appr.ids, ...appr.emails, ...appr.phones]).size;
}

// v23.84: the employee didn't sign (3 days passed, declined on their link, or refused in person) —
// HR decides: file it with no witness, or send it to a witness. Same people as the approval step.
export const unsignedWhy = (row) => row.employee_declined ? 'chose not to sign from their emailed link'
  : row.employee_refused ? 'refused to sign in person' : 'did not sign within 3 days';
export async function notifyUnsigned(db, row, { reminder = false } = {}) {
  const appr = await approvers(db);
  const store = storeOf(row.pc);
  const link = `${PORTAL}/?violation=${row.id}`;
  const line = `${row.employee_name} (${store?.name || 'PC ' + row.pc}) ${unsignedWhy(row)} on their Violation Notice. File it without a witness, or send it to a witness.`;
  const title = `${reminder ? 'Reminder: ' : ''}Violation notice not signed: ${row.employee_name}`;
  const b = blobs();
  await Promise.all([
    appr.emails.length ? sendHtmlEmail(appr.emails, title, `<div style="font-family:Arial,sans-serif;font-size:14px;color:#222"><p>${esc(line)}</p>
<p><a href="${esc(link)}" style="display:inline-block;background:#FF671F;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none;font-weight:bold">Open it</a></p>
<p style="color:#666">Or open the portal: Tools, then Violation Notice, then Didn't sign.</p></div>`) : null,
    appr.phones.length ? sendSms(appr.phones, `PCG: ${line} Open the portal (Tools > Violation Notice > Didn't sign).`, { reason: reminder ? 'Reminder: Violation Notice not signed' : 'Violation Notice not signed: HR decides' }) : null,
    !reminder && appr.ids.length ? sendPush(b, appr.ids, title, line, `violation-${row.id}`) : null,
  ]);
  if (!reminder) await bell(b, appr.ids, line, 'request');
  await db`UPDATE violation_notices SET reminded_at = now(), reminder_count = reminder_count + ${reminder ? 1 : 0} WHERE id = ${row.id}`;
}
async function toHr(db, id) {
  const row = (await db`UPDATE violation_notices SET status = 'hr_unsigned', hr_unsigned_at = now() WHERE id = ${id} AND status = 'awaiting_employee' RETURNING *`)[0];
  if (row) await notifyUnsigned(db, row).catch(e => console.error('[violation-notice] notify unsigned', e.message));
  return row;
}

export async function ensureNoticeTable(db) {
  await db`CREATE TABLE IF NOT EXISTS violation_notices (
    id serial PRIMARY KEY, form_key text UNIQUE NOT NULL, pc text, employee_id text, employee_name text, job_title text,
    notice text, types text, action text, violation_date text, form_date text, supervisor_name text, witness_name text,
    employee_signed boolean, employee_refused boolean, submitted_by integer, submitted_by_name text, created_at timestamptz DEFAULT now(),
    drive_file_id text, drive_link text, drive_error text, alerted_at timestamptz, alert_summary jsonb)`;
  // v22.81: approval step. Rows from before it have status NULL = already filed.
  await db`ALTER TABLE violation_notices ADD COLUMN IF NOT EXISTS status text`;
  await db`ALTER TABLE violation_notices ADD COLUMN IF NOT EXISTS pdf bytea`;
  await db`ALTER TABLE violation_notices ADD COLUMN IF NOT EXISTS form_values jsonb`;
  await db`ALTER TABLE violation_notices ADD COLUMN IF NOT EXISTS pending_at timestamptz`;
  await db`ALTER TABLE violation_notices ADD COLUMN IF NOT EXISTS decided_by integer`;
  await db`ALTER TABLE violation_notices ADD COLUMN IF NOT EXISTS decided_by_name text`;
  await db`ALTER TABLE violation_notices ADD COLUMN IF NOT EXISTS decided_at timestamptz`;
  await db`ALTER TABLE violation_notices ADD COLUMN IF NOT EXISTS decision_note text`;
  await db`ALTER TABLE violation_notices ADD COLUMN IF NOT EXISTS reminded_at timestamptz`;
  await db`ALTER TABLE violation_notices ADD COLUMN IF NOT EXISTS reminder_count integer NOT NULL DEFAULT 0`;
  // v22.83 "Sent back": stays until its maker (or exec / IT) deletes it, or until it's resent.
  await db`ALTER TABLE violation_notices ADD COLUMN IF NOT EXISTS deleted_at timestamptz`;
  await db`ALTER TABLE violation_notices ADD COLUMN IF NOT EXISTS deleted_by_name text`;
  await db`ALTER TABLE violation_notices ADD COLUMN IF NOT EXISTS resent_as integer`;
  // v22.84: 'letter' = a warning letter Sam / exec / IT uploaded (NULL = the Violation Notice form).
  await db`ALTER TABLE violation_notices ADD COLUMN IF NOT EXISTS kind text`;
  // v22.98 new flow ('v2'): supervisor signs → Sam approves (may edit; the supervisor's signature
  // stays) → status 'awaiting_employee' → employee signs (in person / emailed link) or refuses →
  // filed. NULL = the old flow (everyone signs first), left to finish as it was.
  await db`ALTER TABLE violation_notices ADD COLUMN IF NOT EXISTS flow text`;
  await db`ALTER TABLE violation_notices ADD COLUMN IF NOT EXISTS edited_by_name text`;
  // v23.79: the employee didn't sign within NO_RESPONSE_DAYS of approval — filed as "Did not sign".
  await db`ALTER TABLE violation_notices ADD COLUMN IF NOT EXISTS employee_no_response boolean`;
  // v23.83: the employee chose "I don't want to sign" on their emailed link (employee_refused is set too).
  await db`ALTER TABLE violation_notices ADD COLUMN IF NOT EXISTS employee_declined boolean`;
  // v23.84 (user, 2026-12-14): employee didn't sign → back to HR ('hr_unsigned'): file it with no
  // witness, or send it to a witness ('awaiting_witness'; 3 days, then filed automatically).
  await db`ALTER TABLE violation_notices ADD COLUMN IF NOT EXISTS hr_unsigned_at timestamptz`;
  await db`ALTER TABLE violation_notices ADD COLUMN IF NOT EXISTS witness_sent_at timestamptz`;
  await db`ALTER TABLE violation_notices ADD COLUMN IF NOT EXISTS witness_outcome text`;
}

const usDate = (iso) => { const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? `${m[2]}/${m[3]}/${m[1]}` : String(iso || ''); };
const letterFileName = (name, storeName, iso) => `Warning Letter - ${name} - ${storeName} - ${usDate(iso).replace(/\//g, '-')}.pdf`.replace(/[\\/:*?"<>|]+/g, '-');

// A warning letter the employee has acknowledged: no approval step (it came from HR) — file it.
async function fileLetter(db, row) {
  const upd = (await db`UPDATE violation_notices SET status = 'approved', decided_by = submitted_by, decided_by_name = submitted_by_name, decided_at = now()
    WHERE id = ${row.id} AND status = 'awaiting_signatures' RETURNING *`)[0];
  if (!upd) return;
  const store = storeOf(upd.pc);
  const fileName = letterFileName(upd.employee_name, store?.name || upd.pc, upd.form_date);
  // v22.93 (user, 2026-11-13: "you don't have to send this to anyone, we just have to make sure
  // everything is on the drive"): no "signed / filed" message any more — only a Drive failure is reported.
  try {
    const f = await saveToDrive(Buffer.from(upd.pdf), [store?.name || upd.pc, upd.employee_name], fileName, `violation:${upd.form_key}`, process.env.VIOLATION_DRIVE_FOLDER_ID || '');
    await db`UPDATE violation_notices SET drive_file_id = ${f.id}, drive_link = ${f.webViewLink || null}, drive_error = NULL WHERE id = ${upd.id}`;
  } catch (e) {
    console.error('[violation-notice] letter drive', e.message);
    await db`UPDATE violation_notices SET drive_error = ${String(e.message).slice(0, 500)} WHERE id = ${upd.id}`;
    await tellMaker(db, upd, `Warning letter NOT saved to Drive: ${upd.employee_name}`, `${upd.employee_name} signed their warning letter, but it could NOT be saved to Google Drive (${e.message}). Tell IT so it can be filed.`);
  }
}

const etStampNow = () => new Date().toLocaleString('en-US', { timeZone: 'America/New_York', month: '2-digit', day: '2-digit', year: 'numeric', hour: 'numeric', minute: '2-digit' }).replace(',', '');

// v22.98: an approved notice whose employee has signed (or refused) and with no signing link still
// open is final — file it in Drive (store → employee) and alert the Violation Notice list.
export async function maybeFileApproved(db, noticeId) {
  const open = await db`SELECT id FROM violation_sign_requests WHERE notice_id = ${noticeId} AND COALESCE(layout, 'notice') <> 'resignation' AND signed_at IS NULL AND cancelled_at IS NULL AND expires_at > now()`;
  if (open.length) return null;
  const upd = (await db`UPDATE violation_notices SET status = 'approved' WHERE id = ${noticeId} AND status IN ('awaiting_employee', 'hr_unsigned', 'awaiting_witness') AND (employee_signed IS TRUE OR employee_refused IS TRUE OR employee_no_response IS TRUE) RETURNING *`)[0];
  if (!upd) return null;
  const store = storeOf(upd.pc);
  const v = upd.form_values || {};
  const pdf = Buffer.from(upd.pdf);
  const fileName = violationFileName(v, store?.name || upd.pc);
  const drive = { saved: false, link: '', error: null };
  try {
    const f = await saveToDrive(pdf, [store?.name || upd.pc, upd.employee_name], fileName, `violation:${upd.form_key}`, process.env.VIOLATION_DRIVE_FOLDER_ID || '');
    drive.saved = true; drive.link = f.webViewLink || '';
    await db`UPDATE violation_notices SET drive_file_id = ${f.id}, drive_link = ${f.webViewLink || null}, drive_error = NULL WHERE id = ${upd.id}`;
  } catch (e) {
    drive.error = e.message;
    console.error('[violation-notice] drive', e.message);
    await db`UPDATE violation_notices SET drive_error = ${String(e.message).slice(0, 500)} WHERE id = ${upd.id}`;
    await tellMaker(db, upd, `Violation notice NOT saved to Drive: ${upd.employee_name}`, `The Violation Notice for ${upd.employee_name} is complete, but it could NOT be saved to Google Drive (${e.message}). Tell IT so it can be filed.`);
  }
  try {
    const alert = await sendAlerts({ ...v, employeeSignature: upd.employee_signed ? 'x' : '', employeeRefused: !!upd.employee_refused, employeeNoResponse: !!upd.employee_no_response, employeeDeclined: !!upd.employee_declined, witnessSignature: (upd.witness_outcome === 'signed' || (!upd.witness_outcome && upd.witness_name)) ? 'x' : '', witnessName: upd.witness_name || '', witnessOutcome: upd.witness_outcome || '' }, store?.name, upd.submitted_by_name, drive.link, fileName, pdf, store?.paycor);
    await db`UPDATE violation_notices SET alerted_at = now(), alert_summary = ${JSON.stringify(alert)} WHERE id = ${upd.id}`;
  } catch (e) { console.error('[violation-notice] alert', e.message); }
  return { drive };
}

// v23.79 / v23.84 (user, 2026-12-14). Run every 15 minutes from pay-increase-reminder-cron.
//  1. Employee: a new-flow notice HR approved NO_RESPONSE_DAYS+ ago, not signed or refused, with no
//     employee link still open (a link sent later gets its full 3 days) → stamped "Did not sign" and
//     sent BACK TO HR, who files it with no witness or sends it to a witness.
//  2. Witness: HR sent it to a witness NO_RESPONSE_DAYS+ ago and their link ran out unsigned →
//     stamped "Did not sign" on the witness line and filed automatically.
//  3. Older notices whose employee signed while a witness link was open (before v23.84) → filed.
export const NO_RESPONSE_DAYS = 3;
export async function fileUnsignedNotices(db) {
  await ensureNoticeTable(db);
  await ensureSignTable(db);
  const due = await db`SELECT n.* FROM violation_notices n
    WHERE n.flow = 'v2' AND n.status = 'awaiting_employee' AND n.deleted_at IS NULL
      AND n.employee_signed IS NOT TRUE AND n.employee_refused IS NOT TRUE AND n.employee_no_response IS NOT TRUE
      AND n.decided_at IS NOT NULL AND n.decided_at <= now() - make_interval(days => ${NO_RESPONSE_DAYS})
      AND NOT EXISTS (SELECT 1 FROM violation_sign_requests q WHERE q.notice_id = n.id AND COALESCE(q.layout, 'notice') <> 'resignation'
        AND COALESCE(q.role, 'employee') = 'employee' AND q.signed_at IS NULL AND q.cancelled_at IS NULL AND q.expires_at > now())
    ORDER BY n.decided_at LIMIT 20`;
  let toHrCount = 0, filed = 0;
  for (const r of due) {
    try {
      // v23.81 (user: "what if I open it but don't sign?"): say when they first opened their link, if they did.
      const seen = (await db`SELECT MIN(COALESCE(first_seen_at, opened_at)) AS at FROM violation_sign_requests WHERE notice_id = ${r.id} AND COALESCE(layout, 'notice') <> 'resignation' AND COALESCE(role, 'employee') = 'employee'`)[0];
      const pdf = await stampNoResponse(Buffer.from(r.pdf), { days: NO_RESPONSE_DAYS, approvedAt: r.decided_at, seenAt: seen?.at || null });
      const upd = (await db`UPDATE violation_notices SET pdf = ${pdf}, employee_no_response = true
        WHERE id = ${r.id} AND status = 'awaiting_employee' AND employee_signed IS NOT TRUE AND employee_refused IS NOT TRUE RETURNING id`)[0];
      if (!upd) continue;
      await db`UPDATE violation_sign_requests SET cancelled_at = now() WHERE notice_id = ${r.id} AND COALESCE(layout, 'notice') <> 'resignation' AND signed_at IS NULL AND cancelled_at IS NULL`;
      await auditForm(db, 'violation', 'employee_no_response', r, { id: null, role: 'system', name: 'Portal (automatic)' });
      if (await toHr(db, r.id)) toHrCount++;
    } catch (e) { console.error('[violation-notice] no-response', r.id, e.message); }
  }
  const wDue = await db`SELECT n.* FROM violation_notices n
    WHERE n.status = 'awaiting_witness' AND n.deleted_at IS NULL
      AND n.witness_sent_at IS NOT NULL AND n.witness_sent_at <= now() - make_interval(days => ${NO_RESPONSE_DAYS})
      AND NOT EXISTS (SELECT 1 FROM violation_sign_requests q WHERE q.notice_id = n.id AND COALESCE(q.layout, 'notice') <> 'resignation'
        AND q.role = 'witness' AND q.signed_at IS NULL AND q.cancelled_at IS NULL AND q.expires_at > now())
    ORDER BY n.witness_sent_at LIMIT 20`;
  for (const r of wDue) {
    try {
      const pdf = await stampWitnessOutcome(Buffer.from(r.pdf), { text: 'Did not sign',
        audit: `Witness${r.witness_name ? ` (${r.witness_name})` : ''} did not sign within ${NO_RESPONSE_DAYS} days of being sent the notice. Filed automatically ${etStampNow()} ET.` });
      const upd = (await db`UPDATE violation_notices SET pdf = ${pdf}, witness_outcome = 'no_response' WHERE id = ${r.id} AND status = 'awaiting_witness' RETURNING id`)[0];
      if (!upd) continue;
      await auditForm(db, 'violation', 'witness_no_response', r, { id: null, role: 'system', name: 'Portal (automatic)' });
      if (await maybeFileApproved(db, r.id)) filed++;
    } catch (e) { console.error('[violation-notice] witness no-response', r.id, e.message); }
  }
  const stuck = await db`SELECT id FROM violation_notices WHERE flow = 'v2' AND status = 'awaiting_employee' AND deleted_at IS NULL
    AND employee_signed IS TRUE AND decided_at IS NOT NULL AND decided_at <= now() - make_interval(days => ${NO_RESPONSE_DAYS}) LIMIT 20`;
  for (const r of stuck) {
    try { if (await maybeFileApproved(db, r.id)) filed++; } catch (e) { console.error('[violation-notice] stuck', r.id, e.message); }
  }
  return { due: due.length + wDue.length + stuck.length, toHr: toHrCount, filed };
}

// Called by violation-sign.mjs after a remote signature: keep the latest PDF, and once nobody is
// left to sign, move it to the approver.
export async function afterRemoteSign(db, noticeId, signedPdf, signerLine) {
  await ensureNoticeTable(db);
  await db`UPDATE violation_notices SET pdf = ${signedPdf} WHERE id = ${noticeId}`;
  const open = await db`SELECT id FROM violation_sign_requests WHERE notice_id = ${noticeId} AND COALESCE(layout, 'notice') <> 'resignation' AND signed_at IS NULL AND cancelled_at IS NULL AND expires_at > now()`;
  const row = (await db`SELECT * FROM violation_notices WHERE id = ${noticeId}`)[0];
  if (!row) return;
  if (row.kind === 'letter') { if (!open.length) await fileLetter(db, row); return; }
  if (row.status === 'awaiting_employee') { await maybeFileApproved(db, noticeId); return; } // v22.98 new flow: employee signed
  if (row.status === 'awaiting_witness') { await db`UPDATE violation_notices SET witness_outcome = 'signed' WHERE id = ${noticeId}`; await maybeFileApproved(db, noticeId); return; } // v23.84
  if (row.status === 'hr_unsigned') { await notifyUnsigned(db, row).catch(e => console.error('[violation-notice] notify unsigned', e.message)); return; } // v23.84: declined on the link
  if (open.length) return; // still waiting on the other signer (progress shows on the Waiting list)
  const moved = (await db`UPDATE violation_notices SET status = 'pending', pending_at = now() WHERE id = ${noticeId} AND status = 'awaiting_signatures' RETURNING *`)[0];
  if (moved) await notifyViolationApprovers(db, moved); // the approver must act; the maker isn't messaged (v22.93)
}

const rowItem = (r) => ({ id: r.id, pc: r.pc, storeName: storeOf(r.pc)?.name || '', employeeName: r.employee_name, jobTitle: r.job_title, notice: r.notice, types: r.types, action: r.action,
  violationDate: r.violation_date, formDate: r.form_date, submittedBy: r.submitted_by_name, createdAt: r.created_at, status: r.status, kind: r.kind || 'notice',
  decidedBy: r.decided_by_name || null, decidedAt: r.decided_at || null, note: r.decision_note || null, driveLink: r.drive_link || null, hasPdf: !!r.has_pdf,
  flow: r.flow || null, employeeSigned: !!r.employee_signed, employeeRefused: !!r.employee_refused, employeeNoResponse: !!r.employee_no_response, employeeDeclined: !!r.employee_declined, hrUnsignedAt: r.hr_unsigned_at || null, witnessSentAt: r.witness_sent_at || null, witnessOutcome: r.witness_outcome || null, witnessName: r.witness_name || null, editedBy: r.edited_by_name || null });

export default async (request) => {
  const db = sql();
  const authed = await requireActiveUser({ headers: Object.fromEntries(request.headers.entries()) }, db);
  if (!authed) return json(401, { error: 'unauthorized' });
  const realType = authed.realUserType || authed.userType;
  if (['kiosk_pulse', 'kiosk_upload', 'vendor'].includes(realType)) return json(403, { error: 'forbidden' });
  await refreshStoreList(STORES, ALL_STORES); // v23.3: skips permanently closed stores (Locations) and syncs districts
  const me = (await db`SELECT name, store_pc FROM users WHERE id = ${authed.sub}`)[0] || {};
  const myName = me.name || authed.name || authed.username || '';

  let allowed = null; // null = every store
  if (realType === 'dm' || realType === 'director' || authed.userType === 'dm') {
    const ds = claimDistricts(authed);
    allowed = new Set(STORES.filter(s => ds.includes(String(s.district))).map(s => String(s.pc)));
  } else if (realType === 'manager' || realType === 'store_tablet') {
    allowed = new Set(me.store_pc ? [String(me.store_pc)] : []);
  } else if (!['executive', 'it', 'office_staff'].includes(realType)) allowed = new Set();
  const inScope = (pc) => !!storeOf(pc) && (!allowed || allowed.has(String(pc)));

  try {
    await ensureNoticeTable(db);
    const appr = await approvers(db);
    const canApprove = appr.ids.includes(String(authed.sub));
    const listView = canApprove || realType === 'executive' || realType === 'it';

    if (request.method === 'GET') {
      const url = new URL(request.url);
      const pdfId = url.searchParams.get('pdf');
      if (pdfId) {
        const r = (await db`SELECT pdf, submitted_by FROM violation_notices WHERE id = ${Number(pdfId)}`)[0];
        if (!r?.pdf || !(listView || String(r.submitted_by) === String(authed.sub))) return json(404, { error: 'Not found' });
        return new Response(r.pdf, { status: 200, headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': 'inline; filename="violation-notice.pdf"', 'Cache-Control': 'no-store' } });
      }
      const out = { myName, canApprove, listView, canDelete: realType === 'executive' || realType === 'it', stores: STORES.filter(s => inScope(s.pc)).map(s => ({ pc: String(s.pc), name: s.name })), employees: [] };
      // Sent back: the maker sees their own; approvers / exec / IT see all. Fixing needs the saved
      // answers, which only the maker and exec / IT get.
      const mine = String(authed.sub);
      const backRows = listView
        ? await db`SELECT *, (pdf IS NOT NULL) AS has_pdf FROM violation_notices WHERE status = 'rejected' AND deleted_at IS NULL ORDER BY decided_at DESC LIMIT 200`
        : await db`SELECT *, (pdf IS NOT NULL) AS has_pdf FROM violation_notices WHERE status = 'rejected' AND deleted_at IS NULL AND submitted_by = ${Number(mine) || -1} ORDER BY decided_at DESC LIMIT 200`;
      out.sentBack = backRows.map(r => {
        const own = String(r.submitted_by) === mine;
        const canFix = own || realType === 'executive' || realType === 'it';
        return { ...rowItem(r), mine: own, canFix, employeeId: canFix ? r.employee_id : undefined, formValues: canFix ? (r.form_values || null) : undefined };
      });
      // v22.91: `kind` added to these reads — without it a warning letter never got its tag here.
      if (listView) {
        // v22.98: the approver gets the saved answers too, to edit a new-flow notice before approving.
        out.pending = (await db`SELECT id, pc, employee_id, employee_name, job_title, notice, types, action, violation_date, form_date, submitted_by_name, submitted_by, created_at, status, decided_by_name, decided_at, decision_note, drive_link, kind, flow, employee_signed, employee_refused, employee_no_response, employee_declined, hr_unsigned_at, witness_sent_at, witness_outcome, witness_name, edited_by_name, (pdf IS NOT NULL) AS has_pdf, form_values FROM violation_notices WHERE status = 'pending' ORDER BY pending_at NULLS FIRST, created_at`).map(r => ({ ...rowItem(r), employeeId: r.employee_id, formValues: r.flow === 'v2' ? (r.form_values || null) : undefined, submittedById: r.submitted_by }));
        // v23.45: may THIS person decide each one (never their own; another exec covers a lone approver)
        for (const x of out.pending) { x.mine = String(x.submittedById) === String(authed.sub); x.canDecide = await mayDecide(db, appr, x.submittedById, authed.sub); }
        if (out.pending.some(x => x.canDecide)) out.canApprove = true;
        out.waiting = (await db`SELECT id, pc, employee_id, employee_name, job_title, notice, types, action, violation_date, form_date, submitted_by_name, submitted_by, created_at, status, decided_by_name, decided_at, decision_note, drive_link, kind, flow, employee_signed, employee_refused, employee_no_response, employee_declined, hr_unsigned_at, witness_sent_at, witness_outcome, witness_name, edited_by_name, (pdf IS NOT NULL) AS has_pdf FROM violation_notices WHERE status IN ('awaiting_signatures', 'awaiting_employee') ORDER BY COALESCE(decided_at, created_at) DESC LIMIT 100`).map(rowItem);
        // v23.84: the employee did not sign — HR files it with no witness, or sends it to a witness.
        out.unsigned = (await db`SELECT id, pc, employee_id, employee_name, job_title, notice, types, action, violation_date, form_date, submitted_by_name, submitted_by, created_at, status, decided_by_name, decided_at, decision_note, drive_link, kind, flow, employee_signed, employee_refused, employee_no_response, employee_declined, hr_unsigned_at, witness_sent_at, witness_outcome, witness_name, edited_by_name, (pdf IS NOT NULL) AS has_pdf FROM violation_notices WHERE status IN ('hr_unsigned', 'awaiting_witness') ORDER BY COALESCE(hr_unsigned_at, decided_at) DESC LIMIT 100`).map(rowItem);
        out.complete = (await db`SELECT id, pc, employee_name, job_title, notice, types, action, violation_date, form_date, submitted_by_name, created_at, status, decided_by_name, decided_at, decision_note, drive_link, kind, (pdf IS NOT NULL) AS has_pdf FROM violation_notices WHERE status = 'approved' OR status IS NULL ORDER BY COALESCE(decided_at, created_at) DESC LIMIT 300`).map(rowItem);
      }
      // v22.91: the supervisor's own notices still waiting on signatures (shown on their screen too),
      // and each signing link's progress (emailed → delivered / bounced → opened → signed).
      out.myWaiting = (await db`SELECT id, pc, employee_id, employee_name, job_title, notice, types, action, violation_date, form_date, submitted_by_name, submitted_by, created_at, status, decided_by_name, decided_at, decision_note, drive_link, kind, flow, employee_signed, employee_refused, employee_no_response, employee_declined, hr_unsigned_at, witness_sent_at, witness_outcome, witness_name, edited_by_name, (pdf IS NOT NULL) AS has_pdf FROM violation_notices WHERE status IN ('awaiting_signatures', 'awaiting_employee', 'hr_unsigned', 'awaiting_witness') AND submitted_by = ${Number(mine) || -1} ORDER BY COALESCE(decided_at, created_at) DESC LIMIT 50`).map(rowItem);
      const prog = await signProgress(db, 'violation', [...(out.waiting || []), ...(out.unsigned || []), ...out.myWaiting].map(x => x.id)).catch(e => { console.error('[violation-notice] progress', e.message); return {}; });
      for (const x of [...(out.waiting || []), ...(out.unsigned || []), ...out.myWaiting]) x.signing = prog[x.id] || [];
      const roster = await violationRoster().catch(e => { console.error('[violation-notice] roster', e.message); out.rosterError = 'Paycor is not responding, so employee search is unavailable. Try again in a minute.'; return { stores: {} }; });
      for (const s of out.stores) for (const e of roster.stores[s.pc] || []) out.employees.push({ ...e, pc: s.pc });
      out.employees.sort((a, b) => a.name.localeCompare(b.name));
      return json(200, out);
    }
    if (request.method !== 'POST') return json(405, { error: 'Method not allowed' });
    const body = await request.json().catch(() => ({}));

    // ── warning letter upload (Sam / exec / IT) ──
    if (body.action === 'uploadLetter') {
      if (!listView) return json(403, { error: 'Only HR (the violation notice approvers) and exec / IT can upload warning letters.' });
      const store = storeOf(body.pc);
      if (!store) return json(400, { error: 'Pick the employee again.' });
      const roster = await violationRoster();
      const emp = (roster.stores[String(store.pc)] || []).find(e => e.id === String(body.employeeId || ''));
      if (!emp) return json(404, { error: 'This employee is not on that store\'s Paycor roster (active, or terminated in the last 12 months).' });
      const d = String(body.phone || '').replace(/\D/g, '');
      if (!(d.length === 10 || (d.length === 11 && d[0] === '1'))) return json(400, { error: "Enter the employee's cell number (10 digits)." });
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(body.email || '').trim())) return json(400, { error: "Enter the employee's email — the letter goes by email." });
      if (!isDate(body.letterDate)) return json(400, { error: 'Enter the date on the letter.' });
      const f = body.file || {};
      const mime = String(f.type || '');
      if (!/^(application\/pdf|image\/jpeg|image\/png)$/.test(mime)) return json(400, { error: 'Upload the letter as a PDF (in Word: File > Save as > PDF), or a JPG / PNG photo of it.' });
      const buf = Buffer.from(String(f.data || '').replace(/^data:[^,]*,/, ''), 'base64');
      if (buf.length < 200 || buf.length > 4.2e6) return json(400, { error: 'The file is too large (4 MB max) or empty.' });
      let pdf;
      try {
        const { letterToPdf, appendAckPage } = await import('./violation-sign.mjs');
        const doc = await letterToPdf(buf, mime);
        await appendAckPage(doc, { employeeName: emp.name, storeName: store.name, letterDate: usDate(body.letterDate), from: myName ? `${myName}, People Capital Group` : null });
        pdf = Buffer.from(await doc.save());
      } catch (e) {
        console.error('[violation-notice] letter pdf', e.message);
        return json(400, { error: /encrypt/i.test(e.message) ? 'That PDF is password-protected. Save it again without a password.' : "That file couldn't be read as a PDF or photo. Save it as a PDF and try again." });
      }
      const key = createHash('sha256').update(`letter|${emp.id}|${body.letterDate}|`).update(buf).digest('hex').slice(0, 32);
      const formValues = { employeeName: emp.name, jobTitle: emp.jobTitle || '', pc: String(store.pc), date: body.letterDate, letterName: String(f.name || '').slice(0, 120) };
      const inserted = await db`INSERT INTO violation_notices (form_key, kind, status, pdf, form_values, pc, employee_id, employee_name, job_title, form_date, supervisor_name, submitted_by, submitted_by_name)
        VALUES (${key}, 'letter', 'awaiting_signatures', ${pdf}, ${JSON.stringify(formValues)}, ${String(store.pc)}, ${emp.id}, ${emp.name}, ${emp.jobTitle || ''}, ${body.letterDate}, ${myName}, ${Number(authed.sub) || null}, ${myName})
        ON CONFLICT (form_key) DO NOTHING RETURNING id`;
      const row = (await db`SELECT * FROM violation_notices WHERE form_key = ${key}`)[0];
      if (!inserted.length && row.status !== 'awaiting_signatures') return json(200, { ok: true, already: true, status: row.status });
      const sign = await createSignRequest(db, { request, role: 'employee', layout: 'letter', signerName: emp.name, noticeId: row.id, pc: store.pc, storeName: store.name, employeeName: emp.name,
        phone: body.phone, email: String(body.email).trim(), fileName: letterFileName(emp.name, store.name, body.letterDate), pdf: Buffer.from(row.pdf), createdBy: Number(authed.sub) || null, createdByName: myName });
      return json(200, { ok: true, id: row.id, status: 'awaiting_signatures', sign });
    }

    // ── resend a signing link that hasn't been used (its maker, or exec / IT) ──
    if (body.action === 'resendLink') {
      const r = (await db`SELECT * FROM violation_notices WHERE id = ${Number(body.id)} AND status IN ('awaiting_signatures', 'awaiting_employee', 'awaiting_witness')`)[0];
      if (!r) return json(404, { error: 'That one is no longer waiting on a signature — reload.' });
      if (!(String(r.submitted_by) === String(authed.sub) || listView)) return json(403, { error: 'Only the person who sent it can resend the link.' });
      await ensureSignTable(db);
      const last = await db`SELECT DISTINCT ON (COALESCE(role, 'employee')) * FROM violation_sign_requests WHERE notice_id = ${r.id} AND COALESCE(layout, 'notice') <> 'resignation' ORDER BY COALESCE(role, 'employee'), id DESC`;
      // Fix email (v22.91): a new address for one signer — only that signer's link is re-sent, to it.
      const fixRole = body.role === 'witness' ? 'witness' : 'employee';
      const newEmail = String(body.email || '').trim();
      if (newEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(newEmail)) return json(400, { error: 'That email address does not look right.' });
      const out = [];
      for (const q of last) {
        if (q.signed_at) continue;
        if (newEmail && (q.role || 'employee') !== fixRole) continue;
        // v23.84: only the signer this step is waiting on (the employee's old link stays closed once it's with the witness).
        if (r.status === 'awaiting_witness' && (q.role || 'employee') !== 'witness') continue;
        if (r.status === 'awaiting_employee' && (q.role || 'employee') !== 'employee') continue;
        const store = storeOf(r.pc);
        out.push(await createSignRequest(db, { request, role: q.role || 'employee', layout: q.layout || 'notice', signerName: q.signer_name || r.employee_name, noticeId: r.id, pc: r.pc, storeName: store?.name || q.store_name,
          employeeName: r.employee_name, phone: q.phone, email: newEmail || q.email, fileName: q.file_name, pdf: Buffer.from(r.pdf), createdBy: Number(authed.sub) || null, createdByName: myName }));
      }
      if (!out.length) return json(409, { error: 'Everyone has already signed — reload.' });
      return json(200, { ok: true, resent: out });
    }

    // ── v22.98 new flow: after approval, get the employee's (and optionally a witness's) signature ──
    // v23.84 (user, 2026-12-14): manager/DM/DO → HR → employee. Employee signs → Drive. Employee
    // doesn't (refused here, declined on the link, or 3 days pass) → back to HR ('hr_unsigned'):
    // HR files it with no witness (fileNoWitness), or sends it to a witness who signs here or by
    // link ('awaiting_witness') → Drive. A witness link left unsigned 3 days → filed automatically.
    if (body.action === 'signHere' || body.action === 'refused' || body.action === 'sendLink' || body.action === 'fileNoWitness') {
      const r = (await db`SELECT * FROM violation_notices WHERE id = ${Number(body.id)} AND status IN ('awaiting_employee', 'hr_unsigned', 'awaiting_witness')`)[0];
      if (!r) return json(404, { error: 'That notice is no longer waiting on a signature — reload.' });
      const role = body.role === 'witness' || body.action === 'fileNoWitness' ? 'witness' : 'employee';
      if (role === 'employee') {
        if (r.status !== 'awaiting_employee') return json(409, { error: 'The employee part is already done — reload.' });
        if (!(String(r.submitted_by) === String(authed.sub) || listView)) return json(403, { error: 'Only the supervisor who wrote it, HR, exec or IT can do this.' });
        if (r.employee_signed || r.employee_refused) return json(409, { error: 'The employee part is already done — reload.' });
      } else {
        if (!listView) return json(403, { error: 'Only HR, exec or IT can do the witness step.' });
        if (r.status === 'awaiting_employee') return json(409, { error: 'A witness comes in only if the employee does not sign.' });
      }
      await ensureSignTable(db);
      const cancelOpen = () => db`UPDATE violation_sign_requests SET cancelled_at = now() WHERE notice_id = ${r.id} AND COALESCE(layout, 'notice') <> 'resignation' AND COALESCE(role, 'employee') = ${role} AND signed_at IS NULL AND cancelled_at IS NULL`;
      const by = { id: authed.sub, role: realType, name: myName };

      if (body.action === 'fileNoWitness') {
        const pdf = await stampWitnessOutcome(Buffer.from(r.pdf), { text: 'No witness', audit: `No witness. Filed by ${myName} (HR), People Capital Group, ${etStampNow()} ET, after the employee ${unsignedWhy(r)}.` });
        await cancelOpen();
        await db`UPDATE violation_notices SET pdf = ${pdf}, witness_outcome = 'none' WHERE id = ${r.id}`;
        await auditForm(db, 'violation', 'filed_no_witness', r, by);
        const filed = await maybeFileApproved(db, r.id);
        return json(200, { ok: true, filed: !!filed, drive: filed?.drive || null });
      }
      const witnessName = String(body.witnessName || r.witness_name || '').trim().slice(0, 80);
      if (role === 'witness' && !witnessName) return json(400, { error: "Type the witness's name first." });
      // The name is printed on the witness line once — a second, different name would print over it.
      if (role === 'witness' && r.witness_name && r.witness_name !== witnessName) return json(400, { error: `This notice already names ${r.witness_name} as the witness. Use that name, or file it with no witness.` });

      if (body.action === 'sendLink') {
        const email = String(body.email || '').trim();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json(400, { error: `Enter the ${role}'s email — the link goes by email.` });
        const d = String(body.phone || '').replace(/\D/g, '');
        if (d && !(d.length === 10 || (d.length === 11 && d[0] === '1'))) return json(400, { error: 'That cell number should be 10 digits (or leave it blank).' });
        let pdf = Buffer.from(r.pdf);
        if (role === 'witness') {
          if (witnessName !== (r.witness_name || '')) pdf = await stampWitnessName(pdf, witnessName);
          await cancelOpen(); // one witness link at a time
          await db`UPDATE violation_notices SET pdf = ${pdf}, witness_name = ${witnessName}, status = 'awaiting_witness', witness_sent_at = now() WHERE id = ${r.id}`;
          await auditForm(db, 'violation', 'sent_to_witness', r, by, { witness: witnessName });
        }
        const store = storeOf(r.pc);
        const sign = await createSignRequest(db, { request, role, layout: 'notice', signerName: role === 'witness' ? witnessName : r.employee_name, noticeId: r.id, pc: r.pc, storeName: store?.name || '',
          employeeName: r.employee_name, phone: d, email, fileName: violationFileName(r.form_values || {}, store?.name || r.pc), pdf, createdBy: Number(authed.sub) || null, createdByName: myName });
        return json(200, { ok: true, sign });
      }
      if (body.action === 'refused') {
        if (role !== 'employee') return json(400, { error: 'Only the employee can refuse.' });
        const pdf = await stampRefused(Buffer.from(r.pdf), myName);
        await cancelOpen();
        await db`UPDATE violation_notices SET pdf = ${pdf}, employee_refused = true WHERE id = ${r.id}`;
        await auditForm(db, 'violation', 'refused_in_person', r, by);
        await toHr(db, r.id);
        return json(200, { ok: true, toHr: true });
      }
      if (!isSig(body.signature)) return json(400, { error: 'Sign again — the signature did not come through.' });
      const pdf = await stampInPerson(Buffer.from(r.pdf), body.signature, role, myName, witnessName);
      await cancelOpen();
      if (role === 'employee') await db`UPDATE violation_notices SET pdf = ${pdf}, employee_signed = true WHERE id = ${r.id}`;
      else await db`UPDATE violation_notices SET pdf = ${pdf}, witness_name = ${witnessName}, witness_outcome = 'signed' WHERE id = ${r.id}`;
      await auditForm(db, 'violation', role === 'employee' ? 'signed_in_person' : 'witness_signed', r, by);
      const filed = await maybeFileApproved(db, r.id);
      return json(200, { ok: true, filed: !!filed, drive: filed?.drive || null });
    }

    // ── sent back: resend unchanged, or delete (its maker, or exec / IT) ──
    // v23.85 (user, 2026-12-14: "is there a delete button lol theres a lot of test"): exec / IT can
    // delete a notice that isn't filed yet. Status 'deleted' takes it off every list and every
    // automatic step; open signing links stop working. The row stays in the database for the record.
    if (body.action === 'deleteNotice') {
      if (!(realType === 'executive' || realType === 'it')) return json(403, { error: 'Only exec or IT can delete a notice.' });
      const r = (await db`UPDATE violation_notices SET status = 'deleted', deleted_at = now(), deleted_by_name = ${myName}
        WHERE id = ${Number(body.id)} AND status IN ('pending', 'awaiting_signatures', 'awaiting_employee', 'hr_unsigned', 'awaiting_witness') RETURNING *`)[0];
      if (!r) return json(404, { error: 'That one is already filed or gone — reload.' });
      await ensureSignTable(db);
      await db`UPDATE violation_sign_requests SET cancelled_at = now() WHERE notice_id = ${r.id} AND COALESCE(layout, 'notice') <> 'resignation' AND signed_at IS NULL AND cancelled_at IS NULL`;
      await auditForm(db, 'violation', 'deleted', r, { id: authed.sub, role: realType, name: myName });
      return json(200, { ok: true });
    }
    if (body.action === 'resend' || body.action === 'delete') {
      const r = (await db`SELECT * FROM violation_notices WHERE id = ${Number(body.id)} AND status = 'rejected' AND deleted_at IS NULL`)[0];
      if (!r) return json(404, { error: 'That sent-back notice is gone — reload.' });
      if (!(String(r.submitted_by) === String(authed.sub) || realType === 'executive' || realType === 'it')) return json(403, { error: 'Only the person who wrote it can do this.' });
      if (body.action === 'delete') {
        // Kept in the database for the record; gone from every screen.
        await db`UPDATE violation_notices SET deleted_at = now(), deleted_by_name = ${myName} WHERE id = ${r.id}`;
        return json(200, { ok: true });
      }
      // Nothing changed, so every signature still stands: straight back to the approver.
      const upd = (await db`UPDATE violation_notices SET status = 'pending', pending_at = now(), decided_by = NULL, decided_by_name = NULL, decided_at = NULL, decision_note = NULL, reminded_at = NULL
        WHERE id = ${r.id} AND status = 'rejected' RETURNING *`)[0];
      if (!upd) return json(409, { error: 'This one already changed — reload.' });
      await auditForm(db, 'violation', 'resent', upd, { id: authed.sub, role: realType, name: myName });
      const notified = await notifyViolationApprovers(db, upd);
      return json(200, { ok: true, status: 'pending', notified });
    }

    // ── approver decisions ──
    if (body.action === 'approve' || body.action === 'reject') {
      const r = (await db`SELECT * FROM violation_notices WHERE id = ${Number(body.id)}`)[0];
      if (!r) return json(404, { error: 'Not found' });
      // v23.45: nobody approves their own notice; if the only approver sent it, another executive does
      if (!(await mayDecide(db, appr, r.submitted_by, authed.sub))) return json(403, { error: String(r.submitted_by) === String(authed.sub) ? 'You sent this one, so someone else has to approve it.' : 'Only the violation notice approver can do this.' });
      if (body.action === 'reject') {
        const note = String(body.note || '').trim().slice(0, 400);
        if (note.length < 3) return json(400, { error: 'Say why it is being sent back.' });
        const upd = (await db`UPDATE violation_notices SET status = 'rejected', decided_by = ${Number(authed.sub)}, decided_by_name = ${myName}, decided_at = now(), decision_note = ${note}
          WHERE id = ${r.id} AND status = 'pending' RETURNING *`)[0];
        if (!upd) return json(409, { error: 'This one was already decided — reload.' });
        await auditForm(db, 'violation', 'sent_back', upd, { id: authed.sub, role: realType, name: myName }, { note: note.slice(0, 120) });
        await tellMaker(db, upd, `Violation notice sent back: ${upd.employee_name}`, `${myName} sent back the Violation Notice for ${upd.employee_name}: "${note}". It's under Sent back in Tools > Violation Notice, where you can fix and resend it.`);
        return json(200, { ok: true });
      }
      // v22.98 new flow: approve (optionally with Sam's edits) → waiting on the employee. The
      // supervisor's signature stays; the PDF says who revised and approved it.
      if (r.flow === 'v2') {
        if (r.status !== 'pending') return json(409, { error: 'This one was already decided — reload.' });
        if (!isSig(body.hrSignature)) return json(400, { error: 'Sign the HR approval line first.' });
        let pdf = Buffer.from(r.pdf);
        let fv = r.form_values || {};
        let edited = false;
        if (body.values && body.pdf) {
          const v = body.values;
          const missing = missingViolationFields(v);
          if (missing.length) return json(400, { error: `Still needed: ${missing.join(', ')}` });
          if (v.supervisorSignature !== fv.supervisorSignature) return json(400, { error: "The supervisor's signature can't be changed — reload and try again." });
          if (String(v.pc) !== String(r.pc) || v.employeeName !== r.employee_name) return json(400, { error: "The employee can't be changed here. Send it back instead." });
          for (const k of ['date', 'violationDate']) if (!isDate(v[k])) return json(400, { error: 'Check the dates.' });
          const np = Buffer.from(String(body.pdf).replace(/^data:[^,]*,/, ''), 'base64');
          if (np.length < 1000 || np.length > 8e6 || np.subarray(0, 5).toString() !== '%PDF-') return json(400, { error: 'The PDF did not come through — try again.' });
          pdf = np;
          fv = Object.fromEntries(Object.entries(v).filter(([k]) => !['employeeSignature', 'witnessSignature'].includes(k)));
          edited = violationFingerprint(fv) !== violationFingerprint(r.form_values || {});
        }
        pdf = await stampHrApproval(pdf, { name: myName, signature: body.hrSignature }); // HR signs the approval line
        pdf = await stampFooter(pdf, edited
          ? `Revised and approved by ${myName}, People Capital Group, ${etStampNow()} ET. The supervisor's signature is from the notice as they first submitted it.`
          : `Approved by ${myName}, People Capital Group, ${etStampNow()} ET.`);
        const upd = (await db`UPDATE violation_notices SET status = 'awaiting_employee', pdf = ${pdf}, form_values = ${JSON.stringify(fv)},
            notice = ${fv.notice || r.notice}, types = ${(fv.types || []).join(',') || r.types}, action = ${fv.action || r.action}, violation_date = ${fv.violationDate || r.violation_date},
            edited_by_name = ${edited ? myName : null}, decided_by = ${Number(authed.sub)}, decided_by_name = ${myName}, decided_at = now()
          WHERE id = ${r.id} AND status = 'pending' RETURNING *`)[0];
        if (!upd) return json(409, { error: 'This one was already decided — reload.' });
        await auditForm(db, 'violation', 'approved', upd, { id: authed.sub, role: realType, name: myName }, { next: 'employee signs' });
        // Optional: send it to the employee right away (otherwise the supervisor does it, in person or by link).
        let sign = null;
        const to = body.sendTo || null;
        if (to && String(to.email || '').trim()) {
          const email = String(to.email).trim();
          const d = String(to.phone || '').replace(/\D/g, '');
          if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && (!d || d.length === 10 || (d.length === 11 && d[0] === '1'))) {
            const store = storeOf(upd.pc);
            try {
              sign = await createSignRequest(db, { request, role: 'employee', layout: 'notice', signerName: upd.employee_name, noticeId: upd.id, pc: upd.pc, storeName: store?.name || '',
                employeeName: upd.employee_name, phone: d, email, fileName: violationFileName(fv, store?.name || upd.pc), pdf, createdBy: Number(authed.sub) || null, createdByName: myName });
            } catch (e) { sign = { error: e.message }; }
          } else sign = { error: 'The employee email or cell did not look right, so no link was sent. Send it from Waiting on employee.' };
        }
        return json(200, { ok: true, status: 'awaiting_employee', edited, sign });
      }
      // approve: claim it first so two quick clicks can't both file.
      const upd = (await db`UPDATE violation_notices SET status = 'approved', decided_by = ${Number(authed.sub)}, decided_by_name = ${myName}, decided_at = now()
        WHERE id = ${r.id} AND status = 'pending' RETURNING *`)[0];
      if (!upd) return json(409, { error: 'This one was already decided — reload.' });
      await auditForm(db, 'violation', 'approved', upd, { id: authed.sub, role: realType, name: myName });
      const store = storeOf(upd.pc);
      const v = upd.form_values || {};
      const pdf = Buffer.from(upd.pdf);
      const fileName = violationFileName(v, store?.name || upd.pc);
      let drive = { saved: false, link: '', error: null };
      try {
        const f = await saveToDrive(pdf, [store?.name || upd.pc, upd.employee_name], fileName, `violation:${upd.form_key}`, process.env.VIOLATION_DRIVE_FOLDER_ID || '');
        drive = { saved: true, link: f.webViewLink || '' };
        await db`UPDATE violation_notices SET drive_file_id = ${f.id}, drive_link = ${f.webViewLink || null}, drive_error = NULL WHERE id = ${upd.id}`;
      } catch (e) {
        drive.error = e.message;
        console.error('[violation-notice] drive', e.message);
        await db`UPDATE violation_notices SET drive_error = ${String(e.message).slice(0, 500)} WHERE id = ${upd.id}`;
      }
      let alert;
      try {
        alert = await sendAlerts(v, store?.name, upd.submitted_by_name, drive.link, fileName, pdf, store?.paycor);
        await db`UPDATE violation_notices SET alerted_at = now(), alert_summary = ${JSON.stringify(alert)} WHERE id = ${upd.id}`;
      } catch (e) { console.error('[violation-notice] alert', e.message); alert = { error: e.message }; }
      // v22.93: no "approved / filed" message to the maker — only a Drive failure is reported.
      if (!drive.saved) await tellMaker(db, upd, `Violation notice NOT saved to Drive: ${upd.employee_name}`, `${myName} approved the Violation Notice for ${upd.employee_name}, but it could NOT be saved to Google Drive (${drive.error}). Tell IT so it can be filed.`);
      return json(200, { ok: drive.saved && !alert?.error, drive, alert });
    }

    // ── v22.98 submit, new flow: the supervisor signs; it goes straight to the approver. The
    // employee / witness sign only after approval. A fix-and-resend keeps the supervisor's signature.
    if (body.flow === 'v2') {
      const v = { ...(body.values || {}), employeeSignature: '', witnessSignature: '', employeeRefused: false, witnessName: '' };
      const missing = missingViolationFields(v);
      if (missing.length) return json(400, { error: `Still needed: ${missing.join(', ')}` });
      if (!inScope(v.pc)) return json(403, { error: 'You can only write up employees at your own stores.' });
      for (const k of ['date', 'violationDate']) if (!isDate(v[k])) return json(400, { error: 'Check the dates.' });
      if (v.action === 'suspension' && !(isDate(v.suspensionStart) && isDate(v.suspensionReturn) && v.suspensionReturn >= v.suspensionStart)) return json(400, { error: 'The return-to-work date has to be on or after the suspension start.' });
      if (!isSig(v.supervisorSignature)) return json(400, { error: 'Sign again — your signature did not come through.' });
      const store = storeOf(v.pc);
      const roster = await violationRoster();
      const emp = (roster.stores[String(store.pc)] || []).find(e => e.id === String(body.employeeId || ''));
      if (!emp) return json(404, { error: 'This employee is not on that store\'s Paycor roster (active, or terminated in the last 12 months).' });
      if (emp.name !== v.employeeName || (emp.jobTitle && emp.jobTitle !== v.jobTitle)) return json(409, { error: "Paycor's details for this employee changed — pick the employee again." });
      const pdf = Buffer.from(String(body.pdf || '').replace(/^data:[^,]*,/, ''), 'base64');
      if (pdf.length < 1000 || pdf.length > 8e6 || pdf.subarray(0, 5).toString() !== '%PDF-') return json(400, { error: 'The PDF did not come through — try again.' });
      const key = createHash('sha256').update('v2|' + violationFingerprint(v) + '|' + v.supervisorSignature).digest('hex').slice(0, 32);
      const formValues = Object.fromEntries(Object.entries(v).filter(([k]) => !['employeeSignature', 'witnessSignature'].includes(k)));
      const inserted = await db`INSERT INTO violation_notices (form_key, flow, status, pdf, form_values, pending_at, pc, employee_id, employee_name, job_title, notice, types, action, violation_date, form_date, supervisor_name, employee_signed, employee_refused, submitted_by, submitted_by_name)
        VALUES (${key}, 'v2', 'pending', ${pdf}, ${JSON.stringify(formValues)}, now(), ${String(store.pc)}, ${emp.id}, ${emp.name}, ${v.jobTitle || ''}, ${v.notice}, ${(v.types || []).join(',')}, ${v.action}, ${v.violationDate}, ${v.date},
          ${v.supervisorName}, false, false, ${Number(authed.sub) || null}, ${myName})
        ON CONFLICT (form_key) DO NOTHING RETURNING id`;
      const row = (await db`SELECT * FROM violation_notices WHERE form_key = ${key}`)[0];
      if (body.replaces && row.id !== Number(body.replaces)) {
        await db`UPDATE violation_notices SET status = 'resent', resent_as = ${row.id} WHERE id = ${Number(body.replaces)} AND status = 'rejected'
          AND (submitted_by = ${Number(authed.sub) || -1} OR ${realType === 'executive' || realType === 'it'})`;
      }
      if (inserted.length) await auditForm(db, 'violation', body.replaces ? 'resent' : 'sent', row, { id: authed.sub, role: realType, name: myName });
      const notified = inserted.length ? await notifyViolationApprovers(db, row) : 0;
      return json(200, { ok: true, id: row.id, status: row.status, notified, already: !inserted.length });
    }

    // ── submit (old flow) ──
    const v = body.values || {};
    const missing = missingViolationFields(v);
    if (missing.length) return json(400, { error: `Still needed: ${missing.join(', ')}` });
    if (!inScope(v.pc)) return json(403, { error: 'You can only write up employees at your own stores.' });
    for (const k of ['date', 'violationDate']) if (!isDate(v[k])) return json(400, { error: 'Check the dates.' });
    if (v.action === 'suspension' && !(isDate(v.suspensionStart) && isDate(v.suspensionReturn) && v.suspensionReturn >= v.suspensionStart)) return json(400, { error: 'The return-to-work date has to be on or after the suspension start.' });
    for (const k of ['employeeSignature', 'supervisorSignature', 'witnessSignature']) if (v[k] && !isSig(v[k])) return json(400, { error: 'Sign again — a signature did not come through.' });
    // The employee must be on that store's active roster, and the locked fields must match it.
    const store = storeOf(v.pc);
    const roster = await violationRoster();
    const emp = (roster.stores[String(store.pc)] || []).find(e => e.id === String(body.employeeId || ''));
    if (!emp) return json(404, { error: 'This employee is not on that store\'s Paycor roster (active, or terminated in the last 12 months).' });
    if (emp.name !== v.employeeName || (emp.jobTitle && emp.jobTitle !== v.jobTitle)) return json(409, { error: "Paycor's details for this employee changed — pick the employee again." });
    // Employee and/or witness not there → email them a private link to sign (violation-sign.mjs).
    const rs = body.remoteSign || {};
    const remotes = [];
    if (rs.employee && !v.employeeSignature && !v.employeeRefused) remotes.push({ role: 'employee', who: 'employee', name: emp.name, ...rs.employee });
    if (rs.witness && !v.witnessSignature) {
      if (!String(v.witnessName || '').trim()) return json(400, { error: 'Type the witness name before sending them a signing link.' });
      remotes.push({ role: 'witness', who: 'witness', name: String(v.witnessName).trim(), ...rs.witness });
    }
    for (const r of remotes) {
      const d = String(r.phone || '').replace(/\D/g, '');
      if (!(d.length === 10 || (d.length === 11 && d[0] === '1'))) return json(400, { error: `Enter the ${r.who}'s cell number (10 digits) for the signing link.` });
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(r.email || '').trim())) return json(400, { error: `Enter the ${r.who}'s email — the signing link goes by email.` });
    }
    const pdf = Buffer.from(String(body.pdf || '').replace(/^data:[^,]*,/, ''), 'base64');
    if (pdf.length < 1000 || pdf.length > 8e6 || pdf.subarray(0, 5).toString() !== '%PDF-') return json(400, { error: 'The PDF did not come through — try again.' });

    const key = createHash('sha256').update(violationFingerprint(v) + '|' + (v.employeeSignature || '') + '|' + v.supervisorSignature + '|' + (v.witnessSignature || '')).digest('hex').slice(0, 32);
    // What the alert list's email needs later, without the signature images.
    const formValues = Object.fromEntries(Object.entries(v).filter(([k]) => !/Signature$/.test(k)));
    const status = remotes.length ? 'awaiting_signatures' : 'pending';
    const inserted = await db`INSERT INTO violation_notices (form_key, status, pdf, form_values, pending_at, pc, employee_id, employee_name, job_title, notice, types, action, violation_date, form_date, supervisor_name, witness_name, employee_signed, employee_refused, submitted_by, submitted_by_name)
      VALUES (${key}, ${status}, ${pdf}, ${JSON.stringify(formValues)}, ${status === 'pending' ? new Date().toISOString() : null}, ${String(store.pc)}, ${emp.id}, ${emp.name}, ${v.jobTitle || ''}, ${v.notice}, ${(v.types || []).join(',')}, ${v.action}, ${v.violationDate}, ${v.date},
        ${v.supervisorName}, ${v.witnessName || null}, ${!!v.employeeSignature}, ${!!v.employeeRefused}, ${Number(authed.sub) || null}, ${myName})
      ON CONFLICT (form_key) DO NOTHING RETURNING id`;
    const row = (await db`SELECT * FROM violation_notices WHERE form_key = ${key}`)[0];

    // Fix and resend: the sent-back notice this replaces leaves the Sent back list.
    if (body.replaces && row.id !== Number(body.replaces)) {
      await db`UPDATE violation_notices SET status = 'resent', resent_as = ${row.id} WHERE id = ${Number(body.replaces)} AND status = 'rejected'
        AND (submitted_by = ${Number(authed.sub) || -1} OR ${realType === 'executive' || realType === 'it'})`;
    }

    let notified = 0;
    if (inserted.length) await auditForm(db, 'violation', body.replaces ? 'resent' : 'sent', row, { id: authed.sub, role: realType, name: myName });
    if (inserted.length && row.status === 'pending') notified = await notifyViolationApprovers(db, row);

    // Signing links: on the first save, and again whenever the supervisor presses send while the
    // notice is still waiting on signatures (that's how a link is resent; the old one is cancelled).
    const remoteSign = [];
    if (remotes.length && row.status === 'awaiting_signatures') {
      await ensureSignTable(db);
      for (const r of remotes) {
        try {
          const ten = String(r.phone).replace(/\D/g, '').slice(-10);
          const done = (await db`SELECT id FROM violation_sign_requests WHERE notice_id = ${row.id} AND COALESCE(layout, 'notice') <> 'resignation' AND COALESCE(role, 'employee') = ${r.role} AND signed_at IS NOT NULL LIMIT 1`)[0];
          if (done) { remoteSign.push({ role: r.role, sent: true, signedAlready: true }); continue; }
          // A double tap within a minute must not email / text twice.
          const recent = (await db`SELECT expires_at FROM violation_sign_requests WHERE notice_id = ${row.id} AND COALESCE(layout, 'notice') <> 'resignation' AND COALESCE(role, 'employee') = ${r.role} AND phone = ${ten}
            AND signed_at IS NULL AND cancelled_at IS NULL AND created_at > now() - interval '1 minute' ORDER BY id DESC LIMIT 1`)[0];
          remoteSign.push(recent ? { role: r.role, sent: true, already: true, expiresAt: recent.expires_at }
            : await createSignRequest(db, { request, role: r.role, signerName: r.name, noticeId: row.id, pc: store.pc, storeName: store.name, employeeName: emp.name, phone: r.phone,
              email: String(r.email || '').trim(), fileName: violationFileName(v, store.name), pdf, createdBy: Number(authed.sub) || null, createdByName: myName }));
        } catch (e) { console.error('[violation-notice] sign link', r.role, e.message); remoteSign.push({ role: r.role, error: e.message }); }
      }
    }
    return json(200, { ok: true, id: row.id, status: row.status, notified, already: !inserted.length, remoteSign });
  } catch (e) {
    console.error('[violation-notice]', e.message);
    return json(502, { error: /Paycor/.test(e.message) ? 'Paycor is not responding — try again in a minute.' : 'Something went wrong — try again.' });
  }
};
