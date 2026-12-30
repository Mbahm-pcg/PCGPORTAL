// PCG Portal — Cloud Storage via Netlify Blobs
// Handles save/load of scorecard data so it persists across devices & browsers

import { getStore } from '@netlify/blobs';
import { sql } from './_shared/db.mjs';
import { requireActiveUser } from './auth-lib/require-user.js';
import { reconcileReportRefs, canUploadReportPhotos } from '../../src/report-photos.mjs';
import { REPORT_PDF_PREFIX } from '../../src/report-pdf-chunks.mjs';
import { pnlStorageRule, pnlStorageAllowed, PNL_ACCESS_KEY, isCanonicalKey, isPnlReport } from '../../src/pnl-access.mjs';
import { REPORT_INDEX_KEY, REPORT_LEGACY_KEY, REPORT_DELETED_KEY, mergeReportList, missingFromIncoming, addDeleted, deletedIds } from '../../src/report-index.mjs';

// A Daily Report blob (pcg_dr_<id>) — not its legacy photo map (pcg_dr_<id>_photos).
const isDailyReportKey = (k) => k.startsWith('pcg_dr_') && !k.endsWith('_photos');

// v23.44 (user, 2026-12-02): signed-in only. Until now anyone on the internet could read, write and
// delete any key here (and bots were seen scanning it). Every call now needs an active portal session —
// the Bearer token or the pcg_session cookie — same check as every other function. The app reloads
// once after sign-in if anything was refused before it (app.jsx storageFetch), so a screen that
// loaded nothing can never save over the real data.
async function signedIn(request) {
  try {
    const shim = { headers: { authorization: request.headers.get('authorization') || '', cookie: request.headers.get('cookie') || '' } };
    return await requireActiveUser(shim, sql());
  } catch (e) { console.warn('[storage] auth check failed:', e.message); return null; }
}
// Server-kept lists that hold passwords, device keys or push endpoints: exec / IT may read them (Admin
// screens), nobody writes them through here (their own functions read/write the blob directly).
const PROTECTED = new Set(['pcg_users_v1', 'pcg_trusted_devices_v1', 'pcg_push_subscriptions_v1']);
const ADMIN = new Set(['executive', 'it']);

