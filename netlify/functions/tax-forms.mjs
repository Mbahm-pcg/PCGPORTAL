// tax-forms.mjs — Tools · W-4 / W-9, the staff side (v23.52). See _shared/tax-forms-lib.mjs for the flow.
//
//   GET                       → { canW4, canW9, w4Approver, lists, stores, employees }
//   GET ?contact=<id>&pc=     → { phone, email } from Paycor (phone / email only — never anything else)
//   GET ?pdf=<id>             → the signed PDF, decrypted (W-4: approvers / completed list / exec / IT;
//                               W-9: senders / completed list / exec / IT)
//   POST { action: 'request', kind, name, email, phone?, employeeId?, pc?, note? }
//   POST { action: 'approve' | 'reject', id, note? }       W-4 approvers
//   POST { action: 'cancel' | 'resend', id, email? }       the sender, an approver / W-9 sender, exec, IT
//   POST { action: 'refile', id }                         a signed form whose Drive filing failed
import { sql } from './_shared/db.mjs';
import { requireActiveUser, claimDistricts } from './auth-lib/require-user.js';
import { STORES, ALL_STORES } from './tips-report-cron-background.mjs';
import { refreshStoreList } from './_shared/store-status.mjs';
import { getStore } from '@netlify/blobs';
import { loadRoster, saveToDrive } from './transfer-notice.mjs';
import { auditForm } from './_shared/audit.mjs';
import { contactsFrom, pickContact } from '../../src/paycor-fields.mjs';
import { requestProblems, maskTin } from '../../src/tax-forms.mjs';
import { unseal, taxCryptoReady } from './_shared/tax-crypto.mjs';
import { accessAllowed } from '../../src/access-defaults.mjs';
import { ensureTable, sendLink, w4Approvers, w9Senders, notifyW4Approvers, tellRequester, notifyDone, readList, storeOf, baseFor, NAME, W4_DONE_KEY, W9_DONE_KEY } from './_shared/tax-forms-lib.mjs';

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
const ROLES = new Set(['executive', 'it', 'office_staff', 'dm', 'director', 'manager']);
const blobs = () => getStore({ name: 'pcg-portal', siteID: process.env.PCG_SITE_ID, token: process.env.PCG_AUTH_TOKEN });
const audit = (db, step, r, by, extra) => auditForm(db, r.kind, step, { id: r.id, employee_name: r.recipient_name, pc: r.pc }, by, extra);

