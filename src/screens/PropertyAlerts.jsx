// src/screens/PropertyAlerts.jsx — Property Management, critical-date alerts: the Acknowledge control and
// owner picker used on a lease's Dates tab, the "Upcoming dates" view across every lease, and the
// "Alert settings" panel (default owners, current mode, a preview of what the daily job would send).
// Exec / IT only, enforced by pm.mjs. The alert rules themselves are in netlify/functions/pm-lib/alerts.mjs.
import { O, btn, card, inp, pill, thCell, tdCell, microLabel, sectionTitle } from '../theme.js';
import { pmCall } from '../pm-api.mjs';
import { fmtDate, fmtStamp, sortLeases } from '../pm-view.mjs';
import { CalendarFeed } from './PropertyCalendarFeed.jsx';
import { WhenToWarn, DateWarnings } from './PropertyWarnings.jsx';

const { useEffect, useState, useMemo, useCallback } = React;

const GREEN = '#16a34a', RED = '#dc2626', AMBER = '#d97706', BLUE = '#2563eb';
const small = (th, extra) => btn(th, { padding: '0.4rem 0.8rem', fontSize: '0.8rem', ...extra });
const ghost = (th, extra) => small(th, { background: 'transparent', color: th.text, border: `1px solid ${th.cardBorder}`, ...extra });
const SETTLED = ['exercised', 'declined', 'done'];
const daysText = (n) => (n === null || n === undefined ? '—' : n < 0 ? `${-n} day${n === -1 ? '' : 's'} ago` : n === 0 ? 'today' : `${n}`);
const daysColor = (th, n, quiet) => (quiet || n === null || n === undefined ? th.muted : n < 0 ? RED : n <= 90 ? AMBER : th.text);

function ErrorLine({ error, onRetry, th }) {
  if (!error) return null;
  return (
    <div role="alert" style={{ color: RED, fontSize: '0.85rem', margin: '0.5rem 0', display: 'flex', gap: '0.6rem', alignItems: 'center', flexWrap: 'wrap' }}>
      <span>{error}</span>
      {onRetry && <button style={ghost(th)} onClick={onRetry}>Retry</button>}
    </div>
  );
}

/** Acknowledge / Undo for one date, with who acknowledged and when. `acked` = it still covers the current warning. */
export function DateAck({ th, date, acked, busy, onAck, onUndo }) {
  if (SETTLED.includes(date.status)) return <span style={{ color: th.muted, fontSize: '0.78rem' }}>{date.status}</span>;
  const who = date.acknowledged_at ? `${date.acknowledged_by || 'Someone'} on ${fmtStamp(date.acknowledged_at)}` : '';
  const stop = (fn) => (e) => { e.stopPropagation(); fn(date); };
  if (date.status === 'acknowledged' && acked) return (
    <div style={{ display: 'flex', gap: '0.4rem', alignItems: 'center', flexWrap: 'wrap' }}>
      <span style={{ color: GREEN, fontSize: '0.78rem', fontWeight: 700 }}>Acknowledged</span>
      <span style={{ color: th.muted, fontSize: '0.75rem' }}>{who}</span>
      <button style={ghost(th, { padding: '0.25rem 0.55rem', fontSize: '0.72rem' })} disabled={busy} onClick={stop(onUndo)}>Undo</button>
    </div>
  );
  return (
    <div style={{ display: 'flex', gap: '0.4rem', alignItems: 'center', flexWrap: 'wrap' }}>
      <button style={small(th, { padding: '0.3rem 0.65rem', fontSize: '0.75rem' })} disabled={busy} onClick={stop(onAck)}>Acknowledge</button>
      {date.status === 'acknowledged' && who && <span style={{ color: th.muted, fontSize: '0.72rem' }}>Last acknowledged by {who}, before the current warning</span>}
    </div>
  );
}

const ownerNames = (ids, people) => (ids || []).map(id => people.find(p => p.id === String(id))?.name).filter(Boolean);

