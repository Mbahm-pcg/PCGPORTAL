import test from 'node:test';
import assert from 'node:assert/strict';
import { WHATS_NEW, slidesFor, pendingRelease, releasesAsAnnouncements } from './whats-new.mjs';

const R = [
  { id: 'a', title: 'A', date: '2026-12-01', slides: [{ title: 'x', text: '', roles: ['manager'], art: 'k' }, { title: 'y', text: '', roles: ['executive'], art: 'k' }] },
  { id: 'b', title: 'B', date: '2026-12-10', slides: [{ title: 'z', text: '', roles: ['executive'], art: 'k' }] },
];

test('each role sees only its slides; nothing for them = no pop-up', () => {
  assert.deepEqual(slidesFor(R[0], 'manager').map(s => s.title), ['x']);
  assert.equal(pendingRelease(R, { role: 'vendor', today: '2026-12-15', isAcked: () => false }), null);
});

test('oldest unacknowledged release first, then the next; old ones never shown', () => {
  const p = pendingRelease(R, { role: 'executive', today: '2026-12-15', isAcked: () => false });
  assert.equal(p.id, 'a');
  assert.deepEqual(p.slides.map(s => s.title), ['y']);
  assert.equal(pendingRelease(R, { role: 'executive', today: '2026-12-15', isAcked: id => id === 'a' }).id, 'b');
  assert.equal(pendingRelease(R, { role: 'executive', today: '2027-02-15', isAcked: () => false }), null);
});

test('releases appear in the acknowledgments view with their audience', () => {
  const [a] = releasesAsAnnouncements(R);
  assert.equal(a.id, 'whatsnew_a');
  assert.deepEqual(a.targets.roles.sort(), ['executive', 'manager']);
  assert.equal(a.forceAll, true);
});

test('shipped releases are well formed', () => {
  const ids = new Set();
  for (const r of WHATS_NEW) {
    assert.ok(!ids.has(r.id)); ids.add(r.id);
    assert.match(r.date, /^\d{4}-\d{2}-\d{2}$/);
    for (const s of r.slides) { assert.ok(s.title && s.text && s.art); assert.ok(Array.isArray(s.roles) && s.roles.length); }
  }
});

test('a slide tied to a switch waits until it is on; keep = no 30-day limit', () => {
  const rel = [{ id: 'd', title: 'D', date: '2026-01-01', keep: true, slides: [{ title: 't', text: 'x', roles: ['manager'], when: 'depositSlip', art: 'k' }] }];
  assert.equal(pendingRelease(rel, { role: 'manager', today: '2026-12-15', isAcked: () => false }), null);
  assert.equal(pendingRelease(rel, { role: 'manager', today: '2026-12-15', isAcked: () => false, flags: { depositSlip: true } }).id, 'd');
});
