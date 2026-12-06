// src/screens/PropertyImport.jsx — Property Management: the one-time "Import from Occupier" steps.
// Runs under the signed-in exec/IT user's own session. The export folder stays on their computer;
// its text is parsed on the server (pm.mjs importPrepare) and nothing is written until step 2.
// Every step is safe to repeat: records and files already in the portal are skipped.
import { btn, card, microLabel, sectionTitle } from '../theme.js';
import { pmCall, pmDocs, pmUploadDoc } from '../pm-api.mjs';
import { classifyExportFile, importRecords, listedDocuments } from '../pm-import-flow.mjs';

const { useState, useRef } = React;
const RED = '#dc2626', GREEN = '#16a34a', AMBER = '#d97706';
const CSV_FIELD = { leases: 'leasesCsv', contacts: 'contactsCsv', 'critical-dates': 'datesCsv', clauses: 'clausesCsv' };
const CSV_LABEL = { leases: 'leases', contacts: 'contacts', 'critical-dates': 'critical dates', clauses: 'clauses' };
const post = (fn, body) => (fn === 'pm' ? pmCall : pmDocs)(body.action, body);

export function PropertyImport({ th, onClose, onChanged }) {
  const [picked, setPicked] = useState(null);   // { csv: {which: File}, manifest: File, documents: [{file, occupierId, folder, name}] }
  const [payload, setPayload] = useState(null);
  const [check, setCheck] = useState(null);     // { clean, totals }
  const [done, setDone] = useState(null);       // { clean, totals }
  const [docs, setDocs] = useState(null);       // { total, at, uploaded, already, failed: [] , finished }
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [log, setLog] = useState([]);
  const stop = useRef(false);
  const say = (line) => setLog(l => [...l, line]);

  const pick = async (fileList) => {
    setError(''); setPayload(null); setCheck(null); setDone(null); setDocs(null); setLog([]);
    const found = { csv: {}, manifest: null, documents: [] };
    for (const file of fileList) {
      const c = classifyExportFile(file.webkitRelativePath || file.name);
      if (!c) continue;
      if (c.kind === 'csv') found.csv[c.which] = file;
      else if (c.kind === 'manifest') found.manifest = file;
      else found.documents.push({ file, ...c });
    }
    const missing = Object.keys(CSV_FIELD).filter(k => !found.csv[k]).map(k => `exports/${k}-….csv`);
    if (!found.manifest) missing.push('manifest.json');
    if (missing.length) { setPicked(null); setError(`That folder is missing: ${missing.join(', ')}. Choose the "occupier-export" folder.`); return; }
    try {
      const listed = listedDocuments(JSON.parse(await found.manifest.text()), found.documents);
      setPicked({ ...found, documents: listed.keep, extraCopies: listed.extra.length, missingDocs: listed.missing });
    } catch { setPicked(null); setError('manifest.json in that folder could not be read.'); }
  };

  const runCheck = async () => {
    setBusy('Checking the export…'); setError(''); setLog([]);
    try {
      const files = { manifest: JSON.parse(await picked.manifest.text()) };
      for (const [which, field] of Object.entries(CSV_FIELD)) files[field] = await picked.csv[which].text();
      const p = await pmCall('importPrepare', { files });
      setPayload(p);
      if (p.problems.length) { p.problems.forEach(x => say(`problem: ${x}`)); setError('The export has problems (listed below). Nothing was imported.'); return; }
      setCheck(await importRecords(post, p, { dryRun: true, log: say }));
    } catch (e) { setError(e.message); } finally { setBusy(''); }
  };

  const runImport = async () => {
    setBusy('Importing records…'); setError('');
    try {
      const r = await importRecords(post, payload, { dryRun: false, log: say });
      setDone(r); onChanged?.();
    } catch (e) { setError(`${e.message} It is safe to press Import again: anything already saved is skipped.`); } finally { setBusy(''); }
  };

  const runDocs = async () => {
    setBusy('Storing documents…'); setError(''); stop.current = false;
    const tally = { total: picked.documents.length, at: 0, uploaded: 0, already: 0, failed: [], finished: false };
    setDocs({ ...tally });
    try {
      const { leases } = await pmCall('list');
      const byOcc = new Map(leases.filter(l => l.occupier_id).map(l => [String(l.occupier_id), l]));
      for (const d of picked.documents) {
        if (stop.current) break;
        const lease = byOcc.get(d.occupierId);
        try {
          if (!lease) throw new Error('no matching lease in the portal');
          const r = await pmUploadDoc(lease.id, d.folder, d.file);
          if (r.exists) tally.already++; else tally.uploaded++;
        } catch (e) { tally.failed.push(`${lease?.name || d.occupierId} / ${d.name}: ${e.message}`); }
        tally.at++;
        setDocs({ ...tally, failed: [...tally.failed] });
      }
      tally.finished = !stop.current;
      setDocs({ ...tally, failed: [...tally.failed] });
      onChanged?.();
    } catch (e) { setError(e.message); } finally { setBusy(''); }
  };

  const c = payload?.counts;
  const step = (n, title, body) => (
    <div style={{ ...card(th), padding: '1rem', marginBottom: '0.75rem' }}>
      <div style={{ ...microLabel(th), marginBottom: 4 }}>Step {n}</div>
      <div style={{ fontWeight: 700, color: th.text, marginBottom: '0.5rem' }}>{title}</div>
      {body}
    </div>
  );
  const note = (text, color) => <div style={{ fontSize: '0.82rem', color: color || th.muted, margin: '0.4rem 0' }}>{text}</div>;
  const sumLine = (r, verb) => ['properties', 'leases', 'contacts', 'dates', 'clauses'].filter(k => r.totals[k]).map(k =>
    `${r.totals[k].created} ${k} ${verb}${r.totals[k].skipped ? ` (${r.totals[k].skipped} already there)` : ''}`).join(' · ');

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', marginBottom: '0.75rem', flexWrap: 'wrap' }}>
        <button style={btn(th, { padding: '0.4rem 0.8rem', fontSize: '0.8rem', background: 'transparent', color: th.text, border: `1px solid ${th.cardBorder}` })} onClick={onClose} disabled={!!busy}>← Back to leases</button>
        <div style={sectionTitle(th)}>Import from Occupier</div>
      </div>
      {error && <div role="alert" style={{ color: RED, fontSize: '0.85rem', marginBottom: '0.6rem' }}>{error}</div>}
      {busy && <div role="status" style={{ color: AMBER, fontSize: '0.85rem', marginBottom: '0.6rem' }}>{busy} Keep this page open.</div>}

      {step(1, 'Choose the export folder', <>
        {note('Pick the "occupier-export" folder on this computer. Your browser will ask to confirm; nothing is sent until you press Check.')}
        <input type="file" webkitdirectory="" directory="" multiple disabled={!!busy} aria-label="Choose the occupier-export folder"
          onChange={e => pick([...e.target.files])} style={{ color: th.text, fontSize: '0.85rem' }} />
        {picked && note(`Found the four export files, the lease list and ${picked.documents.length} documents.`, GREEN)}
        {picked?.extraCopies > 0 && note(`${picked.extraCopies} other files in the lease folders are not on Occupier's list (duplicate copies) and will be left out.`)}
        {picked?.missingDocs > 0 && note(`${picked.missingDocs} documents on Occupier's list are not in the folder.`, RED)}
        {picked && <div><button style={btn(th)} onClick={runCheck} disabled={!!busy}>Check (writes nothing)</button></div>}
        {c && note(`Export holds ${c.leases} leases (${c.payable} we pay, ${c.receivable} pay us) at ${c.properties} properties, ${c.dates} dates, ${c.clausesKept} clauses (${c.clausesSkipped} blank ones left out), ${c.contacts} contacts.`)}
        {check && note(check.clean ? `Check passed. This would add: ${sumLine(check, 'new')}.` : 'The check found records that do not match (see the log below). Nothing was imported.', check.clean ? GREEN : RED)}
      </>)}

      {check?.clean && step(2, 'Import the records', <>
        {note('Adds the leases, dates, clauses and contacts to the portal. Every lease arrives marked "not verified".')}
        <button style={btn(th)} onClick={runImport} disabled={!!busy || !!done?.clean}>{done?.clean ? 'Imported' : 'Import records'}</button>
        {done && note(done.clean ? `Done: ${sumLine(done, 'added')}.` : 'Imported, but some records did not match (see the log below).', done.clean ? GREEN : RED)}
      </>)}

      {done && step(3, `Store the lease documents (${picked.documents.length} files)`, <>
        {note('Uploads each PDF to its lease. This can take 20 minutes or more. If it stops, press the button again; files already stored are skipped.')}
        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
          <button style={btn(th)} onClick={runDocs} disabled={!!busy || !picked.documents.length}>{docs ? 'Run again' : 'Store documents'}</button>
          {busy && docs && <button style={btn(th, { background: 'transparent', color: th.text, border: `1px solid ${th.cardBorder}` })} onClick={() => { stop.current = true; }}>Stop after this file</button>}
        </div>
        {docs && <div style={{ height: 8, borderRadius: 4, background: th.cardBorder, margin: '0.6rem 0', overflow: 'hidden' }}>
          <div style={{ height: '100%', width: `${docs.total ? Math.round((docs.at / docs.total) * 100) : 0}%`, background: GREEN }} /></div>}
        {docs && note(`${docs.at} of ${docs.total} · ${docs.uploaded} stored, ${docs.already} already there, ${docs.failed.length} failed${docs.finished ? ' · finished' : ''}`, docs.failed.length ? RED : docs.finished ? GREEN : th.muted)}
        {docs?.failed.map((f, i) => <div key={i} style={{ fontSize: '0.78rem', color: RED }}>{f}</div>)}
      </>)}

      {log.length > 0 && (
        <details style={{ ...card(th), padding: '0.8rem 1rem' }}>
          <summary style={{ cursor: 'pointer', color: th.muted, fontSize: '0.82rem' }}>Log ({log.length} lines)</summary>
          <pre style={{ fontSize: '0.72rem', color: th.text, whiteSpace: 'pre-wrap', margin: '0.5rem 0 0', maxHeight: 320, overflow: 'auto' }}>{log.join('\n')}</pre>
        </details>
      )}
    </div>
  );
}