/** Who gets this date's alerts: the default owners, or its own list. */
export function DateOwners({ th, date, settings, busy, onSave }) {
  const [pick, setPick] = useState(null);
  if (!settings) return <span style={{ color: th.muted, fontSize: '0.78rem' }}>…</span>;
  const own = ownerNames(date.owner_user_ids, settings.candidates);
  const defaults = ownerNames(settings.owner_ids, settings.candidates);
  if (pick === null) return (
    <div style={{ display: 'flex', gap: '0.4rem', alignItems: 'center', flexWrap: 'wrap', fontSize: '0.78rem' }} onClick={e => e.stopPropagation()}>
      <span style={{ color: own.length || defaults.length ? th.text : AMBER }}>
        {own.length ? own.join(', ') : defaults.length ? `${defaults.join(', ')} (default)` : 'Not set'}
      </span>
      <button style={ghost(th, { padding: '0.2rem 0.5rem', fontSize: '0.7rem' })} disabled={busy} onClick={() => setPick((date.owner_user_ids || []).map(String))}>Change</button>
    </div>
  );
  const toggle = (id) => setPick(p => (p.includes(id) ? p.filter(x => x !== id) : [...p, id]));
  return (
    <div style={{ fontSize: '0.8rem', minWidth: 180 }} onClick={e => e.stopPropagation()}>
      {settings.candidates.map(c => (
        <label key={c.id} style={{ display: 'flex', gap: 6, alignItems: 'center', color: th.text, padding: '2px 0', cursor: 'pointer' }}>
          <input type="checkbox" checked={pick.includes(c.id)} onChange={() => toggle(c.id)} />{c.name}
        </label>
      ))}
      <div style={{ color: th.muted, fontSize: '0.7rem', margin: '2px 0 4px' }}>Nobody ticked = the default owners.</div>
      <button style={ghost(th, { padding: '0.25rem 0.55rem', fontSize: '0.72rem' })} disabled={busy} onClick={() => setPick(null)}>Cancel</button>{' '}
      <button style={small(th, { padding: '0.25rem 0.55rem', fontSize: '0.72rem' })} disabled={busy} onClick={async () => { if (!(await onSave(date, pick))) setPick(null); }}>Save</button>
    </div>
  );
}

