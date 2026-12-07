// src/screens/PropertyReview.jsx — Property Management · AI review of one lease (phase 4).
// Opened from the "AI review" tab on the lease page. Exec / IT only; pm-review.mjs enforces that.
//
// The AI reads the lease's PDFs and PROPOSES values. Nothing here changes the lease until a person
// presses Approve, and dates, rent and options can only be approved one at a time.
// Wording and grouping: ../pm-review-view.mjs (tested). Calls: pmReview in ../pm-api.mjs.
import { O, btn, card, inp, pill, microLabel, sectionTitle, FONTS } from '../theme.js';
import { pmReview, pmDownloadDoc } from '../pm-api.mjs';
import { fmtStamp } from '../pm-view.mjs';
import { costLine, actualCostLine, showValue, quoteBadge, CONFIDENCE_LABEL, STATUS_LABEL, groupProposals, tally, runLine, isActive, diffWords } from '../pm-review-view.mjs';

const { useEffect, useState, useMemo, useCallback, useRef } = React;

const GREEN = '#16a34a', RED = '#dc2626', AMBER = '#d97706', BLUE = '#2563eb';
const TONE = { good: GREEN, warn: AMBER, bad: RED };
const small = (th, extra) => btn(th, { padding: '0.4rem 0.8rem', fontSize: '0.8rem', ...extra });
const ghost = (th, extra) => small(th, { background: 'transparent', color: th.text, border: `1px solid ${th.cardBorder}`, ...extra });
const field = (th, extra) => inp(th, { padding: '0.4rem 0.55rem', fontSize: '0.85rem', ...extra });

