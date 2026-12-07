// src/screens/PropertyMgmt.jsx — Property Management (v23.58): the portfolio list and the lease page.
// Exec / IT only; the server (pm.mjs, pm-docs.mjs) enforces that, this screen just never shows otherwise.
// List logic lives in ../pm-view.mjs (tested); calls in ../pm-api.mjs.
import { O, btn, card, inp, pill, thCell, tdCell, microLabel, sectionTitle, FONTS } from '../theme.js';
import { pmCall, pmUploadDoc, pmDownloadDoc } from '../pm-api.mjs';
import { PropertyImport } from './PropertyImport.jsx';
import { UpcomingDates, AlertSettings, DateAck, DateOwners } from './PropertyAlerts.jsx';
import { DateWarnings } from './PropertyWarnings.jsx';
import { DateEditor } from './PropertyDateEditor.jsx';
import { PropertyPortfolio } from './PropertyPortfolio.jsx';
import { PropertyRentRoll } from './PropertyRentRoll.jsx';
import { PropertyMap } from './PropertyMap.jsx';
import { PropertyOccupancy } from './PropertyOccupancy.jsx';
import { PropertyReview } from './PropertyReview.jsx';
import { fmtDate, fmtStamp, daysUntil, todayIso, leaseFlags, FLAG_LABELS, filterLeases, sortLeases, totals, counterparty, sideLabel, anchorPhrase } from '../pm-view.mjs';

const { useEffect, useState, useMemo, useCallback, useRef } = React;

