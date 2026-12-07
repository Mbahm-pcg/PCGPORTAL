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
 * @param {{ q?: string, direction?: string, status?: string, verified?: boolean, expiringWithinDays?: number }} f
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

/** Headline numbers. Expired and terminated leases are counted in nothing. */
export function totals(leases) {
  const t = { count: 0, payable: 0, receivable: 0, payableMonthly: 0, receivableMonthly: 0, sqft: 0 };
  for (const l of leases || []) {
    if (l.status === 'expired' || l.status === 'terminated') continue;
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
