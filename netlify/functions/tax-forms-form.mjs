// tax-forms-form.mjs — the W-4 / W-9 form itself (v23.52). NO sign-in: the person opens the private
// link that was emailed to them (?taxform=<token>; only its SHA-256 is stored, 14 days, dead once signed).
//
//   GET  ?t=<token>            → { kind, name, firstName, lastName } (or { done } / { expired })
//   POST { t, values }         → fill the official IRS form, ENCRYPT the answers + PDF (tax-crypto.mjs),
//                                file it in Google Drive, tell the completed list (Drive link only) and
//                                whoever asked for it. The SSN / TIN is never logged or sent anywhere.
import { sql } from './_shared/db.mjs';
import { saveToDrive } from './transfer-notice.mjs';
import { auditForm } from './_shared/audit.mjs';
import { buildTaxPdfs } from './_shared/tax-pdf.mjs';
import { sealJson, seal, taxCryptoReady } from './_shared/tax-crypto.mjs';
import { cleanW4, w4Problems, cleanW9, w9Problems, digitsOf } from '../../src/tax-forms.mjs';
import { ensureTable, hashToken, notifyDone, tellRequester, storeOf, NAME } from './_shared/tax-forms-lib.mjs';

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

async function byToken(db, t) {
  if (!t || String(t).length < 20) return null;
  return (await db`SELECT * FROM tax_forms WHERE token_hash = ${hashToken(String(t))}`)[0] || null;
}

export default async (request) => {
  const db = sql();
  await ensureTable(db);
  try {
    if (request.method === 'GET') {
      const r = await byToken(db, new URL(request.url).searchParams.get('t'));
      if (!r || r.status === 'cancelled') return json(404, { error: 'This link is not valid any more. Ask whoever sent it for a new one.' });
      if (r.status === 'signed') return json(200, { done: true, kind: r.kind });
      if (r.status !== 'sent' || new Date(r.link_expires_at) < new Date()) return json(410, { expired: true, error: 'This link has expired. Ask whoever sent it for a new one.' });
      if (!r.link_opened_at) await db`UPDATE tax_forms SET link_opened_at = now() WHERE id = ${r.id}`;
      const parts = String(r.recipient_name).trim().split(/\s+/);
      return json(200, { kind: r.kind, name: r.recipient_name, firstName: parts.length > 1 ? parts.slice(0, -1).join(' ') : parts[0], lastName: parts.length > 1 ? parts[parts.length - 1] : '', store: r.pc ? storeOf(r.pc)?.name || '' : '' });
    }
    if (request.method !== 'POST') return json(405, { error: 'Method not allowed' });
    const body = await request.json().catch(() => ({}));
    const r = await byToken(db, body.t);
    if (!r || r.status !== 'sent' || new Date(r.link_expires_at) < new Date()) return json(410, { error: 'This link is not valid any more. Ask whoever sent it for a new one.' });
    if (!taxCryptoReady()) return json(503, { error: 'This form can\'t be taken right now. Please try again later.' });
    const v = r.kind === 'w4' ? cleanW4(body.values || {}) : cleanW9(body.values || {});
    const probs = r.kind === 'w4' ? w4Problems(v) : w9Problems(v);
    if (probs.length) return json(400, { error: `Still needed: ${probs.join(', ')}` });

    const signedAt = new Date();
    // v23.53: two documents — the attestation they signed first, and the filled IRS form
    const { form: pdf, attestation } = await buildTaxPdfs(r.kind, v, { signedAt, formId: r.id });
    const last4 = digitsOf(r.kind === 'w4' ? v.ssn : v.tin).slice(-4);
    // one submission only: claim it while it's still 'sent'
    const upd = (await db`UPDATE tax_forms SET status = 'signed', signed_at = ${signedAt}, signed_name = ${v.signedName}, tin_last4 = ${last4},
        values_enc = ${sealJson(v)}, pdf_enc = ${seal(pdf)}, attest_enc = ${seal(attestation)}, token_hash = NULL
      WHERE id = ${r.id} AND status = 'sent' RETURNING *`)[0];
    if (!upd) return json(409, { error: 'This form was already submitted.' });
    await auditForm(db, r.kind, 'signed', { id: r.id, employee_name: r.recipient_name, pc: r.pc }, null);

    // File it (the decrypted PDF goes to the access-controlled Shared Drive, nowhere else).
    const root = r.kind === 'w4' ? (process.env.W4_DRIVE_FOLDER_ID || '') /* v23.99: never the Time Off drive — a W-4 has the SSN on it */ : (process.env.W9_DRIVE_FOLDER_ID || '');
    let row = upd, drive = { saved: false };
    try {
      const folder = r.kind === 'w4' ? [storeOf(r.pc)?.name || `PC ${r.pc || '?'}`, r.recipient_name] : [r.recipient_name];
      const day = signedAt.toISOString().slice(0, 10);
      const f = await saveToDrive(pdf, folder, `Form ${NAME[r.kind]} - ${r.recipient_name} - ${day}.pdf`, `taxform:${r.id}`, root);
      const a = await saveToDrive(attestation, folder, `${NAME[r.kind]} Attestation - ${r.recipient_name} - ${day}.pdf`, `taxattest:${r.id}`, root);
      row = (await db`UPDATE tax_forms SET drive_file_id = ${f.id}, drive_link = ${f.webViewLink || null}, attest_drive_file_id = ${a.id}, attest_drive_link = ${a.webViewLink || null}, drive_error = NULL WHERE id = ${r.id} RETURNING *`)[0];
      drive = { saved: true };
    } catch (e) {
      console.error('[tax-forms-form] drive', e.message);
      row = (await db`UPDATE tax_forms SET drive_error = ${String(e.message).slice(0, 300)} WHERE id = ${r.id} RETURNING *`)[0];
    }
    await notifyDone(db, row).catch(e => console.error('[tax-forms-form] notify', e.message));
    await tellRequester(db, row, `${NAME[r.kind]} signed: ${r.recipient_name}`, `${r.recipient_name} signed their Form ${NAME[r.kind]}${drive.saved ? ' — it\'s in Google Drive' : ' — it\'s in the portal (Drive filing failed; IT can file it again)'}.`).catch(() => {});
    return json(200, { ok: true });
  } catch (e) {
    console.error('[tax-forms-form]', e.message); // never the values
    return json(500, { error: 'Something went wrong. Please try again.' });
  }
};
