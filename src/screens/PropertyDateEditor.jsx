// src/screens/PropertyDateEditor.jsx — Property Management, lease page › Dates: add or edit one
// critical date. The deadline is either a fixed date, or "set automatically": so many days before
// or after one of the lease's own dates, in which case it moves when that lease date changes
// (netlify/functions/pm-lib/anchors.mjs; pm.mjs `saveDate` works the date out again itself).
import { btn, inp, microLabel } from '../theme.js';
import { fmtDate, ANCHOR_FIELDS, ANCHOR_LABELS, anchoredDeadline, deadlineField } from '../pm-view.mjs';

const { useState, useRef, useEffect } = React;

const RED = '#dc2626', AMBER = '#d97706';
const small = (th, extra) => btn(th, { padding: '0.4rem 0.8rem', fontSize: '0.8rem', ...extra });
const ghost = (th, extra) => small(th, { background: 'transparent', color: th.text, border: `1px solid ${th.cardBorder}`, ...extra });
const hasRule = (d) => !!d && !!ANCHOR_FIELDS[d.anchor];

/**
 * @param {{ th: object, lease: object, date: object | null, busy: boolean,
 *           onSave: (payload: object) => Promise<any>, onCancel: () => void }} props
 *   onSave resolves to an error (the page shows it) or null when it saved.
 */