// ── Upcoming dates across every lease ────────────────────────────────────────────────────────────
export function UpcomingDates({ th, onOpen }) {
  const [data, setData] = useState(null);
  const [settings, setSettings] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [show, setShow] = useState('all');
  const [q, setQ] = useState('');
  const [sort, setSort] = useState({ key: 'days_left', dir: 'asc' });
  const load = useCallback(async () => {
    setError('');
    try {
      const [d, s] = await Promise.all([pmCall('upcomingDates'), pmCall('alertSettings')]);
      setData(d); setSettings(s);
    } catch (e) { setError(e.message); }
  }, []);
  useEffect(() => { load(); }, [load]);
  // Run a write, reload on success. Returns the error or null.
  const act = async (fn) => {
    setBusy(true); setError('');
    try { await fn(); await load(); return null; } catch (e) { setError(e.message); return e; } finally { setBusy(false); }
  };

  const rows = data?.dates || [];
  const shown = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    const kept = rows.filter(r => {
      if (show === 'overdue' && r.days_left >= 0) return false;
      if (show === '90' && (r.days_left < 0 || r.days_left > 90)) return false;
      if (show === 'open' && r.acknowledged) return false;
      const hay = `${r.lease_name || ''} ${r.property_name || ''} ${r.type || ''}`.toLowerCase();
      return words.every(w => hay.includes(w));
    });
    return sortLeases(kept, sort.key, sort.dir);
  }, [rows, show, q, sort]);
  const count = (fn) => rows.filter(fn).length;

  if (!data) return <div style={{ padding: '1rem', color: th.muted }}>{error ? <ErrorLine error={error} onRetry={load} th={th} /> : 'Loading dates…'}</div>;
  const chip = (key, label) => (
    <button key={key} onClick={() => setShow(key)} aria-pressed={show === key}
      style={{ ...pill(show === key ? O : th.muted), cursor: 'pointer', fontSize: '0.75rem', padding: '0.3rem 0.7rem', background: show === key ? `${O}22` : 'transparent' }}>{label}</button>
  );
  const head = (key, label) => (
    <th style={{ ...thCell(th), cursor: 'pointer' }} onClick={() => setSort(s => ({ key, dir: s.key === key && s.dir === 'asc' ? 'desc' : 'asc' }))}>
      {label}{sort.key === key ? (sort.dir === 'asc' ? ' ▲' : ' ▼') : ''}
    </th>
  );
  return (
    <div style={{ ...card(th), padding: '0.9rem 1rem' }}>
      <ErrorLine error={error} onRetry={load} th={th} />
      {settings && settings.owner_ids.length === 0 && (
        <div style={{ borderLeft: `3px solid ${AMBER}`, padding: '0.5rem 0.8rem', marginBottom: '0.7rem', color: th.text, fontSize: '0.85rem' }}>
          <b>No alert owners are set.</b> Nobody is being alerted about these dates. Pick the owners under Alert settings.
        </div>
      )}
      <input value={q} onChange={e => setQ(e.target.value)} placeholder="Search lease or date type" aria-label="Search dates" style={inp(th, { marginBottom: '0.6rem' })} />
      <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', marginBottom: '0.6rem' }}>
        {chip('all', `All (${rows.length})`)}
        {chip('overdue', `Overdue (${count(r => r.days_left < 0)})`)}
        {chip('90', `Next 90 days (${count(r => r.days_left >= 0 && r.days_left <= 90)})`)}
        {chip('open', `Not acknowledged (${count(r => !r.acknowledged)})`)}
      </div>
      <div style={{ fontSize: '0.75rem', color: th.muted, marginBottom: '0.4rem' }}>
        {shown.length} of {rows.length} dates. Next 365 days and overdue, on active and committed leases. Days count down to the notice deadline where there is one.
      </div>
      {rows.length === 0 ? <div style={{ padding: '1rem 0', color: th.muted }}>No dates in the next 365 days and nothing overdue.</div> : (
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead><tr>
              {head('lease_name', 'Lease')}{head('type', 'Date')}{head('deadline', 'Deadline')}{head('days_left', 'Days left')}
              {head('effective_date', 'Effective')}<th style={thCell(th)}>Owners</th><th style={thCell(th)}>Warnings</th><th style={thCell(th)}>Acknowledged</th>
            </tr></thead>
            <tbody>
              {shown.map(r => (
                <tr key={r.id} onClick={() => r.lease_id && onOpen(r.lease_id)} tabIndex={r.lease_id ? 0 : undefined}
                  onKeyDown={e => { if (e.key === 'Enter' && e.target === e.currentTarget && r.lease_id) onOpen(r.lease_id); }}
                  style={{ cursor: r.lease_id ? 'pointer' : 'default', borderTop: `1px solid ${th.cardBorder}` }}>
                  <td style={tdCell(th, { fontWeight: 700 })}>{r.lease_name || r.property_name || '—'}</td>
                  <td style={tdCell(th)}>{r.type}{r.notice_end ? <span style={{ ...pill(BLUE), marginLeft: 6 }}>notice</span> : null}</td>
                  <td style={tdCell(th, { whiteSpace: 'nowrap' })}>{fmtDate(r.deadline)}</td>
                  <td style={tdCell(th, { whiteSpace: 'nowrap', fontWeight: 700, color: daysColor(th, r.days_left, r.acknowledged) })}>{daysText(r.days_left)}</td>
                  <td style={tdCell(th, { whiteSpace: 'nowrap' })}>{fmtDate(r.effective_date)}</td>
                  <td style={tdCell(th)}><DateOwners th={th} date={r} settings={settings} busy={busy}
                    onSave={(d, ids) => act(() => pmCall('setDateOwners', { id: d.id, user_ids: ids }))} /></td>
                  <td style={tdCell(th)}><DateWarnings th={th} date={r} busy={busy}
                    onSave={(d, tiers) => act(() => pmCall('setDateTiers', { id: d.id, tiers }))} /></td>
                  <td style={tdCell(th)}><DateAck th={th} date={r} acked={r.acknowledged} busy={busy}
                    onAck={d => act(() => pmCall('acknowledgeDate', { id: d.id }))} onUndo={d => act(() => pmCall('unacknowledgeDate', { id: d.id }))} /></td>
                </tr>
              ))}
            </tbody>
          </table>
          {!shown.length && <div style={{ padding: '0.8rem 0', color: th.muted }}>Nothing matches.</div>}
        </div>
      )}
    </div>
  );
}

// ── Alert settings ───────────────────────────────────────────────────────────────────────────────
const MODES = {
  off: ['Log-only', AMBER, 'The daily job works out what it would send and writes it to its log. Nothing is sent to anyone.'],
  shadow: ['Shadow', BLUE, 'Every alert goes only to the test address, labelled with who it would really reach. No push, bell or text.'],
  live: ['Live', GREEN, 'Alerts go to the owners: email, push and the bell, plus a text inside 14 days.'],
};

