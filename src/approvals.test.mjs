// Approvals and Crew Time Off security — the rules where a bug lets the wrong person through.
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.DEAL_SESSION_SECRET = process.env.DEAL_SESSION_SECRET || 'test-secret-for-signing';
const fa = await import('../netlify/functions/_shared/form-approval.mjs');
const crew = await import('../netlify/functions/_shared/crew-time-off-lib.mjs');

// A fake tagged-template db: answers by the SQL text, records nothing.
function fakeDb({ execs = [], users = {} } = {}) {
  return (strings, ...vals) => {
    const q = strings.join('?');
    if (/user_type = 'executive'/.test(q) && /SELECT 1/.test(q)) return Promise.resolve(execs.includes(String(vals[0])) ? [{ 1: 1 }] : []);
    if (/user_type = 'executive'/.test(q)) return Promise.resolve(execs.filter(id => !/id <>/.test(q) || id !== String(vals[0])).map(id => ({ id, email: `${id}@x.com`, phone: `215555000${id}` })));
    if (/SELECT email, phone FROM users/.test(q)) return Promise.resolve(users[String(vals[0])] ? [users[String(vals[0])]] : []);
    return Promise.resolve([]);
  };
}

test('mayDecide (v23.50): only the approver list decides — including an approver own form', async () => {
  const db = fakeDb({ execs: ['2'] });
  const appr = { ids: ['1'] };
  assert.equal(await fa.mayDecide(db, appr, '5', '1'), true);   // Mike approves Ahmed's
  assert.equal(await fa.mayDecide(db, appr, '1', '1'), true);   // Mike's own: his to approve (normally auto-approved on send)
  assert.equal(await fa.mayDecide(db, appr, '5', '2'), false);  // an exec who isn't on the list
  assert.equal(await fa.mayDecide(db, appr, '1', '2'), false);  // no "other executives" covering any more
  assert.equal(await fa.mayDecide(db, appr, '5', ''), false);   // not signed in
  assert.equal(fa.isOwnApprover(appr, '1'), true);
  assert.equal(fa.isOwnApprover(appr, '5'), false);
});

test('the submitter is left out of their own approvers (id, email, number)', () => {
  const appr = { ids: ['1', '3'], emails: ['MIKE@x.com', 'sam@x.com'], phones: ['(215) 555-0001', '2155550003'] };
  const r = fa.withoutSubmitter(appr, '1', { email: 'mike@x.com', phone: '+1 215-555-0001' });
  assert.deepEqual(r.ids, ['3']);
  assert.deepEqual(r.emails, ['sam@x.com']);
  assert.deepEqual(r.phones, ['2155550003']);
  assert.deepEqual(fa.withoutSubmitter(appr, '9', {}).ids, ['1', '3']); // not an approver → nobody removed
});

test('approver titles', () => {
  assert.equal(fa.approverTitle('executive', 'mike.bahm'), 'Vice President');
  assert.equal(fa.approverTitle('executive', 'krunal'), 'Executive');
  assert.equal(fa.approverTitle('it', ''), 'HR / IT Administrator');
});

test('crew poster key: right store only, not guessable', () => {
  const k = crew.posterKey('330563');
  assert.equal(crew.posterOk('330563', k), true);
  assert.equal(crew.posterOk('330564', k), false);   // another store's key
  assert.equal(crew.posterOk('330563', k.slice(0, -1) + (k.endsWith('A') ? 'B' : 'A')), false);
  assert.equal(crew.posterOk('330563', ''), false);
});

test('crew badge pass: 2 hours, one person, one store', () => {
  const p = crew.makePass('330563', 'emp-1');
  assert.equal(crew.passOk(p, '330563', 'emp-1'), true);
  assert.equal(crew.passOk(p, '330563', 'emp-2'), false);  // someone else's form
  assert.equal(crew.passOk(p, '999999', 'emp-1'), false);
  const [, sig] = p.split('.');
  assert.equal(crew.passOk(`${Date.now() - 1000}.${sig}`, '330563', 'emp-1'), false); // expired / tampered time
});

test('crew document links expire and are tied to the request', () => {
  const url = new URL('https://x' + crew.docUrl(7, 0));
  const q = (k) => url.searchParams.get(k);
  assert.equal(crew.docOk(7, 0, q('exp'), q('sig')), true);
  assert.equal(crew.docOk(8, 0, q('exp'), q('sig')), false);
  assert.equal(crew.docOk(7, 1, q('exp'), q('sig')), false);
  assert.equal(crew.docOk(7, 0, String(Date.now() - 1), q('sig')), false);
});

test('links made on a preview stay on that preview; nothing else is trusted', () => {
  assert.equal(crew.baseFor({ url: 'https://6b07284895de9339897927c9--pcg-ops.netlify.app/.netlify/functions/x' }), 'https://6b07284895de9339897927c9--pcg-ops.netlify.app');
  assert.equal(crew.baseFor({ url: 'https://uop.peoplecapitalgroup.com/x' }), fa.PORTAL);
  assert.equal(crew.baseFor({ url: 'https://x--pcg-ops.netlify.app.evil.com/x' }), fa.PORTAL);
  assert.equal(crew.baseFor({ url: 'not a url' }), fa.PORTAL);
});

// v23.45: Pay Rate Change / Violation Notice / Missing Hours use the same rule with their own lists.
test('minusSubmitter (v23.50): the sender is left out; nobody else is pulled in', async () => {
  const db = (strings) => {
    const q = strings.join('?');
    if (/SELECT email, phone FROM users WHERE id/.test(q)) return Promise.resolve([{ email: 'sam@x.com', phone: '2155550002' }]);
    return Promise.resolve([{ id: 99, email: 'everyone@x.com', phone: null }]); // would be "all executives" — must not be used
  };
  const sam = { ids: ['2'], emails: ['sam@x.com'], phones: ['2155550002'] };
  const lone = await fa.minusSubmitter(db, sam, '2');
  assert.deepEqual([lone.ids, lone.emails], [[], []]);                    // Sam's own: nobody else is told
  const two = { ids: ['2', '5'], emails: ['sam@x.com', 'ella@x.com'], phones: [] };
  assert.deepEqual((await fa.minusSubmitter(db, two, '2')).ids, ['5']);   // the other approver
  assert.deepEqual((await fa.minusSubmitter(db, two, '9')).ids, ['2', '5']); // a manager sent it → unchanged
});

// v23.56 Close: handled outside the portal — a reason is required; the stamp says who, when, why, and "Not sent to Paycor".
test('Close: needs a reason; the stamp line says who / why / not sent to Paycor', () => {
  assert.ok(fa.closeProblem(''));
  assert.ok(fa.closeProblem('ok'));
  assert.equal(fa.closeProblem('done in Paycor'), null);
  assert.equal(fa.closeNote('  x'.repeat(400)).length, 300);
  assert.match(fa.closeStampLine('Roxy B', ' done in Paycor directly '), /^Closed by Roxy B on .+ in the PCG Portal: done in Paycor directly\. Not sent to Paycor\.$/);
});
