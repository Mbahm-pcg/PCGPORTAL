// _shared/tax-forms-lib.mjs — W-4 (employees) / W-9 (vendors), v23.52 (user 2026-12-04). Shared by
// tax-forms.mjs (staff, signed in) and tax-forms-form.mjs (the person filling it — no sign-in).
//
//   W-4  exec / IT / office (managers, DMs, Directors once switched on in Admin · Access) ask for one →
//        pending (the W-4 approval list approves; an approver's own request skips it) → the private link
//        is emailed (tracked: delivered / opened) → they fill + sign → signed: encrypted PDF filed in
//        Drive (W4_DRIVE_FOLDER_ID, store → employee) and the W-4 completed list (payroll) is told — a
//        Drive link, never the PDF or the SSN.
//   W-9  people on the W-9 senders list send it straight to a vendor → the same, filed in
//        W9_DRIVE_FOLDER_ID (vendor) → the W-9 completed list (payables).
// The SSN / TIN: typed by the person; stored only inside values_enc / pdf_enc (tax-crypto.mjs).
import { getStore } from '@netlify/blobs';
import { sendSms, sendPush, sendHtmlEmail, sendHtmlEmailTracked } from './channels.mjs';
import { bell, esc, PORTAL } from './form-approval.mjs';
import { readList, hashToken, newToken } from './crew-time-off-lib.mjs';
import { STORES } from '../tips-report-cron-background.mjs';

export const W4_APPROVERS_KEY = 'pcg_w4_approvers_v1';
export const W4_DONE_KEY = 'pcg_w4_done_v1';
export const W9_SENDERS_KEY = 'pcg_w9_senders_v1';
export const W9_DONE_KEY = 'pcg_w9_done_v1';
export const LINK_DAYS = 14;
export const NAME = { w4: 'W-4', w9: 'W-9' };
const blobs = () => getStore({ name: 'pcg-portal', siteID: process.env.PCG_SITE_ID, token: process.env.PCG_AUTH_TOKEN });
export const storeOf = (pc) => STORES.find(s => String(s.pc) === String(pc));
export { readList, hashToken };

let ready = null;
export function ensureTable(db) {
  return (ready ||= db`CREATE TABLE IF NOT EXISTS tax_forms (
      id serial PRIMARY KEY, kind text NOT NULL, status text NOT NULL DEFAULT 'pending',
      recipient_name text NOT NULL, recipient_email text, recipient_phone text, employee_id text, pc text, note text,
      requested_by integer, requested_by_name text, created_at timestamptz DEFAULT now(),
      approved_by integer, approved_by_name text, approved_at timestamptz, self_approved boolean NOT NULL DEFAULT false,
      decision_note text, rejected_by_name text, rejected_at timestamptz, cancelled_by_name text, cancelled_at timestamptz,
      token_hash text UNIQUE, link_expires_at timestamptz, sent_at timestamptz, send_count integer NOT NULL DEFAULT 0,
      email_id text, email_delivered_at timestamptz, email_opened_at timestamptz, email_bounced_at timestamptz, email_bounce_reason text,
      link_opened_at timestamptz, signed_at timestamptz, signed_name text, tin_last4 text,
      values_enc bytea, pdf_enc bytea, drive_file_id text, drive_link text, drive_error text, alerted_at timestamptz, reminded_at timestamptz)`
    // v23.53: the signed attestation is its own document (encrypted, its own Drive file)
    .then(() => db`ALTER TABLE tax_forms ADD COLUMN IF NOT EXISTS attest_enc bytea`)
    .then(() => db`ALTER TABLE tax_forms ADD COLUMN IF NOT EXISTS attest_drive_file_id text`)
    .then(() => db`ALTER TABLE tax_forms ADD COLUMN IF NOT EXISTS attest_drive_link text`)
    .catch(e => { ready = null; throw e; }));
}

