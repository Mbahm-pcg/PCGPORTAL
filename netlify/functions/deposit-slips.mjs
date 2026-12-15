// netlify/functions/deposit-slips.mjs — Bank deposit slips (v23.79).
//
// The manager / DM / Director makes the bank deposit, takes a photo of the TD receipt slip on their
// phone (src/screens/DepositSlip.jsx), the AI reads it, they check the numbers and submit. The office
// sees every slip in Cash Management · Slips beside the POS cash and the bank file.
//
// POST { action } (signed in; role and stores re-read from the users table on every request):
//   context              → { stores:[{pc,name,district}], today, defaultDates, pickable }
//   read  { image }      → saves the photo as a draft, the AI reads it → { draftKey, read }
//   submit { pc, businessDates[], amount, slipDate, slipTime, last4, sequence, draftKey, confirm }
//                        → { slip } | 409 { duplicate } | 409 { needsConfirm, existing[] }
//   list  { from, to }   → slips whose cash days fall in [from, to], scoped to the caller's stores
//   photo { id }         → { dataUrl }
//   remove { id }        → exec / IT, or the person who submitted it within 24 hours
//
// Who: managers / DMs / Directors submit only while Admin · Access → Tools → "Deposit Slip (phone)"
// is on for their role (starts OFF for them, src/access-defaults.mjs); exec / IT always.
// Office staff can see slips (Finance), not submit. Photos live in their OWN blob store
// ('pcg-deposit-slips'), never 'pcg-portal' (any signed-in user can read that one).
// The AI only reads; nothing is saved until the person presses Submit. What the AI read is kept
// server-side with the draft, so the record shows exactly which numbers the person changed.
import Anthropic from '@anthropic-ai/sdk';
import { getStore } from '@netlify/blobs';
import { randomUUID, createHash } from 'node:crypto';
import { sql } from './_shared/db.mjs';
import { requireActiveUser } from './auth-lib/require-user.js';
import { STORES, ALL_STORES } from './tips-report-cron-background.mjs';
import { refreshStoreList } from './_shared/store-status.mjs';
import { accessAllowed } from '../../src/access-defaults.mjs';
import { loadWatch, ensureWatchTables, blobLoad as watchLoad, blobSave as watchSave, WATCH_KEY } from './deposit-watch-cron-background.mjs';
import { INTERNAL_HEADER, internalKey } from './_shared/internal-key.mjs';
import { ensureDriveColumns, backupSlip, markRemovedInDrive } from './_shared/deposit-drive.mjs';
import {
  SUBMIT_ROLES, VIEW_ROLES, storesFor, defaultBusinessDates, pickableDates, validateSlip, isSameSlip,
  SLIP_READ_SCHEMA, readToForm, normalizeSlipDate, storeDepositStatus,
} from '../../src/deposit-slips.mjs';

export const SLIP_MODEL = 'claude-opus-5-5';
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const TEST_PC = 'TEST', TEST_NAME = 'Test store';

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
const photos = () => getStore({ name: 'pcg-deposit-slips', consistency: 'strong', siteID: process.env.PCG_SITE_ID, token: process.env.PCG_AUTH_TOKEN });
const portalBlobs = () => getStore({ name: 'pcg-portal', siteID: process.env.PCG_SITE_ID, token: process.env.PCG_AUTH_TOKEN });
const etToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

let ready = false;
async function ensureTable(db) {
  if (ready) return;
  await db`CREATE TABLE IF NOT EXISTS deposit_slips (
    id bigserial PRIMARY KEY,
    pc text NOT NULL,
    business_dates text[] NOT NULL,
    amount numeric(12,2) NOT NULL,
    slip_date date NOT NULL,
    slip_time text,
    account_last4 text,
    sequence text,
    photo_key text NOT NULL,
    ai_read jsonb,
    edited_fields text[] NOT NULL DEFAULT '{}',
    submitted_by text NOT NULL,
    submitted_by_name text,
    submitted_role text,
    created_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz,
    deleted_by text
  )`;
  await db`CREATE INDEX IF NOT EXISTS deposit_slips_pc ON deposit_slips (pc, slip_date)`;
  await ensureDriveColumns(db); // v23.89: Drive backup of the photo
  await db`ALTER TABLE deposit_slips ADD COLUMN IF NOT EXISTS photo_hash text`; // v23.92: same photo twice, any store
  ready = true;
}

