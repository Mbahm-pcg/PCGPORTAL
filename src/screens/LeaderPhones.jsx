// src/screens/LeaderPhones.jsx — Admin · Users › "Phones from Paycor" (v23.69, exec/IT).
// Reads each Store Manager / DM / Director's phone from Paycor (employee-directory.mjs
// `leaderPhones`, read-only), shows it next to the number in the portal, and saves only the
// rows that are ticked — each through users.mjs `update` { phone }, the same save as editing a
// user by hand, so the number also follows them onto every notify / approver list.
import { btn, card } from '../theme.js';
import { authHeader } from '../portal-auth.mjs';
import { leaderList, compare, preTicked } from '../leader-phones.mjs';

const { useState, useEffect, useMemo } = React;
const RED = '#dc2626', GREEN = '#16a34a', AMBER = '#d97706';
const ROLE = { director: 'Director', dm: 'DM', manager: 'Store Manager' };
const BATCH = 6;

async function post(fn, body) {
  const res = await fetch(`/.netlify/functions/${fn}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...authHeader() }, body: JSON.stringify(body) });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.error || `Failed (${res.status})`);
  return j;
}

export function LeaderPhones({ th, users, setUsers, stores, onClose, showAlert }) {
  const leaders = useMemo(() => leaderList(users), [users]);
  const [rows, setRows] = useState({});        // userId → Paycor result
  const [tick, setTick] = useState({});        // userId → true
  const [done, setDone] = useState(0);
  const [checking, setChecking] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState({});      // userId → 'ok' | error text

  useEffect(() => {
    let stop = false;
    (async () => {
      for (let i = 0; i < leaders.length && !stop; i += BATCH) {
        const part = leaders.slice(i, i + BATCH);
        let got = [];
        try { got = (await post('employee-directory', { action: 'leaderPhones', ids: part.map(u => u.id) })).rows || []; }
        catch (e) { got = part.map(u => ({ id: u.id, found: false, why: e.message })); }
        if (stop) return;
        const byId = Object.fromEntries(got.map(r => [String(r.id), r]));
        setRows(r => ({ ...r, ...byId }));
        setTick(t => { const n = { ...t }; part.forEach(u => { if (preTicked(u.phone, byId[String(u.id)])) n[u.id] = true; }); return n; });
        setDone(d => d + part.length);
      }
      if (!stop) setChecking(false);
    })();
    return () => { stop = true; };
  }, [leaders.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const where = (u) => u.userType === 'manager'
    ? ((stores || []).find(s => String(s.pc) === String(u.storePC))?.name || 'No store')
    : u.userType === 'dm' ? (u.district ? `District ${u.district}` : 'No district')
    : (Array.isArray(u.districts) && u.districts.length ? `Districts ${u.districts.join(', ')}` : '');

  const chosen = leaders.filter(u => tick[u.id] && rows[String(u.id)]?.found && saved[u.id] !== 'ok');
  const counts = leaders.reduce((c, u) => { const k = compare(u.phone, rows[String(u.id)]); if (rows[String(u.id)]) c[k] = (c[k] || 0) + 1; return c; }, {});

  const save = async () => {
    setSaving(true);
    let ok = 0, bad = 0;
    for (const u of chosen) {
      const phone = rows[String(u.id)].phone;
      try {
        const j = await post('users', { action: 'update', id: u.id, patch: { phone } });
        setUsers(us => us.map(x => x.id === u.id ? { ...x, ...(j.user || { phone }) } : x));
        setSaved(s => ({ ...s, [u.id]: 'ok' })); ok++;
      } catch (e) { setSaved(s => ({ ...s, [u.id]: e.message })); bad++; }
    }
    setSaving(false);
    showAlert?.(bad ? 'error' : 'success', bad ? `Saved ${ok}, ${bad} failed (see the list).` : `Saved ${ok} phone number${ok === 1 ? '' : 's'}.`);
  };

  const cell = { padding: '0.45rem 0.6rem', borderBottom: `1px solid ${th.cardBorder}`, fontSize: '0.85rem', verticalAlign: 'top' };
  const status = (u) => {
    const r = rows[String(u.id)];
    if (saved[u.id] === 'ok') return <span style={{ color: GREEN, fontWeight: 700 }}>Saved</span>;
    if (saved[u.id]) return <span style={{ color: RED }}>{saved[u.id]}</span>;
    if (!r) return <span style={{ color: th.muted }}>Checking…</span>;
    const k = compare(u.phone, r);
    if (k === 'none') return <span style={{ color: th.muted }}>{r.why || 'Nothing in Paycor'}</span>;
    if (k === 'same') return <span style={{ color: GREEN }}>Already matches</span>;
    return <span style={{ color: r.mobile ? th.text : AMBER }}>{k === 'new' ? 'Add' : 'Replace'}{r.mobile ? '' : ` (${r.type || 'not mobile'}: may not get texts)`}{r.by === 'name' ? ', matched by name' : ''}</span>;
  };

  return ReactDOM.createPortal(
    <div role="dialog" aria-modal="true" aria-label="Phone numbers from Paycor" onClick={e => { if (e.target === e.currentTarget && !saving) onClose(); }}
      style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.45)', zIndex: 9000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
      <div style={{ ...card(th, { padding: '1.1rem' }), width: 'min(900px, 100%)', maxHeight: '90vh', display: 'flex', flexDirection: 'column', gap: '0.7rem' }}>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: '0.6rem', flexWrap: 'wrap' }}>
          <div style={{ fontWeight: 800, fontSize: '1.1rem', color: th.text }}>Phone numbers from Paycor</div>
          <div style={{ fontSize: '0.82rem', color: th.muted }}>
            {checking ? `Checking Paycor… ${done} of ${leaders.length}` : `${leaders.length} managers, DMs and Directors · ${counts.new || 0} to add · ${counts.change || 0} different · ${counts.same || 0} already match · ${counts.none || 0} not in Paycor`}
          </div>
        </div>
        <div style={{ fontSize: '0.82rem', color: th.muted }}>
          Nothing changes until you press Save. Ticked to start with: new or different <b>mobile</b> numbers. Home or work numbers are left unticked because they may not get texts.
        </div>
        <div style={{ overflow: 'auto', flex: 1, border: `1px solid ${th.cardBorder}`, borderRadius: 8 }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead><tr style={{ position: 'sticky', top: 0, background: th.card }}>
              {['', 'Name', 'Role', 'In the portal', 'In Paycor', ''].map((h, i) => <th key={i} style={{ ...cell, textAlign: 'left', color: th.muted, fontWeight: 700, fontSize: '0.78rem' }}>{h}</th>)}
            </tr></thead>
            <tbody>
              {leaders.map(u => {
                const r = rows[String(u.id)];
                const k = compare(u.phone, r);
                const can = (k === 'new' || k === 'change') && saved[u.id] !== 'ok';
                return (
                  <tr key={u.id}>
                    <td style={cell}><input type="checkbox" aria-label={`Save Paycor number for ${u.name}`} disabled={!can || saving} checked={!!tick[u.id] && can} onChange={e => setTick(t => ({ ...t, [u.id]: e.target.checked }))} /></td>
                    <td style={{ ...cell, fontWeight: 600, color: th.text }}>{u.name}</td>
                    <td style={{ ...cell, color: th.muted }}>{ROLE[u.userType]}{where(u) ? ` · ${where(u)}` : ''}</td>
                    <td style={{ ...cell, color: u.phone ? th.text : th.muted }}>{u.phone || 'None'}</td>
                    <td style={{ ...cell, color: th.text }}>{r?.found ? <>{r.phone} <span style={{ color: th.muted, fontSize: '0.75rem' }}>{r.type}</span></> : ''}</td>
                    <td style={cell}>{status(u)}</td>
                  </tr>);
              })}
            </tbody>
          </table>
        </div>
        <div style={{ display: 'flex', gap: '0.5rem', justifyContent: 'flex-end' }}>
          <button type="button" className="fin-btn" style={btn(th, { background: 'transparent', color: th.text, border: `1px solid ${th.cardBorder}` })} disabled={saving} onClick={onClose}>Close</button>
          <button type="button" className="fin-btn" style={btn(th, { opacity: chosen.length && !saving && !checking ? 1 : 0.5 })} disabled={!chosen.length || saving || checking} onClick={save}>
            {saving ? 'Saving…' : `Save ${chosen.length} phone number${chosen.length === 1 ? '' : 's'}`}
          </button>
        </div>
      </div>
    </div>, document.body);
}