export function PropertyReview({ th, lease, onChanged }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(null);   // 'start' | 'all' : which inline confirmation is open
  const [note, setNote] = useState('');
  const [focus, setFocus] = useState(null);     // { document_id, name, page } shown in the document pane
  const leaseId = lease.id;

  const load = useCallback(async () => {
    try { const d = await pmReview('get', { lease_id: leaseId }); setData(d); setError(''); return d; }
    catch (e) { setError(e.message); return null; }
  }, [leaseId]);
  useEffect(() => { load(); }, [load]);

  // While a review is running, ask how it is going every 5 seconds; load everything once it ends.
  const active = isActive(data?.run);
  useEffect(() => {
    if (!active) return undefined;
    let stop = false;
    const tick = async () => {
      try {
        const s = await pmReview('status', { lease_id: leaseId });
        if (stop) return;
        if (isActive(s.run)) setData(d => (d ? { ...d, run: s.run } : d)); else await load();
      } catch { /* keep trying; a blip should not end the wait */ }
    };
    const t = setInterval(tick, 5000);
    return () => { stop = true; clearInterval(t); };
  }, [active, leaseId, load]);

  // Open the first value's page once the proposals arrive.
  useEffect(() => {
    if (focus || !data?.proposals?.length) return;
    const p = data.proposals.find(x => !x.superseded && x.document_id) || data.proposals.find(x => x.document_id);
    if (p) setFocus({ document_id: p.document_id, name: p.document_name, page: p.page });
  }, [data, focus]);

  const act = async (fn, after) => {
    setBusy(true); setError(''); setNote('');
    try { const r = await fn(); if (after) after(r); await load(); return null; }
    catch (e) { setError(e.message); return e; }
    finally { setBusy(false); }
  };
  const start = () => act(() => pmReview('start', { lease_id: leaseId, confirm: true }), () => { setAsking(null); setFocus(null); });
  const decide = (p, action, value) => act(() => pmReview(action, { id: p.id, ...(action === 'edit' ? { value } : {}) }), () => { if (action !== 'reject') onChanged?.(); });
  const approveSafe = () => act(() => pmReview('approveAll', { lease_id: leaseId, run_id: data.shown_run_id }), (r) => {
    setAsking(null); onChanged?.();
    setNote(`${r.approved} approved.${r.failed?.length ? ` ${r.failed.length} could not be saved: ${r.failed.map(f => f.field).join(', ')}.` : ''}${r.left_for_you ? ` ${r.left_for_you} left for you to decide one at a time.` : ''}${r.remaining ? ` ${r.remaining} more are ready: press the button again.` : ''}`);
  });

  const topics = useMemo(() => groupProposals(data?.proposals, data?.groups), [data]);
  const counts = useMemo(() => tally(data?.proposals), [data]);

  if (!data) return <div style={{ color: error ? RED : th.muted }} role={error ? 'alert' : undefined}>{error || 'Loading the review…'}{error && <> <button style={ghost(th)} onClick={load}>Retry</button></>}</div>;
  const { run, estimate, blocked, enabled } = data;
  const shownRun = data.runs?.find(r => r.id === data.shown_run_id) || null;
  const pdfCount = data.documents.filter(d => d.is_pdf).length;
  const otherCount = data.documents.length - pdfCount;
  const canStart = enabled && !blocked && !active;

  return (
    <div>
      {error && <div role="alert" style={{ color: RED, fontSize: '0.85rem', marginBottom: '0.6rem' }}>{error}</div>}
      {note && <div role="status" style={{ borderLeft: `3px solid ${GREEN}`, padding: '0.5rem 0.8rem', marginBottom: '0.6rem', color: th.text, fontSize: '0.85rem' }}>{note}</div>}

      {/* Where things stand, and the button that spends money. */}
      <div style={{ ...card(th), borderLeft: `3px solid ${active ? BLUE : run?.status === 'failed' ? RED : O}`, padding: '0.8rem 1rem', marginBottom: '0.9rem' }}>
        <div style={sectionTitle(th, { marginBottom: 4 })}>Have the AI read this lease's documents</div>
        <div style={{ color: th.muted, fontSize: '0.84rem', marginBottom: '0.5rem' }}>
          It reads every PDF on the Documents tab, oldest first, and proposes the lease terms with the page and wording each one comes from.
          Nothing on this lease changes until you approve it.
        </div>
        {active ? (
          <div role="status" aria-live="polite" style={{ color: th.text, fontSize: '0.9rem', display: 'flex', gap: '0.6rem', alignItems: 'center' }}>
            <span aria-hidden="true" style={{ width: 10, height: 10, borderRadius: 999, background: BLUE, display: 'inline-block', opacity: 0.8 }} />
            <span>{runLine(run)}</span>
          </div>
        ) : (<>
          {run?.status === 'failed' && <div role="alert" style={{ color: RED, fontSize: '0.86rem', marginBottom: '0.5rem' }}>{runLine(run)} {actualCostLine(run)}</div>}
          {shownRun && <div style={{ color: th.muted, fontSize: '0.8rem', marginBottom: '0.5rem' }}>
            Last finished review: {fmtStamp(shownRun.finished_at)}{shownRun.requested_by ? `, started by ${shownRun.requested_by}` : ''}. {actualCostLine(shownRun)}
          </div>}
          <div style={{ color: th.text, fontSize: '0.9rem', fontWeight: 600 }}>{costLine(estimate)}</div>
          {otherCount > 0 && <div style={{ color: th.muted, fontSize: '0.78rem' }}>{otherCount} other file{otherCount === 1 ? ' is' : 's are'} not PDF and will not be read.</div>}
          {!enabled && <div style={{ color: AMBER, fontSize: '0.84rem', marginTop: 6 }}>AI review is not switched on yet. Ask IT to turn it on.</div>}
          {enabled && blocked && pdfCount > 0 && <div style={{ color: AMBER, fontSize: '0.84rem', marginTop: 6 }}>{blocked}</div>}
          {asking === 'start' ? (
            <div style={{ marginTop: '0.6rem', padding: '0.6rem 0.75rem', border: `1px solid ${th.cardBorder}`, borderRadius: 8 }}>
              <div style={{ color: th.text, fontSize: '0.86rem', marginBottom: '0.5rem' }}>
                This sends {pdfCount} PDF document{pdfCount === 1 ? '' : 's'} to the AI service to be read and will cost about <b>${estimate.usd.toFixed(2)}</b>.
                {shownRun ? ' The values from the last review stay on record; the new review replaces what is shown here.' : ''} Start it?
              </div>
              <button style={small(th)} disabled={busy} onClick={start}>{busy ? 'Starting…' : 'Yes, start the review'}</button>{' '}
              <button style={ghost(th)} disabled={busy} onClick={() => setAsking(null)}>Cancel</button>
            </div>
          ) : (
            <button style={small(th, { marginTop: '0.6rem', opacity: canStart ? 1 : 0.5 })} disabled={!canStart || busy} onClick={() => setAsking('start')}>
              {shownRun ? 'Review again' : 'Start AI review'}
            </button>
          )}
        </>)}
      </div>

      {shownRun && (
        <div style={{ display: 'flex', gap: '1rem', flexWrap: 'wrap', alignItems: 'flex-start' }}>
          <DocPane th={th} focus={focus} />
          <div style={{ flex: '1 1 420px', minWidth: 0 }}>
            <div style={{ display: 'flex', gap: '0.6rem', alignItems: 'center', flexWrap: 'wrap', marginBottom: '0.6rem' }}>
              <div style={{ color: th.text, fontSize: '0.88rem', flex: '1 1 220px' }}>
                <b>{counts.waiting}</b> waiting for you · {counts.decided} decided{counts.replaced ? ` · ${counts.replaced} replaced by later documents` : ''}
              </div>
              {counts.safe > 0 && asking !== 'all' && <button style={ghost(th)} disabled={busy} onClick={() => setAsking('all')}>Approve the {counts.safe} checked text term{counts.safe === 1 ? '' : 's'}</button>}
            </div>
            {asking === 'all' && (
              <div style={{ ...card(th), padding: '0.6rem 0.75rem', marginBottom: '0.6rem' }}>
                <div style={{ color: th.text, fontSize: '0.86rem', marginBottom: '0.5rem' }}>
                  Approve {counts.safe} term{counts.safe === 1 ? '' : 's'} in one go? Only wording terms whose quote was found on the page and that the AI was confident about.
                  Names, dates, rent, deposits and options are never included: you approve those one at a time.
                </div>
                <button style={small(th)} disabled={busy} onClick={approveSafe}>{busy ? 'Approving…' : `Yes, approve ${counts.safe}`}</button>{' '}
                <button style={ghost(th)} disabled={busy} onClick={() => setAsking(null)}>Cancel</button>
              </div>
            )}
            {!topics.length && <div style={{ color: th.muted }}>The review finished but found no terms to propose.</div>}
            {topics.map(topic => (
              <div key={topic.key} style={{ marginBottom: '1rem' }}>
                <div style={microLabel(th, { marginBottom: 6 })}>{topic.label}</div>
                {topic.terms.map(term => <Term key={term.key} th={th} term={term} busy={busy} focus={focus} onShow={setFocus} onDecide={decide} />)}
              </div>
            ))}
            <NotFound th={th} run={shownRun} />
          </div>
        </div>
      )}
    </div>
  );
}

