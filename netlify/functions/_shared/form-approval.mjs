// @ts-check
// _shared/form-approval.mjs — the approval step shared by Transfer Notice and Time Off Request
// (v23.22, user 2026-11-24: "DM or manager → Mike for approval → then to Drive", like Pay Rate Change).
//
// Who approves: the people added BY NAME to the form's own Admin · Notifications approval list; while
// no one is named there, the Pay Rate Change approval list (Mike); while that's empty too, every
// executive. They get an email with an Open button, a text (no link — Textbelt refuses links), a phone
// push and a bell, plus a reminder once a day (pay-increase-reminder-cron.mjs, v23.78) until it's decided.
import { getStore } from '@netlify/blobs';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { sendSms, sendPush, sendHtmlEmail } from './channels.mjs';

export const PORTAL = 'https://uop.peoplecapitalgroup.com';
const PAY_APPROVERS_KEY = 'pcg_pay_increase_approvers_v1';
const blobs = () => getStore({ name: 'pcg-portal', siteID: process.env.PCG_SITE_ID, token: process.env.PCG_AUTH_TOKEN });
export const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
export const usDay = (iso) => { const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? `${m[2]}/${m[3]}/${m[1]}` : String(iso || ''); };
export const etNow = (d = new Date()) => d.toLocaleString('en-US', { timeZone: 'America/New_York', month: '2-digit', day: '2-digit', year: 'numeric', hour: 'numeric', minute: '2-digit' }).replace(',', '') + ' ET';

async function readList(key) {
  const raw = await blobs().get(key, { type: 'json' }).catch(() => null);
  const l = raw?.data ?? raw ?? {};
  return {
    emails: (l.emails || []).filter(Boolean), phones: (l.phones || []).filter(Boolean),
    ids: [...new Set([...(l.emailOwners || []), ...(l.phoneOwners || [])].filter(id => id != null).map(String))],
  };
}

export async function formApprovers(db, key) {
  const own = await readList(key);
  if (own.ids.length) return { ...own, source: 'own' };
  const pay = await readList(PAY_APPROVERS_KEY);
  if (pay.ids.length) return { ...pay, source: 'pay' };
  const execs = await db`SELECT id, email, phone FROM users WHERE active IS NOT FALSE AND user_type = 'executive'`;
  return { ids: execs.map(e => String(e.id)), emails: execs.map(e => e.email).filter(Boolean), phones: execs.map(e => e.phone).filter(Boolean), source: 'exec' };
}

// v23.26 (review): nobody approves their own request. For one sent by `submitterId`, they're left
// out; if that leaves no one, the OTHER executives approve it. Their own email / number are dropped too.
const digits = (x) => String(x || '').replace(/\D/g, '').slice(-10);
// The approvers minus the person who sent it — their id, email and number (pure; tested).
export function withoutSubmitter(appr, me, self = {}) {
  return { ...appr, ids: appr.ids.filter(id => id !== String(me)),
    emails: appr.emails.filter(e => !self.email || String(e).toLowerCase() !== String(self.email).toLowerCase()),
    phones: appr.phones.filter(ph => !self.phone || digits(ph) !== digits(self.phone)) };
}
export async function approversFor(db, key, submitterId) {
  return minusSubmitter(db, await formApprovers(db, key), submitterId);
}
// v23.45: the same step for tools with their own approver list (Pay Rate Change, Violation Notice,
// Missing Hours): `appr` minus whoever sent it.
// v23.50 (user, 2026-12-03, after Mike's own pay rate change was mailed to every Executive-role account):
// NO "other executives" fallback any more. The approver's own form doesn't wait for anyone — it's
// approved as it's sent (approveAsSender) — so there's nobody else to tell.
export async function minusSubmitter(db, appr, submitterId) {
  const me = String(submitterId ?? '');
  if (!me) return appr;
  const self = (await db`SELECT email, phone FROM users WHERE id = ${Number(me) || -1}`.catch(() => []))[0] || {};
  return { ...withoutSubmitter(appr, me, self), source: appr.source };
}
/** v23.50: is the person who sent it one of this form's approvers? (then it skips the approval step) */
export const isOwnApprover = (appr, submitterId) => submitterId != null && appr.ids.includes(String(submitterId));
/**
 * v23.50 (user, 2026-12-03: "if mike create one, then skip approval and get sent to roxy right away"):
 * run the tool's own approve request as the person who just sent the form, so the approver's own form
 * goes straight to its next step through exactly the same code as the Approve button.
 */
export async function approveAsSender(handler, request, id) {
  const headers = new Headers({ 'content-type': 'application/json' });
  for (const h of ['authorization', 'cookie']) { const v = request.headers.get(h); if (v) headers.set(h, v); }
  const res = await handler(new Request(request.url, { method: 'POST', headers, body: JSON.stringify({ action: 'approve', id }) }));
  return { ok: res.ok, status: res.status, body: await res.json().catch(() => ({})) };
}
// v23.56 Close (user, 2026-12-04 — Roxy: "if she decides not to push it to Paycor she can just close it;
// if it's closed, don't keep sending her a notification"). A waiting form handled outside the portal is
// CLOSED: a short reason, the PDF stamped "Closed by …", filed in Drive the same way (same Drive key, so
// never a duplicate), nothing sent to Paycor, the reminders stop (they only look at waiting forms), and
// the person who sent it is told. Only whoever could act on that step can close it.
export const closeProblem = (note) => (String(note || '').trim().length < 3 ? 'Say why you are closing it (e.g. "done in Paycor directly").' : null);
export const closeNote = (note) => String(note || '').trim().slice(0, 300);
export const closeStampLine = (name, note) => `Closed by ${name} on ${etNow()} in the PCG Portal: ${closeNote(note)}. Not sent to Paycor.`;