async function canSubmit(role) {
  if (!SUBMIT_ROLES.includes(role)) return false;
  if (role === 'executive' || role === 'it') return true;
  const ov = await portalBlobs().get('pcg_access_overrides_v1', { type: 'json' }).catch(() => null);
  return accessAllowed(ov?.data ?? ov ?? {}, role, 'tools-hub', 'deposit-slip');
}

const SYSTEM = `You read photos of bank deposit receipt slips (for example TD Bank teller receipts) for a store operator.
The important line is printed in faint dot-matrix type, for example: "03:58PM 12/11/26 *1230 COMMER DEP   $922.78  297".
That means: time 03:58PM, date 12/11/26, account ending 1230, a commercial deposit, amount $922.78, and 297 is a teller/sequence number.
Read every digit carefully; dot-matrix 3/8, 5/6, 1/7 and 0/8 are easy to confuse. Never guess a digit: if any part of a value
is unreadable, return null for that value and set confidence to "low". Ignore the bank's phone number, website and fine print.
If the photo is not a bank deposit receipt, set isDepositSlip to false and the other values to null.`;

async function aiRead(base64, mediaType) {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) return { error: 'The slip reader is not set up. Type the numbers from the slip instead.' };
  const client = new Anthropic({ apiKey: key, maxRetries: 0 });
  try {
    const msg = await client.beta.messages.create({
      model: SLIP_MODEL,
      max_tokens: 4000,
      system: SYSTEM,
      // Thinking is always on for this model; effort is the control. Low: one small, careful read.
      output_config: { effort: 'low', format: { type: 'json_schema', schema: SLIP_READ_SCHEMA } },
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      messages: [{ role: 'user', content: [
        { type: 'image', source: { type: 'base64', media_type: mediaType, data: base64 } },
        { type: 'text', text: 'Read this deposit slip.' },
      ] }],
    }, { timeout: 20000 });
    if (msg.stop_reason === 'refusal') return { error: 'The slip reader could not read this photo. Type the numbers from the slip instead.' };
    const text = (msg.content || []).filter(b => b.type === 'text').map(b => b.text).join('');
    try { return { read: JSON.parse(text), model: msg.model }; }
    catch { return { error: 'The slip reader gave an answer it could not use. Type the numbers from the slip instead.' }; }
  } catch (e) {
    console.error('[deposit-slips] AI read failed:', e?.status, e?.message);
    return { error: e instanceof Anthropic.APIConnectionTimeoutError ? 'The slip reader took too long. Type the numbers from the slip instead, or try again.' : 'The slip reader is not available right now. Type the numbers from the slip instead.' };
  }
}

const slipOut = (r, names) => ({
  id: String(r.id), pc: r.pc, store: names.get(String(r.pc)) || `PC ${r.pc}`, businessDates: r.business_dates || [],
  amount: Number(r.amount), slipDate: r.slip_date, slipTime: r.slip_time, last4: r.account_last4, sequence: r.sequence,
  editedFields: r.edited_fields || [], aiRead: r.ai_read || null,
  submittedBy: r.submitted_by, submittedByName: r.submitted_by_name, submittedRole: r.submitted_role, createdAt: r.created_at,
  driveLink: r.drive_link || null, driveError: r.drive_link ? null : (r.drive_error || null),
});

