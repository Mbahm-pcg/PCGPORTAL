// src/screens/PropertyWarnings.jsx — Property Management: how many days ahead a date warns.
//   WhenToWarn    the "When to warn" card in Alert settings: the standard days for big and smaller
//                 deadlines, and the signed-in person's own "My warnings".
//   DateWarnings  the compact editor for one date's own days (lease Dates tab, Upcoming dates).
// Rendered from PropertyAlerts.jsx / PropertyMgmt.jsx. The rules are in netlify/functions/pm-lib/alerts.mjs;
// pm.mjs (`setAlertTiers`, `setMyAlertTiers`, `setDateTiers`) checks everything again. Exec / IT only.
import { O, btn, card, inp, pill, sectionTitle, microLabel } from '../theme.js';
import { pmCall } from '../pm-api.mjs';

const { useEffect, useState } = React;

const GREEN = '#16a34a', RED = '#dc2626', AMBER = '#d97706';
const MAX = 12, MAX_DAYS = 3650;
const small = (th, extra) => btn(th, { padding: '0.4rem 0.8rem', fontSize: '0.8rem', ...extra });
const ghost = (th, extra) => small(th, { background: 'transparent', color: th.text, border: `1px solid ${th.cardBorder}`, ...extra });
const tiny = { padding: '0.25rem 0.55rem', fontSize: '0.72rem' };
const sameList = (a, b) => [...(a || [])].sort((x, y) => y - x).join() === [...(b || [])].sort((x, y) => y - x).join();
const listText = (list) => (list || []).join(', ');

/** A row of day chips with remove buttons and an "add" box. `value` is kept largest first. */
export function TierChips({ th, value, onChange, disabled, name, compact }) {
  const [text, setText] = useState('');
  const [note, setNote] = useState('');
  const add = () => {
    const t = text.trim();
    const n = Number(t);
    if (!/^\d+$/.test(t) || n < 1 || n > MAX_DAYS) { setNote(`Enter a whole number of days from 1 to ${MAX_DAYS}.`); return; }
    if (value.includes(n)) { setNote(`${n} days is already on the list.`); return; }
    if (value.length >= MAX) { setNote(`A list can hold at most ${MAX} warnings.`); return; }
    onChange([...value, n].sort((a, b) => b - a));
    setText(''); setNote('');
  };
  return (
    <div>
      <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap', alignItems: 'center' }}>
        {value.map(n => (
          <span key={n} style={pill(O, { fontSize: compact ? '0.7rem' : '0.78rem', padding: '0.2rem 0.3rem 0.2rem 0.6rem' })}>
            {n} days
            <button type="button" disabled={disabled} aria-label={`Remove the ${n}-day warning${name ? ` from ${name}` : ''}`}
              onClick={() => { setNote(''); onChange(value.filter(x => x !== n)); }}
              style={{ background: 'none', border: 'none', color: O, cursor: disabled ? 'default' : 'pointer', fontSize: '0.95rem', lineHeight: 1, padding: '0 0.25rem', fontWeight: 700 }}>×</button>
          </span>
        ))}
        {value.length === 0 && <span style={{ color: th.muted, fontSize: '0.78rem' }}>None picked</span>}
        <input value={text} inputMode="numeric" placeholder="Days" disabled={disabled} aria-label={`Days before the deadline to add${name ? ` to ${name}` : ''}`}
          onChange={e => { setText(e.target.value); setNote(''); }}
          onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); add(); } }}
          style={inp(th, { width: 70, padding: '0.3rem 0.5rem', fontSize: '0.8rem' })} />
        <button type="button" style={ghost(th, tiny)} disabled={disabled || !text.trim()} onClick={add}>Add</button>
      </div>
      {note && <div role="alert" style={{ color: RED, fontSize: '0.75rem', marginTop: 3 }}>{note}</div>}
    </div>
  );
}

/** One date's own warning days: "365, 270, … (standard)" with Change, or the chip editor. */
export function DateWarnings({ th, date, busy, onSave }) {
  const [pick, setPick] = useState(null);
  const own = Array.isArray(date.warning_tiers) && date.warning_tiers.length > 0;
  const inForce = date.tiers || date.warning_tiers || [];
  if (pick === null) return (
    <div style={{ display: 'flex', gap: '0.4rem', alignItems: 'center', flexWrap: 'wrap', fontSize: '0.78rem' }} onClick={e => e.stopPropagation()}>
      <span style={{ color: th.text }}>{inForce.length ? `${listText(inForce)} days before` : '—'}{own ? '' : inForce.length ? ' (standard)' : ''}</span>
      <button style={ghost(th, { padding: '0.2rem 0.5rem', fontSize: '0.7rem' })} disabled={busy} aria-label={`Change the warnings for ${date.type}`}
        onClick={() => setPick([...inForce].map(Number).sort((a, b) => b - a))}>Change</button>
    </div>
  );
  // onSave resolves to the error when it failed; then the editor stays open and the page shows the reason.
  const save = async (list) => { if (!(await onSave(date, list))) setPick(null); };
  return (
    <div style={{ fontSize: '0.8rem', minWidth: 220 }} onClick={e => e.stopPropagation()}>
      <TierChips th={th} value={pick} onChange={setPick} disabled={busy} name={date.type} compact />
      <div style={{ color: th.muted, fontSize: '0.7rem', margin: '4px 0' }}>Days before the deadline. This date only.</div>
      <button style={ghost(th, tiny)} disabled={busy} onClick={() => setPick(null)}>Cancel</button>{' '}
      {own && <><button style={ghost(th, tiny)} disabled={busy} onClick={() => save([])}>Use standard</button>{' '}</>}
      <button style={small(th, tiny)} disabled={busy || pick.length === 0} onClick={() => save(pick)}>Save</button>
    </div>
  );
}

