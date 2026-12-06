// pm-docs.mjs — Property Management documents (leases, amendments, estoppels, …).
//
// Confidential: kept in their OWN blob store ('pcg-property'), which the unauthenticated storage.mjs
// cannot read. Every call needs an active portal session AND Property Management access
// (exec / IT only — pm-lib/access.mjs). Same chunked shape as deal-docs.mjs.
//
//   POST { action: 'create',   lease_id, folder?, name, size, sha256 }        → { document_id, exists }
//   POST { action: 'chunk',    document_id, index, data }   base64, one piece  → { ok }
//   POST { action: 'finalize', document_id, chunks }                           → { document }
//   POST { action: 'download', document_id, index }                            → { data, chunks, name, mime, size }
//
// A stored document is never overwritten: the same name with different contents is a new row.
// 'create' for a file already stored (same lease, folder, name and sha256) answers exists: true,
// so the Occupier import can be re-run after an interruption.
import { getStore } from '@netlify/blobs';
import { sql } from './_shared/db.mjs';
import { requireActiveUser } from './auth-lib/require-user.js';
import { ensureTables } from './pm-lib/schema.mjs';
import { pmLevelFresh } from './pm-lib/access.mjs';

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
const store = () => getStore({ name: 'pcg-property', consistency: 'strong', siteID: process.env.PCG_SITE_ID, token: process.env.PCG_AUTH_TOKEN });

const MAX_SIZE = 200 * 1024 * 1024;   // one document
const MAX_CHUNK_CHARS = 5_600_000;    // ~4 MB of file per piece, under the 6 MB request limit
const MAX_CHUNKS = 512;
const isId = (v) => /^[1-9]\d{0,17}$/.test(String(v ?? ''));
const chunkKey = (id, i) => `doc/${id}/c${i}`;

const ALLOWED_EXT = new Set(['pdf', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'heic', 'heif', 'doc', 'docx', 'xls', 'xlsx', 'txt', 'csv', 'msg', 'eml', 'tif', 'tiff']);
const extOf = (name) => (String(name || '').toLowerCase().match(/\.([a-z0-9]+)$/) || [])[1] || '';
// First bytes (hex) a file of that extension must start with. Types not listed are not checked.
const MAGIC = {
  pdf: ['25504446'], png: ['89504e47'], jpg: ['ffd8ff'], jpeg: ['ffd8ff'], gif: ['47494638'],
  docx: ['504b0304'], xlsx: ['504b0304'], doc: ['d0cf11e0'], xls: ['d0cf11e0'], msg: ['d0cf11e0'],
  tif: ['49492a00', '4d4d002a'], tiff: ['49492a00', '4d4d002a'],
};
// The type a file is served as comes from its extension, never from what the uploader claimed —
// a file labelled image/svg+xml or text/html would run script if the app opened it inline.
const MIME_BY_EXT = {
  pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  tif: 'image/tiff', tiff: 'image/tiff', txt: 'text/plain', csv: 'text/csv',
};
export const mimeFor = (name) => MIME_BY_EXT[extOf(name)] || 'application/octet-stream';
export function headMatches(name, headHex) {
  const want = MAGIC[extOf(name)];
  if (!want) return true;
  // A PDF may carry a few junk bytes before %PDF (scanner output); look in the first 256 bytes (blob metadata is capped near 2 KB).
  if (extOf(name) === 'pdf') return String(headHex || '').includes('25504446');
  return want.some(m => String(headHex || '').startsWith(m));
}
const cleanFolder = (s) => String(s || '').replace(/\\/g, '/').split('/').map(p => p.trim()).filter(p => p && p !== '.' && p !== '..').join('/').slice(0, 300);
const cleanName = (s) => String(s || '').replace(/[\\/]/g, '_').trim().slice(0, 255);