// ── The document pane: the PDF, opened at the cited page ────────────────────────────────────────
function DocPane({ th, focus }) {
  const cache = useRef(new Map()); // document id → object URL, so moving between pages of one PDF does not download it again
  const [url, setUrl] = useState(null);
  const [state, setState] = useState('');
  const docId = focus?.document_id ?? null;
  useEffect(() => () => { for (const u of cache.current.values()) URL.revokeObjectURL(u); cache.current.clear(); }, []);
  useEffect(() => {
    if (!docId) { setUrl(null); return undefined; }
    if (cache.current.has(docId)) { setUrl(cache.current.get(docId)); setState(''); return undefined; }
    let on = true;
    setUrl(null); setState('Opening the document…');
    pmDownloadDoc(docId).then(blob => {
      const u = URL.createObjectURL(blob);
      cache.current.set(docId, u);
      if (on) { setUrl(u); setState(''); }
    }).catch(e => { if (on) setState(`Could not open the document. ${e.message}`); });
    return () => { on = false; };
  }, [docId]);

  return (
    <div style={{ flex: '1 1 420px', minWidth: 0, position: 'sticky', top: 8, alignSelf: 'flex-start' }}>
      <div style={{ ...card(th), padding: '0.6rem 0.75rem' }}>
        {!focus ? <div style={{ color: th.muted, fontSize: '0.85rem' }}>Press "Show page" on a value to see where it comes from.</div> : (<>
          <div style={{ display: 'flex', gap: '0.6rem', alignItems: 'baseline', flexWrap: 'wrap', marginBottom: '0.4rem' }}>
            <span style={{ fontFamily: FONTS.head, fontWeight: 900, fontSize: '1.15rem', color: O }}>Page {focus.page}</span>
            <span style={{ color: th.text, fontSize: '0.85rem', fontWeight: 600, overflowWrap: 'anywhere' }}>{focus.name || 'Document'}</span>
            {url && <a href={url} download={focus.name || 'document.pdf'} style={{ color: th.muted, fontSize: '0.78rem', marginLeft: 'auto' }}>Download</a>}
          </div>
          {state && <div style={{ color: /Could not/.test(state) ? RED : th.muted, fontSize: '0.85rem', padding: '1rem 0' }} role="status">{state}</div>}
          {/* The key changes with the page so the viewer is rebuilt and jumps there; "#page=" is understood by Chrome, Edge and Firefox. */}
          {url && <iframe key={`${docId}:${focus.page}`} title={`${focus.name || 'Document'}, page ${focus.page}`} src={`${url}#page=${focus.page}`}
            style={{ width: '100%', height: '74vh', border: `1px solid ${th.cardBorder}`, borderRadius: 6, background: '#fff' }} />}
          {url && <div style={{ color: th.muted, fontSize: '0.72rem', marginTop: 4 }}>If the document does not open at the right place, go to page {focus.page} in the viewer.</div>}
        </>)}
      </div>
    </div>
  );
}

