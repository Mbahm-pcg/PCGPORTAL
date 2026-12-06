// @ts-check
// Property Management: pure mapping from Occupier CSV export rows to pm_* records.
// No I/O here. The import runner reads the files; this module only turns text into records.
//
// Headers are the exact ones in the Occupier export. A value that should be a date or an amount but
// cannot be parsed is passed through as text on purpose, so the matching clean* reports the field
// instead of the import silently dropping it.
import { createHash } from 'node:crypto';
import { isoDate, money, DATE_STATUSES } from './clean.mjs';

export const CLAUSE_NOT_FOUND = 'Occupier did not find this clause during abstraction.';

const sha1 = (s) => createHash('sha1').update(s, 'utf8').digest('hex');
const importKey = (parts) => 'occ:' + sha1(parts.map((p) => p ?? '').join('|'));

// Occupier writes "-" in cells it has nothing for (seen in `Last amended date`).
const text = (v) => {
  if (v === undefined || v === null) return null;
  const s = String(v).trim();
  return s === '' || s === '-' ? null : s;
};
const pick = (row, ...headers) => {
  for (const h of headers) { const v = text(row[h]); if (v !== null) return v; }
  return null;
};
const dateOrRaw = (v) => { const s = text(v); return s === null ? null : (isoDate(s) ?? s); };
const moneyOrRaw = (v) => { const s = text(v); return s === null ? null : (money(s) ?? s); };

/** RFC 4180: quoted fields, doubled quotes, embedded newlines. Accepts LF or CRLF and a leading BOM. */
export function parseCsv(input) {
  let s = String(input ?? '');
  if (s.charCodeAt(0) === 0xfeff) s = s.slice(1);
  const rows = [];
  let row = [], field = '', inQuotes = false, sawQuote = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inQuotes) {
      if (ch === '"') {
        if (s[i + 1] === '"') { field += '"'; i++; } else inQuotes = false;
      } else field += ch;
    } else if (ch === '"') { inQuotes = true; sawQuote = true; }
    else if (ch === ',') { row.push(field); field = ''; sawQuote = false; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      row.push(field); rows.push(row);
      row = []; field = ''; sawQuote = false;
    } else field += ch;
  }
  if (field !== '' || sawQuote || row.length) { row.push(field); rows.push(row); }
  return rows;
}

/** First row is the header. A repeated header gets " (2)", " (3)"...; blank lines are dropped; short rows are padded with ''. */
export function rowsToObjects(rows) {
  if (!Array.isArray(rows) || rows.length === 0) return [];
  const seen = new Map();
  const headers = rows[0].map((h) => {
    const name = String(h ?? '').trim();
    const n = (seen.get(name) || 0) + 1;
    seen.set(name, n);
    return n === 1 ? name : `${name} (${n})`;
  });
  const out = [];
  for (const r of rows.slice(1)) {
    if (r.every((c) => c === '')) continue;
    const o = {};
    headers.forEach((h, i) => { o[h] = r[i] ?? ''; });
    out.push(o);
  }
  return out;
}

/**
 * Tags cell → tags. Splits on ";" and newlines, and on ", " when the next tag starts with a capital
 * letter: that is how the real export joins tags ("Note - ..., Review - ..."). A comma followed by a
 * lowercase word is treated as part of the tag text.
 */
export function splitTags(cell) {
  const out = [];
  for (const part of String(cell ?? '').split(/[;\r\n]+|,\s+(?=\p{Lu})/u)) {
    const t = part.trim();
    if (t && !out.includes(t)) out.push(t);
  }
  return out;
}

