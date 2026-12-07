// @ts-check
// src/pm-view.mjs — Property Management: the pure list logic behind the screen (filter, sort,
// totals, flags, date display). No fetches, no React; tested in pm-view.test.mjs.
// Dates are ISO 'YYYY-MM-DD' strings throughout and are never run through a local-time Date,
// so 2026-12-31 can't slip to the 30th in a US timezone.

const iso = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);

/** 'YYYY-MM-DD' → 'MM/DD/YYYY'; anything else → an em dash. */
export function fmtDate(v) {
  const d = iso(v);
  return d ? `${d.slice(5, 7)}/${d.slice(8, 10)}/${d.slice(0, 4)}` : '—';
}

const dayNumber = (d) => Math.round(Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / 86400000);
/** Whole days from `today` to `v` (negative = past); null when either is not a date. */
export function daysUntil(v, today) {
  const a = iso(v), b = iso(today);
  return a && b ? dayNumber(a) - dayNumber(b) : null;
}

/** Today as 'YYYY-MM-DD' in US Eastern time (the company's clock). */
export function todayIso(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

const num = (v) => (v === null || v === undefined || v === '' || Number.isNaN(Number(v)) ? null : Number(v));

/** What is wrong or worth noticing about a lease, as short codes. */
export function leaseFlags(lease, today) {
  const flags = [];
  const left = daysUntil(lease.expiration_date, today);
  if (lease.status === 'active' && left !== null && left < 0) flags.push('expired-but-active');
  if (Number(lease.doc_count || 0) === 0) flags.push('no-documents');
  if (!lease.verified_at) flags.push('unverified');
  const rent = num(lease.monthly_base_rent);
  // Missing square footage alone is not a placeholder: Occupier has none for over half the leases.
  if (rent === null || rent <= 1 || (lease.tags || []).some(t => /placeholder/i.test(t))) flags.push('placeholder');
  if (lease.status === 'active' && left !== null && left >= 0 && left <= 365) flags.push('expiring-soon');
  return flags;
}
export const FLAG_LABELS = {
  'expired-but-active': 'Past expiration',
  'no-documents': 'No documents',
  unverified: 'Not verified',
  placeholder: 'Placeholder data',
  'expiring-soon': 'Expires within a year',
};

const hay = (l) => [l.name, l.address, l.city, l.state, l.zip, l.lessor, l.lessee, l.pc_number, l.property_name, l.suite]
  .filter(Boolean).join(' ').toLowerCase();

/**
 * @param {object[]} leases
 * @param {{ q?: string, direction?: string, status?: string, verified?: boolean, expiringWithinDays?: number,
 *   ownership?: string, state?: string, landlord?: string, tag?: string, expFrom?: string, expTo?: string,
 *   rentMin?: number, rentMax?: number, hasDocs?: boolean, needsReview?: boolean, noticeWithinDays?: number }} f
 *   (the same shape pm-lib/views.mjs cleanFilters stores in a saved view, plus q)
 * @param {string} today
 */
export function filterLeases(leases, f = {}, today) {
  const words = String(f.q || '').toLowerCase().split(/\s+/).filter(Boolean);
  return (leases || []).filter((l) => {
    if (f.direction && l.direction !== f.direction) return false;
    if (f.status && l.status !== f.status) return false;
    if (f.verified === true && !l.verified_at) return false;
    if (f.verified === false && l.verified_at) return false;
    if (f.expiringWithinDays != null) {
      const left = daysUntil(l.expiration_date, today);
      if (left === null || left < 0 || left > f.expiringWithinDays) return false;
    }
    if (words.length) { const h = hay(l); if (!words.every(w => h.includes(w))) return false; }
    // Phase 3 filters. Each is skipped when it is not set.
    if (f.ownership && l.ownership !== f.ownership) return false;
    if (f.state && String(l.state || '').trim().toUpperCase() !== String(f.state).trim().toUpperCase()) return false;
    if (f.landlord && String(l.lessor || '').trim() !== f.landlord) return false;
    if (f.tag && !(l.tags || []).includes(f.tag)) return false;
    if (f.expFrom || f.expTo) {
      const exp = iso(l.expiration_date);
      if (!exp || (f.expFrom && exp < f.expFrom) || (f.expTo && exp > f.expTo)) return false;
    }
    if (f.rentMin != null || f.rentMax != null) {
      const rent = num(l.monthly_base_rent);
      if (rent === null || (f.rentMin != null && rent < f.rentMin) || (f.rentMax != null && rent > f.rentMax)) return false;
    }
    if (f.hasDocs === true && Number(l.doc_count || 0) === 0) return false;
    if (f.hasDocs === false && Number(l.doc_count || 0) > 0) return false;
    if (f.needsReview) { const flags = leaseFlags(l, today); if (!flags.includes('unverified') && !flags.includes('placeholder')) return false; }
    if (f.noticeWithinDays != null) {
      const left = daysUntil(l.next_notice, today);
      if (left === null || left < 0 || left > f.noticeWithinDays) return false;
    }
    return true;
  });
}

const NUMERIC = new Set(['monthly_base_rent', 'sqft', 'doc_count', 'security_deposit', 'days_left']);
/** Sorted copy. Empty values go last whichever way the sort runs. */
export function sortLeases(leases, key, dir = 'asc') {
  const sign = dir === 'desc' ? -1 : 1;
  const val = (l) => {
    const v = l[key];
    if (v === null || v === undefined || v === '') return null;
    return NUMERIC.has(key) ? num(v) : String(v).toLowerCase();
  };
  return [...(leases || [])].sort((a, b) => {
    const x = val(a), y = val(b);
    if (x === null && y === null) return 0;
    if (x === null) return 1;
    if (y === null) return -1;
    return (x < y ? -1 : x > y ? 1 : 0) * sign;
  });
}

/** Headline numbers. Expired, terminated and inactive leases are counted in nothing. */
export function totals(leases) {
  const t = { count: 0, payable: 0, receivable: 0, payableMonthly: 0, receivableMonthly: 0, sqft: 0 };
  for (const l of leases || []) {
    if (l.status === 'expired' || l.status === 'terminated' || l.status === 'inactive') continue;
    t.count++;
    const rent = num(l.monthly_base_rent) || 0;
    if (l.direction === 'receivable') { t.receivable++; t.receivableMonthly += rent; }
    else { t.payable++; t.payableMonthly += rent; }
    t.sqft += num(l.sqft) || 0;
  }
  t.payableMonthly = Math.round(t.payableMonthly * 100) / 100;
  t.receivableMonthly = Math.round(t.receivableMonthly * 100) / 100;
  return t;
}

/** The other party: the landlord on a lease we pay, the tenant on one that pays us. */
export const counterparty = (l) => (l.direction === 'receivable' ? l.lessee : l.lessor) || '';
export const sideLabel = (l) => (l.direction === 'receivable' ? 'Pays us' : 'We pay');

/** A moment in time (verified at, uploaded at…) as an Eastern-time date. fmtDate is for date-only values. */
export function fmtStamp(v) {
  const t = v ? new Date(v) : null;
  return t && !Number.isNaN(t.getTime()) ? t.toLocaleDateString('en-US', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }) : '—';
}

