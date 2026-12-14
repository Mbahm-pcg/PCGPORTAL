// src/screens/DepositSlipsReview.jsx — v23.79: Cash Management › Slips.
// Bank deposit slips photographed on the phone (DepositSlip.jsx), for the week in view.
// Each slip is checked against POS cash for the days it covers and against the bank file.
import { O, btn, card } from '../theme.js';
import { authHeader } from '../portal-auth.mjs';
import { compareToPos, findInBankFile } from '../deposit-slips.mjs';
import { madeUpText } from '../deposit-watch.mjs';

const { useEffect, useState } = React;

const G = '#22c55e', R = '#ef4444', Y = '#f59e0b';
const fmt = v => '$' + Number(v || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const shortDay = iso => new Date(iso + 'T12:00:00').toLocaleDateString(undefined, { weekday: 'short', month: 'numeric', day: 'numeric' });
const FIELD_LABEL = { amount: 'amount', slipDate: 'date', slipTime: 'time', last4: 'last 4' };

async function call(body) {
  const res = await fetch('/.netlify/functions/deposit-slips', {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...authHeader() }, body: JSON.stringify(body),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.error || `HTTP ${res.status}`);
  return j;
}

// v23.87: the 8 PM deposit emails — switch (exec / IT) + what's missing or short right now.
function DepositWatchPanel({ th }) {
  const [st, setSt] = useState(null);
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);
  const load = () => call({ action: 'watchStatus' }).then(setSt).catch(e => setMsg({ bad: true, text: e.message }));
  useEffect(() => { load(); }, []);
  const act = async (body, ok) => {
    setBusy(true); setMsg(null);
    try { await call(body); setMsg({ text: ok }); await load(); } catch (e) { setMsg({ bad: true, text: e.message }); }
    setBusy(false);
  };
  if (!st) return null;
  const modeBtn = (m, label) => (
    <button key={m} disabled={busy} onClick={() => {
      if (m === 'live' && !window.confirm('Go live? From tonight at 8 PM, store managers, DMs and DOs get an email for every missing or short deposit, and the escalation list from the day after it was due.')) return;
      act({ action: 'watchSettings', mode: m }, m === 'off' ? 'Turned off.' : m === 'test' ? 'Test mode: only the Deposit end-of-day list gets emails.' : 'Live from tonight at 8 PM.');
    }} style={{ ...btn(th), padding: '0.35rem 0.8rem', fontSize: '0.75rem', background: st.mode === m ? O : undefined, color: st.mode === m ? '#fff' : undefined }}>{label}</button>
  );
  const lr = st.lastRun;
  return (
    <div style={{ ...card(th), padding: '0.9rem 1.1rem', marginBottom: '1rem' }}>
      <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap', alignItems: 'center' }}>
        <div style={{ fontWeight: 800 }}>8 PM deposit emails</div>
        {st.canManage ? (<>
          <div style={{ display: 'flex', gap: '0.35rem' }}>{modeBtn('off', 'Off')}{modeBtn('test', 'Test')}{modeBtn('live', 'Live')}</div>
          <label style={{ fontSize: '0.75rem', color: th.muted, display: 'flex', gap: '0.4rem', alignItems: 'center' }}>Count cash days from
            <input type="date" value={st.startDate || ''} disabled={busy} onChange={e => e.target.value && act({ action: 'watchSettings', startDate: e.target.value }, 'Start date saved.')}
              style={{ background: th.card2, color: th.text, border: `1px solid ${th.cardBorder}`, borderRadius: 6, padding: '0.25rem 0.4rem' }} />
          </label>
          <button disabled={busy} onClick={() => act({ action: 'watchRunNow' }, 'Test started. The email goes to the Deposit end-of-day list in a minute or two.')}
            style={{ ...btn(th), padding: '0.35rem 0.8rem', fontSize: '0.75rem' }}>Send a test now</button>
        </>) : <span style={{ fontSize: '0.8rem', color: th.muted }}>{st.mode === 'live' ? 'On' : 'Not on yet'}</span>}
      </div>
      <div style={{ fontSize: '0.75rem', color: th.muted, marginTop: '0.45rem' }}>
        Every day at 8 PM ET: the list of stores goes to Admin · Notifications › Deposit end-of-day list. Missing or short (any amount): email to the manager, DM and DO every evening until fixed; the Deposit escalation list is added from the day after it was due.
        {lr ? ` Last run ${new Date(lr.at).toLocaleString(undefined, { month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' })}${lr.error ? `: failed (${lr.error})` : `: ${lr.problems} missing or short${lr.mode === 'live' ? `, ${lr.reminders} reminders sent` : ''}`}.` : ''}
      </div>
      {msg && <div style={{ fontSize: '0.8rem', marginTop: '0.45rem', color: msg.bad ? R : G }}>{msg.text}</div>}
      {st.items.length > 0 && (
        <div style={{ marginTop: '0.7rem', overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.78rem' }}>
            <thead><tr style={{ textAlign: 'left', color: th.muted }}>{['Store', 'Cash day', 'POS cash', 'Deposited', 'Status', ''].map(h => <th key={h} style={{ padding: '0.35rem 0.5rem', borderBottom: `1px solid ${th.cardBorder}` }}>{h}</th>)}</tr></thead>
            <tbody>{st.items.map(i => (
              <tr key={i.pc + i.date} style={{ borderBottom: `1px solid ${th.cardBorder}` }}>
                <td style={{ padding: '0.35rem 0.5rem', fontWeight: 700 }}>{i.name}</td>
                <td style={{ padding: '0.35rem 0.5rem' }}>{shortDay(i.date)}</td>
                <td style={{ padding: '0.35rem 0.5rem' }}>{i.posCash == null ? '—' : fmt(i.posCash)}</td>
                <td style={{ padding: '0.35rem 0.5rem' }}>{i.deposited ? fmt(i.deposited) : '—'}</td>
                <td style={{ padding: '0.35rem 0.5rem', fontWeight: 700, color: i.status === 'missing' ? R : i.status === 'short' ? Y : i.status === 'madeup' ? G : th.muted }}>
                  {i.status === 'missing' ? 'Missing' : i.status === 'short' ? `Short ${fmt(i.shortBy)}` : i.status === 'madeup' ? `Made up (was ${i.was === 'missing' ? 'missing' : `short ${fmt(i.originalShort)}`}) by ${madeUpText(i)}` : 'Cleared'}{(i.status === 'missing' || i.status === 'short') && i.daysLate >= 1 ? ` · ${i.daysLate} day${i.daysLate > 1 ? 's' : ''} late` : ''}
                </td>
                <td style={{ padding: '0.35rem 0.5rem', textAlign: 'right' }}>
                  {st.canManage && (i.status === 'missing' || i.status === 'short') && <button disabled={busy} onClick={() => {
                    const note = window.prompt(`Clear ${i.name} for ${shortDay(i.date)}? It stops the reminders for that day. Why (for the record)?`);
                    if (note != null) act({ action: 'watchClear', pc: i.pc, date: i.date, note }, 'Cleared.');
                  }} style={{ ...btn(th), padding: '0.25rem 0.6rem', fontSize: '0.7rem' }}>Clear</button>}
                </td>
              </tr>
            ))}</tbody>
          </table>
          <div style={{ fontSize: '0.7rem', color: th.muted, marginTop: '0.3rem' }}>Uses POS cash read at the last 8 PM run.</div>
        </div>
      )}
    </div>
  );
}

export function DepositSlipsReview({ th, from, to, visiblePCs, getPOSCash, bankDeposits, posLoading, canRemove }) {
  const [slips, setSlips] = useState(null);
  const [err, setErr] = useState('');
  const [photo, setPhoto] = useState(null); // { slip, dataUrl } | { slip, loading }
  const [busy, setBusy] = useState('');

  const load = () => {
    setErr('');
    call({ action: 'list', from, to }).then(j => setSlips(j.slips || [])).catch(e => { setSlips([]); setErr(e.message); });
  };
  useEffect(() => { setSlips(null); load(); }, [from, to]);

  const openPhoto = async (slip) => {
    setPhoto({ slip, loading: true });
    try { const j = await call({ action: 'photo', id: slip.id }); setPhoto({ slip, dataUrl: j.dataUrl }); }
    catch (e) { setPhoto({ slip, error: e.message }); }
  };
  const remove = async (slip) => {
    if (!window.confirm(`Remove the ${fmt(slip.amount)} slip for ${slip.store}?`)) return;
    setBusy(slip.id);
    try { await call({ action: 'remove', id: slip.id }); load(); }
    catch (e) { window.alert(e.message); }
    setBusy('');
  };

  const shown = (slips || []).filter(s => visiblePCs.has(String(s.pc)));
  const rows = shown.map(s => {
    const pos = compareToPos(s.amount, s.businessDates.map(d => getPOSCash(String(s.pc), d)));
    const bank = findInBankFile(s, bankDeposits);
    return { s, pos, bank };
  });
  const counts = {
    total: rows.length,
    off: rows.filter(r => r.pos.status === 'off').length,
    noBank: rows.filter(r => !r.bank).length,
  };

  const chip = (color, text) => (
    <span style={{ display: 'inline-block', padding: '0.15rem 0.5rem', borderRadius: 999, fontSize: '0.68rem', fontWeight: 800, background: color + '22', color, whiteSpace: 'nowrap' }}>{text}</span>
  );
  const posChip = (pos) => {
    if (pos.status === 'match') return chip(G, 'Matches POS');
    if (pos.status === 'close') return chip(Y, `${pos.diff > 0 ? '+' : ''}${fmt(pos.diff)} vs POS`);
    if (pos.status === 'off') return chip(R, `${pos.diff > 0 ? '+' : ''}${fmt(pos.diff)} vs POS`);
    return chip(th.muted, posLoading ? 'Loading POS…' : 'POS not loaded');
  };

  return (
    <div>
      <DepositWatchPanel th={th} />
      <div style={{ ...card(th), padding: '0.9rem 1.1rem', marginBottom: '1rem', display: 'flex', gap: '1.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
        <div style={{ fontSize: '0.8rem', color: th.muted }}>Slips photographed by managers, DMs and DOs on their phones, for the business days in this week.</div>
        <div style={{ display: 'flex', gap: '1rem', marginLeft: 'auto', fontSize: '0.8rem', fontWeight: 700 }}>
          <span>{counts.total} slips</span>
          <span style={{ color: counts.off ? R : th.muted }}>{counts.off} off from POS</span>
          <span style={{ color: counts.noBank ? Y : th.muted }}>{counts.noBank} not in bank file yet</span>
        </div>
      </div>

      {err && <div style={{ ...card(th), padding: '0.9rem 1.1rem', color: R, marginBottom: '1rem' }}>{err}</div>}
      {slips === null && <div style={{ ...card(th), padding: '2rem', textAlign: 'center', color: th.muted }}>Loading slips…</div>}
      {slips !== null && !err && rows.length === 0 && (
        <div style={{ ...card(th), padding: '2rem', textAlign: 'center', color: th.muted }}>No deposit slips for this week yet.</div>
      )}

      {rows.length > 0 && (
        <div style={{ ...card(th), padding: 0, overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.8rem' }}>
            <thead>
              <tr style={{ textAlign: 'left', color: th.muted, fontSize: '0.72rem' }}>
                {['Store', 'Cash for', 'Slip', 'POS cash', 'Bank file', 'Sent by', ''].map(h => (
                  <th key={h} style={{ padding: '0.6rem 0.75rem', borderBottom: `1px solid ${th.cardBorder}`, fontWeight: 700 }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map(({ s, pos, bank }) => (
                <tr key={s.id} style={{ borderBottom: `1px solid ${th.cardBorder}` }}>
                  <td style={{ padding: '0.6rem 0.75rem', fontWeight: 700 }}>{s.store}<div style={{ fontSize: '0.7rem', color: th.muted, fontWeight: 400 }}>PC {s.pc}</div></td>
                  <td style={{ padding: '0.6rem 0.75rem' }}>{s.businessDates.map(shortDay).join(', ')}</td>
                  <td style={{ padding: '0.6rem 0.75rem' }}>
                    <div style={{ fontWeight: 800 }}>{fmt(s.amount)}</div>
                    <div style={{ fontSize: '0.7rem', color: th.muted }}>
                      {s.slipDate ? shortDay(s.slipDate) : ''}{s.slipTime ? ` ${s.slipTime}` : ''}{s.last4 ? ` · acct …${s.last4}` : ''}
                    </div>
                    {s.editedFields.length > 0 && (
                      <div style={{ fontSize: '0.68rem', color: Y, marginTop: 2 }}>
                        Changed from AI read: {s.editedFields.map(f => FIELD_LABEL[f] || f).join(', ')}
                      </div>
                    )}
                  </td>
                  <td style={{ padding: '0.6rem 0.75rem' }}>
                    {posChip(pos)}
                    {pos.expected != null && <div style={{ fontSize: '0.7rem', color: th.muted, marginTop: 2 }}>POS {fmt(pos.expected)}</div>}
                  </td>
                  <td style={{ padding: '0.6rem 0.75rem' }}>
                    {bank ? chip(G, `In file ${shortDay(bank.depositDate)}`) : chip(Y, 'Not yet')}
                  </td>
                  <td style={{ padding: '0.6rem 0.75rem' }}>
                    {s.submittedByName || 'Unknown'}
                    <div style={{ fontSize: '0.7rem', color: th.muted }}>{new Date(s.createdAt).toLocaleString(undefined, { month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</div>
                  </td>
                  <td style={{ padding: '0.6rem 0.75rem', whiteSpace: 'nowrap' }}>
                    <button onClick={() => openPhoto(s)} style={{ ...btn(th), padding: '0.35rem 0.7rem', fontSize: '0.72rem' }}>Photo</button>
                    {s.driveLink
                      ? <a href={s.driveLink} target="_blank" rel="noopener noreferrer" style={{ ...btn(th), padding: '0.35rem 0.7rem', fontSize: '0.72rem', marginLeft: 6, textDecoration: 'none', display: 'inline-block' }}>Drive</a>
                      : <span title={s.driveError ? `Drive: ${s.driveError}` : 'Not in Drive yet — the 8 PM run uploads it'} style={{ marginLeft: 6, fontSize: '0.7rem', color: th.muted }}>Drive pending</span>}
                    {canRemove && (
                      <button onClick={() => remove(s)} disabled={busy === s.id} style={{ ...btn(th), padding: '0.35rem 0.7rem', fontSize: '0.72rem', marginLeft: 6, color: R }}>Remove</button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {photo && (
        <div onClick={() => setPhoto(null)} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.8)', zIndex: 9999, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1rem' }}>
          <div onClick={e => e.stopPropagation()} style={{ background: th.card, borderRadius: 12, padding: '1rem', maxWidth: 'min(92vw, 640px)', maxHeight: '92vh', overflow: 'auto' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.6rem', gap: '1rem' }}>
              <div style={{ fontWeight: 800 }}>{photo.slip.store} · {fmt(photo.slip.amount)}</div>
              <button onClick={() => setPhoto(null)} style={{ ...btn(th), padding: '0.35rem 0.8rem' }}>Close</button>
            </div>
            {photo.loading && <div style={{ padding: '2rem', color: th.muted, textAlign: 'center' }}>Loading photo…</div>}
            {photo.error && <div style={{ padding: '2rem', color: R, textAlign: 'center' }}>{photo.error}</div>}
            {photo.dataUrl && <img src={photo.dataUrl} alt="Deposit slip" style={{ width: '100%', borderRadius: 8, display: 'block' }} />}
            {photo.slip.aiRead && (
              <div style={{ fontSize: '0.72rem', color: th.muted, marginTop: '0.6rem' }}>
                AI read: {photo.slip.aiRead.amount != null ? fmt(photo.slip.aiRead.amount) : 'no amount'}
                {photo.slip.aiRead.date ? ` · ${photo.slip.aiRead.date}` : ''}{photo.slip.aiRead.time ? ` ${photo.slip.aiRead.time}` : ''}
                {photo.slip.aiRead.accountLast4 ? ` · …${photo.slip.aiRead.accountLast4}` : ''}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