const GREEN = '#16a34a', RED = '#dc2626', AMBER = '#d97706', BLUE = '#2563eb';
const money = (n) => (n === null || n === undefined || n === '' ? '—' : '$' + Number(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const whole = (n) => (n === null || n === undefined || n === '' ? '—' : Number(n).toLocaleString(undefined, { maximumFractionDigits: 0 }));
const fileSize = (n) => (!n ? '' : n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const small = (th, extra) => btn(th, { padding: '0.4rem 0.8rem', fontSize: '0.8rem', ...extra });
const ghost = (th, extra) => small(th, { background: 'transparent', color: th.text, border: `1px solid ${th.cardBorder}`, ...extra });
const FLAG_COLOR = { 'expired-but-active': RED, 'no-documents': AMBER, unverified: AMBER, placeholder: AMBER, 'expiring-soon': BLUE };

function ErrorLine({ error, onRetry, th }) {
  if (!error) return null;
  return (
    <div role="alert" style={{ color: RED, fontSize: '0.85rem', margin: '0.5rem 0', display: 'flex', gap: '0.6rem', alignItems: 'center', flexWrap: 'wrap' }}>
      <span>{error}</span>
      {onRetry && <button style={ghost(th)} onClick={onRetry}>Retry</button>}
    </div>
  );
}

export function PropertyMgmt({ th, user }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [openId, setOpenId] = useState(null);
  // Where to land inside the lease: { tab, clause_id } from a search result, else the Summary tab.
  const [openAt, setOpenAt] = useState(null);
  const openLease = useCallback((leaseId, at) => { setOpenAt(at || null); setOpenId(leaseId); }, []);
  const [importing, setImporting] = useState(false);
  const [view, setView] = useState('Leases');
  const load = useCallback(async () => {
    setError('');
    try { setData(await pmCall('list')); } catch (e) { setError(e.message); }
  }, []);
  useEffect(() => { load(); }, [load]);
  // A link in an alert email, text or notification: /property?lease=123 opens that lease. The
  // "?lease=" is then taken off the address, so going back to the list and refreshing stays on the list.
  useEffect(() => {
    let want = null;
    try { want = new URLSearchParams(window.location.search).get('lease'); } catch {}
    // The Locations page hands a lease over this way (it switches tabs without a new address).
    try { const handed = sessionStorage.getItem('pm_open_lease'); if (handed) { sessionStorage.removeItem('pm_open_lease'); want = want || handed; } } catch {}
    if (!want || !/^[1-9]\d{0,17}$/.test(want)) return;
    setOpenId(Number(want));
    try { window.history.replaceState(window.history.state, '', window.location.pathname); } catch {}
  }, []);

  if (openId) return <LeasePage th={th} id={openId} at={openAt} onBack={() => { setOpenId(null); setOpenAt(null); load(); }} />;
  if (importing) return <PropertyImport th={th} onClose={() => { setImporting(false); load(); }} onChanged={load} />;
  if (!data) return <div style={{ padding: '1rem', color: th.muted }}>{error ? <ErrorLine error={error} onRetry={load} th={th} /> : 'Loading leases…'}</div>;
  return (
    <div>
      <div role="tablist" style={{ display: 'flex', gap: '0.3rem', flexWrap: 'wrap', marginBottom: '0.9rem' }}>
        {VIEWS.map(name => (
          <button key={name} role="tab" aria-selected={view === name} onClick={() => setView(name)}
            style={ghost(th, view === name ? { background: O, color: '#fff', border: `1px solid ${O}` } : {})}>{name}</button>
        ))}
      </div>
      {view === 'Leases' && <PropertyPortfolio th={th} leases={data.leases} error={error} onRetry={load} onOpen={openLease} onImport={() => setImporting(true)} />}
      {view === 'Rent roll' && <PropertyRentRoll th={th} leases={data.leases} onOpen={openLease} />}
      {view === 'Map' && <PropertyMap th={th} leases={data.leases} properties={data.properties} onOpen={openLease} />}
      {view === 'Occupancy cost' && <PropertyOccupancy th={th} leases={data.leases} onOpen={openLease} />}
      {view === 'Upcoming dates' && <UpcomingDates th={th} onOpen={setOpenId} />}
      {view === 'Alert settings' && <AlertSettings th={th} />}
    </div>
  );
}
const VIEWS = ['Leases', 'Rent roll', 'Map', 'Occupancy cost', 'Upcoming dates', 'Alert settings'];

// ── Portfolio ────────────────────────────────────────────────────────────────────────────────────
function Portfolio({ th, leases, error, onRetry, onOpen, onImport }) {
  const today = todayIso();
  const [q, setQ] = useState('');
  const [side, setSide] = useState('');
  const [status, setStatus] = useState('active');
  const [unverified, setUnverified] = useState(false);
  const [expiring, setExpiring] = useState(false);
  const [sort, setSort] = useState({ key: 'name', dir: 'asc' });

  const shown = useMemo(() => sortLeases(filterLeases(leases, {
    q, direction: side || undefined, status: status || undefined,
    verified: unverified ? false : undefined, expiringWithinDays: expiring ? 365 : undefined,
  }, today), sort.key, sort.dir), [leases, q, side, status, unverified, expiring, sort, today]);
  const t = useMemo(() => totals(leases), [leases]);

  const chip = (on, label, onClick) => (
    <button key={label} onClick={onClick} aria-pressed={on}
      style={{ ...pill(on ? O : th.muted), cursor: 'pointer', fontSize: '0.75rem', padding: '0.3rem 0.7rem', background: on ? `${O}22` : 'transparent' }}>{label}</button>
  );
  const head = (key, label, align) => (
    <th style={{ ...thCell(th), textAlign: align || 'left', cursor: 'pointer' }} onClick={() => setSort(s => ({ key, dir: s.key === key && s.dir === 'asc' ? 'desc' : 'asc' }))}>
      {label}{sort.key === key ? (sort.dir === 'asc' ? ' ▲' : ' ▼') : ''}
    </th>
  );
  const tile = (label, value, sub) => (
    <div style={{ ...card(th), padding: '0.9rem 1rem', flex: '1 1 160px', minWidth: 150 }}>
      <div style={microLabel(th)}>{label}</div>
      <div style={{ fontFamily: FONTS.head, fontWeight: 800, fontSize: '1.35rem', color: th.text, marginTop: 4 }}>{value}</div>
      {sub && <div style={{ fontSize: '0.72rem', color: th.muted, marginTop: 2 }}>{sub}</div>}
    </div>
  );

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
        {tile('Leases', t.count, `${t.payable} we pay · ${t.receivable} pay us`)}
        {tile('Rent we pay / month', money(t.payableMonthly))}
        {tile('Rent we collect / month', money(t.receivableMonthly))}
        {tile('Square feet', whole(t.sqft), 'where entered')}
      </div>

      <div style={{ ...card(th), padding: '0.9rem 1rem' }}>
        <input value={q} onChange={e => setQ(e.target.value)} placeholder="Search name, address, landlord, tenant, store #"
          aria-label="Search leases" style={inp(th, { marginBottom: '0.6rem' })} />
        <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', marginBottom: '0.6rem' }}>
          {chip(side === '', 'All', () => setSide(''))}
          {chip(side === 'payable', 'We pay', () => setSide('payable'))}
          {chip(side === 'receivable', 'Pays us', () => setSide('receivable'))}
          <span style={{ width: 8 }} />
          {chip(status === 'active', 'Active', () => setStatus(status === 'active' ? '' : 'active'))}
          {chip(status === 'expired', 'Expired', () => setStatus(status === 'expired' ? '' : 'expired'))}
          {chip(status === 'inactive', 'Inactive', () => setStatus(status === 'inactive' ? '' : 'inactive'))}
          <span style={{ width: 8 }} />
          {chip(unverified, 'Not verified', () => setUnverified(v => !v))}
          {chip(expiring, 'Expiring in 12 months', () => setExpiring(v => !v))}
        </div>
        <div style={{ fontSize: '0.75rem', color: th.muted, marginBottom: '0.4rem', display: 'flex', justifyContent: 'space-between', gap: '0.5rem', flexWrap: 'wrap' }}>
          <span>{shown.length} of {leases.length} leases</span>
          {leases.length > 0 && <button onClick={onImport} style={{ background: 'none', border: 'none', color: th.muted, textDecoration: 'underline', cursor: 'pointer', fontSize: '0.75rem', padding: 0 }}>Import from Occupier</button>}
        </div>

        {leases.length === 0 ? (
          <div style={{ padding: '1.5rem 0', color: th.muted }}>No leases yet. The Occupier import has not been run.</div>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead><tr>
                {head('name', 'Lease')}{head('city', 'Address')}{head('direction', 'Side')}<th style={thCell(th)}>Landlord / tenant</th>
                {head('monthly_base_rent', 'Monthly rent', 'right')}{head('expiration_date', 'Expires')}{head('next_date', 'Next date')}
                {head('doc_count', 'Docs', 'right')}<th style={thCell(th)}>Flags</th>
              </tr></thead>
              <tbody>
                {shown.map(l => {
                  const next = daysUntil(l.next_date, today);
                  return (
                    <tr key={l.id} onClick={() => onOpen(l.id)} tabIndex={0} onKeyDown={e => { if (e.key === 'Enter') onOpen(l.id); }}
                      style={{ cursor: 'pointer', borderTop: `1px solid ${th.cardBorder}` }}>
                      <td style={tdCell(th, { fontWeight: 700 })}>{l.name}</td>
                      <td style={tdCell(th)}>{[l.address, l.city].filter(Boolean).join(', ')}</td>
                      <td style={tdCell(th)}><span style={pill(l.direction === 'receivable' ? GREEN : BLUE)}>{sideLabel(l)}</span></td>
                      <td style={tdCell(th)}>{counterparty(l) || '—'}</td>
                      <td style={tdCell(th, { textAlign: 'right', whiteSpace: 'nowrap' })}>{money(l.monthly_base_rent)}</td>
                      <td style={tdCell(th, { whiteSpace: 'nowrap' })}>{fmtDate(l.expiration_date)}</td>
                      <td style={tdCell(th, { whiteSpace: 'nowrap' })}>{l.next_date ? `${fmtDate(l.next_date)} (${next}d)` : '—'}</td>
                      <td style={tdCell(th, { textAlign: 'right' })}>{l.doc_count}</td>
                      <td style={tdCell(th)}>
                        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                          {leaseFlags(l, today).map(f => <span key={f} style={pill(FLAG_COLOR[f])}>{FLAG_LABELS[f]}</span>)}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

// "Make inactive" keeps the lease and its documents on file but takes it out of the totals and stops
// its alerts. Asked for twice (button, then confirm) because it silences every date on the lease.
function LeaseActiveToggle({ th, lease, busy, onSet }) {
  const [asking, setAsking] = useState(false);
  if (lease.status === 'inactive') {
    return <button style={ghost(th)} disabled={busy} onClick={() => onSet('active')}>Make active again</button>;
  }
  if (!asking) return <button style={ghost(th)} disabled={busy} onClick={() => setAsking(true)}>Make inactive</button>;
  return (
    <span style={{ display: 'inline-flex', gap: '0.4rem', alignItems: 'center', fontSize: '0.82rem', color: th.text }}>
      Stop alerts and take this lease out of the totals?
      <button style={ghost(th)} disabled={busy} onClick={() => { setAsking(false); onSet('inactive'); }}>Yes, make inactive</button>
      <button style={ghost(th)} disabled={busy} onClick={() => setAsking(false)}>Cancel</button>
    </span>
  );
}

// ── Lease page ───────────────────────────────────────────────────────────────────────────────────
const TABS =['Summary', 'Rent', 'Dates', 'Clauses', 'Documents', 'Contacts', 'Notes', 'History', 'AI review'];
const FIELDS = [
  ['name', 'Lease name', 'text'], ['status', 'Status', ['active', 'committed', 'expired', 'terminated', 'inactive']],
  ['direction', 'Side', [['payable', 'We pay'], ['receivable', 'Pays us']]], ['suite', 'Suite / unit', 'text'],
  ['lessor', 'Landlord (lessor)', 'text'], ['lessee', 'Tenant (lessee)', 'text'],
  ['execution_date', 'Signed', 'date'], ['possession_date', 'Possession', 'date'],
  ['commencement_date', 'Lease start', 'date'], ['rent_commencement_date', 'Rent start', 'date'],
  ['expiration_date', 'Expiration', 'date'], ['term_type', 'Term type', 'text'],
  ['monthly_base_rent', 'Monthly base rent', 'money'], ['security_deposit', 'Security deposit', 'money'],
  ['sqft', 'Square feet', 'number'], ['rent_structure', 'Rent structure', 'text'], ['space_type', 'Space type', 'text'],
];
const DATE_STATUS = ['open', 'acknowledged', 'exercised', 'declined', 'done'];

function LeasePage({ th, id, at, onBack }) {
  const [d, setD] = useState(null);
  const [error, setError] = useState('');
  const [tab, setTab] = useState(() => (at && TABS.includes(at.tab) ? at.tab : 'Summary'));
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    setError('');
    try { setD(await pmCall('lease', { id })); } catch (e) { setError(e.message); }
  }, [id]);
  useEffect(() => { load(); }, [load]);
  // Run a write, show its error, reload on success. Returns the error (with .problems) or null.
  const act = async (fn) => {
    setBusy(true); setError('');
    try { await fn(); await load(); return null; } catch (e) { setError(e.message); return e; } finally { setBusy(false); }
  };

  const back = <button style={ghost(th, { marginBottom: '0.75rem' })} onClick={onBack}>← All leases</button>;
  if (!d) return <div>{back}<div style={{ color: th.muted }}>{error ? <ErrorLine error={error} onRetry={load} th={th} /> : 'Loading lease…'}</div></div>;
  const { lease, property } = d;
  const today = todayIso();

  return (
    <div>
      {back}
      <div style={{ display: 'flex', gap: '0.6rem', alignItems: 'center', flexWrap: 'wrap', marginBottom: '0.3rem' }}>
        <h2 style={{ fontFamily: FONTS.head, fontWeight: 900, fontSize: '1.3rem', color: th.text, margin: 0 }}>{lease.name}</h2>
        <span style={pill(lease.status === 'active' ? GREEN : th.muted)}>{lease.status}</span>
        <span style={pill(lease.direction === 'receivable' ? GREEN : BLUE)}>{sideLabel(lease)}</span>
        <LeaseActiveToggle th={th} lease={lease} busy={busy} onSet={(status) => act(() => pmCall('saveLease', { lease: { id, status } }))} />
      </div>
      <div style={{ color: th.muted, fontSize: '0.85rem', marginBottom: '0.75rem' }}>
        {[property?.address, property?.city, property?.state, property?.zip].filter(Boolean).join(', ')}
      </div>

      {lease.verified_at ? (
        <div style={{ fontSize: '0.8rem', color: th.muted, marginBottom: '0.75rem' }}>
          Verified by {lease.verified_by || 'someone'} on {fmtStamp(lease.verified_at)}.{' '}
          <button style={ghost(th)} disabled={busy} onClick={() => act(() => pmCall('setVerified', { id, verified: false }))}>Undo</button>
        </div>
      ) : (
        <div style={{ ...card(th), borderLeft: `3px solid ${AMBER}`, padding: '0.7rem 0.9rem', marginBottom: '0.75rem', display: 'flex', gap: '0.75rem', alignItems: 'center', flexWrap: 'wrap' }}>
          <span style={{ color: th.text, fontSize: '0.85rem', flex: '1 1 260px' }}>
            <b>Not verified.</b> {lease.occupier_id ? `Imported from Occupier on ${fmtStamp(lease.created_at)}; ` : ''}check it against the lease documents before relying on it.
          </span>
          <button style={small(th)} disabled={busy} onClick={() => act(() => pmCall('setVerified', { id, verified: true }))}>Mark verified</button>
        </div>
      )}
      <ErrorLine error={error} th={th} />

      <div role="tablist" style={{ display: 'flex', gap: '0.3rem', flexWrap: 'wrap', marginBottom: '0.75rem' }}>
        {TABS.map(name => {
          const n = { Rent: d.rent_steps, Dates: d.dates, Clauses: d.clauses, Documents: d.documents, Contacts: d.contacts, Notes: d.notes }[name];
          return (
            <button key={name} role="tab" aria-selected={tab === name} onClick={() => setTab(name)}
              style={ghost(th, tab === name ? { background: O, color: '#fff', border: `1px solid ${O}` } : {})}>
              {name}{n ? ` (${n.length})` : ''}
            </button>
          );
        })}
      </div>

      <div style={{ ...card(th), padding: '1rem' }}>
        {tab === 'Summary' && <Summary th={th} lease={lease} dates={d.dates} busy={busy} act={act} />}
        {tab === 'Rent' && <Rent th={th} d={d} busy={busy} act={act} />}
        {tab === 'Dates' && <Dates th={th} d={d} today={today} busy={busy} act={act} />}
        {tab === 'Clauses' && <Clauses th={th} clauses={d.clauses} focusId={at?.clause_id} />}
        {tab === 'Documents' && <Documents th={th} d={d} reload={load} />}
        {tab === 'Contacts' && <Contacts th={th} contacts={d.contacts} />}
        {tab === 'Notes' && <Notes th={th} d={d} busy={busy} act={act} />}
        {tab === 'History' && <History th={th} leaseId={lease.id} />}
        {tab === 'AI review' && <PropertyReview th={th} lease={lease} onChanged={load} />}
      </div>
    </div>
  );
}

function Summary({ th, lease, dates, busy, act }) {
  const [edit, setEdit] = useState(null);
  const [problems, setProblems] = useState([]);
  const [moved, setMoved] = useState([]); // dates the last save moved because they are set automatically from a lease date
  const follows = (dates || []).filter(x => x.anchor && x.anchor !== 'none' && !x.manual_override && x.status === 'open' && x.offset_days != null).length;
  const show = (key, kind) => {
    const v = lease[key];
    if (kind === 'date') return fmtDate(v);
    if (kind === 'money') return money(v);
    if (kind === 'number') return whole(v);
    if (Array.isArray(kind)) { const o = kind.find(x => (Array.isArray(x) ? x[0] : x) === v); return (Array.isArray(o) ? o[1] : o) || v || '—'; }
    return v || '—';
  };
  const field = (key, kind) => {
    const set = (v) => setEdit(e => ({ ...e, [key]: v }));
    const style = inp(th, { padding: '0.45rem 0.6rem', fontSize: '0.9rem', ...(problems.includes(key) ? { border: `1px solid ${RED}` } : {}) });
    if (Array.isArray(kind)) return (
      <select value={edit[key] ?? ''} onChange={e => set(e.target.value)} style={style}>
        {kind.map(o => { const [v, l] = Array.isArray(o) ? o : [o, o]; return <option key={v} value={v}>{l}</option>; })}
      </select>
    );
    return <input type={kind === 'date' ? 'date' : 'text'} inputMode={kind === 'money' || kind === 'number' ? 'decimal' : undefined}
      value={edit[key] ?? ''} onChange={e => set(e.target.value)} style={style} />;
  };
  const save = async () => {
    const changes = { id: lease.id };
    for (const [key] of FIELDS) changes[key] = edit[key] === '' ? null : edit[key];
    changes.description = edit.description || null;
    let reply = null;
    const err = await act(async () => { reply = await pmCall('saveLease', { lease: changes }); });
    if (err) setProblems(err.problems || []); else { setEdit(null); setProblems([]); setMoved(reply?.recomputed || []); }
  };

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem', marginBottom: '0.6rem' }}>
        {edit ? (<>
          <button style={ghost(th)} disabled={busy} onClick={() => { setEdit(null); setProblems([]); }}>Cancel</button>
          <button style={small(th)} disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save'}</button>
        </>) : <button style={ghost(th)} onClick={() => setEdit({ ...lease, description: lease.description || '' })}>Edit</button>}
      </div>
      {edit && lease.verified_at && <div style={{ fontSize: '0.78rem', color: AMBER, marginBottom: '0.5rem' }}>Changing a date or the rent will mark this lease as not verified.</div>}
      {edit && follows > 0 && <div style={{ fontSize: '0.78rem', color: th.muted, marginBottom: '0.5rem' }}>{follows} date{follows === 1 ? ' on the Dates tab is' : 's on the Dates tab are'} set automatically from this lease's dates and will move if you change them.</div>}
      {!edit && moved.length > 0 && (
        <div role="status" style={{ borderLeft: `3px solid ${BLUE}`, padding: '0.5rem 0.8rem', marginBottom: '0.6rem', color: th.text, fontSize: '0.85rem' }}>
          <b>{moved.length} date{moved.length === 1 ? ' was' : 's were'} moved to match.</b>
          {moved.map(m => <div key={m.id} style={{ color: th.muted, fontSize: '0.8rem' }}>{m.type}: {m.field === 'notice_end' ? 'notice deadline' : 'effective date'} {fmtDate(m.before)} → {fmtDate(m.after)}</div>)}
        </div>
      )}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: '0.75rem 1rem' }}>
        {FIELDS.map(([key, label, kind]) => (
          <label key={key} style={{ display: 'block' }}>
            <div style={microLabel(th, { marginBottom: 3, color: problems.includes(key) ? RED : th.muted })}>{label}</div>
            {edit ? field(key, kind) : <div style={{ color: th.text, fontSize: '0.92rem' }}>{show(key, kind)}</div>}
          </label>
        ))}
      </div>
      <div style={{ marginTop: '0.9rem' }}>
        <div style={microLabel(th, { marginBottom: 3 })}>Description</div>
        {edit ? <textarea rows={4} value={edit.description} onChange={e => setEdit(x => ({ ...x, description: e.target.value }))} style={inp(th, { fontSize: '0.9rem' })} />
          : <div style={{ color: th.text, fontSize: '0.9rem', whiteSpace: 'pre-wrap' }}>{lease.description || '—'}</div>}
      </div>
      {(lease.tags || []).length > 0 && (
        <div style={{ marginTop: '0.9rem', display: 'flex', gap: 6, flexWrap: 'wrap' }}>{lease.tags.map(t => <span key={t} style={pill(th.muted)}>{t}</span>)}</div>
      )}
    </div>
  );
}

function Rent({ th, d, busy, act }) {
  const blank = { start_date: '', end_date: '', monthly_amount: '', kind: 'base' };
  const [row, setRow] = useState(null);
  const save = async () => {
    const err = await act(() => pmCall('saveRentStep', { rent_step: { ...row, lease_id: d.lease.id, end_date: row.end_date || null, source: row.source || 'manual' } }));
    if (!err) setRow(null);
  };
  const cell = (key, type) => <input type={type} value={row[key] ?? ''} onChange={e => setRow(r => ({ ...r, [key]: e.target.value }))} aria-label={key}
    inputMode={type === 'text' ? 'decimal' : undefined} style={inp(th, { padding: '0.4rem 0.5rem', fontSize: '0.85rem' })} />;
  return (
    <div>
      {d.rent_steps.length === 0 && !row && <div style={{ color: th.muted, marginBottom: '0.6rem' }}>No rent schedule yet.</div>}
      {(d.rent_steps.length > 0 || row) && (
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead><tr><th style={thCell(th)}>From</th><th style={thCell(th)}>To</th><th style={thCell(th, { textAlign: 'right' })}>Monthly</th><th style={thCell(th)}>Kind</th><th style={thCell(th)}>Source</th><th style={thCell(th)} /></tr></thead>
            <tbody>
              {d.rent_steps.map(s => (
                <tr key={s.id} style={{ borderTop: `1px solid ${th.cardBorder}` }}>
                  <td style={tdCell(th)}>{fmtDate(s.start_date)}</td><td style={tdCell(th)}>{fmtDate(s.end_date)}</td>
                  <td style={tdCell(th, { textAlign: 'right' })}>{money(s.monthly_amount)}</td><td style={tdCell(th)}>{s.kind}</td><td style={tdCell(th)}>{s.source}</td>
                  <td style={tdCell(th, { textAlign: 'right' })}><button style={ghost(th)} onClick={() => setRow({ ...s, end_date: s.end_date || '' })}>Edit</button></td>
                </tr>
              ))}
              {row && (
                <tr style={{ borderTop: `1px solid ${th.cardBorder}` }}>
                  <td style={tdCell(th)}>{cell('start_date', 'date')}</td><td style={tdCell(th)}>{cell('end_date', 'date')}</td><td style={tdCell(th)}>{cell('monthly_amount', 'text')}</td>
                  <td style={tdCell(th)}>
                    <select value={row.kind} onChange={e => setRow(r => ({ ...r, kind: e.target.value }))} style={inp(th, { padding: '0.4rem 0.5rem', fontSize: '0.85rem' })}>
                      {['base', 'abatement', 'option'].map(k => <option key={k}>{k}</option>)}
                    </select>
                  </td>
                  <td style={tdCell(th)} />
                  <td style={tdCell(th, { whiteSpace: 'nowrap', textAlign: 'right' })}>
                    <button style={ghost(th)} disabled={busy} onClick={() => setRow(null)}>Cancel</button>{' '}
                    <button style={small(th)} disabled={busy} onClick={save}>Save</button>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
      {!row && <button style={ghost(th, { marginTop: '0.6rem' })} onClick={() => setRow(blank)}>Add rent period</button>}
    </div>
  );
}

function Dates({ th, d, today, busy, act }) {
  // Who can own a date and who the default owners are (for the Owners column). The tab works without it.
  const [settings, setSettings] = useState(null);
  useEffect(() => { let on = true; pmCall('alertSettings').then(s => { if (on) setSettings(s); }).catch(() => {}); return () => { on = false; }; }, []);
  // "acknowledged" goes through its own actions so who and when are recorded; the rest is a plain status change.
  const setStatus = (x, status) => act(() => (status === 'acknowledged' ? pmCall('acknowledgeDate', { id: x.id })
    : x.status === 'acknowledged' && status === 'open' ? pmCall('unacknowledgeDate', { id: x.id })
    : pmCall('saveDate', { date: { id: x.id, status } })));
  // The add / edit form: null = closed, 'new' = adding, otherwise the date being edited.
  const [editing, setEditing] = useState(null);
  const saveDate = async (payload) => { const err = await act(() => pmCall('saveDate', { date: payload })); if (!err) setEditing(null); return err; };
  const editor = editing && <DateEditor key={editing === 'new' ? 'new' : editing.id} th={th} lease={d.lease} date={editing === 'new' ? null : editing} busy={busy} onSave={saveDate} onCancel={() => setEditing(null)} />;
  const addButton = !editing && <button style={ghost(th, { marginTop: '0.6rem' })} onClick={() => setEditing('new')}>Add a date</button>;
  if (!d.dates.length) return <div><div style={{ color: th.muted }}>No critical dates on this lease.</div>{addButton}{editor}</div>;
  return (
    <div>
    <div style={{ overflowX: 'auto' }}>
      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
        <thead><tr><th style={thCell(th)}>Type</th><th style={thCell(th)}>Notice opens</th><th style={thCell(th)}>Notice deadline</th><th style={thCell(th)}>Effective</th><th style={thCell(th)}>Days left</th><th style={thCell(th)}>Status</th><th style={thCell(th)}>Acknowledged</th><th style={thCell(th)}>Alert owners</th><th style={thCell(th)}>Warnings</th><th style={thCell(th)} /></tr></thead>
        <tbody>
          {d.dates.map(x => {
            const left = daysUntil(x.notice_end || x.effective_date, today);
            const quiet = x.ack_current || ['exercised', 'declined', 'done'].includes(x.status);
            const color = quiet || left === null ? th.muted : left < 0 ? RED : left <= 90 ? AMBER : th.text;
            return (
              <tr key={x.id} style={{ borderTop: `1px solid ${th.cardBorder}` }}>
                <td style={tdCell(th)}><b>{x.type}</b>{x.description && <div style={{ color: th.muted, fontSize: '0.75rem', maxWidth: 420 }}>{x.description}</div>}
                  {anchorPhrase(x.anchor, x.offset_days) && <div style={{ color: x.manual_override ? AMBER : BLUE, fontSize: '0.72rem' }}>
                    {x.manual_override ? 'Changed by hand, so it no longer moves with the lease' : `Set automatically: ${anchorPhrase(x.anchor, x.offset_days)}`}</div>}</td>
                <td style={tdCell(th)}>{fmtDate(x.notice_start)}</td><td style={tdCell(th)}>{fmtDate(x.notice_end)}</td><td style={tdCell(th)}>{fmtDate(x.effective_date)}</td>
                <td style={tdCell(th, { color, fontWeight: 700 })}>{left === null ? '—' : left < 0 ? `${-left} days ago` : left}</td>
                <td style={tdCell(th)}>
                  <select value={x.status} disabled={busy} aria-label={`Status of ${x.type}`} style={inp(th, { padding: '0.35rem 0.5rem', fontSize: '0.8rem', width: 'auto' })}
                    onChange={e => setStatus(x, e.target.value)}>
                    {DATE_STATUS.map(s => <option key={s}>{s}</option>)}
                  </select>
                </td>
                <td style={tdCell(th)}><DateAck th={th} date={x} acked={x.ack_current} busy={busy}
                  onAck={() => setStatus(x, 'acknowledged')} onUndo={() => setStatus(x, 'open')} /></td>
                <td style={tdCell(th)}><DateOwners th={th} date={x} settings={settings} busy={busy}
                  onSave={(dt, ids) => act(() => pmCall('setDateOwners', { id: dt.id, user_ids: ids }))} /></td>
                <td style={tdCell(th)}><DateWarnings th={th} date={x} busy={busy}
                  onSave={(dt, tiers) => act(() => pmCall('setDateTiers', { id: dt.id, tiers }))} /></td>
                <td style={tdCell(th, { textAlign: 'right' })}><button style={ghost(th)} disabled={busy} aria-label={`Edit ${x.type}`} onClick={() => setEditing(x)}>Edit</button></td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
    {addButton}{editor}
    </div>
  );
}

function Clauses({ th, clauses, focusId }) {
  const [type, setType] = useState('');
  const [q, setQ] = useState('');
  // A clause opened from a search result starts expanded, is scrolled to and is marked.
  const [open, setOpen] = useState(() => (focusId ? { [focusId]: true } : {}));
  useEffect(() => {
    if (!focusId) return;
    try { document.getElementById(`pm-clause-${focusId}`)?.scrollIntoView({ block: 'center' }); } catch {}
  }, [focusId]);
  const types = useMemo(() => [...new Set(clauses.map(c => c.type).filter(Boolean))].sort(), [clauses]);
  const shown = clauses.filter(c => (!type || c.type === type) && (!q || `${c.title || ''} ${c.body || ''}`.toLowerCase().includes(q.toLowerCase())));
  if (!clauses.length) return <div style={{ color: th.muted }}>No clauses were abstracted for this lease.</div>;
  return (
    <div>
      <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginBottom: '0.75rem' }}>
        <select value={type} onChange={e => setType(e.target.value)} aria-label="Clause type" style={inp(th, { width: 'auto', padding: '0.45rem 0.6rem', fontSize: '0.85rem' })}>
          <option value="">All types ({clauses.length})</option>{types.map(t => <option key={t}>{t}</option>)}
        </select>
        <input value={q} onChange={e => setQ(e.target.value)} placeholder="Search clause text" aria-label="Search clause text" style={inp(th, { flex: '1 1 200px', width: 'auto', padding: '0.45rem 0.6rem', fontSize: '0.85rem' })} />
      </div>
      {shown.map(c => (
        <div key={c.id} id={`pm-clause-${c.id}`} style={{ borderTop: `1px solid ${th.cardBorder}`, padding: '0.7rem 0', ...(focusId && String(c.id) === String(focusId) ? { borderLeft: `3px solid ${O}`, paddingLeft: '0.7rem', background: `${O}0d` } : {}) }}>
          <div style={sectionTitle(th, { fontSize: '0.85rem' })}>{c.type}{c.title ? ` · ${c.title}` : ''}</div>
          {(c.section || c.source_document || c.page) && <div style={{ color: th.muted, fontSize: '0.72rem' }}>{[c.section && `Section ${c.section}`, c.source_document, c.page && `p. ${c.page}`].filter(Boolean).join(' · ')}</div>}
          <div style={{ color: th.text, fontSize: '0.85rem', whiteSpace: 'pre-wrap', marginTop: 4, ...(open[c.id] ? {} : { display: '-webkit-box', WebkitLineClamp: 6, WebkitBoxOrient: 'vertical', overflow: 'hidden' }) }}>{c.body}</div>
          {(c.body || '').length > 500 && <button style={ghost(th, { marginTop: 6 })} onClick={() => setOpen(o => ({ ...o, [c.id]: !o[c.id] }))}>{open[c.id] ? 'Show less' : 'Show more'}</button>}
        </div>
      ))}
      {!shown.length && <div style={{ color: th.muted }}>Nothing matches.</div>}
    </div>
  );
}

function Documents({ th, d, reload }) {
  const [jobs, setJobs] = useState([]);
  const [error, setError] = useState('');
  const [opening, setOpening] = useState(null);
  const [viewing, setViewing] = useState(null); // { name, url, type, inline }
  const pick = useRef(null);
  const closeViewer = () => setViewing(v => { if (v) URL.revokeObjectURL(v.url); return null; });
  useEffect(() => () => closeViewer(), []);
  const groups = useMemo(() => {
    const m = new Map();
    for (const x of d.documents) { if (!m.has(x.folder)) m.set(x.folder, []); m.get(x.folder).push(x); }
    return [...m.entries()];
  }, [d.documents]);
  const open = async (doc) => {
    setError(''); setOpening(doc.id);
    try {
      const blob = await pmDownloadDoc(doc.id);
      closeViewer();
      setViewing({ name: doc.name, url: URL.createObjectURL(blob), type: blob.type, inline: blob.inline });
    } catch (e) { setError(`${doc.name}: ${e.message}`); } finally { setOpening(null); }
  };
  const upload = async (files) => {
    setError('');
    const list = [...files].map(f => ({ name: f.name, file: f, pct: 0, state: 'waiting' }));
    setJobs(list);
    const patch = (i, p) => setJobs(js => js.map((j, k) => (k === i ? { ...j, ...p } : j)));
    for (let i = 0; i < list.length; i++) {
      patch(i, { state: 'uploading' });
      try {
        const r = await pmUploadDoc(d.lease.id, '', list[i].file, (pct) => patch(i, { pct }));
        patch(i, { state: r.exists ? 'already stored' : 'done', pct: 1 });
      } catch (e) { patch(i, { state: `failed: ${e.message}` }); }
    }
    await reload();
  };
  return (
    <div>
      <ErrorLine error={error} th={th} />
      {viewing && ReactDOM.createPortal(
        <div role="dialog" aria-modal="true" aria-label={viewing.name}
          style={{ position: 'fixed', inset: 0, zIndex: 100000, background: 'rgba(0,0,0,0.75)', display: 'flex', flexDirection: 'column', padding: 'max(0.75rem, env(safe-area-inset-top)) 0.75rem 0.75rem' }}>
          <div style={{ display: 'flex', gap: '0.6rem', alignItems: 'center', marginBottom: '0.5rem', flexWrap: 'wrap' }}>
            <div style={{ color: '#fff', fontWeight: 700, fontSize: '0.9rem', flex: '1 1 200px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{viewing.name}</div>
            <a href={viewing.url} download={viewing.name} style={{ ...small(th), textDecoration: 'none' }}>Download</a>
            <button style={small(th, { background: '#fff', color: '#111' })} onClick={closeViewer}>Close</button>
          </div>
          <div style={{ flex: 1, minHeight: 0, background: '#fff', borderRadius: 8, overflow: 'auto', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            {!viewing.inline ? <div style={{ color: '#333', padding: '2rem', textAlign: 'center' }}>This type of file can't be shown here. Use Download.</div>
              : viewing.type === 'application/pdf' ? <iframe title={viewing.name} src={viewing.url} style={{ width: '100%', height: '100%', border: 'none' }} />
              : <img alt={viewing.name} src={viewing.url} style={{ maxWidth: '100%', maxHeight: '100%' }} />}
          </div>
        </div>,
        document.body
      )}
      {!d.documents.length && <div style={{ color: th.muted, marginBottom: '0.6rem' }}>No documents on this lease yet.</div>}
      {groups.map(([folder, docs]) => (
        <div key={folder || '_'} style={{ marginBottom: '0.75rem' }}>
          {folder && <div style={microLabel(th, { marginBottom: 4 })}>{folder}</div>}
          {docs.map(x => (
            <div key={x.id} style={{ display: 'flex', gap: '0.6rem', alignItems: 'center', borderTop: `1px solid ${th.cardBorder}`, padding: '0.45rem 0', flexWrap: 'wrap' }}>
              <button onClick={() => open(x)} disabled={opening === x.id}
                style={{ background: 'none', border: 'none', padding: 0, color: O, cursor: 'pointer', fontSize: '0.88rem', fontWeight: 600, textAlign: 'left', flex: '1 1 240px' }}>
                {opening === x.id ? 'Opening…' : x.name}
              </button>
              <span style={{ color: th.muted, fontSize: '0.75rem' }}>{fileSize(x.size)} · {fmtStamp(x.created_at)}</span>
            </div>
          ))}
        </div>
      ))}
      <input ref={pick} type="file" multiple hidden accept=".pdf,.png,.jpg,.jpeg,.doc,.docx,.xls,.xlsx,.txt,.csv,.tif,.tiff,.msg,.eml"
        onChange={e => { if (e.target.files?.length) upload(e.target.files); e.target.value = ''; }} />
      <button style={small(th)} onClick={() => pick.current?.click()}>Upload documents</button>
      {jobs.map((j, i) => <div key={i} style={{ fontSize: '0.8rem', color: /failed/.test(j.state) ? RED : th.muted, marginTop: 4 }}>{j.name}: {j.state === 'uploading' ? `${Math.round(j.pct * 100)}%` : j.state}</div>)}
    </div>
  );
}

function Contacts({ th, contacts }) {
  if (!contacts.length) return <div style={{ color: th.muted }}>No contacts on this lease.</div>;
  return contacts.map(c => (
    <div key={c.id} style={{ borderTop: `1px solid ${th.cardBorder}`, padding: '0.6rem 0' }}>
      <div style={{ color: th.text, fontWeight: 700, fontSize: '0.9rem' }}>
        {[c.first_name, c.last_name].filter(Boolean).join(' ') || c.company} <span style={pill(th.muted)}>{c.role}</span>
      </div>
      <div style={{ color: th.muted, fontSize: '0.8rem' }}>
        {[(c.first_name || c.last_name) && c.company, c.job_title].filter(Boolean).join(' · ')}
      </div>
      <div style={{ fontSize: '0.82rem', color: th.text }}>
        {c.email && <a href={`mailto:${c.email}`} style={{ color: O, marginRight: 12 }}>{c.email}</a>}
        {[c.work_phone, c.mobile_phone].filter(Boolean).map(p => <a key={p} href={`tel:${p}`} style={{ color: O, marginRight: 12 }}>{p}</a>)}
      </div>
      {(c.address || c.city) && <div style={{ color: th.muted, fontSize: '0.78rem' }}>{[c.address, c.city, c.state, c.zip].filter(Boolean).join(', ')}</div>}
    </div>
  ));
}

function Notes({ th, d, busy, act }) {
  const [text, setText] = useState('');
  const add = async () => { const err = await act(() => pmCall('addNote', { lease_id: d.lease.id, body: text })); if (!err) setText(''); };
  return (
    <div>
      <textarea rows={3} value={text} onChange={e => setText(e.target.value)} placeholder="Add a note" aria-label="Add a note" style={inp(th, { fontSize: '0.9rem' })} />
      <button style={small(th, { marginTop: 6 })} disabled={busy || !text.trim()} onClick={add}>Add note</button>
      {d.notes.map(n => (
        <div key={n.id} style={{ borderTop: `1px solid ${th.cardBorder}`, padding: '0.6rem 0', marginTop: '0.6rem' }}>
          <div style={{ color: th.muted, fontSize: '0.72rem' }}>{n.author || 'Unknown'} · {fmtStamp(n.created_at)}</div>
          <div style={{ color: th.text, fontSize: '0.88rem', whiteSpace: 'pre-wrap' }}>{n.body}</div>
        </div>
      ))}
    </div>
  );
}

function History({ th, leaseId }) {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    setError('');
    try { setRows((await pmCall('history', { lease_id: leaseId })).history); } catch (e) { setError(e.message); }
  }, [leaseId]);
  useEffect(() => { load(); }, [load]);
  if (error) return <ErrorLine error={error} onRetry={load} th={th} />;
  if (!rows) return <div style={{ color: th.muted }}>Loading history…</div>;
  if (!rows.length) return <div style={{ color: th.muted }}>No changes recorded yet.</div>;
  const val = (v) => (v === null || v === undefined || v === '' ? 'empty' : typeof v === 'object' ? JSON.stringify(v) : String(v));
  return rows.map(h => {
    const keys = ['update', 'recompute', 'tiers'].includes(h.action) ? Object.keys(h.after || {}).filter(k => !(h.action === 'recompute' && k === 'anchor')) : [];
    return (
      <div key={h.id} style={{ borderTop: `1px solid ${th.cardBorder}`, padding: '0.5rem 0' }}>
        <div style={{ color: th.text, fontSize: '0.85rem' }}>
          <b>{h.user_name || 'Someone'}</b> · {h.action} {h.entity.replace('_', ' ')}{h.after?.name && h.action !== 'update' ? `: ${h.after.name}` : ''}
          <span style={{ color: th.muted, fontSize: '0.72rem' }}> · {new Date(h.at).toLocaleString('en-US', { timeZone: 'America/New_York', dateStyle: 'short', timeStyle: 'short' })}</span>
        </div>
        {keys.map(k => <div key={k} style={{ color: th.muted, fontSize: '0.78rem' }}>{k.replace(/_/g, ' ')}: {val(h.before?.[k])} → {val(h.after[k])}</div>)}
      </div>
    );
  });
}
