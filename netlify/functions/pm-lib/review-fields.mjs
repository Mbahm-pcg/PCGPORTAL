// @ts-check
// Property Management · AI lease review: every term the review looks for, the shape the model must
// answer in, and the check that everything it sends back is in that shape before any of it is stored.
// Pure: no I/O. Used by the server and (for labels) by the review screen.
import { isoDate, money, RENT_STEP_KINDS } from './clean.mjs';

export const GROUPS = [
  ['parties', 'Parties'], ['premises', 'Premises'], ['term', 'Term dates'], ['rent', 'Rent'],
  ['options', 'Renewal options'], ['charges', 'CAM, taxes and insurance charges'], ['use', 'Use and restrictions'],
  ['assignment', 'Assignment and franchisor rights'], ['maintenance', 'Who maintains what'],
  ['insurance', 'Insurance the tenant must carry'], ['default', 'Default, holdover and surrender'],
  ['rights', 'Options to buy and other rights'], ['site', 'Signs and drive-thru'], ['ownership', 'Deeds and loans'],
];

// to:     where an approved value is written
//           lease:<column> / property:<column>  a column of the record (through the normal save and its rules)
//           clause                              a row on the Clauses tab
//           date:<type>                         a row on the Dates tab
// manual: true = can only ever be approved one at a time, never by "approve all" (dates and money).
const F = (key, group, label, type, to, ask) => ({ key, group, label, type, to, ask, manual: type === 'date' || type === 'money' });
export const FIELDS = [
  F('lessor', 'parties', 'Landlord (lessor)', 'text', 'lease:lessor', 'Full legal name of the landlord as it stands after the latest document.'),
  F('lessee', 'parties', 'Tenant (lessee)', 'text', 'lease:lessee', 'Full legal name of the tenant as it stands after the latest document.'),
  F('guarantor', 'parties', 'Guarantor', 'text', 'clause', 'Name of each person or company that guarantees the tenant\'s obligations.'),
  F('guaranty_terms', 'parties', 'Guaranty terms', 'text', 'clause', 'What the guaranty covers: amount or cap, how long it lasts, any burn-off or release.'),
  F('premises', 'premises', 'Premises', 'text', 'clause', 'How the leased premises are described: address, unit, pad or parcel, and what is included.'),
  F('suite', 'premises', 'Suite / unit', 'text', 'lease:suite', 'Suite or unit number, if there is one.'),
  F('sqft', 'premises', 'Square feet', 'number', 'lease:sqft', 'Size of the premises in square feet, as a number.'),
  F('execution_date', 'term', 'Signed', 'date', 'lease:execution_date', 'Date the original lease was signed or made effective.'),
  F('possession_date', 'term', 'Possession', 'date', 'lease:possession_date', 'Date the tenant takes possession or the premises are delivered.'),
  F('commencement_date', 'term', 'Lease start', 'date', 'lease:commencement_date', 'Commencement date of the term. Only when a document states the actual date; a formula with no date is null.'),
  F('rent_commencement_date', 'term', 'Rent start', 'date', 'lease:rent_commencement_date', 'Date rent starts. Only when a document states the actual date.'),
  F('expiration_date', 'term', 'Expiration', 'date', 'lease:expiration_date', 'Date the current term ends, after every extension that has already been exercised or agreed in a document.'),
  F('initial_term', 'term', 'Length of the term', 'text', 'clause', 'Length of the initial term in the lease\'s own words, for example "ten lease years".'),
  F('monthly_base_rent', 'rent', 'Monthly base rent', 'money', 'lease:monthly_base_rent', 'Base rent per month in the first rent period. If only a yearly figure is stated, divide it by 12, quote the yearly figure and mark confidence medium.'),
  F('escalation', 'rent', 'How rent goes up', 'text', 'clause', 'Kind of increase (fixed step, percent, CPI, fair market value) with the amounts and timing.'),
  F('percentage_rent', 'rent', 'Percentage rent', 'text', 'clause', 'Percentage, breakpoint, what counts as gross sales, and reporting duties.'),
  F('security_deposit', 'rent', 'Security deposit', 'money', 'lease:security_deposit', 'Amount of the security deposit.'),
  F('cam_terms', 'charges', 'CAM / operating expenses', 'text', 'clause', 'What the tenant pays toward common area or operating costs and how the share is worked out.'),
  F('cam_cap', 'charges', 'CAM cap', 'text', 'clause', 'Any cap or limit on yearly increases in those costs, and what is excluded from the cap.'),
  F('tax_terms', 'charges', 'Real estate taxes', 'text', 'clause', 'Who pays real estate taxes, the tenant\'s share, and any cap or base year.'),
  F('insurance_charge_terms', 'charges', 'Landlord\'s insurance charge', 'text', 'clause', 'What the tenant pays toward the landlord\'s insurance.'),
  F('audit_rights', 'charges', 'Audit window', 'text', 'clause', 'The tenant\'s right to audit charges: how long after a statement, and who pays for the audit.'),
  F('permitted_use', 'use', 'Permitted use', 'text', 'clause', 'What the premises may be used for.'),
  F('exclusive_use', 'use', 'Exclusive use', 'text', 'clause', 'Any promise that the landlord will not lease nearby space to a competing use.'),
  F('radius_restriction', 'use', 'Radius restriction', 'text', 'clause', 'Any limit on the tenant opening another location within a distance.'),
  F('co_tenancy', 'use', 'Co-tenancy', 'text', 'clause', 'Rights that depend on other tenants being open, and the remedy.'),
  F('go_dark', 'use', 'Go-dark / continuous operation', 'text', 'clause', 'Whether the tenant must stay open, may close, and what the landlord can do if it closes.'),
  F('assignment_subletting', 'assignment', 'Assignment and subletting', 'text', 'clause', 'Whether consent is needed, the standard for consent, permitted transfers, recapture, and release.'),
  F('franchisor_rights', 'assignment', 'Franchisor rights', 'text', 'clause', 'Rights given to a franchisor: notice of default, right to cure, right to take an assignment.'),
  F('maintenance_hvac', 'maintenance', 'HVAC', 'text', 'clause', 'Who maintains, repairs and replaces heating and cooling equipment.'),
  F('maintenance_roof', 'maintenance', 'Roof', 'text', 'clause', 'Who maintains, repairs and replaces the roof.'),
  F('maintenance_structure', 'maintenance', 'Structure', 'text', 'clause', 'Who is responsible for the structure, foundation and exterior walls.'),
  F('maintenance_lot', 'maintenance', 'Parking lot', 'text', 'clause', 'Who maintains and repaves the parking lot, drive lanes and landscaping, and who clears snow.'),
  F('insurance_requirements', 'insurance', 'Insurance requirements', 'text', 'clause', 'Coverage the tenant must carry, with limits, and who must be named as additional insured.'),
  F('default_cure', 'default', 'Default and cure periods', 'text', 'clause', 'What counts as a default and how many days the tenant has to cure, for money and for other defaults.'),
  F('holdover', 'default', 'Holdover', 'text', 'clause', 'Rent and terms if the tenant stays after the term ends.'),
  F('surrender', 'default', 'Surrender', 'text', 'clause', 'Condition the premises must be returned in, and what must be removed.'),
  F('relocation', 'rights', 'Relocation', 'text', 'clause', 'Any right of the landlord to move the tenant.'),
  F('rofr', 'rights', 'Right of first refusal', 'text', 'clause', 'Any right of first refusal: on what, and how long the tenant has to respond.'),
  F('rofo', 'rights', 'Right of first offer', 'text', 'clause', 'Any right of first offer: on what, and how long the tenant has to respond.'),
  F('purchase_option', 'rights', 'Purchase option', 'text', 'clause', 'Any option to buy the property: price, when it can be used, and how notice is given.'),
  F('signage', 'site', 'Signage', 'text', 'clause', 'Sign rights: building, pylon or monument signs, and approvals needed.'),
  F('drive_thru', 'site', 'Drive-thru', 'text', 'clause', 'Drive-thru rights, lanes, stacking and any limits on them.'),
  F('property_owner', 'ownership', 'Owner of the property', 'text', 'property:owner_entity', 'From a deed: the current owner (grantee).'),
  F('parcel_id', 'ownership', 'Parcel number', 'text', 'property:parcel_id', 'From a deed or loan document: the tax parcel number.'),
  F('lender', 'ownership', 'Lender', 'text', 'clause', 'From a loan document: the lender.'),
  F('loan_maturity_date', 'ownership', 'Loan maturity', 'date', 'date:Loan maturity', 'From a loan document: the maturity date.'),
  F('loan_covenants', 'ownership', 'Loan covenants', 'text', 'clause', 'From a loan document: the covenants the borrower must keep (financial ratios, reporting, limits on transfers or leases).'),
];
/** The two kinds of term that come back as lists. Always approved one at a time. */
export const LIST_FIELDS = {
  rent_step: { key: 'rent_step', group: 'rent', label: 'Rent period', type: 'rent_step', to: 'rent_step', manual: true },
  renewal_option: { key: 'renewal_option', group: 'options', label: 'Renewal option', type: 'renewal_option', to: 'renewal_option', manual: true },
};
const BY_KEY = new Map([...FIELDS, ...Object.values(LIST_FIELDS)].map(f => [f.key, f]));
/** @returns the definition of a field, or null for a name we do not know. */
export const fieldDef = (key) => (typeof key === 'string' && BY_KEY.get(key)) || null;
export const groupLabel = (group) => (GROUPS.find(g => g[0] === group) || [])[1] || group;

