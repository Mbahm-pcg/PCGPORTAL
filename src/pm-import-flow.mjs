// src/pm-import-flow.mjs — the order the Occupier records are sent in, shared by the in-portal
// import (src/screens/PropertyImport.jsx) and scripts/pm-import.mjs. No Node or browser APIs.
const CLAUSE_PAGE = 200;
const DATE_PAGE = 250;
const pages = (list, size) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));

/** Where a file in the picked export folder belongs. → { kind, ... } or null to ignore it. */
export function classifyExportFile(relativePath) {
  const parts = String(relativePath || '').split('/').filter(Boolean);
  const name = parts[parts.length - 1] || '';
  if (!name || parts.some(p => p.startsWith('.'))) return null;
  const at = (dir) => parts.lastIndexOf(dir);
  if (name === 'manifest.json' && at('documents') < 0 && at('zips') < 0) return { kind: 'manifest' };
  const e = at('exports');
  if (e >= 0 && e === parts.length - 2) {
    const m = /^(leases|contacts|critical-dates|clauses)-.*\.csv$/i.exec(name);
    return m ? { kind: 'csv', which: m[1].toLowerCase() } : null;
  }
  const d = parts.indexOf('documents');
  if (d >= 0 && parts.length >= d + 3 && at('zips') < 0) {
    const leaseFolder = parts[d + 1];
    const occupierId = leaseFolder.split(' - ')[0].trim();
    if (!/^\d+$/.test(occupierId)) return null;
    return { kind: 'document', occupierId, folder: parts.slice(d + 2, -1).join('/'), name };
  }
  return null;
}

/**
 * Keep only the files the lease list (manifest.json) names for each lease. Anything else in a lease
 * folder — a "name 2.pdf" copy made by cloud sync, a stray file — is left out, so the portal ends up
 * with exactly what Occupier listed. → { keep, extra, missing } (missing = listed but not on disk).
 */
export function listedDocuments(manifest, docs) {
  const keep = [], extra = [];
  let missing = 0;
  const byLease = new Map();
  for (const d of docs) byLease.set(d.occupierId, [...(byLease.get(d.occupierId) || []), d]);
  for (const m of manifest || []) {
    const pool = [...(byLease.get(String(m.occupierId)) || [])];
    byLease.delete(String(m.occupierId));
    // A download may have flattened a lease's subfolders, so match the exact place first and the
    // name alone second; either way the file is stored under the folder Occupier listed it in.
    const take = (test) => { const i = pool.findIndex(test); return i < 0 ? null : pool.splice(i, 1)[0]; };
    const open = [];
    for (const want of m.documents || []) {
      const hit = take(d => d.name === want.name && (d.folder || '') === (want.folder || ''));
      if (hit) keep.push({ ...hit, folder: want.folder || '' }); else open.push(want);
    }
    for (const want of open) {
      const hit = take(d => d.name === want.name);
      if (hit) keep.push({ ...hit, folder: want.folder || '' }); else missing++;
    }
    extra.push(...pool);
  }
  for (const rest of byLease.values()) extra.push(...rest);
  return { keep, extra, missing };
}

/**
 * Send the records. `post(fn, body)` resolves the parsed reply or throws.
 * → { clean, totals } — clean is true when nothing was unmatched or invalid.
 */
export async function importRecords(post, payload, { dryRun = false, log = () => {} } = {}) {
  let clean = true;
  const totals = {};
  const send = async (label, body) => {
    const r = await post('pm', { action: 'import', dryRun, ...body });
    for (const [name, t] of Object.entries(r.report)) {
      const sum = totals[name] || (totals[name] = { received: 0, created: 0, skipped: 0, invalid: 0, unmatched: 0 });
      // In a dry run the leases ride along with every later call for matching; count them once.
      if (!(dryRun && sum.counted && (name === 'properties' || name === 'leases'))) {
        sum.received += t.received; sum.created += t.created; sum.skipped += t.skipped;
        sum.invalid += t.invalid.length; sum.unmatched += t.unmatched.length;
        if (name === 'properties' || name === 'leases') sum.counted = true;
      }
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
  return { clean, totals };
}