export function DateEditor({ th, lease, date, busy, onSave, onCancel }) {
  const wasAuto = hasRule(date);
  const [row, setRow] = useState({
    type: date?.type || '', description: date?.description || '',
    notice_start: date?.notice_start || '', notice_end: date?.notice_end || '', effective_date: date?.effective_date || '',
  });
  const [mode, setMode] = useState(wasAuto && !date.manual_override ? 'auto' : 'fixed');
  const [anchor, setAnchor] = useState(wasAuto ? date.anchor : 'expiration');
  const [count, setCount] = useState(wasAuto && date.offset_days != null ? String(Math.abs(date.offset_days)) : '');
  const [dir, setDir] = useState(wasAuto && date.offset_days > 0 ? 'after' : 'before');
  const [target, setTarget] = useState(date ? deadlineField(date) : 'notice_end');
  const [note, setNote] = useState('');
  const set = (key) => (e) => { setNote(''); setRow(r => ({ ...r, [key]: e.target.value })); };

  const countOk = /^\d{1,5}$/.test(count.trim()) && Number(count) <= 36500;
  const offset = countOk ? (dir === 'before' ? -Number(count) : Number(count)) : null;
  const leaseDay = lease[ANCHOR_FIELDS[anchor]] || null;
  const computed = mode === 'auto' && offset !== null ? anchoredDeadline(lease, anchor, offset) : null;
  const field = inp(th, { padding: '0.45rem 0.6rem', fontSize: '0.88rem' });
  const label = (text, control) => <label style={{ display: 'block' }}><div style={microLabel(th, { marginBottom: 3 })}>{text}</div>{control}</label>;

  const save = async () => {
    if (!row.type.trim()) { setNote('Give the date a name, such as "Right to Renew".'); return; }
    const base = { ...(date ? { id: date.id } : {}), lease_id: lease.id, type: row.type.trim(), description: row.description.trim() || null };
    let payload;
    if (mode === 'auto') {
      if (!countOk) { setNote('Enter how many days, as a whole number.'); return; }
      if (!computed) { setNote(`This lease has no ${ANCHOR_LABELS[anchor].toLowerCase()} date yet. Enter it on the Summary tab first, or use a fixed date.`); return; }
      const onNotice = target === 'notice_end';
      if (onNotice && row.notice_start && row.notice_start > computed) { setNote('The notice would open after its deadline. Change the day the notice opens.'); return; }
      payload = { ...base, anchor, offset_days: offset, manual_override: false,
        notice_start: onNotice ? row.notice_start || null : null,
        notice_end: onNotice ? computed : null,
        effective_date: onNotice ? row.effective_date || null : computed };
    } else {
      if (!row.notice_start && !row.notice_end && !row.effective_date) { setNote('Enter at least one date.'); return; }
      // A date that used to be automatic keeps its rule on file but is marked as changed by hand, so the lease no longer moves it.
      payload = { ...base, notice_start: row.notice_start || null, notice_end: row.notice_end || null, effective_date: row.effective_date || null,
        ...(wasAuto ? { anchor: date.anchor, offset_days: date.offset_days, manual_override: true } : { anchor: 'none', offset_days: null, manual_override: false }) };
    }
    setNote('');
    await onSave(payload);
  };

  const radio = (value, text) => (
    <label style={{ display: 'flex', gap: 6, alignItems: 'center', color: th.text, fontSize: '0.88rem', cursor: 'pointer' }}>
      <input type="radio" name="pm-date-mode" checked={mode === value} onChange={() => { setNote(''); setMode(value); }} />{text}
    </label>
  );
  const select = (value, onChange, options, aria) => (
    <select value={value} onChange={e => { setNote(''); onChange(e.target.value); }} aria-label={aria} style={inp(th, { width: 'auto', padding: '0.45rem 0.6rem', fontSize: '0.88rem' })}>
      {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
    </select>
  );

  // The form sits below the list, which can be long: bring it into view when it opens.
  const box = useRef(null);
  useEffect(() => { box.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }); }, [date?.id]);
  return (
    <div ref={box} style={{ border: `1px solid ${th.cardBorder}`, borderRadius: 10, padding: '0.9rem', marginTop: '0.8rem' }}>
      <div style={{ color: th.text, fontWeight: 700, fontSize: '0.92rem', marginBottom: '0.6rem' }}>{date ? `Edit date: ${date.type}` : 'Add a date'}</div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: '0.7rem 1rem' }}>
        {label('What it is', <input value={row.type} onChange={set('type')} placeholder="Right to Renew" style={field} />)}
        {label('Details (optional)', <input value={row.description} onChange={set('description')} style={field} />)}
      </div>

      <div style={{ ...microLabel(th), margin: '0.9rem 0 4px' }}>How the deadline is set</div>
      <div style={{ display: 'flex', gap: '1.2rem', flexWrap: 'wrap', marginBottom: '0.6rem' }}>
        {radio('fixed', 'Fixed date')}
        {radio('auto', 'Set automatically from a lease date')}
      </div>

      {mode === 'fixed' ? (<>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))', gap: '0.7rem 1rem' }}>
          {label('Notice opens', <input type="date" value={row.notice_start} onChange={set('notice_start')} style={field} />)}
          {label('Notice deadline', <input type="date" value={row.notice_end} onChange={set('notice_end')} style={field} />)}
          {label('Effective date', <input type="date" value={row.effective_date} onChange={set('effective_date')} style={field} />)}
        </div>
        <div style={{ color: th.muted, fontSize: '0.78rem', marginTop: 6 }}>
          Alerts count down to the notice deadline when there is one, otherwise to the effective date. A fixed date stays where it is when the lease changes.
          {wasAuto && !date.manual_override && ' This date is set automatically today; saving it as a fixed date stops it moving with the lease.'}
          {wasAuto && date.manual_override && ' This date used to be set automatically and was then changed by hand, so it no longer moves with the lease.'}
        </div>
      </>) : (<>
        <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
          <input value={count} onChange={e => { setNote(''); setCount(e.target.value); }} inputMode="numeric" placeholder="270" aria-label="Number of days"
            style={inp(th, { width: 80, padding: '0.45rem 0.6rem', fontSize: '0.88rem' })} />
          <span style={{ color: th.text, fontSize: '0.88rem' }}>days</span>
          {select(dir, setDir, [['before', 'before'], ['after', 'after']], 'Before or after')}
          {select(anchor, setAnchor, Object.keys(ANCHOR_FIELDS).map(a => [a, `${ANCHOR_LABELS[a]}${lease[ANCHOR_FIELDS[a]] ? ` (${fmtDate(lease[ANCHOR_FIELDS[a]])})` : ' (not entered)'}`]), 'Lease date to count from')}
        </div>
        <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap', marginTop: '0.6rem' }}>
          <span style={{ color: th.text, fontSize: '0.88rem' }}>That day is the</span>
          {select(target, setTarget, [['notice_end', 'notice deadline'], ['effective_date', 'effective date']], 'Which date is set automatically')}
        </div>
        <div style={{ fontSize: '0.88rem', marginTop: '0.6rem', color: computed ? th.text : AMBER }}>
          {computed ? <>{target === 'notice_end' ? 'Notice deadline' : 'Effective date'}: <b>{fmtDate(computed)}</b></>
            : !leaseDay ? `This lease has no ${ANCHOR_LABELS[anchor].toLowerCase()} date yet. Enter it on the Summary tab first.`
            : 'Enter the number of days to see the date.'}
        </div>
        {target === 'notice_end' && (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))', gap: '0.7rem 1rem', marginTop: '0.7rem' }}>
            {label('Notice opens (optional)', <input type="date" value={row.notice_start} onChange={set('notice_start')} style={field} />)}
            {label('Effective date (optional)', <input type="date" value={row.effective_date} onChange={set('effective_date')} style={field} />)}
          </div>
        )}
        <div style={{ color: th.muted, fontSize: '0.78rem', marginTop: 6 }}>
          If that lease date is changed later, this date moves with it and the change is written to History. It stops moving once someone acknowledges it,
          marks it exercised, declined or done, or changes it to a fixed date.
        </div>
      </>)}

      {note && <div role="alert" style={{ color: RED, fontSize: '0.82rem', marginTop: '0.6rem' }}>{note}</div>}
      <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.8rem' }}>
        <button style={ghost(th)} disabled={busy} onClick={onCancel}>Cancel</button>
        <button style={small(th)} disabled={busy} onClick={save}>{busy ? 'Saving…' : date ? 'Save date' : 'Add date'}</button>
      </div>
    </div>
  );
}
