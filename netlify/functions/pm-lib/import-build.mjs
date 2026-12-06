// netlify/functions/pm-lib/import-build.mjs — turns the text of the Occupier export files into the
// records pm.mjs's import action takes. Pure: no file or database access, so the command-line
// script and the in-portal import (pm.mjs action importPrepare) build exactly the same thing.
import { parseCsv, rowsToObjects, mapLease, mapDate, mapClause, mapContact } from './import-map.mjs';

const norm = (s) => String(s || '').trim();
const table = (text) => rowsToObjects(parseCsv(String(text || '')));

/**
 * @param {{ leasesCsv: string, contactsCsv: string, datesCsv: string, clausesCsv: string,
 *           manifest: Array<{ occupierId: string|number, name: string, documents?: any[] }> }} files
 */
export function buildPayloadFromText({ leasesCsv, contactsCsv, datesCsv, clausesCsv, manifest }) {
  const problems = [];
  if (!Array.isArray(manifest)) { problems.push('manifest.json is not a list of leases'); manifest = []; }
  const idsByName = new Map();
  for (const m of manifest) { const n = norm(m?.name); idsByName.set(n, [...(idsByName.get(n) || []), String(m?.occupierId)]); }

  const properties = new Map();
  const leases = [];
  for (const row of table(leasesCsv)) {
    const ids = idsByName.get(norm(row.Name)) || [];
    if (ids.length !== 1) { problems.push(`lease "${norm(row.Name)}" matches ${ids.length} manifest entries`); continue; }
    const m = mapLease(row, ids[0]);
    if (!properties.has(m.propertyKey)) properties.set(m.propertyKey, m.property);
    leases.push({ ...m.lease, propertyKey: m.propertyKey });
  }
  if (!leases.length && !problems.length) problems.push('the leases file has no leases in it');

  const contacts = new Map();
  let contactRows = 0;
  for (const row of table(contactsCsv)) {
    contactRows++;
    const m = mapContact(row);
    if (!m.contact) { problems.push('a contact row has no name, company or email'); continue; }
    const have = contacts.get(m.contact.import_key) || { contact: m.contact, leaseNames: [] };
    for (const n of m.leaseNames) if (!have.leaseNames.includes(n)) have.leaseNames.push(n);
    contacts.set(m.contact.import_key, have);
  }

  const dates = table(datesCsv).map(mapDate).filter(Boolean);
  const clauseRows = table(clausesCsv);
  const clauses = clauseRows.map(mapClause).filter(Boolean);

  return {
    properties: [...properties.values()], leases, contacts: [...contacts.values()], dates, clauses, problems,
    counts: {
      properties: properties.size, leases: leases.length,
      payable: leases.filter(l => l.direction === 'payable').length, receivable: leases.filter(l => l.direction === 'receivable').length,
      dates: dates.length, clausesKept: clauses.length, clausesSkipped: clauseRows.length - clauses.length,
      contacts: contacts.size, contactRows, documents: manifest.reduce((n, m) => n + (m?.documents || []).length, 0),
    },
  };
}
