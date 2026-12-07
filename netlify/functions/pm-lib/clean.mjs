// @ts-check
// Property Management: validate and normalize incoming payloads before they reach the DB.
//
// Every clean* takes whatever the client sent and returns { ok, value, problems }:
//   value    - a FULL record holding only known columns (absent fields are null or the column default),
//              so unknown keys can never reach SQL. Server-owned columns (id, created_at, updated_at,
//              updated_by, verified_at, verified_by, deleted_at) are never copied.
//   problems - field names, each at most once. A blank optional field is not a problem; a non-empty
//              value that cannot be parsed is.
// Pure: no I/O, no dependencies.

export const DIRECTIONS = ['payable', 'receivable'];
export const OWNERSHIPS = ['leased', 'owned', 'ground_lease', 'sublease'];
// 'inactive' = switched off by a person: kept on file, out of the totals, sends no alerts.
export const LEASE_STATUSES = ['active', 'committed', 'expired', 'terminated', 'inactive'];
export const DATE_STATUSES = ['open', 'acknowledged', 'exercised', 'declined', 'done'];
// Which lease date a critical date is counted from (pm-lib/anchors.mjs); 'none' = a fixed date.
export const DATE_ANCHORS = ['commencement', 'expiration', 'rent_commencement', 'possession', 'none'];
export const RENT_STEP_KINDS = ['base', 'abatement', 'option'];
export const RENT_STEP_SOURCES = ['occupier', 'ai', 'manual'];

const SHORT = 500;
const LONG = 20000;
const MAX_TAGS = 50;
const MAX_NUMERIC_14_2 = 1e12; // numeric(14,2) holds |x| < 10^12
const MAX_NUMERIC_12_2 = 1e10; // numeric(12,2)