// May this person decide this request? (cheap: the list + who sent it, the executives only if needed)
// v23.50: the people on the approver list — and only them. An approver may approve their own form
// (Mike's own pay rate change is his to approve; normally it's approved as it's sent, see above).
export async function mayDecide(db, appr, submitterId, userId) {
  const me = String(userId ?? '');
  return !!me && appr.ids.includes(me);
}

export async function approverNames(db, appr) {
  if (!appr.ids.length) return [];
  const rows = await db`SELECT name FROM users WHERE id = ANY(${appr.ids.map(Number).filter(Boolean)})`.catch(() => []);
  return rows.map(r => r.name).filter(Boolean);
}

export async function bell(ids, message, tag, type) {
  if (!ids.length) return;
  try {
    const b = blobs();
    const cur = await b.get('pcg_notifications_v1', { type: 'json' });
    const arr = Array.isArray(cur) ? cur : (cur?.data || []);
    const entry = { id: `${type}_${tag}_${Date.now()}`, type, message, onlyFor: ids.map(String), read: false, createdAt: new Date().toISOString() };
    await b.setJSON('pcg_notifications_v1', { savedAt: new Date().toISOString(), data: [entry, ...arr].slice(0, 500) });
  } catch (e) { console.warn('[form-approval] bell write failed', e.message); }
}

const button = (link, label) => `<p><a href="${esc(link)}" style="display:inline-block;background:#FF671F;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none;font-weight:bold">${esc(label)}</a></p>`;

// The approvers: a new one waiting (or a reminder). Returns how many people/addresses were reached.
export async function notifyFormApprovers(db, key, { title, line, link, pushTag, type, where, reminder = false, waitedHours = 0, submitterId = null }) {
  const appr = await approversFor(db, key, submitterId);
  const t = reminder ? `Reminder: ${title} (waiting ${waitedHours} h)` : title;
  const l = reminder ? `Still waiting for your approval (${waitedHours} h): ${line}` : line;
  const b = blobs();
  await Promise.all([
    appr.emails.length ? sendHtmlEmail(appr.emails, t, `<div style="font-family:Arial,sans-serif;font-size:14px;color:#222"><p>${esc(l)}</p>${button(link, 'Open it to approve')}<p style="color:#666">Or open the portal: ${esc(where)}.</p></div>`) : null,
    appr.phones.length ? sendSms(appr.phones, `PCG: ${l} Check your email or open the portal (${where}).`, { reason: `${reminder ? 'Approval reminder' : 'Approval request'}: ${where}` }) : null,
    !reminder && appr.ids.length ? sendPush(b, appr.ids, t, l, pushTag, link.replace(PORTAL, '')) : null, // tap → straight to it
  ]);
  if (!reminder) await bell(appr.ids, l, 'request', type);
  return new Set([...appr.ids, ...appr.emails, ...appr.phones]).size;
}

// One person (the maker): push + bell + email. Never throws.
// `text: true` (v23.68) also texts the phone on their account — no link in it (Textbelt refuses links).
export async function tellPerson(db, userId, { title, line, pushTag, type, link, linkLabel, path, text = false }) {
  try {
    const u = (await db`SELECT id, email, phone FROM users WHERE id = ${Number(userId) || -1}`)[0];
    if (!u) return;
    const b = blobs();
    await Promise.all([
      sendPush(b, [String(u.id)], title, line, pushTag, path),
      u.email ? sendHtmlEmail([u.email], title, `<div style="font-family:Arial,sans-serif;font-size:14px;color:#222"><p>${esc(line)}</p>${link ? button(link, linkLabel || 'Open it') : ''}</div>`) : null,
      text && u.phone ? sendSms([u.phone], `PCG: ${line}`, { reason: `Result to requester (${type || 'form'})` }).then(r => { if (!r.sent) console.error('[form-approval] text not sent', r.results?.[0]?.error || 'no result'); }) : null,
    ]);
    await bell([u.id], line, 'maker', type);
  } catch (e) { console.error('[form-approval] tell person', e.message); }
}

// How the approver signs off on the PDF: a small grey line at the bottom of the last page.
export async function stampApproval(pdfBuf, text) {
  const doc = await PDFDocument.load(pdfBuf);
  const pages = doc.getPages();
  const page = pages[pages.length - 1];
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const clean = String(text).normalize('NFKD').replace(/[^\x20-\x7E]/g, '').slice(0, 180);
  page.drawText(clean, { x: 36, y: 14, size: 7, font, color: rgb(0.35, 0.35, 0.35) });
  doc.setModificationDate(new Date());
  return Buffer.from(await doc.save());
}

// The approver's title on that line (Mike → Vice President, like the other forms).
export function approverTitle(realType, username) {
  if (realType === 'executive') return String(username || '').toLowerCase() === 'mike.bahm' ? 'Vice President' : 'Executive';
  if (realType === 'it') return 'HR / IT Administrator';
  if (realType === 'director') return 'Director of Operations';
  if (realType === 'dm') return 'District Manager';
  if (realType === 'office_staff') return 'Office / HR';
  return '';
}