const keyPart = (v) => String(v ?? '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, '').replace(/\s+/g, ' ').trim();
/** Lowercased address|city|state|zip without punctuation or repeated spaces, so tenants at one address share a property. */
export function propertyKey(p) {
  const zip = String(p?.zip ?? '').trim().replace(/^(\d{5})-\d{4}$/, '$1');
  return [keyPart(p?.address), keyPart(p?.city), keyPart(p?.state), keyPart(zip)].join('|');
}

// Leases CSV columns that map to a real field. Everything else non-empty goes to lease.custom.
const LEASE_MAPPED = new Set(['Name', 'Address Line One', 'Address Line Two', 'City', 'State', 'ZIP code', 'ZIP Code',
  'Owned?', 'Status', 'Description', 'Space Type', 'Term type', 'Rent structure', 'Area value',
  'Execution date', 'Possession Date', 'Lease Commencement', 'Rent Commencement', 'Lease Expiration',
  'Monthly Base Rent', 'Security Deposit', 'Lessor name', 'Lessee name', 'Tags']);

/**
 * One leases-CSV row → { property, lease, propertyKey }.
 * lease has no property_id: the importer resolves it through propertyKey.
 */
export function mapLease(row, occupierId) {
  const r = row || {};
  const owned = (text(r['Owned?']) || '').toLowerCase() === 'yes';
  const line1 = pick(r, 'Address Line One');
  const line2 = pick(r, 'Address Line Two');
  const city = pick(r, 'City');
  const property = {
    name: [line1, city].filter(Boolean).join(', ') || null,
    address: [line1, line2].filter(Boolean).join(', ') || null,
    city,
    state: pick(r, 'State'),
    zip: pick(r, 'ZIP code', 'ZIP Code'),
    ownership: owned ? 'owned' : 'leased',
  };

  // 0.1 is Occupier's "no area entered" placeholder; anything <= 1 is not a real square footage.
  const areaRaw = text(r['Area value']);
  const area = areaRaw === null ? null : money(areaRaw);
  const sqft = areaRaw === null ? null : (area === null ? areaRaw : (area <= 1 ? null : area));

  const custom = {};
  for (const [header, value] of Object.entries(r)) {
    if (LEASE_MAPPED.has(header)) continue;
    const v = text(value);
    if (v !== null) custom[header] = v;
  }

  const status = text(r['Status']);
  const lease = {
    name: pick(r, 'Name'),
    occupier_id: text(occupierId),
    direction: owned ? 'receivable' : 'payable',
    status: status === null ? null : status.toLowerCase(),
    lessor: pick(r, 'Lessor name'),
    lessee: pick(r, 'Lessee name'),
    sqft,
    space_type: pick(r, 'Space Type'),
    rent_structure: pick(r, 'Rent structure'),
    term_type: pick(r, 'Term type'),
    execution_date: dateOrRaw(r['Execution date']),
    possession_date: dateOrRaw(r['Possession Date']),
    commencement_date: dateOrRaw(r['Lease Commencement']),
    rent_commencement_date: dateOrRaw(r['Rent Commencement']),
    expiration_date: dateOrRaw(r['Lease Expiration']),
    monthly_base_rent: moneyOrRaw(r['Monthly Base Rent']), // 0 and 1 stay as given
    security_deposit: moneyOrRaw(r['Security Deposit']),
    description: pick(r, 'Description'),
    tags: splitTags(r['Tags']),
    custom,
  };
  return { property, lease, propertyKey: propertyKey(property) };
}

/** One critical-dates row → date record (with lease_name for the importer to resolve), or null without a lease or type. */
export function mapDate(row) {
  const r = row || {};
  const lease_name = pick(r, 'Lease');
  const type = pick(r, 'Type');
  if (!lease_name || !type) return null;
  const description = pick(r, 'Description');
  const notice_start = dateOrRaw(r['Notice Start']);
  const notice_end = dateOrRaw(r['Notice End']);
  const effective_date = dateOrRaw(r['Effective date']);
  // The export only ever says "unactioned" (= open). Anything unrecognized is also open.
  const given = (text(r['Status']) || '').toLowerCase();
  return {
    lease_name, type, description,
    next_steps: pick(r, 'Next Steps'),
    notice_start, notice_end, effective_date,
    status: DATE_STATUSES.includes(given) ? given : 'open',
    import_key: importKey([lease_name, type, notice_start, notice_end, effective_date, description]),
  };
}

/** One clauses row → clause record, or null when there is no lease or nothing was abstracted. */
export function mapClause(row) {
  const r = row || {};
  const lease_name = pick(r, 'Lease');
  const body = pick(r, 'Description');
  if (!lease_name || !body || body === CLAUSE_NOT_FOUND) return null;
  const type = pick(r, 'Clause Type');
  const section = pick(r, 'Section');
  const title = pick(r, 'Title');
  return {
    lease_name, type, section, title, body,
    summary: pick(r, 'Summary'),
    source_document: pick(r, 'Source Document'),
    page: pick(r, 'Page Number'),
    import_key: importKey([lease_name, type, section, title, body]),
  };
}

const squash = (v) => String(v ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
/** Identity of a contact: its email, or first|last|company when there is no email. '' when it has none of them. */
export function contactKey(c) {
  const email = squash(c?.email);
  if (email) return 'email:' + email;
  const parts = [squash(c?.first_name), squash(c?.last_name), squash(c?.company)];
  return parts.some(Boolean) ? 'name:' + parts.join('|') : '';
}

/**
 * One contacts row → { contact, leaseNames }. Rows for the same person share contact.import_key, so the
 * importer keeps one contact and collects the lease links. contact is null when the row names nobody.
 * The role (landlord / tenant) is the caller's call, from the lease's direction.
 */
export function mapContact(row) {
  const r = row || {};
  const leaseName = pick(r, 'Lease Name');
  const leaseNames = leaseName ? [leaseName] : [];
  const email = pick(r, 'Email');
  const contact = {
    first_name: pick(r, 'First Name'),
    last_name: pick(r, 'Last Name'),
    company: pick(r, 'Company'),
    job_title: pick(r, 'Job Title'),
    email: email === null ? null : email.toLowerCase(),
    mobile_phone: pick(r, 'Mobile Phone'),
    work_phone: pick(r, 'Work Phone'),
    address: [pick(r, 'Address Line One'), pick(r, 'Address Line Two')].filter(Boolean).join(', ') || null,
    city: pick(r, 'City'),
    state: pick(r, 'State'),
    zip: pick(r, 'ZIP Code', 'ZIP code'),
    import_key: null,
  };
  const key = contactKey(contact);
  if (!key) return { contact: null, leaseNames };
  contact.import_key = 'occ:' + sha1('contact|' + key);
  return { contact, leaseNames };
}