export default async (request) => {
  if (request.method !== 'POST') return json(405, { error: 'method' });
  const db = sql();
  const authed = await requireActiveUser({ headers: Object.fromEntries(request.headers.entries()) }, db);
  if (!authed) return json(401, { error: 'unauthorized' });
  let level;
  try { level = await pmLevelFresh(db, authed); }
  catch (e) { console.error('[pm-docs] access check failed', e?.message || e); return json(503, { error: 'Property Management is unavailable right now. Try again in a minute.' }); }
  if (!level) return json(403, { error: 'forbidden' });
  let body; try { body = await request.json(); } catch { return json(400, { error: 'bad json' }); }
  const by = { id: String(authed.sub), name: authed.name || authed.username || '' };
  const log = (action, d, extra) => db`
    INSERT INTO pm_history (entity, entity_id, lease_id, action, after, user_id, user_name)
    VALUES ('document', ${d.id}, ${d.lease_id}, ${action}, ${JSON.stringify({ name: d.name, folder: d.folder, size: d.size, ...extra })}::jsonb, ${by.id}, ${by.name})`;

  try {
    await ensureTables(db);
    const bs = store();

    if (body.action === 'create') {
      const name = cleanName(body.name), folder = cleanFolder(body.folder);
      const size = Number(body.size), sha = String(body.sha256 || '').toLowerCase();
      if (!name || !ALLOWED_EXT.has(extOf(name))) return json(400, { error: 'unsupported file type' });
      if (!Number.isFinite(size) || size <= 0 || size > MAX_SIZE) return json(400, { error: 'bad size' });
      if (!/^[a-f0-9]{64}$/.test(sha)) return json(400, { error: 'sha256 required' });
      if (!isId(body.lease_id)) return json(404, { error: 'lease not found' });
      const lease = (await db`SELECT id FROM pm_leases WHERE id = ${body.lease_id} AND deleted_at IS NULL`)[0];
      if (!lease) return json(404, { error: 'lease not found' });
      const prior = (await db`
        SELECT id, status FROM pm_documents
        WHERE lease_id = ${lease.id} AND folder = ${folder} AND name = ${name} AND sha256 = ${sha} AND deleted_at IS NULL`)[0];
      if (prior) return json(200, { ok: true, document_id: prior.id, exists: prior.status === 'ready' });
      const mime = mimeFor(name);
      const row = (await db`
        INSERT INTO pm_documents (lease_id, folder, name, mime, size, sha256, status, uploaded_by, updated_by)
        VALUES (${lease.id}, ${folder}, ${name}, ${mime}, ${size}, ${sha}, 'uploading', ${by.name}, ${by.name})
        RETURNING id`)[0];
      return json(200, { ok: true, document_id: row.id, exists: false });
    }

    if (!isId(body.document_id)) return json(404, { error: 'document not found' });
    const doc = (await db`SELECT * FROM pm_documents WHERE id = ${body.document_id} AND deleted_at IS NULL`)[0];
    if (!doc) return json(404, { error: 'document not found' });

    if (body.action === 'chunk') {
      if (doc.status !== 'uploading') return json(409, { error: 'already stored' });
      const i = Number(body.index);
      if (!Number.isInteger(i) || i < 0 || i >= MAX_CHUNKS) return json(400, { error: 'bad index' });
      if (typeof body.data !== 'string' || !body.data || body.data.length > MAX_CHUNK_CHARS || !/^[A-Za-z0-9+/]+={0,2}$/.test(body.data)) return json(400, { error: 'bad data' });
      const bytes = Buffer.from(body.data, 'base64');
      // The size and (for the first piece) the leading bytes ride along as blob metadata, so
      // finalize can check the whole file without reading it back.
      const metadata = { bytes: bytes.length, ...(i === 0 ? { head: bytes.subarray(0, 256).toString('hex') } : {}) };
      await bs.set(chunkKey(doc.id, i), body.data, { metadata });
      return json(200, { ok: true });
    }

    if (body.action === 'finalize') {
      if (doc.status === 'ready') return json(200, { ok: true, document: doc });
      const chunks = Number(body.chunks);
      if (!Number.isInteger(chunks) || chunks < 1 || chunks > MAX_CHUNKS) return json(400, { error: 'bad chunks' });
      let total = 0, head = '';
      for (let i = 0; i < chunks; i++) {
        const m = await bs.getMetadata(chunkKey(doc.id, i));
        if (!m) return json(400, { error: `piece ${i + 1} of ${chunks} is missing` });
        total += Number(m.metadata?.bytes) || 0;
        if (i === 0) head = m.metadata?.head || '';
      }
      if (total !== Number(doc.size)) return json(400, { error: `size mismatch: got ${total}, expected ${doc.size}` });
      if (!headMatches(doc.name, head)) return json(400, { error: 'the file contents do not match its type' });
      const saved = (await db`
        UPDATE pm_documents SET status = 'ready', chunks = ${chunks}, blob_key = ${`doc/${doc.id}`}, updated_at = now(), updated_by = ${by.name}
        WHERE id = ${doc.id} RETURNING *`)[0];
      await log('upload', saved);
      return json(200, { ok: true, document: saved });
    }

    if (body.action === 'download') {
      if (doc.status !== 'ready') return json(404, { error: 'document not found' });
      const i = Number(body.index) || 0;
      if (!Number.isInteger(i) || i < 0 || i >= doc.chunks) return json(400, { error: 'bad index' });
      const data = await bs.get(chunkKey(doc.id, i));
      if (data == null) return json(404, { error: `piece ${i + 1} is missing` });
      if (i === 0) await log('download', doc);
      return json(200, { ok: true, data, chunks: doc.chunks, name: doc.name, mime: mimeFor(doc.name), size: Number(doc.size) });
    }

    return json(400, { error: 'unknown action' });
  } catch (e) {
    console.error('[pm-docs]', body?.action, e?.message || e);
    return json(500, { error: 'server error' });
  }
};
