// src/screens/PropertyPortfolio.jsx — Property Management: the lease list (phase 3).
// One search box, filters, one-click preset views, each person's own saved views, a column chooser
// and a spreadsheet download of exactly what is on screen. All the rules are pure and tested:
// filters / presets / columns in ../pm-view.mjs, CSV in ../pm-csv.mjs. Saved views are stored per
// user by pm.mjs (views / saveView / renameView / deleteView).
import { O, btn, card, inp, pill, thCell, tdCell, microLabel } from '../theme.js';
import { pmCall } from '../pm-api.mjs';
import { fmtDate, daysUntil, todayIso, leaseFlags, FLAG_LABELS, filterLeases, totals, sideLabel,
  PRESETS, presetFor, activeFilterCount, filterOptions, LEASE_COLUMNS, DEFAULT_COLUMNS, DEFAULT_SORT, MAX_VIEW_NAME,
  columnValue, columnLabel, sortByColumn, cleanView } from '../pm-view.mjs';
import { leasesCsv, csvFileName, downloadCsv } from '../pm-csv.mjs';
import { PropertySearch } from './PropertySearch.jsx';
import { GREEN, RED, AMBER, BLUE, money, whole, small, ghost, linkButton, ErrorLine, Chip, Tile } from './PropertyBits.jsx';

const { useEffect, useState, useMemo, useCallback } = React;

const FLAG_COLOR = { 'expired-but-active': RED, 'no-documents': AMBER, unverified: AMBER, placeholder: AMBER, 'expiring-soon': BLUE };
const START = { q: '', filters: { status: 'active' }, sort: DEFAULT_SORT, columns: DEFAULT_COLUMNS, viewId: null };
// The list is taken off screen while a lease is open; this brings it back the way it was left.
let remembered = null;
const sameView = (a, b) => JSON.stringify(cleanView(a).value) === JSON.stringify(cleanView(b).value);

function NumberBox({ th, value, onChange, label }) {
  const [text, setText] = useState(value === undefined || value === null ? '' : String(value));
  useEffect(() => { setText(t => (t !== '' && Number(t) === value ? t : value === undefined || value === null ? '' : String(value))); }, [value]);
  return (
    <input value={text} inputMode="decimal" aria-label={label} placeholder="Any" style={inp(th, { padding: '0.4rem 0.55rem', fontSize: '0.85rem' })}
      onChange={e => {
        const t = e.target.value.replace(/[$,\s]/g, '');
        setText(t);
        if (t === '') onChange(undefined); else if (/^\d+(\.\d{0,2})?$/.test(t)) onChange(Number(t));
      }} />
  );
}