export function AlertSettings({ th }) {
  const [s, setS] = useState(null);
  const [pick, setPick] = useState([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [preview, setPreview] = useState(null);
  const load = useCallback(async () => {
    setError('');
    try { const r = await pmCall('alertSettings'); setS(r); setPick(r.owner_ids); } catch (e) { setError(e.message); }
  }, []);
  useEffect(() => { load(); }, [load]);
  if (!s) return <div style={{ padding: '1rem', color: th.muted }}>{error ? <ErrorLine error={error} onRetry={load} th={th} /> : 'Loading alert settings…'}</div>;

  const [modeLabel, modeColor, modeText] = MODES[s.mode] || MODES.off;
  const dirty = [...pick].sort().join() !== [...s.owner_ids].sort().join();
  const toggle = (id) => { setSaved(false); setPick(p => (p.includes(id) ? p.filter(x => x !== id) : [...p, id])); };
  const save = async () => {
    setBusy(true); setError('');
    try { await pmCall('setAlertOwners', { user_ids: pick }); setSaved(true); setPreview(null); await load(); } catch (e) { setError(e.message); } finally { setBusy(false); }
  };
  const runPreview = async () => {
    setBusy(true); setError('');
    try { setPreview((await pmCall('alertPreview')).preview); } catch (e) { setError(e.message); } finally { setBusy(false); }
  };
  const box = { ...card(th), padding: '1rem', marginBottom: '1rem' };
  const lastDaily = s.runs.find(r => r.kind === 'daily');

  return (
    <div>
      <ErrorLine error={error} th={th} />
      <div style={box}>
        <div style={{ display: 'flex', gap: '0.6rem', alignItems: 'center', flexWrap: 'wrap', marginBottom: 6 }}>
          <div style={sectionTitle(th)}>Mode</div><span style={pill(modeColor)}>{modeLabel}</span>
        </div>
        <div style={{ color: th.text, fontSize: '0.88rem' }}>{modeText}</div>
        {s.mode_note && <div style={{ color: AMBER, fontSize: '0.8rem', marginTop: 4 }}>{s.mode_note}</div>}
        <div style={{ color: th.muted, fontSize: '0.78rem', marginTop: 6 }}>
          The mode is a site setting (PM_ALERTS_LIVE), changed by IT, not here. The job runs every morning; the weekly digest goes out with Monday's run.
          {' '}{lastDaily ? `Last run: ${new Date(lastDaily.at).toLocaleString('en-US', { timeZone: 'America/New_York', dateStyle: 'short', timeStyle: 'short' })} ET (${(MODES[lastDaily.mode] || MODES.off)[0].toLowerCase()}, ${lastDaily.summary?.due ?? 0} due, ${lastDaily.summary?.emailed ?? 0} emailed).` : 'It has not run yet.'}
        </div>
      </div>

      <div style={box}>
        <div style={sectionTitle(th, { marginBottom: 4 })}>Default owners</div>
        <div style={{ color: th.muted, fontSize: '0.82rem', marginBottom: '0.6rem' }}>
          The owners get every alert and the weekly digest, and either can acknowledge. Only executive and IT accounts can be picked.
          An alert nobody acknowledges within 7 days also goes to the other executive and IT users.
        </div>
        {s.owner_ids.length === 0 && <div style={{ color: AMBER, fontSize: '0.85rem', fontWeight: 700, marginBottom: '0.5rem' }}>No owners are set, so nothing is sent in any mode.</div>}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))', gap: '0.3rem 1rem' }}>
          {s.candidates.map(c => (
            <label key={c.id} style={{ display: 'flex', gap: 8, alignItems: 'flex-start', color: th.text, fontSize: '0.88rem', cursor: 'pointer', padding: '3px 0' }}>
              <input type="checkbox" checked={pick.includes(c.id)} onChange={() => toggle(c.id)} style={{ marginTop: 3 }} />
              <span>{c.name} <span style={{ color: th.muted, fontSize: '0.75rem' }}>({c.user_type === 'it' ? 'IT' : 'Executive'})</span>
                <div style={{ color: th.muted, fontSize: '0.72rem' }}>{c.email || 'no email on file'}{c.has_phone ? '' : ' · no mobile number, so no texts'}</div>
              </span>
            </label>
          ))}
        </div>
        <div style={{ display: 'flex', gap: '0.6rem', alignItems: 'center', marginTop: '0.7rem' }}>
          <button style={small(th)} disabled={busy || !dirty} onClick={save}>{busy ? 'Saving…' : 'Save owners'}</button>
          {saved && !dirty && <span style={{ color: GREEN, fontSize: '0.8rem' }}>Saved.</span>}
        </div>
      </div>

      <WhenToWarn th={th} s={s} reload={async () => { setPreview(null); await load(); }} />

      <div style={box}>
        <div style={sectionTitle(th, { marginBottom: 4 })}>Preview</div>
        <div style={{ color: th.muted, fontSize: '0.82rem', marginBottom: '0.6rem' }}>What the job would send if it ran right now. This sends nothing and changes nothing.</div>
        <button style={ghost(th)} disabled={busy} onClick={runPreview}>{preview ? 'Refresh preview' : 'Show preview'}</button>
        {preview && <Preview th={th} p={preview} />}
      </div>

      <CalendarFeed th={th} />
    </div>
  );
}

