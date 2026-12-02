import { test } from 'node:test';
import assert from 'node:assert/strict';
import { merge3 } from './cloud-merge.mjs';

test('lists with ids: both people keep their additions, edits and removals', () => {
  const base = [{ id: 1, t: 'a' }, { id: 2, t: 'b' }, { id: 3, t: 'c' }];
  const mine = [{ id: 1, t: 'A (mine)' }, { id: 3, t: 'c' }, { id: 4, t: 'mine new' }];       // edit 1, remove 2, add 4
  const theirs = [{ id: 1, t: 'a' }, { id: 2, t: 'b' }, { id: 3, t: 'C (theirs)' }, { id: 5, t: 'their new' }]; // edit 3, add 5
  assert.deepEqual(merge3(base, mine, theirs), [{ id: 1, t: 'A (mine)' }, { id: 3, t: 'C (theirs)' }, { id: 5, t: 'their new' }, { id: 4, t: 'mine new' }]);
});

test('two people chatting at once: no message lost', () => {
  const base = [{ id: 'm1', text: 'hi' }];
  const mine = [...base, { id: 'm2', text: 'from me' }];
  const theirs = [...base, { id: 'm3', text: 'from them' }];
  assert.deepEqual(merge3(base, mine, theirs).map(m => m.id), ['m1', 'm3', 'm2']);
});

test('email lists: set union of additions, my removals honoured', () => {
  assert.deepEqual(merge3(['a@x', 'b@x'], ['a@x', 'c@x'], ['a@x', 'b@x', 'd@x']), ['a@x', 'd@x', 'c@x']);
});

test('maps: per key — mine where I changed it, theirs elsewhere, my deletions kept', () => {
  const base = { a: 1, b: 2, c: 3 };
  const mine = { a: 10, c: 3, d: 4 };          // change a, delete b, add d
  const theirs = { a: 1, b: 2, c: 30, e: 5 };  // change c, add e
  assert.deepEqual(merge3(base, mine, theirs), { a: 10, c: 30, e: 5, d: 4 });
});

test('first save / nothing there / not combinable', () => {
  assert.deepEqual(merge3(null, [{ id: 1 }], [{ id: 2 }]), [{ id: 2 }, { id: 1 }]);
  assert.deepEqual(merge3([{ id: 1 }], [{ id: 1 }, { id: 2 }], null), [{ id: 1 }, { id: 2 }]);
  assert.equal(merge3([{ x: 1 }], [{ x: 2 }], [{ x: 3 }]), null); // objects without ids
  assert.equal(merge3('a', 'b', 'c'), null);
});
