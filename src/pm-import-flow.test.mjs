import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyExportFile, importRecords, listedDocuments } from './pm-import-flow.mjs';

test('classifyExportFile sorts the export folder', () => {
  assert.deepEqual(classifyExportFile('occupier-export/manifest.json'), { kind: 'manifest' });
  assert.deepEqual(classifyExportFile('occupier-export/exports/leases-rao-group.csv'), { kind: 'csv', which: 'leases' });
  assert.deepEqual(classifyExportFile('occupier-export/exports/critical-dates-rao-group.csv'), { kind: 'csv', which: 'critical-dates' });
  assert.deepEqual(classifyExportFile('occupier-export/documents/123 - Store A/Lease.pdf'), { kind: 'document', occupierId: '123', folder: '', name: 'Lease.pdf' });
  assert.deepEqual(classifyExportFile('occupier-export/documents/123 - Store A/Amendments/First.pdf'), { kind: 'document', occupierId: '123', folder: 'Amendments', name: 'First.pdf' });
});

test('classifyExportFile ignores zips, hidden files and anything else', () => {
  for (const p of ['occupier-export/zips/123.zip', 'occupier-export/.dl-start', 'occupier-export/documents/.DS_Store',
    'occupier-export/documents/123 - A/.DS_Store', 'occupier-export/csv.cjs', 'occupier-export/exports/notes.txt',
    'occupier-export/documents/No Id Folder/Lease.pdf', 'occupier-export/documents/123 - A/manifest.json' === '' ? '' : 'occupier-export/zips/manifest.json', ''])
    assert.equal(classifyExportFile(p), null, p);
});

test('importRecords pages the calls, carries leases in a dry run and totals each table once', async () => {
  const calls = [];
  const post = async (fn, body) => {
    calls.push(body);
    const report = {};
    for (const k of ['properties', 'leases', 'contacts', 'dates', 'clauses']) if (body[k]) report[k] = { received: body[k].length, created: body[k].length, skipped: 0, invalid: [], unmatched: [] };
    return { report };
  };
  const payload = { properties: [1, 2], leases: [1, 2, 3], contacts: [1], dates: Array(300).fill(0), clauses: Array(450).fill(0) };
  const dry = await importRecords(post, payload, { dryRun: true });
  assert.equal(dry.clean, true);
  assert.equal(calls.length, 1 + 1 + 2 + 3);
  assert.ok(calls.every(c => c.dryRun === true && c.leases.length === 3));
  assert.equal(dry.totals.leases.created, 3);
  assert.equal(dry.totals.dates.created, 300);
  assert.equal(dry.totals.clauses.created, 450);

  calls.length = 0;
  await importRecords(post, payload);
  assert.equal(calls.filter(c => c.leases).length, 1);
});

test('importRecords is not clean when a record is invalid or unmatched', async () => {
  const post = async () => ({ report: { dates: { received: 1, created: 0, skipped: 0, invalid: [{ record: 'x', problems: ['date'] }], unmatched: ['y'] } } });
  const lines = [];
  const r = await importRecords(post, { properties: [], leases: [], contacts: [], dates: [], clauses: [] }, { log: l => lines.push(l) });
  assert.equal(r.clean, false);
  assert.ok(lines.some(l => l.includes('invalid: x')));
});

test('listedDocuments keeps only what the lease list names', () => {
  const manifest = [{ occupierId: 1, documents: [{ name: 'Lease.pdf', folder: '' }, { name: 'First.pdf', folder: 'Amendments' }, { name: 'Gone.pdf', folder: '' }] }];
  const docs = [
    { occupierId: '1', folder: '', name: 'Lease.pdf' }, { occupierId: '1', folder: '', name: 'Lease 2.pdf' },
    { occupierId: '1', folder: '', name: 'First.pdf' }, { occupierId: '1', folder: '', name: 'First 2.pdf' },
    { occupierId: '2', folder: '', name: 'Lease.pdf' },
  ];
  const r = listedDocuments(manifest, docs);
  assert.deepEqual(r.keep.map(d => d.folder + '/' + d.name), ['/Lease.pdf', 'Amendments/First.pdf']);
  assert.equal(r.extra.length, 3);
  assert.equal(r.missing, 1);
  // a flattened download: the file is filed under the folder Occupier listed
  assert.equal(r.keep[1].folder, 'Amendments');
});
