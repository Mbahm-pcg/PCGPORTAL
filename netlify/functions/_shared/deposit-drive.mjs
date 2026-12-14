// netlify/functions/_shared/deposit-drive.mjs — v23.89: Google Drive backup of bank deposit slip photos.
//
// Every submitted slip's photo is copied to the "Deposit Slips" Shared Drive (DEPOSIT_DRIVE_FOLDER_ID,
// default below), filed store → month ("Bustleton" → "2026-12"). The photo stays in the portal's own
// blob store too; Drive is the backup. A slip's Drive file id / link is kept on its deposit_slips row.
// Submit tries the upload straight away; if Drive fails (or is slow), the slip is still saved and the
// 8 PM deposit-watch run uploads whatever is still missing. The upload is tagged (pcgKey), so a retry
// never makes a second copy. A slip removed in the portal has its Drive file renamed "REMOVED - …".
import { getStore } from '@netlify/blobs';
import { google } from 'googleapis';
import { saveToDrive } from '../transfer-notice.mjs';
import { slipDriveFolders, slipDriveFileName } from '../../../src/deposit-slips.mjs';

export const DEPOSIT_DRIVE_ROOT = () => process.env.DEPOSIT_DRIVE_FOLDER_ID || '0AHbX-c7Av5eWUk9PVA';
export const slipPhotos = () => getStore({ name: 'pcg-deposit-slips', consistency: 'strong', siteID: process.env.PCG_SITE_ID, token: process.env.PCG_AUTH_TOKEN });

let colsReady = false;
export async function ensureDriveColumns(db) {
  if (colsReady) return;
  await db`ALTER TABLE deposit_slips ADD COLUMN IF NOT EXISTS drive_file_id text`;
  await db`ALTER TABLE deposit_slips ADD COLUMN IF NOT EXISTS drive_link text`;
  await db`ALTER TABLE deposit_slips ADD COLUMN IF NOT EXISTS drive_error text`;
  colsReady = true;
}

/** Upload one slip's photo. row: { id, pc, amount, slip_date, business_dates, photo_key }. Never throws. */
export async function backupSlip(db, row, storeName) {
  try {
    const store = slipPhotos();
    const [img, meta] = await Promise.all([store.get(row.photo_key, { type: 'arrayBuffer' }), store.getMetadata(row.photo_key).catch(() => null)]);
    if (!img) throw new Error('photo missing in portal storage');
    const type = meta?.metadata?.type || 'image/jpeg';
    const slip = { id: String(row.id), pc: row.pc, amount: Number(row.amount), slipDate: String(row.slip_date), businessDates: row.business_dates || [] };
    const f = await saveToDrive(Buffer.from(img), slipDriveFolders(storeName, slip.slipDate), slipDriveFileName(slip, storeName, type),
      `depositslip:${row.id}`, DEPOSIT_DRIVE_ROOT(), type);
    await db`UPDATE deposit_slips SET drive_file_id = ${f.id}, drive_link = ${f.webViewLink || null}, drive_error = NULL WHERE id = ${row.id}`;
    return { ok: true, link: f.webViewLink || null };
  } catch (e) {
    console.error('[deposit-drive] backup failed', row.id, e?.message);
    await db`UPDATE deposit_slips SET drive_error = ${String(e?.message || 'failed').slice(0, 300)} WHERE id = ${row.id}`.catch(() => {});
    return { ok: false, error: e?.message };
  }
}

/** Catch-up: upload slips not yet in Drive (oldest first). */
export async function backupMissing(db, names, limit = 40) {
  await ensureDriveColumns(db);
  const rows = await db`SELECT id, pc, amount::float8 AS amount, slip_date::text AS slip_date, business_dates, photo_key
    FROM deposit_slips WHERE deleted_at IS NULL AND drive_file_id IS NULL ORDER BY created_at LIMIT ${limit}`;
  let ok = 0, failed = 0;
  for (const r of rows) ((await backupSlip(db, r, names.get(String(r.pc)) || (r.pc === 'TEST' ? 'Test store' : `PC ${r.pc}`))).ok ? ok++ : failed++);
  return { tried: rows.length, ok, failed };
}

/** A removed slip: rename its Drive copy so nobody counts it. Never throws. */
export async function markRemovedInDrive(fileId) {
  if (!fileId) return;
  try {
    const auth = new google.auth.GoogleAuth({ credentials: JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_KEY || '{}'), scopes: ['https://www.googleapis.com/auth/drive.file'] });
    const drive = google.drive({ version: 'v3', auth });
    const cur = await drive.files.get({ fileId, fields: 'name', supportsAllDrives: true });
    const name = cur.data.name || '';
    if (!name.startsWith('REMOVED - ')) await drive.files.update({ fileId, requestBody: { name: `REMOVED - ${name}` }, supportsAllDrives: true });
  } catch (e) { console.error('[deposit-drive] rename failed', fileId, e?.message); }
}
