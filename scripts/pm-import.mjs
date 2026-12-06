#!/usr/bin/env node
// scripts/pm-import.mjs — one-time import of the Occupier export into Property Management.
//
// The export (CSV files, manifest.json and the lease documents) is confidential and lives OUTSIDE
// the repo, by default in ../occupier-export next to this checkout. Nothing is read into the repo.
//
//   PM_TOKEN=<your portal session token> node scripts/pm-import.mjs --base <site url> --dry-run
//   PM_TOKEN=…                           node scripts/pm-import.mjs --base <site url>
//   PM_TOKEN=…                           node scripts/pm-import.mjs --base <site url> --documents
//
// --dry-run   checks everything on the server and writes nothing
// --documents uploads the lease files (run after the records are in)
// --export-dir <path>  use a different export folder
//
// Safe to re-run: records and files that are already in the portal are skipped. A preview deploy
// uses the LIVE database, so a run against one without --dry-run is a real import.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseCsv, rowsToObjects, mapLease, mapDate, mapClause, mapContact } from '../netlify/functions/pm-lib/import-map.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_EXPORT_DIR = path.resolve(HERE, '..', '..', 'occupier-export');
const CHUNK_BYTES = 3 * 1024 * 1024;
const CLAUSE_PAGE = 200;
const DATE_PAGE = 250;

const readCsv = (dir, name) => rowsToObjects(parseCsv(fs.readFileSync(path.join(dir, 'exports', name), 'utf8')));
const norm = (s) => String(s || '').trim();

/** Read the export folder and build what pm.mjs's import action takes. Pure apart from file reads. */
export function buildPayload(dir = DEFAULT_EXPORT_DIR) {
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  const idsByName = new Map();
  for (const m of manifest) { const n = norm(m.name); idsByName.set(n, [...(idsByName.get(n) || []), String(m.occupierId)]); }

  const problems = [];
  const properties = new Map();
  const leases = [];
  for (const row of readCsv(dir, 'leases-rao-group.csv')) {
    const ids = idsByName.get(norm(row.Name)) || [];
    if (ids.length !== 1) { problems.push(`lease "${norm(row.Name)}" matches ${ids.length} manifest entries`); continue; }
    const m = mapLease(row, ids[0]);
    if (!properties.has(m.propertyKey)) properties.set(m.propertyKey, m.property);
    leases.push({ ...m.lease, propertyKey: m.propertyKey });
  }

  const contacts = new Map();
  let contactRows = 0;
  for (const row of readCsv(dir, 'contacts-rao-group.csv')) {
    contactRows++;
    const m = mapContact(row);
    if (!m.contact) { problems.push('a contact row has no name, company or email'); continue; }
    const have = contacts.get(m.contact.import_key) || { contact: m.contact, leaseNames: [] };
    for (const n of m.leaseNames) if (!have.leaseNames.includes(n)) have.leaseNames.push(n);
    contacts.set(m.contact.import_key, have);
  }

  const dates = readCsv(dir, 'critical-dates-rao-group.csv').map(mapDate).filter(Boolean);
  const clauseRows = readCsv(dir, 'clauses-rao-group.csv');
  const clauses = clauseRows.map(mapClause).filter(Boolean);

  return {
    properties: [...properties.values()], leases, contacts: [...contacts.values()], dates, clauses, manifest, problems,
    counts: {
      properties: properties.size, leases: leases.length,
      payable: leases.filter(l => l.direction === 'payable').length, receivable: leases.filter(l => l.direction === 'receivable').length,
      dates: dates.length, clausesKept: clauses.length, clausesSkipped: clauseRows.length - clauses.length,
      contacts: contacts.size, contactRows, documents: manifest.reduce((n, m) => n + (m.documents || []).length, 0),
    },
  };
}

const pages = (list, size) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));