export default async (request) => {
  const headers = {
    'Access-Control-Allow-Origin':  '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Content-Type': 'application/json',
  };

  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  if (request.method !== 'POST')   return new Response(JSON.stringify({ error: 'Method Not Allowed' }), { status: 405, headers });

  let payload;
  try { payload = await request.json(); }
  catch { return new Response(JSON.stringify({ error: 'Invalid JSON' }), { status: 400, headers }); }

  const { action, key, data } = payload;
  if (!action || !key) return new Response(JSON.stringify({ error: 'Missing action or key' }), { status: 400, headers });

  // Sanitize key — allow alphanumeric, underscore, hyphen, slash, dot (for path-style keys like analyst/briefs/...)
  const safeKey = key.replace(/[^a-zA-Z0-9_\-/.]/g, '_').slice(0, 128);

  // v24.07: one file, one name. A key such as 'x/../pcg_users_v1' could otherwise slip past the rules
  // below (they compare names) and still reach the file they protect.
  if (!isCanonicalKey(safeKey)) return new Response(JSON.stringify({ error: 'Invalid key' }), { status: 400, headers });

  // Emailed report PDFs are public links — only report-pdf.mjs (signed in) may write or read them.
  if (safeKey.startsWith(REPORT_PDF_PREFIX)) return new Response(JSON.stringify({ error: 'Not allowed' }), { status: 403, headers });

  // The deleted-reports record decides what can never be saved again — it is only ever
  // changed by the signed-in delete path below, never written or removed directly.
  if (safeKey === REPORT_DELETED_KEY && action !== 'load') return new Response(JSON.stringify({ error: 'Not allowed' }), { status: 403, headers });

  const claims = await signedIn(request);
  if (!claims) return new Response(JSON.stringify({ error: 'Sign in again.' }), { status: 401, headers });
  const role = claims.realUserType || claims.userType;
  if (PROTECTED.has(safeKey) && (action !== 'load' || !ADMIN.has(role))) return new Response(JSON.stringify({ error: 'Not allowed' }), { status: 403, headers });

  try {
    const store = getStore({
      name: 'pcg-portal',
      consistency: 'strong',
      siteID: process.env.PCG_SITE_ID,
      token: process.env.PCG_AUTH_TOKEN,
    });

    // v24.06: P&L files follow the P&L access list here on the server, not only in the page
    // (src/pnl-access.mjs). The figures are read only by people on the list and written only by the
    // nightly jobs; the list itself is saved only by its managers. Username and email are re-read
    // from the database (the token carries no email); any failure here refuses the request.
    // Does the caller pass a P&L rule ('view' / 'manage')? Any failure here refuses.
    const pnlPasses = async (rule) => {
      if (rule === 'deny') return false;
      try {
        const rows = claims.sub != null ? await sql()`SELECT username, email, active FROM users WHERE id = ${claims.sub}`
          : claims.username ? await sql()`SELECT username, email, active FROM users WHERE lower(username) = ${String(claims.username).toLowerCase()}` : [];
        const u = rows[0];
        if (!u || u.active === false) return false;
        const list = rule === 'view' ? (await store.get(PNL_ACCESS_KEY, { type: 'json' }))?.data?.allowed : undefined;
        return pnlStorageAllowed(rule, { username: u.username, email: u.email }, list);
      } catch (e) { console.warn('[storage] P&L access check failed:', e.message); return false; }
    };
    const pnlRule = pnlStorageRule(safeKey, action);
    if (pnlRule && pnlRule !== 'open' && !(await pnlPasses(pnlRule))) return new Response(JSON.stringify({ error: 'Not allowed' }), { status: 403, headers });

    if (action === 'save') {
      if (!data) return new Response(JSON.stringify({ error: 'Missing data' }), { status: 400, headers });
      let toStore = data;
      // v23.13: once a report's old inline photos were converted to separate photos, a copy
      // of it loaded before that must not write the inline photos back (they'd show twice).
      if (safeKey.startsWith('pcg_dr_') && safeKey.endsWith('_photos') && data && typeof data === 'object' && Object.keys(data).length > 0) {
        try {
          const report = await store.get(safeKey.slice(0, -'_photos'.length), { type: 'json' });
          if (report?.data?.legacyConvertedAt) return new Response(JSON.stringify({ ok: true, key: safeKey, skipped: 'converted' }), { status: 200, headers });
        } catch (e) { console.warn('[storage] converted-report check skipped:', e.message); }
      }
      // v23.11: the copy being saved can be out of date (a second person with the report open,
      // Force Sync, a browser on older app code) — photo references someone else added are
      // carried over, and only an explicit removal takes one out (src/report-photos.mjs).
      if (isDailyReportKey(safeKey) && data && typeof data === 'object') {
        try {
          const [existing, delRec] = await Promise.all([store.get(safeKey, { type: 'json' }), store.get(REPORT_DELETED_KEY, { type: 'json' })]);
          // v23.19: a report someone deleted is not brought back by a device that still has it
          if (deletedIds(delRec?.data).has(safeKey.slice('pcg_dr_'.length))) {
            return new Response(JSON.stringify({ ok: true, key: safeKey, skipped: 'deleted' }), { status: 200, headers });
          }
          toStore = reconcileReportRefs(data, existing?.data);
        } catch (e) { console.warn('[storage] photo-ref reconcile skipped:', e.message); }
      }
      // v23.19: the shared report list (and the legacy all-reports backup) is MERGED with
      // what is stored, not replaced — the saving device's copy may be missing a report
      // someone else just created (src/report-index.mjs).
      if ((safeKey === REPORT_INDEX_KEY || safeKey === REPORT_LEGACY_KEY) && Array.isArray(data)) {
        try {
          const [existing, delRec] = await Promise.all([store.get(safeKey, { type: 'json' }), store.get(REPORT_DELETED_KEY, { type: 'json' })]);
          const deleted = deletedIds(delRec?.data);
          if (safeKey === REPORT_INDEX_KEY) {
            // a listed report this copy lacks is kept only while its report blob exists
            const missing = missingFromIncoming(existing?.data, data).filter(id => !deleted.has(id)).slice(0, 40);
            const found = await Promise.all(missing.map(id => store.getMetadata(`pcg_dr_${id}`).then(m => m !== null, () => true)));
            missing.forEach((id, i) => { if (!found[i]) deleted.add(id); });
          }
          toStore = mergeReportList(existing?.data, data, { deleted, preferContent: safeKey === REPORT_LEGACY_KEY });
        } catch (e) { console.warn('[storage] report-list merge skipped:', e.message); }
      }
      const savedAt = new Date().toISOString();
      // v23.46 (user, 2026-12-02): "only if nobody saved it since I loaded it". The app sends the
      // savedAt of the copy it started from (ifSavedAt; null = "it didn't exist"). If someone else saved
      // in between → 409 with their copy, and the app combines both people's changes (src/cloud-merge.mjs)
      // and tries again — instead of one person's whole list silently replacing the other's. Atomic:
      // the write only happens if the blob is still the version that was checked (onlyIfMatch / onlyIfNew).
      // Reports keep their own server-side merge above; apps that don't send ifSavedAt work as before.
      const reportKey = safeKey.startsWith('pcg_dr_') || safeKey === REPORT_INDEX_KEY || safeKey === REPORT_LEGACY_KEY;
      if (!reportKey && Object.prototype.hasOwnProperty.call(payload, 'ifSavedAt')) {
        const conflict = (cur) => new Response(JSON.stringify({ conflict: true, savedAt: cur?.data?.savedAt ?? null, data: cur?.data?.data ?? null }), { status: 409, headers });
        const cur = await store.getWithMetadata(safeKey, { type: 'json' });
        if ((cur?.data?.savedAt ?? null) !== (payload.ifSavedAt ?? null)) return conflict(cur);
        const w = await store.setJSON(safeKey, { savedAt, data: toStore }, cur ? { onlyIfMatch: cur.etag } : { onlyIfNew: true });
        if (w && w.modified === false) return conflict(await store.getWithMetadata(safeKey, { type: 'json' }));
        return new Response(JSON.stringify({ ok: true, key: safeKey, savedAt }), { status: 200, headers });
      }
      await store.setJSON(safeKey, { savedAt, data: toStore });
      return new Response(JSON.stringify({ ok: true, key: safeKey, savedAt }), { status: 200, headers });
    }

    if (action === 'load') {
      const result = await store.get(safeKey, { type: 'json' });
      if (!result) return new Response(JSON.stringify({ ok: true, data: null }), { status: 200, headers });
      // v24.07: a saved Orion report of the P&L kind holds the same figures as the P&L page.
      if (isPnlReport(safeKey, result.data) && !(await pnlPasses('view'))) return new Response(JSON.stringify({ error: 'Not allowed' }), { status: 403, headers });
      return new Response(JSON.stringify({ ok: true, ...result }), { status: 200, headers });
    }

    if (action === 'delete') {
      // v23.19: a user deleting a report records it, so no other device's copy revives it
      // Only for a signed-in user who can edit reports, and only for a report that exists.
      // v23.26 (review): also when the report's own blob is already gone but a list still has it —
      // a report revived from the legacy backup list has no blob, so deleting it never stuck and it
      // kept coming back on every device.
      const drId = safeKey.slice('pcg_dr_'.length);
      const reportKnown = async () => (await store.getMetadata(safeKey).then(m => m !== null, () => false))
        || (await Promise.all([store.get(REPORT_INDEX_KEY, { type: 'json' }), store.get(REPORT_LEGACY_KEY, { type: 'json' })])
          .then(lists => lists.some(l => Array.isArray(l?.data) && l.data.some(r => r && String(r.id) === drId)), () => false));
      if (payload.tombstone === true && isDailyReportKey(safeKey) && canUploadReportPhotos(claims.userType) && await reportKnown()) {
        const rec = await store.get(REPORT_DELETED_KEY, { type: 'json' }).catch(() => null);
        await store.setJSON(REPORT_DELETED_KEY, { savedAt: new Date().toISOString(), data: addDeleted(rec?.data, safeKey.slice('pcg_dr_'.length), new Date().toISOString()) });
      }
      await store.delete(safeKey);
      return new Response(JSON.stringify({ ok: true, tombstoned: payload.tombstone === true && isDailyReportKey(safeKey) ? await store.get(REPORT_DELETED_KEY, { type: 'json' }).then(r => deletedIds(r?.data).has(drId), () => false) : undefined }), { status: 200, headers });
    }

    return new Response(JSON.stringify({ error: `Unknown action: ${action}` }), { status: 400, headers });

  } catch (err) {
    console.error('Storage error:', err);
    return new Response(JSON.stringify({ error: err.message }), { status: 500, headers });
  }
};