// ── One term: the value in force, and the ones later documents replaced ─────────────────────────
function Term({ th, term, busy, focus, onShow, onDecide }) {
  const [open, setOpen] = useState(false);
  return (
    <div style={{ ...card(th), padding: '0.7rem 0.85rem', marginBottom: '0.5rem' }}>
      <div style={sectionTitle(th, { fontSize: '0.88rem', marginBottom: 6 })}>{term.label}</div>
      {term.live.map(p => <Proposal key={p.id} th={th} p={p} busy={busy} focus={focus} onShow={onShow} onDecide={onDecide} />)}
      {!term.live.length && <div style={{ color: th.muted, fontSize: '0.82rem' }}>A later document removed this term. The earlier wording is below.</div>}
      {term.replaced.length > 0 && (<>
        <button aria-expanded={open} onClick={() => setOpen(o => !o)}
          style={{ background: 'none', border: 'none', padding: 0, marginTop: 6, color: th.muted, cursor: 'pointer', fontSize: '0.78rem', textDecoration: 'underline' }}>
          {open ? 'Hide' : 'Show'} {term.replaced.length} earlier value{term.replaced.length === 1 ? '' : 's'} replaced by a later document
        </button>
        {open && term.replaced.map(p => <Proposal key={p.id} th={th} p={p} busy={busy} focus={focus} onShow={onShow} onDecide={onDecide} replaced />)}
      </>)}
    </div>
  );
}