/** Send the records. `post(fn, body)` resolves the parsed reply or throws. → true when nothing was unmatched or invalid. */
export async function importRecords(post, payload, { dryRun = false, log = console.log } = {}) {
  let clean = true;
  const send = async (label, body) => {
    const r = await post('pm', { action: 'import', dryRun, ...body });
    for (const [name, t] of Object.entries(r.report)) {
      log(`  ${label} · ${name}: ${t.received} received, ${t.created} ${dryRun ? 'would be created' : 'created'}, ${t.skipped} already there`
        + (t.invalid.length ? `, ${t.invalid.length} INVALID` : '') + (t.unmatched.length ? `, ${t.unmatched.length} UNMATCHED` : ''));
      for (const x of t.invalid) { clean = false; log(`    invalid: ${x.record} → ${x.problems.join(', ')}`); }
      for (const x of t.unmatched) { clean = false; log(`    unmatched: ${x}`); }
    }
  };
  // In a dry run nothing is created, so each later call carries the leases along for matching.
  const ctx = dryRun ? { properties: payload.properties, leases: payload.leases } : {};
  await send('properties and leases', { properties: payload.properties, leases: payload.leases });
  await send('contacts', { ...ctx, contacts: payload.contacts });
  for (const [i, page] of pages(payload.dates, DATE_PAGE).entries()) await send(`dates ${i + 1}`, { ...ctx, dates: page });
  for (const [i, page] of pages(payload.clauses, CLAUSE_PAGE).entries()) await send(`clauses ${i + 1}`, { ...ctx, clauses: page });
  return clean;
}

function walk(dir, rel = '') {
  const out = [];
  for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    if (e.name.startsWith('.')) continue;
    if (e.isDirectory()) out.push(...walk(dir, path.join(rel, e.name)));
    else if (e.isFile()) out.push({ folder: rel.split(path.sep).join('/'), name: e.name, file: path.join(dir, rel, e.name) });
  }
  return out;
}

/** Upload every lease folder's files. → { uploaded, already, failed } */
export async function importDocuments(post, dir = DEFAULT_EXPORT_DIR, { log = console.log } = {}) {
  const { leases } = await post('pm', { action: 'list' });
  const leaseByOcc = new Map(leases.filter(l => l.occupier_id).map(l => [String(l.occupier_id), l]));
  const root = path.join(dir, 'documents');
  const tally = { uploaded: 0, already: 0, failed: 0 };
  for (const folder of fs.readdirSync(root, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name).sort()) {
    const lease = leaseByOcc.get(folder.split(' - ')[0]);
    if (!lease) { log(`  no lease in the portal for folder "${folder}"`); tally.failed++; continue; }
    for (const f of walk(path.join(root, folder))) {
      try {
        const bytes = fs.readFileSync(f.file);
        const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
        const made = await post('pm-docs', { action: 'create', lease_id: lease.id, folder: f.folder, name: f.name, size: bytes.length, sha256, mime: /\.pdf$/i.test(f.name) ? 'application/pdf' : '' });
        if (made.exists) { tally.already++; continue; }
        const chunks = Math.max(1, Math.ceil(bytes.length / CHUNK_BYTES));
        for (let i = 0; i < chunks; i++) await post('pm-docs', { action: 'chunk', document_id: made.document_id, index: i, data: bytes.subarray(i * CHUNK_BYTES, (i + 1) * CHUNK_BYTES).toString('base64') });
        await post('pm-docs', { action: 'finalize', document_id: made.document_id, chunks });
        tally.uploaded++;
        log(`  stored ${lease.name} / ${f.folder ? f.folder + '/' : ''}${f.name}`);
      } catch (e) { tally.failed++; log(`  FAILED ${lease.name} / ${f.name}: ${e.message}`); }
    }
  }
  return tally;
}

async function main() {
  const args = process.argv.slice(2);
  const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
  const base = (opt('--base') || '').replace(/\/+$/, '');
  const dir = opt('--export-dir') ? path.resolve(opt('--export-dir')) : DEFAULT_EXPORT_DIR;
  const token = process.env.PM_TOKEN;
  if (!base || !token) { console.error('Usage: PM_TOKEN=<portal session token> node scripts/pm-import.mjs --base <site url> [--dry-run] [--documents]'); process.exit(2); }

  const post = async (fn, body) => {
    const res = await fetch(`${base}/.netlify/functions/${fn}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new Error(`${fn} ${body.action}: ${res.status} ${data?.error || ''}`);
    return data;
  };

  if (args.includes('--documents')) {
    const t = await importDocuments(post, dir);
    console.log(`Documents: ${t.uploaded} stored, ${t.already} already there, ${t.failed} failed.`);
    process.exit(t.failed ? 1 : 0);
  }
  const payload = buildPayload(dir);
  console.log('Export:', JSON.stringify(payload.counts));
  if (payload.problems.length) { payload.problems.forEach(p => console.error('  problem:', p)); process.exit(1); }
  const dryRun = args.includes('--dry-run');
  const clean = await importRecords(post, payload, { dryRun });
  const { leases } = await post('pm', { action: 'list' });
  console.log(`Portal now holds ${leases.length} leases (${leases.filter(l => Number(l.doc_count) > 0).length} with documents).`);
  process.exit(clean ? 0 : 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch(e => { console.error(e.message); process.exit(1); });
