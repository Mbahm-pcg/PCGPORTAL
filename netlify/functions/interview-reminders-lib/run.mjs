// interview-reminders-lib/run.mjs — Paradox ("Ally from Dunkin'") interview reminders (v22.6).
//
// Paradox emails interview invites to each store's own mailbox ({pc}@peoplecapitalgroup.com)
// but can't text managers. Every run:
//   1. reads each open store's mailbox (Gmail, read-only, via the service account's
//      domain-wide delegation) for new paradox.ai messages carrying a calendar invite;
//   2. keeps interview_invites current (new / rescheduled via SEQUENCE / cancelled);
//   3. sends the reminder that's due (about 1 day before, 8am–9pm ET; and ~1 hour before)
//      by TEXT and EMAIL, once each.
//
// INTERVIEW_REMINDERS_MODE:
//   unset / "live" — the store's manager(s); the district's DM if the store has no
//                    manager with a phone/email on file. Went live v22.10 after testing.
//   "shadow"       — every reminder for EVERY store goes ONLY to the person whose
//                    portal account email is INTERVIEW_REMINDERS_SHADOW_EMAIL
//                    (default ahmed@peoplecapitalgroup.com), labelled with who it would
//                    have gone to. Heavy — a text per interview network-wide.
//   "off"          — nothing runs.
// Admin can switch individual managers/DMs off (mutedUsers, below).
import { google } from 'googleapis';
import { getStore } from '@netlify/blobs';
import { sql } from '../_shared/db.mjs';
import { sendSms, sendEmail, sendHtmlEmail } from '../_shared/channels.mjs';
import { refreshStoreList } from '../_shared/store-status.mjs';
import { STORES, ALL_STORES } from '../labor-cron.mjs';
import { parseIcs, candidateFromSummary, meetingLink } from '../../../src/interview-ics.mjs';
import { dueReminder, reminderText } from '../../../src/interview-reminders.mjs';
import { parseHireSubject, isRecentHire, htmlToText, extractDetails, buildHireEmail, buildHireText, cleanHireRecipients } from '../../../src/ally-hires.mjs';
import { hireSource } from '../../../src/paradox-hires.mjs';
import { interviewSource, PX_UID_PREFIX } from '../../../src/paradox-interviews.mjs';
import { syncParadoxInterviews } from '../paradox-lib/interviews.mjs';