/** 'YYYY-MM-DD' (optionally followed by a T... time), 'M/D/YYYY' or a Date → 'YYYY-MM-DD'; anything else → null. */
export function isoDate(s) {
  let y, m, d;
  if (s instanceof Date) {
    if (Number.isNaN(s.getTime())) return null;
    y = s.getUTCFullYear(); m = s.getUTCMonth() + 1; d = s.getUTCDate();
  } else if (typeof s === 'string') {
    const t = s.trim();
    let hit = /^(\d{4})-(\d{2})-(\d{2})(?:T[\d:.]+(?:Z|[+-]\d{2}:?\d{2})?)?$/.exec(t);
    if (hit) { y = +hit[1]; m = +hit[2]; d = +hit[3]; }
    else if ((hit = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(t))) { m = +hit[1]; d = +hit[2]; y = +hit[3]; }
    else return null;
  } else return null;
  // Round-trip through Date.UTC so 02/30, month 13, day 0 and the like are rejected.
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  if (y < 1000 || y > 9999) return null;
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function parseNumber(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string') return null;
  let t = v.trim().replace(/[$,\s]/g, '');
  let negative = false;
  const paren = /^\((.*)\)$/.exec(t); // accounting negative: (1,200.00)
  if (paren) { negative = true; t = paren[1]; }
  if (!/^-?(\d+(\.\d*)?|\.\d+)$/.test(t)) return null;
  const n = Number(t);
  if (!Number.isFinite(n)) return null;
  return negative ? -n : n;
}

/** Number or currency string → number rounded to cents; blank or unparseable → null. */
export function money(v) {
  const n = parseNumber(v);
  if (n === null) return null;
  // Shift by exponent rather than multiplying, so 10.005 rounds to 10.01 and not 10.
  let cents = Math.round(Number(`${Math.abs(n)}e2`));
  if (!Number.isFinite(cents)) cents = Math.round(Math.abs(n) * 100);
  const out = cents / 100;
  return n < 0 && out !== 0 ? -out : out;
}

const blank = (v) => v === undefined || v === null || (typeof v === 'string' && v.trim() === '');
const obj = (input) => (input && typeof input === 'object' && !Array.isArray(input) ? input : {});

function makeCtx(input) {
  const src = obj(input);
  const value = {};
  const problems = [];
  const bad = (field) => { if (!problems.includes(field)) problems.push(field); };
  const ctx = {
    src, value, problems, bad,
    str(field, { max = SHORT, required = false, upper = false, lower = false } = {}) {
      const raw = src[field];
      let out = null;
      if (typeof raw === 'string' || typeof raw === 'number') {
        let s = String(raw).trim();
        if (s.length > max) s = s.slice(0, max);
        if (upper) s = s.toUpperCase();
        if (lower) s = s.toLowerCase();
        out = s || null;
      } else if (!blank(raw)) bad(field);
      if (required && out === null) bad(field);
      value[field] = out;
    },
    date(field, { required = false } = {}) {
      const raw = src[field];
      let out = null;
      if (!blank(raw)) { out = isoDate(raw); if (out === null) bad(field); }
      else if (required) bad(field);
      value[field] = out;
    },
    money(field, { required = false, limit = MAX_NUMERIC_14_2 } = {}) {
      const raw = src[field];
      let out = null;
      if (!blank(raw)) {
        out = money(raw);
        if (out === null || Math.abs(out) >= limit) { out = null; bad(field); }
      } else if (required) bad(field);
      value[field] = out;
    },
    num(field, { min = -Infinity, max = Infinity } = {}) {
      const raw = src[field];
      let out = null;
      if (!blank(raw)) {
        out = parseNumber(raw);
        if (out === null || out < min || out > max) { out = null; bad(field); }
      }
      value[field] = out;
    },
    int(field, { required = false, min = -2147483648, max = 2147483647 } = {}) {
      const raw = src[field];
      let out = null;
      if (!blank(raw)) {
        const n = typeof raw === 'number' ? raw : (typeof raw === 'string' && /^-?\d+$/.test(raw.trim()) ? Number(raw.trim()) : NaN);
        if (Number.isSafeInteger(n) && n >= min && n <= max) out = n; else bad(field);
      } else if (required) bad(field);
      value[field] = out;
    },
    id(field, opts = {}) { ctx.int(field, { ...opts, min: 1, max: Number.MAX_SAFE_INTEGER }); },
    oneOf(field, allowed, { required = false, fallback = null } = {}) {
      const raw = src[field];
      let out = fallback;
      if (!blank(raw)) {
        const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
        if (allowed.includes(s)) out = s; else bad(field);
      } else if (required) bad(field);
      value[field] = out;
    },
    bool(field) {
      const raw = src[field];
      value[field] = raw === true || raw === 1 || raw === 'true' || raw === '1';
    },
    // b must not be earlier than a (only checked when both parsed).
    order(a, b) { if (value[a] && value[b] && value[b] < value[a]) bad(b); },
    done() { return { ok: problems.length === 0, value, problems }; },
  };
  return ctx;
}

function cleanTags(raw, bad) {
  if (blank(raw)) return [];
  if (!Array.isArray(raw)) { bad('tags'); return []; }
  const out = [];
  for (const t of raw) {
    if (typeof t !== 'string' && typeof t !== 'number') continue;
    const s = String(t).trim().slice(0, SHORT);
    if (s && !out.includes(s)) out.push(s);
  }
  if (out.length > MAX_TAGS) { bad('tags'); return out.slice(0, MAX_TAGS); }
  return out;
}

// custom is a flat bag of leftover fields (jsonb): string keys, primitive values, blanks dropped.
function cleanCustom(raw, bad) {
  if (blank(raw)) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) { bad('custom'); return {}; }
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    const key = k.trim().slice(0, SHORT);
    if (!key || blank(v)) continue;
    if (typeof v === 'string') out[key] = v.trim().slice(0, LONG);
    else if (typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) out[key] = v;
    else { bad('custom'); return {}; }
  }
  if (JSON.stringify(out).length > 5 * LONG) { bad('custom'); return {}; }
  return out;
}