// ── Dates set automatically from a lease date ────────────────────────────────────────────────────
// The arithmetic is the server's own (netlify/functions/pm-lib/anchors.mjs, pure), so the date the
// editor shows before saving is the date the server will store.
export { ANCHOR_FIELDS, ANCHOR_LABELS, addDays, anchoredDeadline, deadlineField } from '../netlify/functions/pm-lib/anchors.mjs';

const ANCHOR_PHRASES = { expiration: 'the expiration date', commencement: 'the lease start date', rent_commencement: 'the rent start date', possession: 'the possession date' };
/** "270 days before the expiration date", "30 days after the lease start date", "on the possession date"; '' when there is no rule. */
export function anchorPhrase(anchor, offsetDays) {
  const what = ANCHOR_PHRASES[anchor];
  const n = Number(offsetDays);
  if (!what || offsetDays === null || offsetDays === undefined || offsetDays === '' || !Number.isInteger(n)) return '';
  if (n === 0) return `on ${what}`;
  return `${Math.abs(n)} day${Math.abs(n) === 1 ? '' : 's'} ${n < 0 ? 'before' : 'after'} ${what}`;
}

// ── Phase 3: preset views, filter choices, columns, map points ───────────────────────────────────
// The saved-view rules are the server's own (netlify/functions/pm-lib/views.mjs, pure), so a view the
// screen builds is a view the server accepts.
export { VIEW_COLUMNS, DEFAULT_COLUMNS, DEFAULT_SORT, MAX_VIEW_NAME, cleanView, cleanFilters, cleanViewName } from '../netlify/functions/pm-lib/views.mjs';
import { VIEW_COLUMNS } from '../netlify/functions/pm-lib/views.mjs';

