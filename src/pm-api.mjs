// src/pm-api.mjs — Property Management: the browser's calls to pm.mjs and pm-docs.mjs.
import { authHeader } from './portal-auth.mjs';

const FN = '/.netlify/functions';
const CHUNK_BYTES = 3 * 1024 * 1024; // 3 MB of file per piece → ~4 MB of base64, under the 6 MB request limit

async function call(fn, action, body) {
  let res;
  try {
    res = await fetch(`${FN}/${fn}`, {
      method: 'POST', credentials: 'include', cache: 'no-store',
      headers: { 'Content-Type': 'application/json', ...authHeader() },
      body: JSON.stringify({ action, ...(body || {}) }),
    });
  } catch {
    throw Object.assign(new Error('Could not reach the portal. Check your connection and try again.'), { status: 0 });
  }
  let data = null;
  try { data = await res.json(); } catch { /* a non-JSON reply is reported below */ }
  if (!res.ok) {
    const msg = res.status === 401 ? 'Your session has ended. Sign in again.'
      : res.status === 403 ? 'You do not have access to Property Management.'
      : (data?.error || `The request failed (${res.status}).`) + (data?.problems?.length ? ` Check: ${data.problems.map(p => p.replace(/_/g, ' ')).join(', ')}.` : '');
    throw Object.assign(new Error(msg), { status: res.status, problems: data?.problems || [] });
  }
  return data || {};
}

export const pmCall = (action, body) => call('pm', action, body);
export const pmDocs = (action, body) => call('pm-docs', action, body);
export const pmReview = (action, body) => call('pm-review', action, body); // AI lease review (PropertyReview.jsx)

const toHex = (buf) => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
function toBase64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
function fromBase64(b64) {
  const s = atob(b64), out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

/** Upload one file to a lease. Resolves { document_id, exists } — exists means it was already stored. */
export async function pmUploadDoc(leaseId, folder, file, onProgress) {
  const buf = await file.arrayBuffer();
  const sha256 = toHex(await crypto.subtle.digest('SHA-256', buf));
  const made = await pmDocs('create', { lease_id: leaseId, folder: folder || '', name: file.name, mime: file.type || '', size: file.size, sha256 });
  if (made.exists) { onProgress?.(1); return made; }
  const bytes = new Uint8Array(buf);
  const chunks = Math.max(1, Math.ceil(bytes.length / CHUNK_BYTES));
  for (let i = 0; i < chunks; i++) {
    await pmDocs('chunk', { document_id: made.document_id, index: i, data: toBase64(bytes.subarray(i * CHUNK_BYTES, (i + 1) * CHUNK_BYTES)) });
    onProgress?.((i + 1) / (chunks + 1));
  }
  const done = await pmDocs('finalize', { document_id: made.document_id, chunks });
  onProgress?.(1);
  return { document_id: made.document_id, exists: false, document: done.document };
}

export const INLINE_TYPES = new Set(['application/pdf', 'image/png', 'image/jpeg', 'image/gif', 'image/webp']);
/** Download a stored document as a Blob (with .name and .inline). */
export async function pmDownloadDoc(documentId, onProgress) {
  const first = await pmDocs('download', { document_id: documentId, index: 0 });
  const parts = [fromBase64(first.data)];
  for (let i = 1; i < first.chunks; i++) {
    parts.push(fromBase64((await pmDocs('download', { document_id: documentId, index: i })).data));
    onProgress?.((i + 1) / first.chunks);
  }
  // Only these types are ever opened in the browser; anything else is handed over as a plain download.
  const inline = INLINE_TYPES.has(first.mime);
  const blob = new Blob(parts, { type: inline ? first.mime : 'application/octet-stream' });
  return Object.assign(blob, { name: first.name, inline });
}