function Proposal({ th, p, busy, focus, onShow, onDecide, replaced }) {
  const [edit, setEdit] = useState(null); // the value being typed, or null when not editing
  const [problem, setProblem] = useState('');
  const badge = quoteBadge(p.quote_check);
  const showing = focus && focus.document_id === p.document_id && focus.page === p.page;
  const pending = p.status === 'pending';
  const save = async () => {
    const err = await onDecide(p, 'edit', edit);
    if (err) setProblem(err.message); else { setEdit(null); setProblem(''); }
  };
  const startEdit = () => { setProblem(''); setEdit(typeof p.proposed_value === 'object' && p.proposed_value ? { ...p.proposed_value } : String(p.proposed_value ?? '')); };

  return (
    <div style={{ borderTop: `1px solid ${th.cardBorder}`, paddingTop: 8, marginTop: 8, opacity: replaced ? 0.75 : 1 }}>
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(90px, auto) 1fr', gap: '4px 10px', fontSize: '0.86rem' }}>
        <span style={{ color: th.muted }}>In the record now</span>
        <span style={{ color: th.text, overflowWrap: 'anywhere' }}>{showValue(p.type, p.current)}</span>
        <span style={{ color: th.muted }}>{replaced ? 'Earlier value' : 'Proposed'}</span>
        <span style={{ color: th.text, overflowWrap: 'anywhere', fontWeight: 600 }}>
          {p.type === 'text' && p.differs
            ? diffWords(p.current, p.proposed_value).map((d, i) => (d.changed ? <mark key={i} style={{ background: `${AMBER}33`, color: 'inherit', borderRadius: 3 }}>{d.text}</mark> : <span key={i}>{d.text}</span>))
            : <span style={p.differs && !replaced ? { background: `${AMBER}33`, borderRadius: 3, padding: '0 3px' } : undefined}>{showValue(p.type, p.proposed_value)}</span>}
          {!replaced && (p.differs ? <span style={{ ...pill(AMBER), marginLeft: 8 }}>Different from the record</span> : <span style={{ ...pill(GREEN), marginLeft: 8 }}>Matches the record</span>)}
        </span>
      </div>

      {p.quote && <blockquote style={{ margin: '8px 0 6px', padding: '0.4rem 0.7rem', borderLeft: `3px solid ${th.cardBorder}`, color: th.text, fontSize: '0.82rem', fontStyle: 'italic', overflowWrap: 'anywhere' }}>“{p.quote}”</blockquote>}
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', fontSize: '0.78rem', color: th.muted }}>
        <span style={{ overflowWrap: 'anywhere' }}>{p.document_name || 'Document'} · <b style={{ color: th.text }}>page {p.page}</b></span>
        <button style={ghost(th, { padding: '0.2rem 0.55rem', fontSize: '0.74rem', ...(showing ? { borderColor: O, color: O } : {}) })} disabled={!p.document_id}
          onClick={() => onShow({ document_id: p.document_id, name: p.document_name, page: p.page })}>{showing ? 'Showing this page' : 'Show page'}</button>
        <span style={pill(TONE[badge.tone], { whiteSpace: 'normal' })}>{badge.text}</span>
        <span style={pill(p.confidence === 'high' ? GREEN : p.confidence === 'medium' ? AMBER : RED)}>{CONFIDENCE_LABEL[p.confidence] || 'Confidence unknown'}</span>
      </div>

      {!pending && (
        <div style={{ marginTop: 6, fontSize: '0.8rem', color: p.status === 'rejected' ? th.muted : GREEN }}>
          {STATUS_LABEL[p.status] || p.status}{p.decided_by ? ` by ${p.decided_by}` : ''}{p.decided_at ? ` on ${fmtStamp(p.decided_at)}` : ''}
          {p.status === 'edited' ? `. Saved as: ${showValue(p.type, p.applied_value)}` : ''}
        </div>
      )}
      {pending && !replaced && edit === null && (
        <div style={{ marginTop: 8, display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          <button style={small(th)} disabled={busy} onClick={() => onDecide(p, 'approve')}>Approve</button>
          <button style={ghost(th)} disabled={busy} onClick={startEdit}>Edit</button>
          <button style={ghost(th)} disabled={busy} onClick={() => onDecide(p, 'reject')}>Reject</button>
          {p.manual && <span style={{ fontSize: '0.72rem', color: th.muted }}>Approved one at a time</span>}
        </div>
      )}
      {pending && replaced && <div style={{ marginTop: 6 }}><button style={ghost(th)} disabled={busy} onClick={() => onDecide(p, 'reject')}>Dismiss</button></div>}
      {pending && !replaced && edit !== null && (
        <div style={{ marginTop: 8 }}>
          <Editor th={th} type={p.type} value={edit} onChange={setEdit} />
          {problem && <div role="alert" style={{ color: RED, fontSize: '0.8rem', marginTop: 4 }}>{problem}</div>}
          <div style={{ marginTop: 6, display: 'flex', gap: 6 }}>
            <button style={small(th)} disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save this value'}</button>
            <button style={ghost(th)} disabled={busy} onClick={() => { setEdit(null); setProblem(''); }}>Cancel</button>
          </div>
        </div>
      )}
    </div>
  );
}

// The value a person types instead of the proposed one. The server checks it again.
function Editor({ th, type, value, onChange }) {
  const set = (k) => (e) => onChange({ ...value, [k]: e.target.value });
  const labelled = (label, node) => <label style={{ display: 'block', flex: '1 1 130px' }}><div style={microLabel(th, { marginBottom: 2 })}>{label}</div>{node}</label>;
  if (type === 'rent_step') return (
    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
      {labelled('From', <input type="date" value={value.start_date || ''} onChange={set('start_date')} style={field(th)} />)}
      {labelled('To', <input type="date" value={value.end_date || ''} onChange={set('end_date')} style={field(th)} />)}
      {labelled('Monthly amount', <input inputMode="decimal" value={value.monthly_amount ?? ''} onChange={set('monthly_amount')} style={field(th)} />)}
      {labelled('Kind', <select value={value.kind || 'base'} onChange={set('kind')} style={field(th)}>
        <option value="base">base</option><option value="abatement">abatement</option><option value="option">option</option></select>)}
    </div>
  );
  if (type === 'renewal_option') return (
    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
      {labelled('Option number', <input inputMode="numeric" value={value.option_number ?? ''} onChange={set('option_number')} style={field(th)} />)}
      {labelled('Length in months', <input inputMode="numeric" value={value.term_months ?? ''} onChange={set('term_months')} style={field(th)} />)}
      {labelled('Notice opens', <input type="date" value={value.notice_start || ''} onChange={set('notice_start')} style={field(th)} />)}
      {labelled('Notice deadline', <input type="date" value={value.notice_end || ''} onChange={set('notice_end')} style={field(th)} />)}
      {labelled('How notice is given', <input value={value.notice_method || ''} onChange={set('notice_method')} style={field(th)} />)}
      {labelled('How rent is set', <input value={value.rent_terms || ''} onChange={set('rent_terms')} style={field(th)} />)}
    </div>
  );
  if (type === 'date') return <input type="date" aria-label="New value" value={value} onChange={e => onChange(e.target.value)} style={field(th, { width: 'auto' })} />;
  if (type === 'text') return <textarea rows={3} aria-label="New value" value={value} onChange={e => onChange(e.target.value)} style={field(th)} />;
  return <input aria-label="New value" inputMode="decimal" value={value} onChange={e => onChange(e.target.value)} style={field(th, { width: 'auto' })} />;
}

// What the review looked for and did not find, plus what it read.
function NotFound({ th, run }) {
  const [open, setOpen] = useState(false);
  const s = run?.summary || {};
  const labels = useMemo(() => (s.not_stated || []).map(k => k.replace(/_/g, ' ')), [s.not_stated]);
  const scans = (s.documents || []).filter(d => !d.has_text);
  return (
    <div style={{ color: th.muted, fontSize: '0.8rem', marginTop: '0.4rem' }}>
      {scans.length > 0 && <div style={{ color: AMBER, marginBottom: 6 }}>
        {scans.length === 1 ? `"${scans[0].name}" is a scan` : `${scans.length} of the documents are scans`} with no text behind the pages, so quotes from {scans.length === 1 ? 'it' : 'them'} could not be checked automatically. Read those pages yourself before approving.
      </div>}
      {s.rejected > 0 && <div style={{ marginBottom: 6 }}>{s.rejected} answer{s.rejected === 1 ? ' was' : 's were'} left out because {s.rejected === 1 ? 'it was' : 'they were'} not in a usable form.</div>}
      {labels.length > 0 && (<>
        <button aria-expanded={open} onClick={() => setOpen(o => !o)} style={{ background: 'none', border: 'none', padding: 0, color: th.muted, cursor: 'pointer', fontSize: '0.8rem', textDecoration: 'underline' }}>
          {open ? 'Hide' : 'Show'} the {labels.length} term{labels.length === 1 ? '' : 's'} the documents do not state
        </button>
        {open && <div style={{ marginTop: 4 }}>{labels.join(' · ')}</div>}
      </>)}
    </div>
  );
}