/** One-click views. Picking one replaces the filters with exactly these. */
export const PRESETS = [
  { key: 'expiring', label: 'Expiring in 12 months', filters: { status: 'active', expiringWithinDays: 365 } },
  { key: 'notices', label: 'Notices due in 90 days', filters: { noticeWithinDays: 90 } },
  { key: 'pays-us', label: 'Leases that pay us', filters: { direction: 'receivable' } },
  { key: 'review', label: 'Needs review', filters: { needsReview: true } },
  { key: 'no-docs', label: 'No documents', filters: { hasDocs: false } },
];
// "Not verified" and "No documents" are filters in their own right, so false counts for those two.
const isSet = (k, v) => v !== undefined && v !== null && v !== '' && (v !== false || k === 'verified' || k === 'hasDocs');
const setKeys = (f) => Object.keys(f || {}).filter(k => isSet(k, f[k])).sort();
/** How many filters are switched on. */
export const activeFilterCount = (filters) => setKeys(filters).length;
/** The key of the preset whose filters are exactly the ones in force, or null. */
export function presetFor(filters) {
  const keys = setKeys(filters);
  const hit = PRESETS.find(p => { const want = setKeys(p.filters); return want.length === keys.length && want.every(k => p.filters[k] === filters[k]); });
  return hit ? hit.key : null;
}