const DOMAIN = process.env.INTERVIEW_MAILBOX_DOMAIN || 'peoplecapitalgroup.com';
const STATUS_KEY = 'pcg_interview_reminders_status';
// { mutedUsers: [user id], source } — set in Admin: managers/DMs who have reminders switched off
// (they're skipped; a muted manager does NOT hand off to the DM). v22.45: source = where the
// interview list comes from — 'paradox' (the Paradox API) or 'email' (store Gmail invites).
const CONFIG_KEY = 'pcg_interview_reminders_config';
const ids = (v) => (Array.isArray(v) ? v : []).map(String).filter(x => /^\d+$/.test(x));
export async function loadConfig() {
  try {
    const w = await blobs().get(CONFIG_KEY, { type: 'json' });
    return { mutedUsers: ids(w?.data?.mutedUsers), source: interviewSource(w?.data) };
  } catch { return { mutedUsers: [], source: 'email' }; }
}
export async function saveConfig(patch) {
  const cur = await loadConfig();
  const data = {
    mutedUsers: patch.mutedUsers !== undefined ? [...new Set(ids(patch.mutedUsers))] : cur.mutedUsers,
    source: interviewSource({ source: patch.source !== undefined ? patch.source : cur.source }),
  };
  await blobs().setJSON(CONFIG_KEY, { savedAt: new Date().toISOString(), data });
  return data;
}
export const reminderMode = () => {
  const m = String(process.env.INTERVIEW_REMINDERS_MODE || 'live').toLowerCase();
  return ['off', 'shadow', 'live'].includes(m) ? m : 'live';
};
// New-hire emails to exec/IT (v22.24) have their own switch, ALLY_HIRES_MODE:
//   unset / "shadow" — only the INTERVIEW_REMINDERS_SHADOW_EMAIL account (Ahmed), labelled
//   "live"           — every active executive + IT user with an email
//   "off"            — hires are still recorded, nobody is emailed
// v22.31: Test/Live and WHO gets hire alerts are chosen in Admin (New Hires tab), saved in
// blob pcg_ally_hires_config { live, recipients: [{ userId, email, sms }] }. The env var
// ALLY_HIRES_MODE=off stays as an emergency kill switch that overrides the screen.
const HIRES_CONFIG_KEY = 'pcg_ally_hires_config';
export async function loadHiresConfig() {
  try {
    const w = await blobs().get(HIRES_CONFIG_KEY, { type: 'json' });
    const d = (w && w.data) || {};
    return { live: d.live === true, recipients: cleanHireRecipients(d.recipients), source: hireSource(d), updatedAt: d.updatedAt || null, updatedBy: d.updatedBy || null };
  } catch { return { live: false, recipients: [], source: 'email', updatedAt: null, updatedBy: null }; }
}
// v22.43: `source` — 'email' (this mailbox scan sends hire alerts) or 'paradox' (the
// every-minute Paradox API job sends them; this scan only records). Kept when omitted.
export async function saveHiresConfig({ live, recipients, source }, by) {
  const cur = source === undefined ? await loadHiresConfig() : null;
  const data = { live: live === true, recipients: cleanHireRecipients(recipients), source: hireSource({ source: source === undefined ? cur.source : source }), updatedAt: new Date().toISOString(), updatedBy: by || null };
  await blobs().setJSON(HIRES_CONFIG_KEY, { savedAt: data.updatedAt, data });
  return data;
}
export const hiresKilled = () => String(process.env.ALLY_HIRES_MODE || '').toLowerCase() === 'off';
// 'off' (kill switch) | 'live' | 'shadow' (test: only the shadow account gets them)
export async function hiresModeNow(cfg) {
  if (hiresKilled()) return 'off';
  return (cfg || await loadHiresConfig()).live ? 'live' : 'shadow';
}
export const shadowEmail = () => (process.env.INTERVIEW_REMINDERS_SHADOW_EMAIL || 'ahmed@peoplecapitalgroup.com').toLowerCase();

// The people a hire alert goes to right now: the chosen recipients when Live, or only the
// test account (email, never text) in Test. Shared by the mailbox scan and the Paradox job.
export async function hireAudience(db, cfg, hm) {
  const ids = cfg.recipients.map(r => r.userId);
  const people = ids.length ? await db`SELECT id, name, email, phone FROM users WHERE id = ANY(${ids}) AND active = true` : [];
  const byId = new Map(people.map(p => [Number(p.id), p]));
  let emails = [], phones = [], testLabel = null;
  for (const r of cfg.recipients) {
    const p = byId.get(r.userId);
    if (!p) continue;
    if (r.email && p.email) emails.push(p.email);
    if (r.sms && p.phone) phones.push(p.phone);
  }
  if (hm === 'shadow') {
    const n = cfg.recipients.filter(r => byId.has(r.userId)).length;
    testLabel = n ? `${n} chosen ${n === 1 ? 'person' : 'people'}` : 'nobody chosen yet';
    const me = (await db`SELECT email, phone FROM users WHERE lower(email) = ${shadowEmail()} LIMIT 1`)[0];
    emails = [me?.email || shadowEmail()];
    phones = []; // test mode: email only, so testing never texts anyone
  }
  return { emails, phones, testLabel };
}