export function cleanProperty(input) {
  const c = makeCtx(input);
  c.str('name', { required: true });
  c.str('address'); c.str('city'); c.str('state', { upper: true }); c.str('zip');
  c.num('lat', { min: -90, max: 90 });
  c.num('lng', { min: -180, max: 180 });
  c.str('pc_number');
  c.oneOf('ownership', OWNERSHIPS, { fallback: 'leased' });
  c.str('owner_entity');
  c.money('sqft', { limit: MAX_NUMERIC_12_2 });
  c.str('parcel_id');
  c.str('notes', { max: LONG });
  return c.done();
}

export function cleanLease(input) {
  const c = makeCtx(input);
  c.id('property_id', { required: true });
  c.str('name', { required: true });
  c.oneOf('direction', DIRECTIONS, { required: true });
  c.oneOf('status', LEASE_STATUSES, { fallback: 'active' });
  c.str('lessee'); c.str('lessor'); c.str('suite');
  c.money('sqft', { limit: MAX_NUMERIC_12_2 });
  c.str('space_type'); c.str('rent_structure'); c.str('term_type');
  c.date('execution_date'); c.date('possession_date'); c.date('commencement_date');
  c.date('rent_commencement_date'); c.date('expiration_date');
  c.money('monthly_base_rent'); c.money('security_deposit');
  c.str('description', { max: LONG });
  c.value.tags = cleanTags(c.src.tags, c.bad);
  c.value.custom = cleanCustom(c.src.custom, c.bad);
  c.id('parent_lease_id'); c.id('deal_id');
  c.str('occupier_id');
  c.order('commencement_date', 'expiration_date');
  return c.done();
}

export function cleanDate(input) {
  const c = makeCtx(input);
  c.id('lease_id'); c.id('property_id');
  // A date has to hang off a lease or a property, or nothing would ever show it.
  if (c.value.lease_id === null && c.value.property_id === null) c.bad('lease_id');
  c.str('type', { required: true });
  c.str('description', { max: LONG });
  c.oneOf('anchor', DATE_ANCHORS, { fallback: 'none' });
  c.int('offset_days', { min: -36500, max: 36500 });
  c.date('notice_start'); c.date('notice_end'); c.date('effective_date');
  if (!c.value.notice_start && !c.value.notice_end && !c.value.effective_date) c.bad('date');
  c.order('notice_start', 'notice_end');
  c.bool('manual_override');
  c.oneOf('status', DATE_STATUSES, { fallback: 'open' });
  c.str('next_steps');
  c.str('import_key');
  return c.done();
}

export function cleanContact(input) {
  const c = makeCtx(input);
  c.str('first_name'); c.str('last_name'); c.str('company'); c.str('job_title');
  c.str('email', { lower: true });
  if (c.value.email && !/^[^\s@]+@[^\s@]+$/.test(c.value.email)) c.bad('email');
  c.str('mobile_phone'); c.str('work_phone');
  c.str('address'); c.str('city'); c.str('state', { upper: true }); c.str('zip');
  c.str('import_key');
  // Something has to identify the contact; `name` stands for "first, last, company or email".
  if (!c.value.first_name && !c.value.last_name && !c.value.company && !c.src.email) c.bad('name');
  return c.done();
}

export function cleanRentStep(input) {
  const c = makeCtx(input);
  c.id('lease_id', { required: true });
  c.date('start_date', { required: true });
  c.date('end_date');
  c.money('monthly_amount', { required: true });
  c.oneOf('kind', RENT_STEP_KINDS, { fallback: 'base' });
  c.oneOf('source', RENT_STEP_SOURCES, { fallback: 'manual' });
  c.int('option_number', { min: 0, max: 1000 });
  c.order('start_date', 'end_date');
  return c.done();
}

// Not in the phase 1 plan's interface list; added so imported clauses get the same whitelist and limits.
export function cleanClause(input) {
  const c = makeCtx(input);
  c.id('lease_id', { required: true });
  c.str('type'); c.str('section'); c.str('title');
  c.str('body', { max: LONG, required: true });
  c.str('summary', { max: LONG });
  c.str('source_document'); c.str('page');
  c.str('import_key');
  return c.done();
}