const distinct = (list) => [...new Set(list.map(v => String(v ?? '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' }));
/** The choices each filter's drop-down offers: only values that are really on a lease. */
export function filterOptions(leases) {
  const all = leases || [];
  return {
    ownership: distinct(all.map(l => l.ownership)), status: distinct(all.map(l => l.status)),
    state: distinct(all.map(l => String(l.state || '').toUpperCase())), landlord: distinct(all.map(l => l.lessor)),
    tag: distinct(all.flatMap(l => l.tags || [])),
  };
}

// kind: text | money | number | date. `align: 'right'` for figures.
const COLUMN_INFO = {
  name: ['Lease', 'text'], property_name: ['Property', 'text'], address: ['Address', 'text'], city: ['City', 'text'], state: ['State', 'text'],
  zip: ['ZIP', 'text'], pc_number: ['Store number', 'text'], direction: ['Side', 'text'], ownership: ['Ownership', 'text'], status: ['Status', 'text'],
  counterparty: ['Landlord / tenant', 'text'], lessor: ['Landlord', 'text'], lessee: ['Tenant', 'text'],
  monthly_base_rent: ['Monthly rent', 'money'], security_deposit: ['Security deposit', 'money'], sqft: ['Square feet', 'number'],
  commencement_date: ['Lease start', 'date'], expiration_date: ['Expires', 'date'], next_date: ['Next date', 'date'],
  next_notice: ['Next notice deadline', 'date'], doc_count: ['Documents', 'number'], verified: ['Verified', 'text'], tags: ['Tags', 'text'], flags: ['Flags', 'text'],
};
/** Every column the lease list can show, in display order: { key, label, kind }. */
export const LEASE_COLUMNS = VIEW_COLUMNS.map(key => ({ key, label: COLUMN_INFO[key][0], kind: COLUMN_INFO[key][1] }));
const COLUMN_BY_KEY = Object.fromEntries(LEASE_COLUMNS.map(c => [c.key, c]));
export const columnLabel = (key) => COLUMN_BY_KEY[key]?.label || key;

/**
 * One cell of the list as plain data: a number for money and counts (null when empty), a
 * 'YYYY-MM-DD' string for dates (null when empty), text for everything else ('' when empty).
 */
export function columnValue(lease, key, today) {
  const l = lease || {};
  switch (key) {
    case 'address': return [l.address, l.city].filter(Boolean).join(', ');
    case 'direction': return sideLabel(l);
    case 'counterparty': return counterparty(l);
    case 'verified': return l.verified_at ? 'Yes' : 'No';
    case 'tags': return (l.tags || []).join(', ');
    case 'flags': return leaseFlags(l, today).map(f => FLAG_LABELS[f]).join(', ');
    default: {
      const kind = COLUMN_BY_KEY[key]?.kind;
      if (kind === 'money' || kind === 'number') return num(l[key]);
      if (kind === 'date') return iso(l[key]);
      return l[key] === null || l[key] === undefined ? '' : String(l[key]);
    }
  }
}

/** Sorted copy by any column, including the worked-out ones. Empty values go last whichever way the sort runs. */
export function sortByColumn(leases, key, dir = 'asc', today) {
  const sign = dir === 'desc' ? -1 : 1;
  const val = (l) => {
    const v = columnValue(l, key, today);
    if (v === null || v === '') return null;
    return typeof v === 'number' ? v : v.toLowerCase();
  };
  return [...(leases || [])].map(l => [val(l), l]).sort((a, b) => {
    const x = a[0], y = b[0];
    if (x === null && y === null) return 0;
    if (x === null) return 1;
    if (y === null) return -1;
    return (x < y ? -1 : x > y ? 1 : 0) * sign;
  }).map(x => x[1]);
}

const pcKey = (v) => String(v ?? '').replace(/\D/g, '');
const coord = (lat, lng) => {
  if (lat === null || lat === undefined || lat === '' || lng === null || lng === undefined || lng === '') return null;
  const a = Number(lat), b = Number(lng);
  return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a) <= 90 && Math.abs(b) <= 180 && !(a === 0 && b === 0) ? { lat: a, lng: b } : null;
};
/**
 * Where each lease goes on the map: the property's own latitude / longitude when it has one, else
 * the store's known location looked up by store number. Leases at one spot share one point.
 * @param {object[]} leases      list rows (property_id, pc_number, …)
 * @param {object[]} properties  pm_properties rows (id, lat, lng)
 * @param {Record<string, { lat: number, lng: number }>} storeCoords  store number → location
 * → { points: [{ lat, lng, leases: [...] }], missing: [...leases with no location] }
 */
export function leasePoints(leases, properties, storeCoords = {}) {
  const props = new Map((properties || []).map(p => [String(p.id), p]));
  const stores = new Map(Object.entries(storeCoords || {}).map(([pc, c]) => [pcKey(pc), c]));
  const byPlace = new Map(), missing = [];
  for (const l of leases || []) {
    const p = props.get(String(l.property_id));
    const store = pcKey(l.pc_number) ? stores.get(pcKey(l.pc_number)) : null;
    const at = (p && coord(p.lat, p.lng)) || (store && coord(store.lat, store.lng));
    if (!at) { missing.push(l); continue; }
    const key = `${at.lat.toFixed(5)},${at.lng.toFixed(5)}`;
    if (!byPlace.has(key)) byPlace.set(key, { lat: at.lat, lng: at.lng, leases: [] });
    byPlace.get(key).leases.push(l);
  }
  return { points: [...byPlace.values()], missing };
}