let _ready = false;
export async function ensureTables(db) {
  if (_ready) return;
  await db`CREATE TABLE IF NOT EXISTS interview_invites (
    uid          text NOT NULL,
    store_pc     text NOT NULL,
    candidate    text,
    summary      text,
    start_at     timestamptz,
    end_at       timestamptz,
    link         text,
    status       text NOT NULL DEFAULT 'active',
    sequence     integer NOT NULL DEFAULT 0,
    source_msg   text,
    sent_day_at  timestamptz,
    sent_hour_at timestamptz,
    created_at   timestamptz NOT NULL DEFAULT now(),
    updated_at   timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (uid, store_pc)
  )`;
  await db`CREATE TABLE IF NOT EXISTS interview_seen_messages (
    store_pc text NOT NULL,
    msg_id   text NOT NULL,
    seen_at  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (store_pc, msg_id)
  )`;
  await db`CREATE TABLE IF NOT EXISTS ally_hires (
    msg_id      text PRIMARY KEY,
    store_pc    text NOT NULL,
    candidate   text NOT NULL,
    subject     text,
    received_at timestamptz,
    details     jsonb,
    notified_at timestamptz,
    notify_note text,
    created_at  timestamptz NOT NULL DEFAULT now()
  )`;
  _ready = true;
}

const blobs = () => getStore({ name: 'pcg-portal', siteID: process.env.PCG_SITE_ID, token: process.env.PCG_AUTH_TOKEN });
const etHourNow = () => Number(new Date().toLocaleString('en-US', { timeZone: 'America/New_York', hour: 'numeric', hourCycle: 'h23' }));

function gmailFor(mailbox) {
  const credentials = JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_KEY || '{}');
  const auth = new google.auth.JWT({
    email: credentials.client_email, key: credentials.private_key,
    scopes: ['https://www.googleapis.com/auth/gmail.readonly'], subject: mailbox,
  });
  return google.gmail({ version: 'v1', auth });
}