function Preview({ th, p }) {
  const g = p.digest;
  return (
    <div style={{ marginTop: '0.8rem' }}>
      <div style={{ color: th.text, fontSize: '0.88rem', marginBottom: '0.5rem' }}>
        {!p.owners_configured ? <b style={{ color: AMBER }}>No owners are set: nothing would be sent. {p.items.length} alert{p.items.length === 1 ? ' is' : 's are'} waiting.</b>
          : p.items.length === 0 ? 'Nothing is due to go out today.'
          : <>{p.items.length} alert{p.items.length === 1 ? '' : 's'} to {p.recipients.map(r => `${r.name} (${r.count}${r.text ? (r.has_phone ? ', with a text' : ', no number for the text') : ''})`).join(', ')}.
            {p.mode === 'off' && ' In log-only mode they are only written to the log.'}{p.mode === 'shadow' && ' In shadow mode they go to the test address instead.'}</>}
      </div>
      {p.items.length > 0 && (
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead><tr><th style={thCell(th)}>Lease</th><th style={thCell(th)}>Date</th><th style={thCell(th)}>Deadline</th><th style={thCell(th)}>Days left</th><th style={thCell(th)}>Why now</th><th style={thCell(th)}>By</th><th style={thCell(th)}>To</th></tr></thead>
            <tbody>
              {p.items.map(i => (
                <tr key={i.date_id} style={{ borderTop: `1px solid ${th.cardBorder}` }}>
                  <td style={tdCell(th, { fontWeight: 700 })}>{i.lease_name}</td><td style={tdCell(th)}>{i.type}</td>
                  <td style={tdCell(th, { whiteSpace: 'nowrap' })}>{fmtDate(i.deadline)}</td>
                  <td style={tdCell(th, { fontWeight: 700, color: daysColor(th, i.days_left) })}>{daysText(i.days_left)}</td>
                  <td style={tdCell(th)}>{i.reason}</td><td style={tdCell(th)}>{i.channels.join(', ')}</td>
                  <td style={tdCell(th)}>{i.recipients.length ? i.recipients.join(', ') : (i.skipped || []).length ? 'Nobody' : '—'}
                    {(i.skipped || []).length > 0 && <div style={{ color: th.muted, fontSize: '0.72rem' }}>Not sent to {i.skipped.join(', ')} (their own warning days)</div>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div style={microLabel(th, { margin: '0.9rem 0 4px' })}>Weekly digest {p.is_digest_day ? '(goes out with today\'s run)' : '(next Monday)'}</div>
      <div style={{ color: th.text, fontSize: '0.85rem' }}>
        {g.due_soon.length} due in the next 90 days · {g.overdue.length} overdue · {g.deadline_passed_open.length} option or notice deadline passed and still open ·{' '}
        {g.expired_active.length} past expiration but marked active · {g.no_documents.length} with no documents ·{' '}
        {g.insurance_expired?.length ?? 0} insurance past its deadline · {g.unverified_count ?? 0} not yet checked against the documents
      </div>
      <div style={microLabel(th, { margin: '0.7rem 0 4px' })}>What changed this week ({g.changes?.total ?? 0})</div>
      {(g.changes?.groups || []).length === 0 ? <div style={{ color: th.muted, fontSize: '0.85rem' }}>Nothing was changed in the last 7 days.</div>
        : (g.changes.groups.map(c => (
          <div key={c.lease_id ?? 'none'} style={{ color: th.text, fontSize: '0.85rem', marginBottom: 4 }}>
            <b>{c.lease_name}</b>
            {c.lines.map((line, n) => <div key={n} style={{ color: th.muted, fontSize: '0.8rem', paddingLeft: 12 }}>{line}</div>)}
          </div>
        )))}
      {(g.changes?.more || 0) > 0 && <div style={{ color: th.muted, fontSize: '0.8rem' }}>and {g.changes.more} more</div>}
    </div>
  );
}
