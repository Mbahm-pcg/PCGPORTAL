// _shared/tax-crypto.mjs — v23.52: the W-4 / W-9 answers (they hold the SSN / TIN) and the signed PDF
// are stored ENCRYPTED (AES-256-GCM) with TAX_FORMS_KEY (32 random bytes, base64 — a Netlify env var,
// never in code). Without the key, nothing in the database can be read; with it missing, the forms
// refuse to take a submission (fail closed) rather than store a number in the clear.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const VERSION = 1;
function key() {
  const k = Buffer.from(String(process.env.TAX_FORMS_KEY || ''), 'base64');
  if (k.length !== 32) throw new Error('W-4 / W-9 encryption is not set up (TAX_FORMS_KEY) — tell IT.');
  return k;
}
export function taxCryptoReady() { try { key(); return true; } catch { return false; } }

/** Buffer | string → [1 version][12 iv][16 tag][ciphertext] */
export function seal(data) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key(), iv);
  const ct = Buffer.concat([c.update(Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8')), c.final()]);
  return Buffer.concat([Buffer.from([VERSION]), iv, c.getAuthTag(), ct]);
}
/** → Buffer (throws if the data was changed or the key is wrong) */
export function unseal(box) {
  const b = Buffer.from(box);
  if (b[0] !== VERSION) throw new Error('Unknown encrypted format');
  const d = createDecipheriv('aes-256-gcm', key(), b.subarray(1, 13));
  d.setAuthTag(b.subarray(13, 29));
  return Buffer.concat([d.update(b.subarray(29)), d.final()]);
}
export const sealJson = (o) => seal(JSON.stringify(o));
export const unsealJson = (b) => JSON.parse(unseal(b).toString('utf8'));