export const CONFIDENCES = ['high', 'medium', 'low'];
export const DOC_KINDS = ['lease', 'amendment', 'assignment', 'estoppel', 'guaranty', 'memorandum', 'deed', 'loan', 'letter', 'other'];
const MAX_VALUE = 5000, MAX_QUOTE = 2000, MAX_ITEMS = 400, MAX_PAGE = 5000;

// ── The answer format sent to the API (structured output) ───────────────────────────────────────
const orNull = (type, extra = {}) => ({ anyOf: [{ type, ...extra }, { type: 'null' }] });
const EVIDENCE = {
  doc: { type: 'integer', description: 'Number of the document in this request the value comes from (1 = the first PDF). 0 when value is null.' },
  page: { type: 'integer', description: 'Page of that PDF file, counting its first page as 1. Not the page number printed on the page. 0 when value is null.' },
  quote: { type: 'string', description: 'Words copied exactly from that page that state the value. At most about 40 words. Empty when value is null.' },
  confidence: { type: 'string', enum: CONFIDENCES },
  superseded: { type: 'boolean', description: 'true when a later document replaces this value.' },
};
const EVIDENCE_KEYS = Object.keys(EVIDENCE);
const object = (properties) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });

/** JSON Schema for the model's answer. Every object is closed and every property required. */
export function extractionSchema() {
  return object({
    documents: { type: 'array', items: object({
      doc: { type: 'integer' },
      kind: { type: 'string', enum: DOC_KINDS },
      execution_date: orNull('string', { description: 'YYYY-MM-DD the document was signed or dated, or null if it does not say.' }),
    }) },
    fields: { type: 'array', items: object({
      field: { type: 'string', enum: FIELDS.map(f => f.key) },
      value: orNull('string', { description: 'The value, or null when the documents do not state it. Dates as YYYY-MM-DD. Money and sizes as a plain number such as 12500.00.' }),
      ...EVIDENCE,
    }) },
    rent_steps: { type: 'array', items: object({
      start_date: { type: 'string', description: 'YYYY-MM-DD' },
      end_date: orNull('string', { description: 'YYYY-MM-DD' }),
      monthly_amount: { type: 'number' },
      kind: { type: 'string', enum: RENT_STEP_KINDS },
      option_number: orNull('integer'),
      ...EVIDENCE,
    }) },
    renewal_options: { type: 'array', items: object({
      option_number: { type: 'integer' },
      term_months: orNull('integer'),
      notice_start: orNull('string', { description: 'YYYY-MM-DD, earliest day notice may be given' }),
      notice_end: orNull('string', { description: 'YYYY-MM-DD, last day notice may be given' }),
      notice_method: orNull('string'),
      rent_terms: orNull('string'),
      ...EVIDENCE,
    }) },
  });
}