// v23.30 rule (crew links): a link made on a preview points at that preview; everywhere else the real site.
export const baseFor = (request) => {
  try { const u = new URL(request.url); return /^[a-z0-9]+--pcg-ops\.netlify\.app$/.test(u.host) ? u.origin : PORTAL; } catch { return PORTAL; }
};
const btn = (link, label) => `<p><a href="${esc(link)}" style="display:inline-block;background:#FF671F;color:#fff;padding:11px 20px;border-radius:8px;text-decoration:none;font-weight:bold">${esc(label)}</a></p>`;
const mail = (paras, link, label) => `<div style="font-family:Arial,sans-serif;font-size:14px;color:#222">${paras.map(p => `<p>${esc(p)}</p>`).join('')}${link ? btn(link, label) : ''}</div>`;

/** A fresh private link → emailed (tracked) + a short text without the link. The row becomes 'sent'. */
export async function sendLink(db, row, base = PORTAL) {
  const token = newToken();
  const link = `${base}/?taxform=${token}`;
  const what = NAME[row.kind];
  const first = String(row.recipient_name || '').split(' ')[0] || 'there';
  const html = mail([`Hi ${first},`,
    row.kind === 'w4'
      ? 'People Capital Group needs a Form W-4 (Employee\'s Withholding Certificate) from you. It tells payroll how much federal income tax to withhold from your pay. It takes about 5 minutes on your phone.'
      : 'People Capital Group needs a Form W-9 (Request for Taxpayer Identification Number and Certification) from you so we can pay you and report those payments to the IRS. It takes about 5 minutes.',
    `This link is just for you and works for ${LINK_DAYS} days.`], link, `Fill in your ${what}`);
  const sent = await sendHtmlEmailTracked([row.recipient_email], `Please complete your Form ${what}`, html);
  if (!sent.ok) throw new Error('The email could not be sent — check the address.');
  const upd = (await db`UPDATE tax_forms SET status = 'sent', token_hash = ${hashToken(token)}, link_expires_at = now() + ${LINK_DAYS + ' days'}::interval,
      sent_at = now(), send_count = send_count + 1, email_id = ${sent.id || null}, email_delivered_at = NULL, email_opened_at = NULL, email_bounced_at = NULL, email_bounce_reason = NULL
    WHERE id = ${row.id} RETURNING *`)[0];
  // Texts can't carry links on this Textbelt account — the text just points at the email.
  if (row.recipient_phone) await sendSms([row.recipient_phone], `PCG: we emailed you a link to complete your Form ${what}. Check ${String(row.recipient_email).replace(/^(.).*(@.*)$/, '$1***$2')} (and spam). It works for ${LINK_DAYS} days.`, { reason: 'W-4 / W-9: link sent to person' }).catch(() => {});
  return upd;
}

async function tellUsers(db, ids, title, line, link, tag) {
  const users = ids.length ? await db`SELECT id, email FROM users WHERE id = ANY(${ids.map(Number).filter(Boolean)}) AND active IS NOT FALSE` : [];
  const b = blobs();
  await Promise.all([
    users.some(u => u.email) ? sendHtmlEmail(users.map(u => u.email).filter(Boolean), title, mail([line], link, 'Open it')) : null,
    users.length ? sendPush(b, users.map(u => String(u.id)), title, line, tag, '/tools/tax-forms') : null,
  ].map(p => Promise.resolve(p).catch(() => {})));
  if (users.length) await bell(users.map(u => String(u.id)), line, tag, 'tax_forms');
  return users.length;
}

/** W-4 approval list (added by name). Nobody named → exec / IT. */
export async function w4Approvers(db) {
  const l = await readList(W4_APPROVERS_KEY);
  if (l.ids.length) return l.ids;
  return (await db`SELECT id FROM users WHERE active IS NOT FALSE AND user_type IN ('executive', 'it')`).map(r => String(r.id));
}
/** W-9 senders list (added by name). Nobody named → exec / IT. */
export async function w9Senders(db) {
  const l = await readList(W9_SENDERS_KEY);
  if (l.ids.length) return l.ids;
  return (await db`SELECT id FROM users WHERE active IS NOT FALSE AND user_type IN ('executive', 'it')`).map(r => String(r.id));
}

