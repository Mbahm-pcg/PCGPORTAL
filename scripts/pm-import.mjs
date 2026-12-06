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
import { buildPayloadFromText } from '../netlify/functions/pm-lib/import-build.mjs';
import { importRecords as sendRecords, listedDocuments } from '../src/pm-import-flow.mjs';

/** → true when nothing was unmatched or invalid. */
export const importRecords = async (post, payload, { dryRun = false, log = console.log } = {}) => (await sendRecords(post, payload, { dryRun, log })).clean;

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_EXPORT_DIR = path.resolve(HERE, '..', '..', 'occupier-export');
const CHUNK_BYTES = 3 * 1024 * 1024;

const read = (dir, ...p) => fs.readFileSync(path.join(dir, ...p), 'utf8');

/** Read the export folder and build what pm.mjs's import action takes. */
export function buildPayload(dir = DEFAULT_EXPORT_DIR) {
  const manifest = JSON.parse(read(dir, 'manifest.json'));
  return { manifest, ...buildPayloadFromText({
    leasesCsv: read(dir, 'exports', 'leases-rao-group.csv'), contactsCsv: read(dir, 'exports', 'contacts-rao-group.csv'),
    datesCsv: read(dir, 'exports', 'critical-dates-rao-group.csv'), clausesCsv: read(dir, 'exports', 'clauses-rao-group.csv'), manifest,
  }) };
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
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  const tally = { uploaded: 0, already: 0, failed: 0, skippedExtra: 0 };
  for (const folder of fs.readdirSync(root, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name).sort()) {
    const lease = leaseByOcc.get(folder.split(' - ')[0]);
    if (!lease) { log(`  no lease in the portal for folder "${folder}"`); tally.failed++; continue; }
    // Only what Occupier listed for this lease; a sync duplicate ("name 2.pdf") is left out.
    const occupierId = folder.split(' - ')[0];
    const listed = listedDocuments(manifest.filter(m => String(m.occupierId) === occupierId), walk(path.join(root, folder)).map(f => ({ ...f, occupierId })));
    tally.skippedExtra += listed.extra.length;
    for (const f of listed.keep) {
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
    console.log(`Documents: ${t.uploaded} stored, ${t.already} already there, ${t.failed} failed, ${t.skippedExtra} extra copies left out.`);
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
