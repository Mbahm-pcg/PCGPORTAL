import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

test('W-4 / W-9 encryption: round trip, tamper-proof, fails closed without a key', async () => {
  const saved = process.env.TAX_FORMS_KEY;
  delete process.env.TAX_FORMS_KEY;
  const m = await import('../netlify/functions/_shared/tax-crypto.mjs');
  assert.equal(m.taxCryptoReady(), false);
  assert.throws(() => m.seal('123-45-6789'), /not set up/);

  process.env.TAX_FORMS_KEY = randomBytes(32).toString('base64');
  const box = m.sealJson({ ssn: '123456789' });
  assert.ok(!box.toString('latin1').includes('123456789'), 'the number is not readable in what is stored');
  assert.deepEqual(m.unsealJson(box), { ssn: '123456789' });
  const bad = Buffer.from(box); bad[bad.length - 1] ^= 1;
  assert.throws(() => m.unseal(bad));                        // any change is caught
  process.env.TAX_FORMS_KEY = randomBytes(32).toString('base64');
  assert.throws(() => m.unseal(box));                        // a different key can't read it
  if (saved === undefined) delete process.env.TAX_FORMS_KEY; else process.env.TAX_FORMS_KEY = saved;
});