// ── Checking what came back ─────────────────────────────────────────────────────────────────────
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v, max = MAX_VALUE) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
const int = (v, min, max) => (Number.isInteger(v) && v >= min && v <= max ? v : null);
const amount = (v) => { const n = typeof v === 'number' || typeof v === 'string' ? money(v) : null; return n !== null && n >= 0 && n < 1e12 ? n : null; };

/**
 * One value of a single-value field, as the model or a person typed it → the typed value.
 * @returns {{ ok: true, value: string|number } | { ok: false }}
 */
export function parseFieldValue(def, raw) {
  if (!def) return { ok: false };
  let value = null;
  if (def.type === 'date') value = typeof raw === 'string' ? isoDate(raw) : null;
  else if (def.type === 'money' || def.type === 'number') value = amount(raw);
  else if (def.type === 'text') value = typeof raw === 'number' && Number.isFinite(raw) ? String(raw) : text(raw);
  return value === null ? { ok: false } : { ok: true, value };
}

const dateOrNull = (v) => (v === null || v === undefined || v === '' ? { ok: true, value: null } : (typeof v === 'string' && isoDate(v) ? { ok: true, value: isoDate(v) } : { ok: false }));
/** A rent period, from the model or from a person's edit. */
export function parseRentStep(raw) {
  if (!isObj(raw)) return { ok: false, problem: 'not an object' };
  const start = typeof raw.start_date === 'string' ? isoDate(raw.start_date) : null;
  const end = dateOrNull(raw.end_date);
  const monthly = amount(raw.monthly_amount);
  const kind = typeof raw.kind === 'string' && RENT_STEP_KINDS.includes(raw.kind) ? raw.kind : null;
  const optRaw = raw.option_number === '' ? null : raw.option_number;
  const opt = optRaw === null || optRaw === undefined ? null : int(Number(optRaw), 0, 1000);
  if (!start) return { ok: false, problem: 'start_date' };
  if (!end.ok || (end.value && end.value < start)) return { ok: false, problem: 'end_date' };
  if (monthly === null) return { ok: false, problem: 'monthly_amount' };
  if (!kind) return { ok: false, problem: 'kind' };
  if (optRaw !== null && optRaw !== undefined && opt === null) return { ok: false, problem: 'option_number' };
  return { ok: true, value: { start_date: start, end_date: end.value, monthly_amount: monthly, kind, option_number: opt } };
}
/** A renewal option, from the model or from a person's edit. */
export function parseRenewalOption(raw) {
  if (!isObj(raw)) return { ok: false, problem: 'not an object' };
  const n = int(Number(raw.option_number), 1, 50);
  if (n === null || (typeof raw.option_number !== 'number' && !/^\d+$/.test(String(raw.option_number)))) return { ok: false, problem: 'option_number' };
  const months = raw.term_months === null || raw.term_months === undefined || raw.term_months === '' ? null : int(Number(raw.term_months), 1, 1200);
  if (months === null && !(raw.term_months === null || raw.term_months === undefined || raw.term_months === '')) return { ok: false, problem: 'term_months' };
  const ns = dateOrNull(raw.notice_start), ne = dateOrNull(raw.notice_end);
  if (!ns.ok) return { ok: false, problem: 'notice_start' };
  if (!ne.ok || (ns.value && ne.value && ne.value < ns.value)) return { ok: false, problem: 'notice_end' };
  for (const k of ['notice_method', 'rent_terms']) if (raw[k] !== null && raw[k] !== undefined && typeof raw[k] !== 'string') return { ok: false, problem: k };
  return { ok: true, value: { option_number: n, term_months: months, notice_start: ns.value, notice_end: ne.value, notice_method: text(raw.notice_method), rent_terms: text(raw.rent_terms) } };
}