/** Alert settings › "When to warn". `s` = the alertSettings reply; `reload` re-reads it after a save. */
export function WhenToWarn({ th, s, reload }) {
  const [major, setMajor] = useState(s.tiers.major);
  const [minor, setMinor] = useState(s.tiers.minor);
  const [mine, setMine] = useState(s.my_tiers || []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');   // '' | 'standard' | 'mine'
  // Follow what the server holds whenever it is read again.
  useEffect(() => { setMajor(s.tiers.major); setMinor(s.tiers.minor); setMine(s.my_tiers || []); }, [s]);

  const std = s.standard_tiers;
  const dirty = !sameList(major, s.tiers.major) || !sameList(minor, s.tiers.minor);
  const mineDirty = !sameList(mine, s.my_tiers || []);
  const run = async (which, fn) => {
    setBusy(true); setError(''); setSaved('');
    try { await fn(); await reload(); setSaved(which); } catch (e) { setError(e.message); } finally { setBusy(false); }
  };
  const me = s.candidates.find(c => c.id === s.me);
  const others = Object.entries(s.user_tiers || {}).filter(([id]) => id !== s.me)
    .map(([id, list]) => ({ name: s.candidates.find(c => c.id === id)?.name, list })).filter(x => x.name);
  const row = (label, help, value, set, standard, changed) => (
    <div style={{ marginBottom: '0.9rem' }}>
      <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'baseline', flexWrap: 'wrap' }}>
        <div style={microLabel(th)}>{label}</div>
        {changed ? <span style={pill(AMBER)}>changed from standard</span> : <span style={{ color: th.muted, fontSize: '0.7rem' }}>standard</span>}
      </div>
      <div style={{ color: th.muted, fontSize: '0.78rem', margin: '2px 0 6px' }}>{help}</div>
      <TierChips th={th} value={value} onChange={v => { setSaved(''); set(v); }} disabled={busy} name={label.toLowerCase()} />
      {!sameList(value, standard) && (
        <button style={ghost(th, { ...tiny, marginTop: 6 })} disabled={busy} onClick={() => { setSaved(''); set(standard); }}>Reset to standard ({listText(standard)})</button>
      )}
    </div>
  );

  return (
    <div style={{ ...card(th), padding: '1rem', marginBottom: '1rem' }}>
      <div style={sectionTitle(th, { marginBottom: 4 })}>When to warn</div>
      <div style={{ color: th.muted, fontSize: '0.82rem', marginBottom: '0.8rem' }}>
        How many days before its deadline a date sends a warning. It warns once at each number. Inside 30 days a date nobody has
        acknowledged also repeats every week. A single date can have its own days; set those on the date itself.
      </div>
      {error && <div role="alert" style={{ color: RED, fontSize: '0.85rem', marginBottom: '0.5rem' }}>{error}</div>}
      {row('Big deadlines', 'Renewal options, expirations, terminations, and anything with a notice deadline.', major, setMajor, std.major, s.tiers_custom.major)}
      {row('Smaller deadlines', 'Everything else, such as insurance, deposits, tax appeals and permits.', minor, setMinor, std.minor, s.tiers_custom.minor)}
      <div style={{ display: 'flex', gap: '0.6rem', alignItems: 'center', flexWrap: 'wrap' }}>
        <button style={small(th)} disabled={busy || !dirty || major.length === 0 || minor.length === 0}
          onClick={() => run('standard', () => pmCall('setAlertTiers', { major, minor }))}>{busy ? 'Saving…' : 'Save warning days'}</button>
        {(major.length === 0 || minor.length === 0) && <span style={{ color: AMBER, fontSize: '0.8rem' }}>Each row needs at least one number. Use Reset to standard to go back.</span>}
        {saved === 'standard' && !dirty && <span style={{ color: GREEN, fontSize: '0.8rem' }}>Saved. This applies to everyone from the next morning's run.</span>}
      </div>

      <div style={{ borderTop: `1px solid ${th.cardBorder}`, margin: '1rem 0 0.8rem' }} />
      <div style={microLabel(th)}>My warnings{me ? ` (${me.name})` : ''}</div>
      <div style={{ color: th.muted, fontSize: '0.78rem', margin: '2px 0 6px' }}>
        Only for you. Leave this empty to get every warning. If you pick days, a first warning at any other number of days is not sent to you.
        Weekly reminders inside 30 days, a deadline that has passed, and anything escalated always reach you.
        If every owner of a date leaves a warning out, nobody is sent that warning.
      </div>
      <TierChips th={th} value={mine} onChange={v => { setSaved(''); setMine(v); }} disabled={busy} name="my warnings" />
      <div style={{ display: 'flex', gap: '0.6rem', alignItems: 'center', flexWrap: 'wrap', marginTop: 8 }}>
        <button style={small(th)} disabled={busy || !mineDirty} onClick={() => run('mine', () => pmCall('setMyAlertTiers', { tiers: mine }))}>{busy ? 'Saving…' : 'Save my warnings'}</button>
        {mine.length > 0 && <button style={ghost(th)} disabled={busy} onClick={() => { setSaved(''); setMine([]); }}>Get every warning</button>}
        {saved === 'mine' && !mineDirty && <span style={{ color: GREEN, fontSize: '0.8rem' }}>Saved.</span>}
        {mineDirty && mine.length === 0 && <span style={{ color: th.muted, fontSize: '0.8rem' }}>Save to go back to every warning.</span>}
      </div>
      {others.length > 0 && (
        <div style={{ color: th.muted, fontSize: '0.78rem', marginTop: '0.7rem' }}>
          {others.map(o => <div key={o.name}>{o.name} only gets first warnings at {listText(o.list)} days.</div>)}
        </div>
      )}
    </div>
  );
}
