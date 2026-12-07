// @ts-check
// Property Management: pm_history rows said in plain words, for the weekly digest's
// "What changed this week". Pure: no I/O, no dependencies. Tested in changes.test.mjs.
//
// A history row: { id, at, entity, entity_id, lease_id, action, before, after, user_name }
// plus, when the loader joined them in, lease_name and date_type (the type of the date it is about).

export const CHANGE_DAYS = 7;
export const MAX_CHANGE_LINES = 25;

const iso = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);
const dayNumber = (d) => Math.round(Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / 86400000);
const etDay = (at) => {
  const t = at ? new Date(at) : null;
  return t && !Number.isNaN(t.getTime())
    ? new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(t) : null;
};
const usDay = (v) => { const d = iso(v); return d ? `${d.slice(5, 7)}/${d.slice(8, 10)}/${d.slice(0, 4)}` : ''; };
const dollars = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? `${n < 0 ? '-' : ''}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : String(v);
};
const isBlank = (v) => v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length);
const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);
const short = (s, max = 80) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > max ? `${t.slice(0, max - 1)}…` : t; };

// What each stored field is called on the screen, and how its value reads.
const MONEY = new Set(['monthly_base_rent', 'security_deposit', 'monthly_amount']);
const DATES = new Set(['execution_date', 'possession_date', 'commencement_date', 'rent_commencement_date', 'expiration_date',
  'notice_start', 'notice_end', 'effective_date', 'start_date', 'end_date']);
// Long or structured values: say that it changed, not what it was.
const NO_VALUES = new Set(['description', 'notes', 'next_steps', 'custom', 'tags', 'body', 'summary', 'owner_user_ids', 'warning_tiers']);
// Bookkeeping that means nothing to a reader.
const HIDDEN = new Set(['import_key', 'occupier_id', 'property_id', 'lease_id', 'parent_lease_id', 'deal_id', 'lat', 'lng', 'manual_override', 'source']);
const LABELS = {
  name: 'name', status: 'status', direction: 'side', lessee: 'tenant', lessor: 'landlord', suite: 'suite', sqft: 'square feet',
  space_type: 'space type', rent_structure: 'rent structure', term_type: 'term type',
  execution_date: 'signing date', possession_date: 'possession date', commencement_date: 'lease start date',
  rent_commencement_date: 'rent start date', expiration_date: 'expiration date',
  monthly_base_rent: 'rent', security_deposit: 'security deposit', description: 'description', tags: 'tags', custom: 'other details',
  type: 'type', notice_start: 'notice opening date', notice_end: 'notice deadline', effective_date: 'effective date',
  next_steps: 'next steps', anchor: 'automatic date setting', offset_days: 'days before or after',
  start_date: 'start date', end_date: 'end date', monthly_amount: 'monthly amount', kind: 'kind', option_number: 'option number',
  first_name: 'first name', last_name: 'last name', company: 'company', job_title: 'job title', email: 'email',
  mobile_phone: 'mobile phone', work_phone: 'work phone', address: 'address', city: 'city', state: 'state', zip: 'zip',
  pc_number: 'store number', ownership: 'ownership', owner_entity: 'owner', parcel_id: 'parcel', notes: 'notes',
};
const VALUE_WORDS = {
  direction: { payable: 'we pay', receivable: 'pays us' },
  anchor: { none: 'a fixed date', expiration: 'the lease expiration', commencement: 'the lease start', rent_commencement: 'the rent start', possession: 'possession' },
};
const ANCHOR_WORDS = { expiration: 'expiration date', commencement: 'lease start date', rent_commencement: 'rent start date', possession: 'possession date' };

const label = (k) => LABELS[k] || k.replace(/_/g, ' ');
const say = (k, v) => (MONEY.has(k) ? dollars(v) : DATES.has(k) ? usDay(v) || String(v) : VALUE_WORDS[k]?.[v] || short(typeof v === 'object' ? JSON.stringify(v) : v, 60));

/** One changed field in words: "Rent changed from $4,000.00 to $4,250.00". */
export function fieldChange(key, before, after) {
  const name = cap(label(key));
  if (NO_VALUES.has(key)) return `${name} changed`;
  if (isBlank(before) && isBlank(after)) return null;
  if (isBlank(before)) return `${name} set to ${say(key, after)}`;
  if (isBlank(after)) return `${name} cleared (was ${say(key, before)})`;
  return `${name} changed from ${say(key, before)} to ${say(key, after)}`;
}

const personName = (c) => [c?.first_name, c?.last_name].filter(Boolean).join(' ') || c?.company || '';
const who = (h) => (h?.user_name ? ` by ${h.user_name}` : '');
const tierWords = (v) => (Array.isArray(v) && v.length ? v.join(', ') + ' days before' : 'the standard days');

/**
 * One history row → the lines it reads as. [] = nothing worth telling (import noise, a document
 * being opened, bookkeeping fields).
 * @returns {string[]}
 */
export function describeChange(h) {
  if (!h || h.action === 'import' || h.entity === 'import') return [];
  const b = h.before || {}, a = h.after || {};
  const dateName = h.date_type || a.type || 'A date';
  const prefix = h.entity === 'date' ? `${dateName}: ` : h.entity === 'rent_step' ? 'Rent schedule: ' : h.entity === 'contact' ? 'Contact: '
    : h.entity === 'property' ? 'Property: ' : '';
  const joined = (line) => (prefix ? prefix + line.charAt(0).toLowerCase() + line.slice(1) : line);

  if (h.action === 'update') {
    const lines = [];
    for (const k of Object.keys(a)) {
      if (k === 'verified') { if (a.verified === false) lines.push('No longer marked verified, because the terms changed'); continue; }
      if (HIDDEN.has(k)) continue;
      const line = fieldChange(k, b[k], a[k]);
      if (line) lines.push(joined(line));
    }
    return lines;
  }
  if (h.entity === 'lease') {
    if (h.action === 'create') return ['Lease added'];
    if (h.action === 'verify') return [`Marked verified${who(h)}`];
    if (h.action === 'unverify') return [`Marked not verified${who(h)}`];
  }
  if (h.entity === 'date') {
    if (h.action === 'create') return [`Date added: ${a.type || dateName}`];
    if (h.action === 'acknowledge') return [`${dateName}: acknowledged${who(h)}`];
    if (h.action === 'unacknowledge') return [`${dateName}: acknowledgement undone${who(h)}`];
    if (h.action === 'owners') return [`${dateName}: alert owners changed`];
    if (h.action === 'tiers') return [`${dateName}: warnings changed to ${tierWords(a.warning_tiers)}`];
    if (h.action === 'recompute') {
      const field = Object.keys(a).find(k => DATES.has(k));
      const why = ANCHOR_WORDS[a.anchor] ? `, because the ${ANCHOR_WORDS[a.anchor]} changed` : '';
      return field ? [`${dateName}: ${label(field)} moved automatically from ${usDay(b[field]) || 'blank'} to ${usDay(a[field])}${why}`] : [];
    }
  }
  if (h.entity === 'rent_step' && h.action === 'create') return [`Rent period added: ${dollars(a.monthly_amount)} a month from ${usDay(a.start_date)}`];
  if (h.entity === 'document') return h.action === 'upload' ? [`Document added${a.name ? `: ${short(a.name)}` : ''}`] : [];
  if (h.entity === 'note' && h.action === 'create') return ['Note added'];
  if (h.entity === 'contact') {
    if (h.action === 'create') return [`Contact added${personName(a) ? `: ${short(personName(a))}` : ''}`];
    if (h.action === 'link') return [`Contact linked as ${String(a.role || 'contact').replace(/_/g, ' ')}`];
  }
  if (h.entity === 'property' && h.action === 'create') return [`Property added${a.name ? `: ${short(a.name)}` : ''}`];
  if (h.entity === 'settings') {
    if (h.action === 'alert-owners') return ['Default alert owners changed'];
    if (h.action === 'alert-tiers') return ['Standard warning days changed'];
    if (h.action === 'my-alert-tiers') return [`Personal warning days changed${who(h)}`];
    return [];
  }
  return [];
}

/**
 * The last 7 days of history, grouped per lease (most recently changed first), capped at `max` lines.
 * @param {object[]} history  pm_history rows, any order
 * @param {string} today      ISO day, US Eastern
 * @returns {{ groups: { lease_id: any, lease_name: string, lines: string[] }[], total: number, shown: number, more: number }}
 */
export function weekChanges(history, today, max = MAX_CHANGE_LINES) {
  const end = iso(today);
  const recent = (history || []).filter(h => {
    const day = etDay(h?.at);
    if (!end || !day) return false;
    const ago = dayNumber(end) - dayNumber(day);
    return ago >= 0 && ago < CHANGE_DAYS;
  }).sort((x, y) => String(y.at).localeCompare(String(x.at)) || Number(y.id || 0) - Number(x.id || 0));

  const groups = new Map();
  let total = 0;
  for (const h of recent) {
    const lines = describeChange(h);
    if (!lines.length) continue;
    const key = h.lease_id == null ? 'none' : String(h.lease_id);
    if (!groups.has(key)) groups.set(key, { lease_id: h.lease_id ?? null, lease_name: h.lease_id == null ? 'Not tied to one lease' : (h.lease_name || `Lease ${h.lease_id}`), lines: [] });
    const g = groups.get(key);
    for (const line of lines) { if (!g.lines.includes(line)) { g.lines.push(line); total++; } }
  }
  // Cap across the whole list, keeping whole groups in order until the room runs out.
  const out = [];
  let shown = 0;
  // Leases first; changes that belong to no one lease (settings) go last.
  const ordered = [...groups.entries()].sort(([a], [b]) => (a === 'none') - (b === 'none')).map(([, g]) => g);
  for (const g of ordered) {
    if (shown >= max) break;
    const lines = g.lines.slice(0, max - shown);
    shown += lines.length;
    out.push({ ...g, lines });
  }
  return { groups: out, total, shown, more: total - shown };
}