async function calendarText(gmail, msg) {
  const parts = [];
  const walk = (p) => { if (!p) return; parts.push(p); (p.parts || []).forEach(walk); };
  walk(msg.payload);
  for (const p of parts) {
    if (!(/text\/calendar|application\/ics/i.test(p.mimeType || '') || /\.ics$/i.test(p.filename || ''))) continue;
    let data = p.body?.data;
    if (!data && p.body?.attachmentId) {
      const a = await gmail.users.messages.attachments.get({ userId: 'me', messageId: msg.id, id: p.body.attachmentId });
      data = a.data?.data;
    }
    if (data) return Buffer.from(String(data).replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
  }
  return null;
}

async function upsertEvent(db, pc, e, msgId) {
  if (!e.uid || !e.start || !/interview/i.test(e.summary || '')) return false;
  const cancelled = e.method === 'CANCEL' || e.status === 'CANCELLED';
  const candidate = candidateFromSummary(e.summary);
  const link = meetingLink(e);
  const ex = (await db`SELECT start_at, sequence FROM interview_invites WHERE uid = ${e.uid} AND store_pc = ${pc}`)[0];
  if (!ex) {
    await db`INSERT INTO interview_invites (uid, store_pc, candidate, summary, start_at, end_at, link, status, sequence, source_msg)
      VALUES (${e.uid}, ${pc}, ${candidate}, ${e.summary || null}, ${e.start}, ${e.end || null}, ${link}, ${cancelled ? 'cancelled' : 'active'}, ${e.sequence || 0}, ${msgId})`;
    return true;
  }
  if ((e.sequence || 0) < (ex.sequence || 0)) return false; // an older copy of the invite
  const moved = new Date(ex.start_at).toISOString() !== e.start;
  await db`UPDATE interview_invites SET candidate = ${candidate}, summary = ${e.summary || null}, start_at = ${e.start}, end_at = ${e.end || null},
      link = ${link}, status = ${cancelled ? 'cancelled' : 'active'}, sequence = ${e.sequence || 0}, source_msg = ${msgId}, updated_at = now(),
      sent_day_at = CASE WHEN ${moved} THEN NULL ELSE sent_day_at END, sent_hour_at = CASE WHEN ${moved} THEN NULL ELSE sent_hour_at END
    WHERE uid = ${e.uid} AND store_pc = ${pc}`;
  return true;
}

// Plain text of a message body (text/plain preferred, else text/html stripped).
function bodyText(msg) {
  const parts = [];
  const walk = (p) => { if (!p) return; parts.push(p); (p.parts || []).forEach(walk); };
  walk(msg.payload);
  const dec = (p) => p?.body?.data ? Buffer.from(String(p.body.data).replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8') : '';
  const plain = parts.find(p => /text\/plain/i.test(p.mimeType || '') && p.body?.data);
  if (plain) return dec(plain);
  const html = parts.find(p => /text\/html/i.test(p.mimeType || '') && p.body?.data);
  return html ? htmlToText(dec(html)) : (msg.snippet || '');
}

// hires: collector — "<Name> is Officially Hired!" emails found in this mailbox.
// invites=false (Paradox is the interview source): hires only, calendar invites ignored.
async function scanMailbox(db, store, hires = [], { invites = true } = {}) {
  const mailbox = `${store.pc}@${DOMAIN}`;
  const gmail = gmailFor(mailbox);
  const list = await gmail.users.messages.list({ userId: 'me', q: 'newer_than:14d {from:paradox.ai filename:ics subject:interview subject:"officially hired"}', maxResults: 50 });
  const ids = (list.data.messages || []).map(m => m.id);
  if (!ids.length) return { found: 0, updated: 0 };
  const seen = new Set((await db`SELECT msg_id FROM interview_seen_messages WHERE store_pc = ${store.pc} AND msg_id = ANY(${ids})`).map(r => r.msg_id));
  let updated = 0;
  for (const id of ids.filter(x => !seen.has(x))) {
    const msg = (await gmail.users.messages.get({ userId: 'me', id, format: 'full' })).data;
    const subject = (msg.payload?.headers || []).find(h => /^subject$/i.test(h.name))?.value || '';
    const hired = parseHireSubject(subject);
    if (hired) {
      hires.push({ msgId: id, storePc: String(store.pc), candidate: hired, subject, receivedMs: Number(msg.internalDate), details: extractDetails(bodyText(msg)) });
      await db`INSERT INTO interview_seen_messages (store_pc, msg_id) VALUES (${store.pc}, ${id}) ON CONFLICT DO NOTHING`;
      continue;
    }
    const ics = invites ? await calendarText(gmail, msg) : null;
    if (ics) for (const e of parseIcs(ics)) { if (await upsertEvent(db, store.pc, e, id)) updated++; }
    await db`INSERT INTO interview_seen_messages (store_pc, msg_id) VALUES (${store.pc}, ${id}) ON CONFLICT DO NOTHING`;
  }
  return { found: ids.length, updated };
}

async function pool(items, size, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (i < items.length) { const it = items[i++]; await fn(it); }
  }));
}

// Everyone on file for the store, with `muted` flagged; the caller drops the muted ones.
async function realRecipients(db, store, muted) {
  const flag = (rows) => rows.map(p => ({ ...p, muted: muted.has(String(p.id)) }));
  const mgrs = await db`SELECT id, name, phone, email FROM users WHERE active = true AND user_type = 'manager' AND store_pc::text = ${String(store.pc)} AND (phone IS NOT NULL OR email IS NOT NULL)`;
  if (mgrs.length) return flag(mgrs);
  return flag(await db`SELECT id, name, phone, email FROM users WHERE active = true AND user_type = 'dm' AND district::text = ${String(store.district)} AND (phone IS NOT NULL OR email IS NOT NULL)`);
}

// v23.77: interview reminders and hire alerts are EMAIL ONLY (user, 2026-12-10: texts cost too
// much). Set to true to text them again — every text is then logged as below.
export const INTERVIEW_TEXTS_ON = false;

