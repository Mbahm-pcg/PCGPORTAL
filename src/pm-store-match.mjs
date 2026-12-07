// src/pm-store-match.mjs — which Property Management leases belong to a store on the Locations page.
// Pure. A lease matches when its property carries the store's number (pc_number); failing that, when
// the street number and ZIP agree and the street name does not disagree. Address matching is a
// convenience for the link only: nothing is written from it.

const digits = (v) => String(v ?? '').replace(/\D/g, '');
const zip5 = (v) => digits(v).slice(0, 5);
/** Leading street number: "9367-75 Sample Blvd" → "9367". */
export const streetNumber = (addr) => (String(addr ?? '').trim().match(/^(\d+)/) || [])[1] || '';
const FILLER = new Set(['n', 's', 'e', 'w', 'north', 'south', 'east', 'west', 'st', 'street', 'ave', 'avenue', 'rd', 'road',
  'blvd', 'boulevard', 'pike', 'hwy', 'highway', 'dr', 'drive', 'ln', 'lane', 'rt', 'rte', 'route', 'us', 'pa', 'the']);
/** First meaningful word of the street name: "2654 South 18th St" → "18th". */
export function streetWord(addr) {
  const words = String(addr ?? '').toLowerCase().replace(/^\s*\d+(-\d+)?\s*/, '').replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(Boolean);
  return words.find(w => !FILLER.has(w)) || '';
}

export function sameAddress(a, b) {
  const na = streetNumber(a?.address), nb = streetNumber(b?.address);
  if (!na || na !== nb) return false;
  const za = zip5(a?.zip), zb = zip5(b?.zip);
  if (za && zb ? za !== zb : String(a?.city || '').trim().toLowerCase() !== String(b?.city || '').trim().toLowerCase()) return false;
  const wa = streetWord(a?.address), wb = streetWord(b?.address);
  return !wa || !wb || wa === wb;
}

const ORDER = { active: 0, committed: 1, expired: 2, terminated: 3, inactive: 4 };
/**
 * @param {{ pc?: string|number, address?: string, city?: string, zip?: string }} store
 * @param {object[]} leases rows from pm.mjs `list` (they carry the property's address and pc_number)
 * @returns {object[]} the store's leases, live ones first
 */
export function leasesForStore(store, leases) {
  const pc = digits(store?.pc);
  const all = (leases || []).filter(l => l && !l.deleted_at);
  let hit = pc ? all.filter(l => digits(l.pc_number) === pc) : [];
  if (!hit.length) hit = all.filter(l => !digits(l.pc_number) && sameAddress(store, l));
  return hit.sort((a, b) => (ORDER[a.status] ?? 9) - (ORDER[b.status] ?? 9) || String(a.name).localeCompare(String(b.name)));
}
