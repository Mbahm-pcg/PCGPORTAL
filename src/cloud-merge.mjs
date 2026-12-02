// @ts-check
// src/cloud-merge.mjs — combine two people's edits to the same shared list (v23.46, user 2026-12-02).
// Pure; tested in src/cloud-merge.test.mjs. Used by cloudSave in app.jsx when storage.mjs says "someone
// else saved this since you loaded it" (409): instead of one person's whole list replacing the other's,
// MY changes (what I changed since I loaded `base`) are applied on top of THEIR latest copy.
//
//   list of objects with an `id`   → by id: my added / edited items replace or join theirs, my removed
//                                    ones are removed; everything else stays as they have it
//   list of plain values (emails)  → as a set: my added ones join, my removed ones go
//   plain object (a map)           → by key, the same way; a value I didn't touch stays theirs
//   anything else                  → can't be combined → null (the caller keeps today's behaviour)

/** @type {(a: any, b: any) => boolean} */
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
/** @type {(v: any) => boolean} */
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
/** @type {(v: any) => boolean} */
const isPrim = (v) => v === null || ['string', 'number', 'boolean'].includes(typeof v);
/** @type {(arr: any) => boolean} */
const hasIds = (arr) => Array.isArray(arr) && arr.every(x => isObj(x) && x.id != null);

/**
 * @param {any} base   what this page last loaded / saved
 * @param {any} mine   what this page wants to save now
 * @param {any} theirs what the server has now (someone else's save)
 * @returns {any|null} the combined value, or null when it can't be combined
 */
export function merge3(base, mine, theirs) {
  if (theirs == null) return mine;            // nothing there any more → mine
  if (base == null) base = Array.isArray(mine) ? [] : isObj(mine) ? {} : base;

  if (Array.isArray(mine) && Array.isArray(theirs) && Array.isArray(base)) {
    if (hasIds(mine) && hasIds(theirs) && hasIds(base)) {
      const b = new Map(base.map(x => [String(x.id), x]));
      const m = new Map(mine.map(x => [String(x.id), x]));
      const removed = new Set([...b.keys()].filter(id => !m.has(id)));
      const changed = mine.filter(x => !b.has(String(x.id)) || !same(b.get(String(x.id)), x));
      const out = theirs.filter(x => !removed.has(String(x.id)));
      const at = new Map(out.map((x, i) => [String(x.id), i]));
      for (const x of changed) {
        const i = at.get(String(x.id));
        if (i != null) out[i] = x; else { at.set(String(x.id), out.length); out.push(x); }
      }
      return out;
    }
    if (mine.every(isPrim) && theirs.every(isPrim) && base.every(isPrim)) {
      /** @type {(v: any) => string} */
      const key = (v) => JSON.stringify(v);
      const bs = new Set(base.map(key)), ms = new Set(mine.map(key));
      const removed = new Set([...bs].filter(k => !ms.has(k)));
      const out = theirs.filter(v => !removed.has(key(v)));
      const have = new Set(out.map(key));
      for (const v of mine) if (!bs.has(key(v)) && !have.has(key(v))) { out.push(v); have.add(key(v)); }
      return out;
    }
    return null;
  }

  if (isObj(mine) && isObj(theirs) && isObj(base)) {
    const out = { ...theirs };
    for (const k of Object.keys(base)) if (!(k in mine)) delete out[k];               // I removed it
    for (const k of Object.keys(mine)) if (!(k in base) || !same(base[k], mine[k])) out[k] = mine[k]; // I added / changed it
    return out;
  }
  return null;
}