async function deliver(people, text, subject) {
  const phones = INTERVIEW_TEXTS_ON ? people.map(p => p.phone).filter(Boolean) : [];
  const emails = people.map(p => p.email).filter(Boolean);
  let sms = phones.length ? await sendSms(phones, text, { reason: 'Interview reminder' }) : { sent: 0, results: [] };
  // Textbelt rejects links on keys that aren't link-verified — retry without the link.
  if (phones.length && !sms.sent && sms.results.some(r => /url|link/i.test(r.error || ''))) {
    sms = await sendSms(phones, text.replace(/\s*Join: \S+/, ''), { reason: 'Interview reminder' });
  }
  for (const e of emails) { try { await sendEmail([e], subject, text); } catch {} }
  return { smsSent: sms.sent, emails: emails.length };
}

// Locations records (pcg_stores_v1) by pc — property name, address, legal entity, DM.
export async function loadLocations() {
  try {
    const raw = await blobs().get('pcg_stores_v1', { type: 'json' });
    const list = Array.isArray(raw) ? raw : (Array.isArray(raw?.data) ? raw.data : []);
    return new Map(list.filter(x => x && x.pc != null).map(x => [String(x.pc), x]));
  } catch { return new Map(); }
}

// Record new "Officially Hired" emails, then email exec/IT about every hire from the
// last 48h that hasn't gone out yet (so a failed send is retried next run, and an
// old backlog found on the first run is recorded but never emailed).
async function processHires(db, hires) {
  const now = Date.now();
  for (const h of hires) {
    const received = Number.isFinite(h.receivedMs) ? new Date(h.receivedMs).toISOString() : null;
    const recent = isRecentHire(h.receivedMs, now);
    await db`INSERT INTO ally_hires (msg_id, store_pc, candidate, subject, received_at, details, notify_note)
      VALUES (${h.msgId}, ${h.storePc}, ${h.candidate}, ${h.subject}, ${received}, ${JSON.stringify(h.details || [])}::jsonb, ${recent ? null : 'older than 48h when found — recorded, not emailed'})
      ON CONFLICT (msg_id) DO NOTHING`;
  }
  const pending = await db`SELECT * FROM ally_hires WHERE notified_at IS NULL AND (notify_note IS NULL OR notify_note = 'email failed')
    AND received_at > now() - interval '48 hours' ORDER BY received_at LIMIT 25`;
  const cfg = await loadHiresConfig();
  const hm = await hiresModeNow(cfg);
  if (!pending.length || hm === 'off') return { mode: hm, sent: 0, pending: pending.length };
  // v22.43: Paradox API is the source → this scan records hires but never sends them.
  if (hireSource(cfg) === 'paradox') {
    const ids = pending.map(r => r.msg_id);
    await db`UPDATE ally_hires SET notify_note = 'recorded — alerts come from Paradox' WHERE msg_id = ANY(${ids}) AND notified_at IS NULL`;
    return { mode: hm, source: 'paradox', sent: 0, pending: pending.length };
  }
  const { emails, phones: allPhones, testLabel } = await hireAudience(db, cfg, hm);
  const phones = INTERVIEW_TEXTS_ON ? allPhones : []; // v23.77: email only
  if (!emails.length && !phones.length) return { mode: hm, sent: 0, pending: pending.length, note: 'no recipients chosen' };
  const locs = await loadLocations();
  let sent = 0;
  for (const r of pending) {
    const store = locs.get(String(r.store_pc)) || ALL_STORES.find(x => String(x.pc) === String(r.store_pc)) || { pc: r.store_pc };
    const e = buildHireEmail({ candidate: r.candidate, store, receivedAt: r.received_at, details: Array.isArray(r.details) ? r.details : [], testLabel });
    const mailed = emails.length ? await sendHtmlEmail(emails, e.subject, e.html) : false;
    let texted = 0;
    if (phones.length) { try { texted = (await sendSms(phones, buildHireText({ candidate: r.candidate, store, receivedAt: r.received_at }), { reason: 'New hire alert' })).sent || 0; } catch {} }
    const ok = mailed || texted > 0;
    const note = hm === 'shadow' ? 'emailed (test mode)' : [mailed ? `emailed ${emails.length}` : null, phones.length ? `texted ${texted}/${phones.length}` : null].filter(Boolean).join(', ');
    if (ok) { sent++; await db`UPDATE ally_hires SET notified_at = now(), notify_note = ${note} WHERE msg_id = ${r.msg_id}`; }
    else await db`UPDATE ally_hires SET notify_note = 'email failed' WHERE msg_id = ${r.msg_id}`;
  }
  return { mode: hm, sent, pending: pending.length };
}