export function PropertyPortfolio({ th, leases, error, onRetry, onOpen, onImport }) {
  const today = todayIso();
  const [st, setSt] = useState(() => remembered || START);
  useEffect(() => { remembered = st; }, [st]);
  const { q, filters, sort, columns, viewId } = st;
  const patch = (p) => setSt(s => ({ ...s, ...p }));
  const setFilter = (key, value) => setSt(s => {
    const next = { ...s.filters };
    if (value === undefined || value === null || value === '') delete next[key]; else next[key] = value;
    return { ...s, filters: next };
  });

  const [panel, setPanel] = useState(''); // '' | 'filters' | 'columns'
  const [views, setViews] = useState([]);
  const [viewError, setViewError] = useState('');
  const [busy, setBusy] = useState(false);
  const [naming, setNaming] = useState(null); // null | { mode: 'new' | 'rename', name }
  const [removing, setRemoving] = useState(false);
  const loadViews = useCallback(async () => {
    try { setViews((await pmCall('views')).views || []); setViewError(''); } catch (e) { setViewError(`Your saved views could not be loaded. ${e.message}`); }
  }, []);
  useEffect(() => { loadViews(); }, [loadViews]);

  const current = views.find(v => v.id === viewId) || null;
  const now = { q, filters, sort, columns };
  const changed = current ? !sameView(now, current.view) : false;
  const options = useMemo(() => filterOptions(leases), [leases]);
  const shown = useMemo(() => sortByColumn(filterLeases(leases, { ...filters, q }, today), sort.key, sort.dir, today), [leases, filters, q, sort, today]);
  const t = useMemo(() => totals(leases), [leases]);
  const preset = presetFor(filters);
  const cols = LEASE_COLUMNS.filter(c => columns.includes(c.key));

  const openView = (v) => {
    const c = cleanView(v.view);
    if (!c.ok) { setViewError('That saved view can no longer be opened. Delete it and save it again.'); return; }
    setViewError(''); setNaming(null); setRemoving(false);
    setSt({ ...c.value, viewId: v.id });
  };
  const run = async (fn) => {
    setBusy(true); setViewError('');
    try { await fn(); return true; } catch (e) { setViewError(e.message); return false; } finally { setBusy(false); }
  };
  const saveNamed = () => run(async () => {
    if (naming.mode === 'rename') {
      const r = await pmCall('renameView', { id: current.id, name: naming.name });
      setViews(vs => vs.map(v => (v.id === r.view.id ? r.view : v)));
    } else {
      const r = await pmCall('saveView', { name: naming.name, view: now });
      setViews(vs => [...vs, r.view].sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' })));
      patch({ viewId: r.view.id });
    }
    setNaming(null);
  });
  const saveChanges = () => run(async () => {
    const r = await pmCall('saveView', { id: current.id, name: current.name, view: now });
    setViews(vs => vs.map(v => (v.id === r.view.id ? r.view : v)));
  });
  const removeView = () => run(async () => {
    await pmCall('deleteView', { id: current.id });
    setViews(vs => vs.filter(v => v.id !== current.id));
    setRemoving(false); patch({ viewId: null });
  });
  const exportCsv = () => downloadCsv(csvFileName(current ? current.name : 'Leases', today), leasesCsv(shown, cols.map(c => c.key), today));
  const toggleColumn = (key) => {
    const next = columns.includes(key) ? columns.filter(k => k !== key) : [...columns, key];
    if (next.length) patch({ columns: LEASE_COLUMNS.map(c => c.key).filter(k => next.includes(k)) });
  };

  const select = (key, label, choices, anyLabel = 'Any') => (
    <label style={{ display: 'block' }}>
      <div style={microLabel(th, { marginBottom: 3 })}>{label}</div>
      <select value={filters[key] ?? ''} onChange={e => setFilter(key, e.target.value)} style={inp(th, { padding: '0.4rem 0.55rem', fontSize: '0.85rem' })}>
        <option value="">{anyLabel}</option>
        {choices.map(o => { const [v, l] = Array.isArray(o) ? o : [o, o]; return <option key={v} value={v}>{l}</option>; })}
        {filters[key] && !choices.some(o => (Array.isArray(o) ? o[0] : o) === filters[key]) && <option value={filters[key]}>{filters[key]}</option>}
      </select>
    </label>
  );
  const yesNo = (key, label, yes, no) => (
    <label style={{ display: 'block' }}>
      <div style={microLabel(th, { marginBottom: 3 })}>{label}</div>
      <select value={filters[key] === true ? 'yes' : filters[key] === false ? 'no' : ''} onChange={e => setFilter(key, e.target.value === 'yes' ? true : e.target.value === 'no' ? false : undefined)}
        style={inp(th, { padding: '0.4rem 0.55rem', fontSize: '0.85rem' })}>
        <option value="">Any</option><option value="yes">{yes}</option><option value="no">{no}</option>
      </select>
    </label>
  );
  const dateBox = (key, label) => (
    <label style={{ display: 'block' }}>
      <div style={microLabel(th, { marginBottom: 3 })}>{label}</div>
      <input type="date" value={filters[key] ?? ''} onChange={e => setFilter(key, e.target.value)} style={inp(th, { padding: '0.4rem 0.55rem', fontSize: '0.85rem' })} />
    </label>
  );
  const head = (c) => {
    const right = c.kind === 'money' || c.kind === 'number';
    return (
      <th key={c.key} style={{ ...thCell(th), textAlign: right ? 'right' : 'left', cursor: 'pointer' }} aria-sort={sort.key === c.key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}
        onClick={() => patch({ sort: { key: c.key, dir: sort.key === c.key && sort.dir === 'asc' ? 'desc' : 'asc' } })}>
        {c.label}{sort.key === c.key ? (sort.dir === 'asc' ? ' ▲' : ' ▼') : ''}
      </th>
    );
  };
  const cell = (l, c) => {
    const v = columnValue(l, c.key, today);
    if (c.key === 'name') return <td key={c.key} style={tdCell(th, { fontWeight: 700 })}>{v}</td>;
    if (c.key === 'direction') return <td key={c.key} style={tdCell(th)}><span style={pill(l.direction === 'receivable' ? GREEN : BLUE)}>{sideLabel(l)}</span></td>;
    if (c.key === 'verified') return <td key={c.key} style={tdCell(th)}><span style={pill(l.verified_at ? GREEN : AMBER)}>{l.verified_at ? 'Verified' : 'Not verified'}</span></td>;
    if (c.key === 'flags') return (
      <td key={c.key} style={tdCell(th)}><div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>{leaseFlags(l, today).map(f => <span key={f} style={pill(FLAG_COLOR[f])}>{FLAG_LABELS[f]}</span>)}</div></td>
    );
    if (c.key === 'tags') return <td key={c.key} style={tdCell(th)}><div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>{(l.tags || []).map(x => <span key={x} style={pill(th.muted)}>{x}</span>)}</div></td>;
    if (c.key === 'next_date' || c.key === 'next_notice') return <td key={c.key} style={tdCell(th, { whiteSpace: 'nowrap' })}>{v ? `${fmtDate(v)} (${daysUntil(v, today)}d)` : '—'}</td>;
    if (c.kind === 'money') return <td key={c.key} style={tdCell(th, { textAlign: 'right', whiteSpace: 'nowrap' })}>{money(v)}</td>;
    if (c.kind === 'number') return <td key={c.key} style={tdCell(th, { textAlign: 'right' })}>{whole(v)}</td>;
    if (c.kind === 'date') return <td key={c.key} style={tdCell(th, { whiteSpace: 'nowrap' })}>{fmtDate(v)}</td>;
    return <td key={c.key} style={tdCell(th)}>{v || '—'}</td>;
  };
  const extra = (key, label) => filters[key] != null && filters[key] !== false && (
    <span key={key} style={{ ...pill(O), fontSize: '0.75rem', padding: '0.3rem 0.4rem 0.3rem 0.7rem' }}>
      {label}
      <button aria-label={`Remove: ${label}`} onClick={() => setFilter(key, undefined)} style={{ background: 'none', border: 'none', color: O, cursor: 'pointer', fontWeight: 700, padding: '0 0.3rem' }}>×</button>
    </span>
  );
  const filterCount = activeFilterCount(filters);

  return (
    <div>
      <ErrorLine error={error} onRetry={onRetry} th={th} />
      {leases.length === 0 && (
        <div style={{ ...card(th), padding: '1rem', marginBottom: '1rem' }}>
          <div style={{ fontWeight: 700, color: th.text, marginBottom: 4 }}>No leases yet</div>
          <div style={{ fontSize: '0.85rem', color: th.muted, marginBottom: '0.6rem' }}>Bring the leases, dates, clauses, contacts and documents over from the Occupier export.</div>
          <button style={btn(th)} onClick={onImport}>Import from Occupier</button>
        </div>
      )}
      <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap', marginBottom: '1rem' }}>
        <Tile th={th} label="Leases" value={t.count} sub={`${t.payable} we pay · ${t.receivable} pay us`} />
        <Tile th={th} label="Rent we pay / month" value={money(t.payableMonthly)} />
        <Tile th={th} label="Rent we collect / month" value={money(t.receivableMonthly)} />
        <Tile th={th} label="Square feet" value={whole(t.sqft)} sub="where entered" />
      </div>

      <div style={{ ...card(th), padding: '0.9rem 1rem' }}>
        <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '0.6rem' }}>
          <input value={q} onChange={e => patch({ q: e.target.value })} type="search" maxLength={200}
            placeholder="Search leases, addresses, store numbers, landlords, tenants, contacts and clause text"
            aria-label="Search Property Management" style={inp(th, { flex: 1 })} />
          {q && <button style={ghost(th)} onClick={() => patch({ q: '' })}>Clear</button>}
        </div>

        <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', alignItems: 'center', marginBottom: '0.5rem' }}>
          <Chip th={th} on={filterCount === 0} label="All leases" onClick={() => patch({ filters: {}, viewId: null })} />
          <Chip th={th} on={!preset && filterCount === 1 && filters.status === 'active'} label="Active leases" onClick={() => patch({ filters: { status: 'active' }, viewId: null })} />
          {PRESETS.map(p => <Chip key={p.key} th={th} on={preset === p.key} label={p.label} onClick={() => patch({ filters: { ...p.filters }, viewId: null })} />)}
        </div>
        {views.length > 0 && (
          <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', alignItems: 'center', marginBottom: '0.5rem' }}>
            <span style={microLabel(th)}>My saved views</span>
            {views.map(v => <Chip key={v.id} th={th} on={v.id === viewId} label={v.name} onClick={() => openView(v)} />)}
          </div>
        )}

        <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', alignItems: 'center', marginBottom: '0.6rem' }}>
          <button style={ghost(th, panel === 'filters' ? { border: `1px solid ${O}`, color: O } : {})} aria-expanded={panel === 'filters'} onClick={() => setPanel(p => (p === 'filters' ? '' : 'filters'))}>
            Filters{filterCount ? ` (${filterCount})` : ''}
          </button>
          <button style={ghost(th, panel === 'columns' ? { border: `1px solid ${O}`, color: O } : {})} aria-expanded={panel === 'columns'} onClick={() => setPanel(p => (p === 'columns' ? '' : 'columns'))}>
            Columns ({cols.length})
          </button>
          <button style={ghost(th)} disabled={!shown.length} onClick={exportCsv}>Download spreadsheet (CSV)</button>
          <span style={{ flex: 1 }} />
          {current && !naming && !removing && (<>
            <span style={{ fontSize: '0.8rem', color: th.muted }}>Saved view: <b style={{ color: th.text }}>{current.name}</b>{changed ? ' (changed)' : ''}</span>
            {changed && <button style={small(th)} disabled={busy} onClick={saveChanges}>Save changes</button>}
            <button style={ghost(th)} disabled={busy} onClick={() => setNaming({ mode: 'rename', name: current.name })}>Rename</button>
            <button style={ghost(th)} disabled={busy} onClick={() => setRemoving(true)}>Delete</button>
          </>)}
          {!naming && !removing && <button style={ghost(th)} disabled={busy} onClick={() => setNaming({ mode: 'new', name: '' })}>{current ? 'Save as a new view' : 'Save this view'}</button>}
        </div>
        {naming && (
          <form onSubmit={e => { e.preventDefault(); if (naming.name.trim() && !busy) saveNamed(); }} style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', alignItems: 'center', marginBottom: '0.6rem' }}>
            <input autoFocus value={naming.name} maxLength={MAX_VIEW_NAME} onChange={e => setNaming(n => ({ ...n, name: e.target.value }))}
              placeholder="Name this view, e.g. North stores expiring soon" aria-label="View name" style={inp(th, { flex: '1 1 240px', width: 'auto', padding: '0.45rem 0.6rem', fontSize: '0.9rem' })} />
            <button type="submit" style={small(th)} disabled={busy || !naming.name.trim()}>{busy ? 'Saving…' : naming.mode === 'rename' ? 'Rename' : 'Save view'}</button>
            <button type="button" style={ghost(th)} disabled={busy} onClick={() => setNaming(null)}>Cancel</button>
            {naming.mode === 'new' && <span style={{ fontSize: '0.75rem', color: th.muted, flexBasis: '100%' }}>Saves the search text, filters, sort order and columns you see now. Only you see your saved views.</span>}
          </form>
        )}
        {removing && current && (
          <div role="alertdialog" aria-label="Delete saved view" style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center', marginBottom: '0.6rem', fontSize: '0.85rem', color: th.text }}>
            <span>Delete the saved view “{current.name}”? The leases themselves are not affected.</span>
            <button style={small(th, { background: RED })} disabled={busy} onClick={removeView}>{busy ? 'Deleting…' : 'Delete view'}</button>
            <button style={ghost(th)} disabled={busy} onClick={() => setRemoving(false)}>Keep it</button>
          </div>
        )}
        <ErrorLine error={viewError} th={th} />

        {panel === 'filters' && (
          <div style={{ border: `1px solid ${th.cardBorder}`, borderRadius: 10, padding: '0.8rem', marginBottom: '0.7rem' }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(170px, 1fr))', gap: '0.6rem 0.8rem' }}>
              {select('direction', 'Side', [['payable', 'We pay'], ['receivable', 'Pays us']], 'Both')}
              {select('ownership', 'Ownership', options.ownership)}
              {select('status', 'Status', options.status)}
              {select('state', 'State', options.state)}
              {select('landlord', 'Landlord', options.landlord)}
              {select('tag', 'Tag', options.tag)}
              {dateBox('expFrom', 'Expires on or after')}
              {dateBox('expTo', 'Expires on or before')}
              <label style={{ display: 'block' }}><div style={microLabel(th, { marginBottom: 3 })}>Monthly rent at least</div><NumberBox th={th} label="Monthly rent at least" value={filters.rentMin} onChange={v => setFilter('rentMin', v)} /></label>
              <label style={{ display: 'block' }}><div style={microLabel(th, { marginBottom: 3 })}>Monthly rent at most</div><NumberBox th={th} label="Monthly rent at most" value={filters.rentMax} onChange={v => setFilter('rentMax', v)} /></label>
              {yesNo('verified', 'Verified', 'Verified', 'Not verified')}
              {yesNo('hasDocs', 'Documents', 'Has documents', 'No documents')}
            </div>
            <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', alignItems: 'center', marginTop: '0.7rem' }}>
              {extra('expiringWithinDays', `Expires within ${filters.expiringWithinDays} days`)}
              {extra('noticeWithinDays', `Notice due within ${filters.noticeWithinDays} days`)}
              {extra('needsReview', 'Needs review (not verified or placeholder data)')}
              {filterCount > 0 && <button style={linkButton(th, { fontSize: '0.8rem' })} onClick={() => patch({ filters: {} })}>Clear all filters</button>}
            </div>
            {filters.expFrom && filters.expTo && filters.expFrom > filters.expTo && <div style={{ color: RED, fontSize: '0.78rem', marginTop: 6 }}>The "on or after" date is later than the "on or before" date, so nothing can match.</div>}
            {filters.rentMin != null && filters.rentMax != null && filters.rentMin > filters.rentMax && <div style={{ color: RED, fontSize: '0.78rem', marginTop: 6 }}>The lowest rent is more than the highest rent, so nothing can match.</div>}
          </div>
        )}
        {panel === 'columns' && (
          <div style={{ border: `1px solid ${th.cardBorder}`, borderRadius: 10, padding: '0.8rem', marginBottom: '0.7rem' }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(170px, 1fr))', gap: '0.35rem 0.8rem' }}>
              {LEASE_COLUMNS.map(c => (
                <label key={c.key} style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: '0.85rem', color: th.text, cursor: 'pointer' }}>
                  <input type="checkbox" checked={columns.includes(c.key)} disabled={columns.length === 1 && columns.includes(c.key)} onChange={() => toggleColumn(c.key)} />
                  {c.label}
                </label>
              ))}
            </div>
            <div style={{ display: 'flex', gap: '0.8rem', marginTop: '0.6rem' }}>
              <button style={linkButton(th, { fontSize: '0.8rem' })} onClick={() => patch({ columns: DEFAULT_COLUMNS })}>Standard columns</button>
              <button style={linkButton(th, { fontSize: '0.8rem' })} onClick={() => patch({ columns: LEASE_COLUMNS.map(c => c.key) })}>Show every column</button>
            </div>
            <div style={{ fontSize: '0.75rem', color: th.muted, marginTop: 6 }}>The spreadsheet download has the same columns you tick here.</div>
          </div>
        )}

        <PropertySearch th={th} q={q} onOpen={onOpen} hideKinds={['leases']} />

        <div style={{ fontSize: '0.75rem', color: th.muted, marginBottom: '0.4rem', display: 'flex', justifyContent: 'space-between', gap: '0.5rem', flexWrap: 'wrap' }}>
          <span>{shown.length} of {leases.length} leases{sort.key && !columns.includes(sort.key) ? ` · sorted by ${columnLabel(sort.key).toLowerCase()}` : ''}</span>
          {leases.length > 0 && <button onClick={onImport} style={{ background: 'none', border: 'none', color: th.muted, textDecoration: 'underline', cursor: 'pointer', fontSize: '0.75rem', padding: 0 }}>Import from Occupier</button>}
        </div>

        {leases.length === 0 ? (
          <div style={{ padding: '1.5rem 0', color: th.muted }}>No leases yet. The Occupier import has not been run.</div>
        ) : shown.length === 0 ? (
          <div style={{ padding: '1.2rem 0', color: th.muted }}>
            No leases match{q.trim() ? ' this search' : ''}{filterCount ? `${q.trim() ? ' with' : ''} these filters` : ''}.{' '}
            {(filterCount > 0 || q) && <button style={linkButton(th)} onClick={() => patch({ q: filterCount ? q : '', filters: {} })}>{filterCount ? 'Clear the filters' : 'Clear the search'}</button>}
          </div>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead><tr>{cols.map(head)}</tr></thead>
              <tbody>
                {shown.map(l => (
                  <tr key={l.id} onClick={() => onOpen(l.id)} tabIndex={0} onKeyDown={e => { if (e.key === 'Enter') onOpen(l.id); }}
                    style={{ cursor: 'pointer', borderTop: `1px solid ${th.cardBorder}` }}>
                    {cols.map(c => cell(l, c))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