export default async (request) => {
  const db = sql();
  const authed = await requireActiveUser({ headers: Object.fromEntries(request.headers.entries()) }, db);
  if (!authed) return json(401, { error: 'unauthorized' });
  const real = authed.realUserType || authed.userType;
  const me = (await db`SELECT id, name, store_pc FROM users WHERE id = ${authed.sub}`)[0] || {};
  const myName = me.name || authed.name || authed.username || '';
  const by = { id: authed.sub, role: real, name: myName };
  const mine = String(authed.sub);
  await ensureTable(db);
  await refreshStoreList(STORES, ALL_STORES);

  // Who may do what. W-4: the role must be allowed AND switched on in Admin · Access (managers / DMs /
  // Directors start switched off). W-9: the W-9 senders list only.
  const ov = (await blobs().get('pcg_access_overrides_v1', { type: 'json' }).catch(() => null));
  const overrides = ov?.data ?? ov ?? {};
  const canW4 = ROLES.has(real) && accessAllowed(overrides, real, 'tools-hub', 'tax-forms');
  const approvers = await w4Approvers(db);
  const w4Approver = approvers.includes(mine);
  const canW9 = (await w9Senders(db)).includes(mine);
  const admin = real === 'executive' || real === 'it';
  const url0 = new URL(request.url);
  // The app asks once after sign-in whether to show the Tools tile (W-9 senders can be any role, e.g. Bill).
  if (request.method === 'GET' && url0.searchParams.get('probe')) {
    const doneW4 = (await readList(W4_DONE_KEY)).ids.includes(mine), doneW9 = (await readList(W9_DONE_KEY)).ids.includes(mine);
    return json(200, { canW4, canW9, viewW4: admin || w4Approver || doneW4, viewW9: admin || canW9 || doneW9 });
  }
  if (!canW4 && !canW9 && !admin && !(await readList(W4_DONE_KEY)).ids.includes(mine) && !(await readList(W9_DONE_KEY)).ids.includes(mine)) return json(403, { error: 'forbidden' });
  let allowed = null; // stores a manager / DM / Director may send W-4s for
  if (real === 'manager') allowed = new Set(me.store_pc ? [String(me.store_pc)] : []);
  else if (real === 'dm' || real === 'director') { const ds = claimDistricts(authed); allowed = new Set(STORES.filter(s => ds.includes(String(s.district))).map(s => String(s.pc))); }
  const inScope = (pc) => !allowed || allowed.has(String(pc));
  const doneList = async (kind) => (await readList(kind === 'w4' ? W4_DONE_KEY : W9_DONE_KEY)).ids;
  const mayView = async (r) => admin || (r.kind === 'w4' ? w4Approver || (await doneList('w4')).includes(mine) : canW9 || (await doneList('w9')).includes(mine));
  const url = new URL(request.url);

  try {
    if (request.method === 'GET') {
      const pdfId = url.searchParams.get('pdf');
      if (pdfId) {
        // ?doc=attest → the signed attestation (v23.53); otherwise the IRS form
        const attest = url.searchParams.get('doc') === 'attest';
        const r = (await db`SELECT id, kind, recipient_name, pdf_enc, attest_enc FROM tax_forms WHERE id = ${Number(pdfId)}`)[0];
        const box = attest ? r?.attest_enc : r?.pdf_enc;
        if (!box || !(await mayView(r))) return json(404, { error: 'Not found' });
        await audit(db, attest ? 'attestation_viewed' : 'pdf_viewed', r, by);
        return new Response(unseal(box), { status: 200, headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${NAME[r.kind]}${attest ? ' Attestation' : ''} - ${String(r.recipient_name).replace(/[^\w .-]/g, '')}.pdf"`, 'Cache-Control': 'no-store' } });
      }
      // The employee's cell + email from Paycor (the same reader Crew Time Off uses: phone / email only).
      const contactId = url.searchParams.get('contact');
      if (contactId) {
        if (!canW4 || !inScope(url.searchParams.get('pc'))) return json(403, { error: 'forbidden' });
        const roster = await loadRoster().catch(() => ({ stores: {} }));
        if (!(roster.stores[String(url.searchParams.get('pc'))] || []).some(e => e.id === contactId)) return json(404, { error: 'Not on that store roster.' });
        const { callPaycor } = await import('./paycor.mjs');
        const capped = (path) => Promise.race([callPaycor(path), new Promise((_, rej) => setTimeout(() => rej(new Error('slow')), 7000))]).catch(() => null);
        const eid = encodeURIComponent(contactId);
        const phones = [], emails = [];
        const add = (o, k) => { const c = contactsFrom(o, k); phones.push(...c.phones); emails.push(...c.emails); };
        const [pPhones, pEmail] = await Promise.all([capped(`/employees/${eid}/person?include=Phones`), capped(`/employees/${eid}/person?include=Email`)]);
        for (const p of [pPhones, pEmail]) if (p?.status === 200 && p.data) add(p.data, 'person');
        if (!emails.length) for (const t of ['Home', 'Work']) {
          const e = await capped(`/employees/${eid}?emailType=${t}`);
          const rec = e?.data?.records?.[0] || e?.data;
          if (e?.status === 200 && rec?.email) { add({ email: rec.email }, `employee.${t.toLowerCase()}`); if (emails.length) break; }
        }
        return json(200, pickContact({ phones, emails }));
      }
      const stores = STORES.filter(s => inScope(s.pc)).map(s => ({ pc: String(s.pc), name: s.name }));
      const employees = [];
      if (canW4) {
        const roster = await loadRoster().catch(() => ({ stores: {} }));
        for (const s of stores) for (const e of roster.stores[s.pc] || []) employees.push({ id: e.id, name: e.name, jobTitle: e.jobTitle, pc: s.pc });
        employees.sort((a, b) => a.name.localeCompare(b.name));
      }
      const rows = await db`SELECT id, kind, status, recipient_name, recipient_email, recipient_phone, pc, note, requested_by, requested_by_name, created_at,
          approved_by_name, approved_at, self_approved, decision_note, rejected_by_name, rejected_at, cancelled_by_name, cancelled_at,
          sent_at, send_count, link_expires_at, email_id IS NOT NULL AS emailed, email_delivered_at, email_opened_at, email_bounced_at, email_bounce_reason,
          link_opened_at, signed_at, signed_name, tin_last4, drive_link, drive_error, (pdf_enc IS NOT NULL) AS has_pdf, (attest_enc IS NOT NULL) AS has_attest, attest_drive_link
        FROM tax_forms WHERE created_at > now() - interval '400 days' ORDER BY created_at DESC LIMIT 600`;
      const mask = (e) => String(e || '').replace(/^(.{1,2}).*(@.*)$/, '$1***$2');
      const item = (r) => ({ id: r.id, kind: r.kind, status: r.status, name: r.recipient_name, email: mask(r.recipient_email), phone: r.recipient_phone ? `***-***-${String(r.recipient_phone).replace(/\D/g, '').slice(-4)}` : '',
        store: r.pc ? storeOf(r.pc)?.name || `PC ${r.pc}` : '', note: r.note, requestedBy: r.requested_by_name, requestedAt: r.created_at, mine: String(r.requested_by) === mine,
        approvedBy: r.approved_by_name, approvedAt: r.approved_at, selfApproved: r.self_approved, rejectedBy: r.rejected_by_name, rejectedAt: r.rejected_at, decisionNote: r.decision_note,
        cancelledBy: r.cancelled_by_name, cancelledAt: r.cancelled_at,
        track: { sentAt: r.sent_at, sends: r.send_count, expiresAt: r.link_expires_at, emailed: r.emailed, deliveredAt: r.email_delivered_at, emailOpenedAt: r.email_opened_at, bouncedAt: r.email_bounced_at, bounceReason: r.email_bounce_reason, formOpenedAt: r.link_opened_at, signedAt: r.signed_at },
        signedName: r.signed_name, tin: r.tin_last4 ? maskTin(r.tin_last4) : '', driveLink: r.drive_link, driveError: r.drive_error, hasPdf: r.has_pdf, hasAttest: r.has_attest, attestDriveLink: r.attest_drive_link });
      const w4 = rows.filter(r => r.kind === 'w4' && (admin || w4Approver || String(r.requested_by) === mine || (allowed ? inScope(r.pc) : canW4)));
      const w9 = rows.filter(r => r.kind === 'w9' && (admin || canW9));
      const viewW4 = admin || w4Approver || (await doneList('w4')).includes(mine), viewW9 = admin || canW9 || (await doneList('w9')).includes(mine);
      return json(200, {
        canW4, canW9, w4Approver, admin, cryptoReady: taxCryptoReady(), viewW4, viewW9, stores, employees,
        lists: {
          w4: { pending: w4.filter(r => r.status === 'pending').map(item), approved: w4.filter(r => r.approved_by_name && !r.self_approved).map(item),
            complete: w4.filter(r => ['sent', 'signed'].includes(r.status)).map(item), closed: w4.filter(r => ['rejected', 'cancelled'].includes(r.status)).slice(0, 60).map(item) },
          w9: { complete: w9.filter(r => ['sent', 'signed'].includes(r.status)).map(item), closed: w9.filter(r => r.status === 'cancelled').slice(0, 60).map(item) },
        },
      });
    }

    if (request.method !== 'POST') return json(405, { error: 'Method not allowed' });
    const body = await request.json().catch(() => ({}));

    if (body.action === 'request') {
      const kind = body.kind === 'w9' ? 'w9' : 'w4';
      if (kind === 'w4' ? !canW4 : !canW9) return json(403, { error: kind === 'w4' ? 'You can\'t send W-4s.' : 'Only the people on the W-9 senders list can send W-9s.' });
      if (!taxCryptoReady()) return json(503, { error: 'W-4 / W-9 encryption is not set up yet (TAX_FORMS_KEY) — tell IT.' });
      const probs = requestProblems(body);
      if (probs.length) return json(400, { error: `Still needed: ${probs.join(', ')}` });
      const pc = kind === 'w4' ? String(body.pc || '') : '';
      if (kind === 'w4') {
        if (!storeOf(pc)) return json(400, { error: 'Pick the store.' });
        if (!inScope(pc)) return json(403, { error: 'Only your own store(s).' });
      }
      const row = (await db`INSERT INTO tax_forms (kind, status, recipient_name, recipient_email, recipient_phone, employee_id, pc, note, requested_by, requested_by_name)
        VALUES (${kind}, 'pending', ${String(body.name).trim().slice(0, 120)}, ${String(body.email).trim().slice(0, 160)}, ${String(body.phone || '').replace(/[^\d+]/g, '').slice(0, 16) || null},
          ${kind === 'w4' && body.employeeId ? String(body.employeeId) : null}, ${pc || null}, ${String(body.note || '').trim().slice(0, 300) || null}, ${Number(authed.sub)}, ${myName}) RETURNING *`)[0];
      await audit(db, 'requested', row, by);
      // W-9s go straight out; a W-4 from someone on the W-4 approval list skips approval (user 2026-12-04).
      if (kind === 'w9' || w4Approver) {
        await db`UPDATE tax_forms SET approved_by = ${Number(authed.sub)}, approved_by_name = ${myName}, approved_at = now(), self_approved = true WHERE id = ${row.id}`;
        try { await sendLink(db, row, baseFor(request)); }
        catch (e) { await db`UPDATE tax_forms SET status = 'pending' WHERE id = ${row.id}`; return json(502, { error: e.message }); }
        await audit(db, 'sent', row, by);
        return json(200, { ok: true, id: row.id, status: 'sent', skippedApproval: kind === 'w4' });
      }
      const notified = await notifyW4Approvers(db, row);
      return json(200, { ok: true, id: row.id, status: 'pending', notified });
    }

    const r = body.id != null ? (await db`SELECT * FROM tax_forms WHERE id = ${Number(body.id)}`)[0] : null;
    if (!r) return json(404, { error: 'Not found' });

    if (body.action === 'approve' || body.action === 'reject') {
      if (r.kind !== 'w4' || !w4Approver) return json(403, { error: 'Only the W-4 approval list can do this.' });
      if (r.status !== 'pending') return json(409, { error: 'This one was already decided — reload.' });
      if (body.action === 'reject') {
        const note = String(body.note || '').trim().slice(0, 400);
        if (note.length < 3) return json(400, { error: 'Say why.' });
        const upd = (await db`UPDATE tax_forms SET status = 'rejected', decision_note = ${note}, rejected_by_name = ${myName}, rejected_at = now() WHERE id = ${r.id} AND status = 'pending' RETURNING *`)[0];
        if (!upd) return json(409, { error: 'This one was already decided — reload.' });
        await audit(db, 'sent_back', upd, by, { note: note.slice(0, 120) });
        await tellRequester(db, upd, `W-4 not sent: ${upd.recipient_name}`, `${myName} didn't approve the W-4 for ${upd.recipient_name}: "${note}".`);
        return json(200, { ok: true });
      }
      const claim = (await db`UPDATE tax_forms SET approved_by = ${Number(authed.sub)}, approved_by_name = ${myName}, approved_at = now() WHERE id = ${r.id} AND status = 'pending' AND approved_at IS NULL RETURNING *`)[0];
      if (!claim) return json(409, { error: 'This one was already decided — reload.' });
      try { await sendLink(db, claim, baseFor(request)); }
      catch (e) { await db`UPDATE tax_forms SET approved_by = NULL, approved_by_name = NULL, approved_at = NULL WHERE id = ${r.id}`; return json(502, { error: e.message }); }
      await audit(db, 'approved', claim, by);
      await tellRequester(db, claim, `W-4 approved: ${claim.recipient_name}`, `${myName} approved the W-4 for ${claim.recipient_name}; the link was emailed to them.`);
      return json(200, { ok: true, status: 'sent' });
    }

    const mayManage = admin || String(r.requested_by) === mine || (r.kind === 'w4' ? w4Approver : canW9);
    if (body.action === 'cancel') {
      if (!mayManage) return json(403, { error: 'forbidden' });
      if (!['pending', 'sent'].includes(r.status)) return json(409, { error: 'It is already finished.' });
      await db`UPDATE tax_forms SET status = 'cancelled', token_hash = NULL, cancelled_by_name = ${myName}, cancelled_at = now() WHERE id = ${r.id}`;
      await audit(db, 'cancelled', r, by);
      return json(200, { ok: true });
    }
    if (body.action === 'resend') {
      if (!mayManage) return json(403, { error: 'forbidden' });
      if (r.status !== 'sent') return json(409, { error: 'Only a form that is out for signing can be sent again.' });
      if (body.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(body.email).trim())) return json(400, { error: 'That email doesn\'t look right.' });
      const row = body.email ? (await db`UPDATE tax_forms SET recipient_email = ${String(body.email).trim().slice(0, 160)} WHERE id = ${r.id} RETURNING *`)[0] : r;
      await sendLink(db, row, baseFor(request));
      await audit(db, 'resent', row, by, { emailChanged: !!body.email });
      return json(200, { ok: true });
    }
    if (body.action === 'refile') {
      if (!admin) return json(403, { error: 'Exec or IT only.' });
      if (r.status !== 'signed' || !r.pdf_enc || r.drive_file_id) return json(409, { error: 'Nothing to file again.' });
      const root = r.kind === 'w4' ? (process.env.W4_DRIVE_FOLDER_ID || '') /* v23.99: never the Time Off drive — a W-4 has the SSN on it */ : (process.env.W9_DRIVE_FOLDER_ID || '');
      try {
        const folder = r.kind === 'w4' ? [storeOf(r.pc)?.name || `PC ${r.pc || '?'}`, r.recipient_name] : [r.recipient_name];
        const day = new Date(r.signed_at).toISOString().slice(0, 10);
        const f = await saveToDrive(unseal(r.pdf_enc), folder, `Form ${NAME[r.kind]} - ${r.recipient_name} - ${day}.pdf`, `taxform:${r.id}`, root);
        const a = r.attest_enc ? await saveToDrive(unseal(r.attest_enc), folder, `${NAME[r.kind]} Attestation - ${r.recipient_name} - ${day}.pdf`, `taxattest:${r.id}`, root) : null;
        const upd = (await db`UPDATE tax_forms SET drive_file_id = ${f.id}, drive_link = ${f.webViewLink || null}, attest_drive_file_id = ${a?.id || null}, attest_drive_link = ${a?.webViewLink || null}, drive_error = NULL WHERE id = ${r.id} RETURNING *`)[0];
        if (!r.alerted_at) await notifyDone(db, upd);
        return json(200, { ok: true, driveLink: upd.drive_link });
      } catch (e) {
        await db`UPDATE tax_forms SET drive_error = ${String(e.message).slice(0, 300)} WHERE id = ${r.id}`;
        return json(502, { error: e.message });
      }
    }
    return json(400, { error: 'Unknown action' });
  } catch (e) {
    console.error('[tax-forms]', e.message);
    return json(500, { error: 'Something went wrong — try again.' });
  }
};