export async function notifyW4Approvers(db, row) {
  const ids = (await w4Approvers(db)).filter(id => id !== String(row.requested_by));
  return tellUsers(db, ids, `W-4 to approve: ${row.recipient_name}`, `${row.requested_by_name || 'Someone'} asked to send a Form W-4 to ${row.recipient_name}${row.pc ? ` (${storeOf(row.pc)?.name || 'PC ' + row.pc})` : ''}. Approve it to send them the link.`, `${PORTAL}/tools/tax-forms`, `w4-req-${row.id}`);
}
export async function tellRequester(db, row, title, line) {
  if (!row.requested_by) return 0;
  return tellUsers(db, [String(row.requested_by)], title, line, `${PORTAL}/tools/tax-forms`, `tax-${row.id}`);
}

/** After signing: the completed list (payroll / payables) gets a Drive link — never the PDF or the number. */
export async function notifyDone(db, row) {
  const l = await readList(row.kind === 'w4' ? W4_DONE_KEY : W9_DONE_KEY);
  const what = NAME[row.kind];
  const where = row.kind === 'w4' && row.pc ? ` (${storeOf(row.pc)?.name || 'PC ' + row.pc})` : '';
  const line = `${row.recipient_name}${where} signed their Form ${what} (number ending ${row.tin_last4 || '????'}).`;
  const paras = [line, row.drive_link ? `Open it in Google Drive with the button below${row.attest_drive_link ? ' (the signed attestation is in the same folder)' : ''}.` : `It's in the portal (Tools, W-4 / W-9, Complete)${row.drive_error ? ' — it could not be filed in Google Drive yet; IT can file it again from there' : ''}.`];
  const b = blobs();
  await Promise.all([
    l.emails.length ? sendHtmlEmail(l.emails, `Form ${what} signed: ${row.recipient_name}`, mail(paras, row.drive_link || `${PORTAL}/tools/tax-forms`, row.drive_link ? 'Open in Google Drive' : 'Open the portal')) : null,
    l.phones.length ? sendSms(l.phones, `PCG: ${line} It's in Google Drive / the portal (Tools > W-4 / W-9).`, { reason: 'W-4 / W-9: completed notice' }) : null,
    l.ids.length ? sendPush(b, l.ids, `Form ${what} signed`, line, `tax-done-${row.id}`, '/tools/tax-forms') : null,
  ].map(p => Promise.resolve(p).catch(() => {})));
  if (l.ids.length) await bell(l.ids, line, `tax-done-${row.id}`, 'tax_forms');
  await db`UPDATE tax_forms SET alerted_at = now() WHERE id = ${row.id}`;
  return l.emails.length + l.phones.length + l.ids.length;
}

/** Resend's delivered / opened / bounced events (resend-webhook.mjs). false = not one of ours. */
export async function recordTaxEmailEvent(db, type, emailId, data = {}) {
  await ensureTable(db);
  const r = (await db`SELECT id, kind, recipient_name, email_bounced_at, signed_at, requested_by FROM tax_forms WHERE email_id = ${emailId}`)[0];
  if (!r) return false;
  if (type === 'email.delivered') await db`UPDATE tax_forms SET email_delivered_at = COALESCE(email_delivered_at, now()) WHERE id = ${r.id}`;
  else if (type === 'email.opened') await db`UPDATE tax_forms SET email_opened_at = COALESCE(email_opened_at, now()) WHERE id = ${r.id}`;
  else if (type === 'email.bounced' || type === 'email.complained') {
    const reason = String(data?.bounce?.message || data?.bounce?.subType || (type === 'email.complained' ? 'marked as spam' : 'bounced')).slice(0, 300);
    await db`UPDATE tax_forms SET email_bounced_at = COALESCE(email_bounced_at, now()), email_bounce_reason = ${reason} WHERE id = ${r.id}`;
    if (!r.email_bounced_at && !r.signed_at) await tellRequester(db, r, `${NAME[r.kind]} email bounced: ${r.recipient_name}`, `The ${NAME[r.kind]} link email to ${r.recipient_name} did not go through (${reason}). Open Tools, W-4 / W-9, Complete, and use Fix email to send it to the right address.`);
  }
  return true;
}