// Where a value came from. Types are checked exactly: "3" is not a page number and "yes" is not true.
function parseEvidence(raw, docCount) {
  const doc = int(raw.doc, 1, docCount);
  if (doc === null) return { problem: 'doc' };
  const page = int(raw.page, 1, MAX_PAGE);
  if (page === null) return { problem: 'page' };
  if (typeof raw.quote !== 'string') return { problem: 'quote' };
  if (!CONFIDENCES.includes(raw.confidence)) return { problem: 'confidence' };
  if (typeof raw.superseded !== 'boolean') return { problem: 'superseded' };
  return { value: { doc, page, quote: raw.quote.trim().slice(0, MAX_QUOTE), confidence: raw.confidence, superseded: raw.superseded } };
}
const extraKeys = (raw, allowed) => Object.keys(raw).filter(k => !allowed.includes(k));

/**
 * Check a whole answer. Nothing outside the known shape survives: unknown keys are dropped, an item
 * that names an unknown field or has a wrong type is rejected (and counted), and an answer that is
 * not the expected object at all fails the run.
 * @param {unknown} raw  the parsed JSON the model returned
 * @param {{ docCount: number }} opts  how many PDFs were in the request
 */
export function validateExtraction(raw, { docCount }) {
  if (!isObj(raw)) return { ok: false, error: 'The answer was not in the expected format.' };
  const lists = ['documents', 'fields', 'rent_steps', 'renewal_options'];
  for (const k of lists) {
    if (!Array.isArray(raw[k])) return { ok: false, error: `The answer was not in the expected format (${k} is missing).` };
    if (raw[k].length > MAX_ITEMS) return { ok: false, error: `The answer was not in the expected format (${k} is too long).` };
  }
  const out = { ok: true, documents: [], fields: [], rent_steps: [], renewal_options: [], not_stated: [], rejected: [], dropped_keys: extraKeys(raw, lists).length };
  const reject = (where, reason) => out.rejected.push({ where: String(where).slice(0, 80), reason });
  const drop = (item, allowed) => { out.dropped_keys += extraKeys(item, allowed).length; };

  raw.documents.forEach((d, i) => {
    if (!isObj(d)) return reject(`documents[${i}]`, 'not an object');
    const doc = int(d.doc, 1, docCount);
    if (doc === null) return reject(`documents[${i}]`, 'doc');
    drop(d, ['doc', 'kind', 'execution_date']);
    out.documents.push({ doc, kind: DOC_KINDS.includes(d.kind) ? d.kind : 'other', execution_date: typeof d.execution_date === 'string' ? isoDate(d.execution_date) : null });
  });

  raw.fields.forEach((x, i) => {
    if (!isObj(x)) return reject(`fields[${i}]`, 'not an object');
    const def = fieldDef(x.field);
    if (!def || !FIELDS.includes(def)) return reject(`fields[${i}]`, 'unknown field');
    drop(x, ['field', 'value', ...EVIDENCE_KEYS]);
    if (x.value === null) { if (!out.not_stated.includes(def.key)) out.not_stated.push(def.key); return; }
    if (typeof x.value !== 'string') return reject(def.key, 'value');
    const v = parseFieldValue(def, x.value);
    if (!v.ok) return reject(def.key, 'value');
    const ev = parseEvidence(x, docCount);
    if (ev.problem) return reject(def.key, ev.problem);
    out.fields.push({ field: def.key, value: v.value, ...ev.value });
  });

  const list = (name, parse, allowed) => raw[name].forEach((x, i) => {
    if (!isObj(x)) return reject(`${name}[${i}]`, 'not an object');
    drop(x, [...allowed, ...EVIDENCE_KEYS]);
    // From the model these must already be the right type; a person's edit is more forgiving.
    if (name === 'rent_steps' && typeof x.monthly_amount !== 'number') return reject(`${name}[${i}]`, 'monthly_amount');
    const v = parse(x);
    if (!v.ok) return reject(`${name}[${i}]`, v.problem);
    const ev = parseEvidence(x, docCount);
    if (ev.problem) return reject(`${name}[${i}]`, ev.problem);
    out[name].push({ value: v.value, ...ev.value });
  });
  list('rent_steps', parseRentStep, ['start_date', 'end_date', 'monthly_amount', 'kind', 'option_number']);
  list('renewal_options', parseRenewalOption, ['option_number', 'term_months', 'notice_start', 'notice_end', 'notice_method', 'rent_terms']);

  // A field counts as "not stated" only if nothing was found for it anywhere.
  const found = new Set(out.fields.map(f => f.field));
  out.not_stated = out.not_stated.filter(k => !found.has(k));
  return out;
}