// "Send me a test" from Admin: email one recorded hire to the person who pressed it.
export async function sendHireTest(db, msgId, toEmail) {
  const r = (await db`SELECT * FROM ally_hires WHERE msg_id = ${String(msgId)}`)[0];
  if (!r) return { ok: false, error: 'Hire not found.' };
  const locs = await loadLocations();
  const store = locs.get(String(r.store_pc)) || ALL_STORES.find(x => String(x.pc) === String(r.store_pc)) || { pc: r.store_pc };
  const e = buildHireEmail({ candidate: r.candidate, store, receivedAt: r.received_at, details: Array.isArray(r.details) ? r.details : [], testLabel: 'you only (test send)' });
  const ok = await sendHtmlEmail([toEmail], e.subject, e.html);
  return ok ? { ok: true, to: toEmail } : { ok: false, error: 'Email failed to send.' };
}

export async function runInterviewReminders({ trigger = 'cron' } = {}) {
  const mode = reminderMode();
  const startedAt = Date.now();
  if (mode === 'off' && hiresKilled()) return { ok: true, mode, skipped: true };
  const db = sql();
  await ensureTables(db);
  await refreshStoreList(STORES, ALL_STORES);

  // 0) v22.45: interviews straight from Paradox when that's the chosen source
  const remCfg = await loadConfig();
  const ivSource = remCfg.source;
  let paradoxSync = null;
  if (ivSource === 'paradox' && mode !== 'off') {
    try { paradoxSync = await syncParadoxInterviews(db, STORES); }
    catch (e) { paradoxSync = { ok: false, error: String(e.message || e).slice(0, 300) }; console.warn('[interview-reminders] paradox sync failed:', e.message); }
  }

  // 1) mailboxes (hires always; calendar invites only when the store emails are the source)
  const mailboxes = {};
  const hires = [];
  await pool(STORES, 6, async (store) => {
    try { mailboxes[store.pc] = { ok: true, ...(await scanMailbox(db, store, hires, { invites: ivSource !== 'paradox' })) }; }
    catch (e) { mailboxes[store.pc] = { ok: false, error: String(e?.response?.data?.error_description || e?.response?.data?.error?.message || e.message || e).slice(0, 200) }; }
  });

  // 1b) new hires → exec/IT (v22.24)
  let hireRun = null;
  try { hireRun = await processHires(db, hires); } catch (e) { console.warn('[interview-reminders] hires failed:', e.message); hireRun = { error: e.message }; }

  // 2) reminders
  const now = Date.now();
  const etHour = etHourNow();
  // Only the chosen source's rows, so a Gmail invite and its Paradox twin never both remind.
  const pxLike = PX_UID_PREFIX + '%';
  const rows = mode === 'off' ? [] : ivSource === 'paradox'
    ? await db`SELECT * FROM interview_invites WHERE status = 'active' AND start_at > now() AND start_at < now() + interval '25 hours' AND uid LIKE ${pxLike}`
    : await db`SELECT * FROM interview_invites WHERE status = 'active' AND start_at > now() AND start_at < now() + interval '25 hours' AND uid NOT LIKE ${pxLike}`;
  const storeByPc = Object.fromEntries(ALL_STORES.map(s => [String(s.pc), s]));
  let shadowPerson = null;
  if (mode === 'shadow') shadowPerson = (await db`SELECT name, phone, email FROM users WHERE lower(email) = ${shadowEmail()} LIMIT 1`)[0] || null;
  const muted = new Set(remCfg.mutedUsers);
  const sent = [];
  for (const r of rows) {
    const iv = { start: new Date(r.start_at).toISOString(), status: r.status, sentDayAt: r.sent_day_at, sentHourAt: r.sent_hour_at, candidate: r.candidate, summary: r.summary, link: r.link };
    const kind = dueReminder(iv, now, etHour);
    if (!kind) continue;
    // Claim the reminder BEFORE sending, so two overlapping runs (cron + "Check mailboxes
    // now", or a slow run still going) can't both send it.
    const claimed = kind === 'day'
      ? await db`UPDATE interview_invites SET sent_day_at = now() WHERE uid = ${r.uid} AND store_pc = ${r.store_pc} AND sent_day_at IS NULL AND sent_hour_at IS NULL RETURNING uid`
      : await db`UPDATE interview_invites SET sent_hour_at = now(), sent_day_at = COALESCE(sent_day_at, now()) WHERE uid = ${r.uid} AND store_pc = ${r.store_pc} AND sent_hour_at IS NULL RETURNING uid`;
    if (!claimed.length) continue;
    const store = storeByPc[String(r.store_pc)] || { pc: r.store_pc, name: `PC# ${r.store_pc}`, district: null };
    const everyone = await realRecipients(db, store, muted);
    const real = everyone.filter(p => !p.muted);
    let text = reminderText(kind, iv, now, { storeName: store.name });
    const subject = `Interview ${kind === 'hour' ? 'in 1 hour' : 'reminder'}: ${r.candidate || 'candidate'} · ${store.name}`;
    let people = real;
    let label = null;
    if (mode === 'shadow') {
      label = everyone.length ? everyone.map(p => `${p.name}${p.muted ? ' (muted)' : p.phone ? '' : ' (no phone)'}`).join(', ') : 'nobody on file';
      text = `[TEST → ${label}] ${text}`;
      // Everyone for this store muted → test mirrors live: nothing sent.
      people = shadowPerson && !(everyone.length && !real.length) ? [shadowPerson] : [];
    }
    const result = people.length ? await deliver(people, text, mode === 'shadow' ? `[TEST] ${subject}` : subject) : { smsSent: 0, emails: 0 };
    sent.push({ at: new Date().toISOString(), kind, store: store.name, candidate: r.candidate, start: iv.start, to: people.map(p => p.name).join(', ') || 'nobody', wouldGoTo: label, ...result });
  }

  // 3) status for the admin screen
  let prevSent = [];
  try { const prev = await blobs().get(STATUS_KEY, { type: 'json' }); prevSent = prev?.data?.sent || []; } catch {}
  const summary = {
    at: new Date().toISOString(), trigger, mode, durationMs: Date.now() - startedAt,
    shadowTo: mode === 'shadow' ? (shadowPerson ? `${shadowPerson.name}${shadowPerson.phone ? '' : ' (no phone on file)'}` : `no portal user with email ${shadowEmail()}`) : null,
    source: ivSource, paradox: paradoxSync,
    mailboxes, sent: [...sent, ...prevSent].slice(0, 40), hires: hireRun,
  };
  try { await blobs().setJSON(STATUS_KEY, { savedAt: summary.at, data: summary }); } catch (e) { console.warn('[interview-reminders] status save failed:', e.message); }
  const okBoxes = Object.values(mailboxes).filter(m => m.ok).length;
  console.log(`[interview-reminders] ${mode}: ${okBoxes}/${STORES.length} mailboxes read, ${sent.length} reminder(s) sent`);
  return { ok: true, mode, mailboxesOk: okBoxes, mailboxes: STORES.length, sent: sent.length, hires: hireRun };
}