export default async (request) => {
  if (request.method !== 'POST') return json(405, { error: 'POST only' });
  const db = sql();
  const claims = await requireActiveUser({ headers: Object.fromEntries(request.headers.entries()) }, db);
  if (!claims) return json(401, { error: 'Sign in again.' });
  let me;
  try { me = (await db`SELECT id, name, user_type, store_pc, district, director_districts, active FROM users WHERE id = ${claims.sub}`)[0]; }
  catch { return json(503, { error: 'Could not check your account. Try again.' }); }
  if (!me || me.active === false) return json(401, { error: 'Sign in again.' });
  const role = me.user_type;
  if (!VIEW_ROLES.includes(role)) return json(403, { error: 'Not available for your account.' });

  let body;
  try { body = await request.json(); } catch { return json(400, { error: 'Bad request.' }); }
  const action = body?.action;

  await refreshStoreList(STORES, ALL_STORES);
  const mine = storesFor(me, STORES);
  // v23.89: a practice store for exec / IT to try the slip flow end to end. Only here — it is not in
  // STORES, so the 8 PM check, labor, Pulse etc. never see it; its photos file under "Test store" in Drive.
  if (role === 'executive' || role === 'it') mine.push({ pc: TEST_PC, name: TEST_NAME, district: 0 });
  const minePcs = new Set(mine.map(s => String(s.pc)));
  const names = new Map([...ALL_STORES.map(s => [String(s.pc), s.name]), [TEST_PC, TEST_NAME]]);
  const today = etToday();
  const uid = String(me.id);

  try {
    await ensureTable(db);

    // ── v23.87: end-of-day deposit emails (deposit-watch-cron-background.mjs) ──
    const watchAdmin = role === 'executive' || role === 'it';
    if (action === 'watchStatus') {
      // Missing / short for the caller's stores, from POS cash already read (no Pulse calls here).
      const w = await loadWatch(db, { today, fetch: false });
      const items = w.items.filter(i => minePcs.has(i.pc) && (i.status === 'missing' || i.status === 'short' || i.status === 'cleared' || i.status === 'madeup'));
      return json(200, { canManage: watchAdmin, mode: w.settings.mode || 'off', startDate: w.settings.startDate || null, lastRun: w.settings.lastRun || null, items });
    }
    if (action === 'watchSettings') {
      if (!watchAdmin) return json(403, { error: 'Only exec or IT can change this.' });
      const mode = ['off', 'test', 'live'].includes(body.mode) ? body.mode : null;
      const startDate = body.startDate == null ? undefined : String(body.startDate);
      if (startDate !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(startDate)) return json(400, { error: 'Pick a start date.' });
      const cur = (await watchLoad(WATCH_KEY)) || {};
      const next = { ...cur, ...(mode ? { mode } : {}), ...(startDate !== undefined ? { startDate } : {}), changedBy: me.name, changedAt: new Date().toISOString() };
      if (!next.startDate) next.startDate = today; // only cash days from now on count
      await watchSave(WATCH_KEY, next);
      return json(200, { ok: true, mode: next.mode || 'off', startDate: next.startDate });
    }
    if (action === 'watchRunNow') {
      if (!watchAdmin) return json(403, { error: 'Only exec or IT can do this.' });
      const origin = new URL(request.url).origin;
      const r = await fetch(`${origin}/.netlify/functions/deposit-watch-cron-background`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', [INTERNAL_HEADER]: internalKey() }, body: JSON.stringify({ test: true }),
      }).catch(e => ({ ok: false, status: 0, e }));
      return r.ok || r.status === 202 ? json(200, { ok: true }) : json(502, { error: 'Could not start the test. Try again.' });
    }
    if (action === 'watchClear') {
      if (!watchAdmin) return json(403, { error: 'Only exec or IT can clear this.' });
      const pc = String(body.pc || ''), date = String(body.date || ''), note = String(body.note || '').trim().slice(0, 300);
      if (!minePcs.has(pc) || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return json(400, { error: 'Pick a store and day.' });
      if (note.length < 3) return json(400, { error: 'Say why it is being cleared.' });
      await db`INSERT INTO deposit_watch_clears (pc, business_date, note, cleared_by, cleared_by_name) VALUES (${pc}, ${date}, ${note}, ${Number(me.id) || null}, ${me.name})
        ON CONFLICT (pc, business_date) DO UPDATE SET note = EXCLUDED.note, cleared_by = EXCLUDED.cleared_by, cleared_by_name = EXCLUDED.cleared_by_name, created_at = now()`;
      return json(200, { ok: true });
    }

    if (action === 'context') {
      // v23.90: each store's mark for the cash day(s) due now (green deposited / amber short or
      // part / red missing), from slips + POS cash already read by the 8 PM run (no Pulse calls here).
      const due = defaultBusinessDates(today);
      const pcs = [...minePcs];
      const slipRows = pcs.length ? await db`SELECT pc, business_dates, amount::float8 AS amount FROM deposit_slips
        WHERE deleted_at IS NULL AND pc = ANY(${pcs}) AND business_dates && ${due}::text[]` : [];
      const days = [...new Set([...due, ...slipRows.flatMap(r => r.business_dates || [])])];
      let posRows = [];
      try { await ensureWatchTables(db); posRows = await db`SELECT pc, business_date, cash::float8 AS cash FROM deposit_pos_cash WHERE pc = ANY(${pcs}) AND business_date = ANY(${days}) AND cash IS NOT NULL`; }
      catch (e) { console.warn('[deposit-slips] POS cache read failed', e.message); }
      // v23.92: older days still open (missing / short) — from the same check the 8 PM emails use.
      let older = [];
      try { older = (await loadWatch(db, { today, fetch: false })).items.filter(i => (i.status === 'missing' || i.status === 'short') && !due.includes(i.date)); }
      catch (e) { console.warn('[deposit-slips] older open days failed', e.message); }
      const stores = mine.map(st => {
        const pc = String(st.pc);
        const posCash = new Map(posRows.filter(r => String(r.pc) === pc).map(r => [r.business_date, r.cash]));
        const slips = slipRows.filter(r => String(r.pc) === pc).map(r => ({ businessDates: r.business_dates || [], amount: r.amount }));
        return { pc, name: st.name, district: st.district, deposit: storeDepositStatus({ dueDates: due, slips, posCash }),
          openDays: due.filter(d => !slips.some(x => x.businessDates.includes(d))), // v23.98: due days with no slip yet
          olderOpen: older.filter(i => i.pc === pc).map(i => ({ date: i.date, status: i.status, shortBy: i.shortBy })) };
      });
      return json(200, { canSubmit: await canSubmit(role), stores, today, defaultDates: due, pickable: pickableDates(today, 14) });
    }

    if (action === 'read') {
      if (!(await canSubmit(role))) return json(403, { error: 'Deposit slips are not switched on for your role yet.' });
      const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(body.image || ''));
      if (!m) return json(400, { error: 'That photo could not be used. Take it again.' });
      const bytes = Buffer.from(m[2], 'base64');
      if (bytes.length > MAX_IMAGE_BYTES) return json(413, { error: 'That photo is too large. Take it again.' });
      const draftKey = `draft/${uid}/${randomUUID()}`;
      await photos().set(`${draftKey}.img`, bytes, { metadata: { type: m[1], hash: createHash('sha256').update(bytes).digest('hex') } });
      const ai = await aiRead(m[2], m[1]);
      const form = ai.read ? readToForm(ai.read) : null;
      await photos().setJSON(`${draftKey}.read`, { at: new Date().toISOString(), model: ai.model || null, form, error: ai.error || null });
      return json(200, { draftKey, read: form, readError: ai.error || null });
    }

    if (action === 'submit') {
      if (!(await canSubmit(role))) return json(403, { error: 'Deposit slips are not switched on for your role yet.' });
      const draftKey = String(body.draftKey || '');
      if (!draftKey.startsWith(`draft/${uid}/`) || draftKey.includes('..')) return json(400, { error: 'Take the photo of the slip first.' });
      const meta = await photos().getMetadata(`${draftKey}.img`).catch(() => null);
      if (!meta) return json(400, { error: 'The photo was not found. Take it again.' });
      const v = validateSlip(body, today, minePcs);
      if (!v.ok) return json(400, { error: v.errors.join(' ') });
      const s = v.value;
      const sequence = body.sequence ? String(body.sequence).replace(/\D/g, '').slice(0, 10) || null : null;

      const near = await db`SELECT id, pc, amount::float8 AS amount, slip_date::text AS slip_date, slip_time, business_dates, submitted_by_name
        FROM deposit_slips WHERE pc = ${s.pc} AND deleted_at IS NULL AND (slip_date = ${s.slipDate} OR business_dates && ${s.businessDates})`;
      const dup = near.find(r => isSameSlip({ pc: r.pc, slipDate: r.slip_date, slipTime: r.slip_time, amount: r.amount }, s));
      if (dup) return json(409, { duplicate: true, error: 'This slip was already submitted.' });
      // v23.92: the same receipt sent for another store (easy to do when picking from the photo gallery).
      // Same photo → refused. Same date + time + amount at another store → refused if the bank's
      // sequence number matches too, otherwise asked to confirm.
      const photoHash = meta.metadata?.hash || null;
      const elsewhere = await db`SELECT pc, amount::float8 AS amount, slip_date::text AS slip_date, slip_time, sequence, business_dates, submitted_by_name, photo_hash
        FROM deposit_slips WHERE deleted_at IS NULL AND pc <> ${s.pc}
          AND ((${photoHash}::text IS NOT NULL AND photo_hash = ${photoHash}) OR (slip_date = ${s.slipDate} AND amount = ${s.amount}))`;
      const storeName = (pc) => names.get(String(pc)) || `PC ${pc}`;
      const samePhoto = photoHash && elsewhere.find(r => r.photo_hash === photoHash);
      if (samePhoto) return json(409, { duplicate: true, error: `This photo was already sent for ${storeName(samePhoto.pc)}${samePhoto.submitted_by_name ? ` by ${samePhoto.submitted_by_name}` : ''}. Each slip can only be sent once.` });
      const sameSlip = elsewhere.filter(r => (r.slip_time || '') === (s.slipTime || ''));
      const sameSeq = sequence && sameSlip.find(r => r.sequence === sequence);
      if (sameSeq) return json(409, { duplicate: true, error: `This slip was already sent for ${storeName(sameSeq.pc)}${sameSeq.submitted_by_name ? ` by ${sameSeq.submitted_by_name}` : ''}. Each slip can only be sent once.` });
      const overlap = near.filter(r => (r.business_dates || []).some(d => s.businessDates.includes(d)));
      if ((overlap.length || sameSlip.length) && body.confirm !== true) {
        return json(409, { needsConfirm: true,
          existing: overlap.map(r => ({ amount: r.amount, businessDates: r.business_dates, slipDate: r.slip_date, by: r.submitted_by_name })),
          otherStore: sameSlip.map(r => ({ store: storeName(r.pc), amount: r.amount, slipDate: r.slip_date, slipTime: r.slip_time, by: r.submitted_by_name })) });
      }

      const draftRead = await photos().get(`${draftKey}.read`, { type: 'json' }).catch(() => null);
      const ai = draftRead?.form || null;
      const edited = [];
      if (ai) {
        if (ai.amount && Number(ai.amount) !== s.amount) edited.push('amount');
        if (ai.slipDate && ai.slipDate !== s.slipDate) edited.push('date');
        if (ai.slipTime && ai.slipTime !== (s.slipTime || '')) edited.push('time');
        if (ai.last4 && ai.last4 !== (s.last4 || '')) edited.push('account');
      }
      // Keep the photo under its slip (the draft copy is removed).
      const img = await photos().get(`${draftKey}.img`, { type: 'arrayBuffer' });
      const photoKey = `slip/${s.pc}/${s.slipDate}/${randomUUID()}.img`;
      await photos().set(photoKey, img, { metadata: { type: meta.metadata?.type || 'image/jpeg' } });
      const row = (await db`INSERT INTO deposit_slips (pc, business_dates, amount, slip_date, slip_time, account_last4, sequence, photo_key, ai_read, edited_fields, submitted_by, submitted_by_name, submitted_role, photo_hash)
        VALUES (${s.pc}, ${s.businessDates}, ${s.amount}, ${s.slipDate}, ${s.slipTime}, ${s.last4}, ${sequence}, ${photoKey}, ${draftRead ? JSON.stringify({ ...draftRead }) : null}::jsonb, ${edited}, ${uid}, ${me.name || null}, ${role}, ${photoHash})
        RETURNING id, pc, business_dates, amount::float8 AS amount, slip_date::text AS slip_date, slip_time, account_last4, sequence, edited_fields, ai_read, submitted_by, submitted_by_name, submitted_role, created_at`)[0];
      await Promise.all([photos().delete(`${draftKey}.img`).catch(() => {}), photos().delete(`${draftKey}.read`).catch(() => {})]);
      // v23.89: copy the photo to Drive now; if Drive is slow or down the slip is already saved and
      // tonight's 8 PM run uploads it (tagged, so never twice).
      const up = await Promise.race([
        backupSlip(db, { ...row, photo_key: photoKey }, names.get(String(row.pc)) || `PC ${row.pc}`),
        new Promise(r => setTimeout(() => r({ ok: false }), 8000)),
      ]);
      return json(200, { slip: { ...slipOut(row, names), driveLink: up.link || null } });
    }

    if (action === 'list') {
      const from = normalizeSlipDate(body.from), to = normalizeSlipDate(body.to);
      if (!from || !to || from > to) return json(400, { error: 'Pick a date range.' });
      const pcs = [...minePcs];
      if (!pcs.length) return json(200, { slips: [] });
      const rows = await db`SELECT id, pc, business_dates, amount::float8 AS amount, slip_date::text AS slip_date, slip_time, account_last4, sequence, edited_fields, ai_read, submitted_by, submitted_by_name, submitted_role, created_at, drive_link, drive_error
        FROM deposit_slips WHERE deleted_at IS NULL AND pc = ANY(${pcs})
          AND EXISTS (SELECT 1 FROM unnest(business_dates) d WHERE d >= ${from} AND d <= ${to})
        ORDER BY slip_date DESC, created_at DESC LIMIT 2000`;
      return json(200, { slips: rows.map(r => slipOut(r, names)) });
    }

    if (action === 'photo') {
      const r = (await db`SELECT pc, photo_key FROM deposit_slips WHERE id = ${String(body.id || '0')} AND deleted_at IS NULL`)[0];
      if (!r || !minePcs.has(String(r.pc))) return json(404, { error: 'Not found.' });
      const [img, meta] = await Promise.all([photos().get(r.photo_key, { type: 'arrayBuffer' }), photos().getMetadata(r.photo_key).catch(() => null)]);
      if (!img) return json(404, { error: 'The photo is missing.' });
      return json(200, { dataUrl: `data:${meta?.metadata?.type || 'image/jpeg'};base64,${Buffer.from(img).toString('base64')}` });
    }

    if (action === 'remove') {
      const r = (await db`SELECT id, pc, submitted_by, created_at, drive_file_id FROM deposit_slips WHERE id = ${String(body.id || '0')} AND deleted_at IS NULL`)[0];
      if (!r || !minePcs.has(String(r.pc))) return json(404, { error: 'Not found.' });
      const admin = role === 'executive' || role === 'it';
      const ownRecent = r.submitted_by === uid && Date.now() - new Date(r.created_at).getTime() < 24 * 3600e3;
      if (!admin && !ownRecent) return json(403, { error: 'Only exec / IT can remove this slip (or you, within 24 hours of sending it).' });
      await db`UPDATE deposit_slips SET deleted_at = now(), deleted_by = ${uid} WHERE id = ${r.id}`;
      await markRemovedInDrive(r.drive_file_id); // v23.89: the Drive copy is renamed "REMOVED - …"
      return json(200, { ok: true });
    }

    return json(400, { error: 'Unknown action.' });
  } catch (e) {
    console.error('[deposit-slips]', action, e?.message);
    return json(500, { error: 'Something went wrong. Try again.' });
  }
};
