// src/tax-forms-ui.jsx — Tools · W-4 / W-9, the staff side (v23.52, user 2026-12-04).
// W-4: type a name (Paycor fills their email / cell) → Pending (the W-4 approval list approves; an
// approver's own request skips it) → the link is emailed → Complete tracks it: emailed → delivered →
// opened → form opened → signed. W-9 (W-9 senders list only): a vendor's name + email → sent at once →
// Complete. Numbers are only ever shown masked; the signed PDF opens for the approvers / completed list.
import { O, FONTS } from './theme.js';
import { authHeader } from './portal-auth.mjs';
import { FinBanner, finStyles } from './finance-ui.jsx';
import { FormModal } from './pay-increase-ui.jsx';

const { useState, useEffect } = React;
const FN = '/.netlify/functions/tax-forms';
const when = (ts) => (ts ? new Date(ts).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');
async function call(qs, body) {
  const res = await fetch(FN + (qs || ''), { method: body ? 'POST' : 'GET', credentials: 'include', cache: 'no-store',
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...authHeader() }, body: body ? JSON.stringify(body) : undefined });
  const b = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(b.error || `HTTP ${res.status}`);
  return b;
}

// emailed → delivered → opened → form opened → signed (bounced in red), like the Violation Notice tracker
function Tracker({ th, t, signed }) {
  const steps = [['Emailed', t.sentAt], ['Delivered', t.deliveredAt], ['Opened email', t.emailOpenedAt], ['Opened form', t.formOpenedAt], ['Signed', t.signedAt]];
  return (
    <div style={{ display: 'flex', gap: '0.3rem', flexWrap: 'wrap', marginTop: 6 }}>
      {t.bouncedAt && <span title={t.bounceReason || ''} style={{ fontSize: '0.72rem', fontWeight: 700, padding: '2px 8px', borderRadius: 999, background: '#fee2e2', color: '#b91c1c' }}>Bounced{t.bounceReason ? `: ${String(t.bounceReason).slice(0, 40)}` : ''}</span>}
      {steps.map(([l, at]) => (
        <span key={l} title={at ? when(at) : 'Not yet'} style={{ fontSize: '0.72rem', fontWeight: 700, padding: '2px 8px', borderRadius: 999, background: at ? (l === 'Signed' ? '#dcfce7' : `${O}1f`) : th.card3, color: at ? (l === 'Signed' ? '#15803d' : O) : th.muted }}>{at ? '✓ ' : ''}{l}</span>))}
      {!signed && t.expiresAt && <span style={{ fontSize: '0.72rem', color: th.muted, alignSelf: 'center' }}>link works until {when(t.expiresAt)}</span>}
    </div>);
}

function SendForm({ th, S, kind, data, onSent, setErr }) {
  const W4 = kind === 'w4';
  const [pc, setPc] = useState(data.stores.length === 1 ? data.stores[0].pc : '');
  const [newHire, setNewHire] = useState(false);
  const [q, setQ] = useState('');
  const [emp, setEmp] = useState(null);
  const [f, setF] = useState({ name: '', email: '', phone: '', note: '' });
  const [lookup, setLookup] = useState(null);
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF(x => ({ ...x, [k]: e.target.value }));
  const matches = (data.employees || []).filter(e => (!pc || e.pc === pc) && q.trim() && e.name.toLowerCase().includes(q.trim().toLowerCase())).slice(0, 25);
  const pick = (e) => {
    setEmp(e); setPc(e.pc); setF(x => ({ ...x, name: e.name, email: '', phone: '' })); setLookup('loading');
    call(`?contact=${encodeURIComponent(e.id)}&pc=${e.pc}`).then(b => { setLookup(b); setF(x => ({ ...x, email: x.email || b.email || '', phone: x.phone || b.phone || '' })); }).catch(() => setLookup({}));
  };
  const send = async () => {
    setBusy(true); setErr(null);
    try {
      const b = await call('', { action: 'request', kind, name: f.name, email: f.email, phone: f.phone, note: f.note, pc: W4 ? pc : undefined, employeeId: W4 && emp ? emp.id : undefined });
      onSent(b.status === 'sent' ? `${W4 ? 'W-4' : 'W-9'} link emailed to ${f.name}${W4 && b.skippedApproval ? ' (you\'re a W-4 approver, so it skipped approval)' : ''}.` : `Sent for approval. Once a W-4 approver approves it, ${f.name} gets the link.`);
      setEmp(null); setQ(''); setF({ name: '', email: '', phone: '', note: '' }); setLookup(null); setNewHire(false);
    } catch (e) { setErr(e.message); }
    setBusy(false);
  };
  const ready = f.name.trim() && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email.trim()) && (!W4 || pc);
  return (
    <div style={{ ...S.panel, padding: '1rem', display: 'grid', gap: '0.75rem', marginBottom: '1rem' }}>
      <b>{W4 ? 'Send a W-4' : 'Send a W-9 to a vendor'}</b>
      {W4 && <>
        <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
          {[[false, 'Employee in Paycor'], [true, 'New hire (not in Paycor yet)']].map(([v, l]) => <button key={l} type="button" className="fin-btn" onClick={() => { setNewHire(v); setEmp(null); setQ(''); setF({ name: '', email: '', phone: '', note: '' }); setLookup(null); }}
            style={{ ...S.ghost, minHeight: 34, padding: '0.3rem 0.8rem', background: newHire === v ? O : th.card3, color: newHire === v ? '#fff' : th.text, borderColor: newHire === v ? O : th.cardBorder }}>{l}</button>)}
        </div>
        <label style={S.fieldLabel}>Store<select className="fin-input" value={pc} onChange={e => { setPc(e.target.value); setEmp(null); }} style={S.input}><option value="">Pick a store</option>{data.stores.map(s => <option key={s.pc} value={s.pc}>{s.name}</option>)}</select></label>
        {!newHire && <label style={S.fieldLabel}>Employee<input className="fin-input" value={emp ? emp.name : q} onChange={e => { setEmp(null); setQ(e.target.value); }} placeholder="Type a name" style={S.input} /></label>}
        {!newHire && !emp && q.trim() && <div style={{ display: 'grid', gap: '0.3rem', maxHeight: 240, overflowY: 'auto' }}>
          {matches.map(e => <button key={e.pc + e.id} type="button" className="fin-btn" onClick={() => pick(e)} style={{ ...S.ghost, display: 'flex', justifyContent: 'space-between', textAlign: 'left' }}><span>{e.name} <span style={{ color: th.muted }}>{e.jobTitle}</span></span><span style={{ color: th.muted }}>{(data.stores.find(s => s.pc === e.pc) || {}).name}</span></button>)}
          {!matches.length && <span style={{ color: th.muted }}>No one by that name{pc ? ' at this store' : ''}.</span>}</div>}
      </>}
      {(!W4 || newHire) && <label style={S.fieldLabel}>{W4 ? 'New hire\'s full name' : 'Vendor (person or business name)'}<input className="fin-input" value={f.name} onChange={set('name')} style={S.input} /></label>}
      {(!W4 || newHire || emp) && <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '0.7rem' }}>
        <label style={S.fieldLabel}>Their email<input className="fin-input" type="email" value={f.email} onChange={set('email')} style={S.input} /></label>
        <label style={S.fieldLabel}>Their cell (optional)<input className="fin-input" type="tel" value={f.phone} onChange={set('phone')} style={S.input} /></label>
      </div>}
      {emp && lookup === 'loading' && <span style={{ color: th.muted, fontSize: '0.8rem' }}>Getting their email and cell from Paycor…</span>}
      {emp && lookup && lookup !== 'loading' && <span style={{ color: th.muted, fontSize: '0.8rem' }}>{lookup.email || lookup.phone ? 'Filled in from Paycor. Check them before you send.' : 'Paycor has no email or cell for them. Type them in.'}</span>}
      {(!W4 || newHire || emp) && <label style={S.fieldLabel}>Note (optional, only staff see it)<input className="fin-input" value={f.note} onChange={set('note')} style={S.input} /></label>}
      <button type="button" className="fin-btn" disabled={!ready || busy} onClick={send} style={{ ...S.primary, justifySelf: 'end', opacity: ready && !busy ? 1 : 0.5 }}>
        {busy ? 'Sending…' : !W4 || data.w4Approver ? 'Send the link' : 'Send for approval'}</button>
    </div>);
}

export function TaxForms({ th, isMobile, onBack }) {
  const S = finStyles(th);
  const [data, setData] = useState(null);
  const [err, setErr] = useState(null);
  const [msg, setMsg] = useState(null);
  const [kind, setKind] = useState('w4');
  const [tab, setTab] = useState('pending');
  const [viewing, setViewing] = useState(null);
  const [busyId, setBusyId] = useState(null);
  const [backing, setBacking] = useState(null); // { id, note }
  const load = () => call().then(b => { setData(b); setErr(null); if (!b.canW4 && !b.viewW4 && (b.canW9 || b.viewW9)) setKind('w9'); }).catch(e => setErr(e.message));
  useEffect(() => { load(); const t = setInterval(() => { if (document.visibilityState === 'visible') load(); }, 60000); return () => clearInterval(t); }, []);
  if (!data) return <div style={{ maxWidth: 940, margin: '0 auto' }}>{err ? <FinBanner th={th} tone="error">{err}</FinBanner> : <p style={{ color: th.muted }}>Loading…</p>}</div>;
  const L = data.lists[kind] || {};
  const W4 = kind === 'w4';
  const tabs = W4 ? [['pending', `Pending${L.pending?.length ? ` (${L.pending.length})` : ''}`], ['approved', 'Approved by'], ['complete', 'Complete'], ['closed', 'Not sent / cancelled']]
    : [['complete', 'Complete'], ['closed', 'Cancelled']];
  const curTab = tabs.some(([k]) => k === tab) ? tab : tabs[0][0];
  const act = async (x, body, done) => { setBusyId(x.id); setErr(null); try { await call('', { ...body, id: x.id }); setMsg(done); load(); } catch (e) { setErr(e.message); } setBusyId(null); };
  const row = (x, right, extra) => (
    <div key={x.id} style={{ ...S.panel, padding: '0.8rem 1rem' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.8rem', flexWrap: 'wrap' }}>
        <span style={{ minWidth: 0 }}><b>{x.name}</b> <span style={{ color: th.muted }}>{x.store}</span>
          <span style={{ display: 'block', fontSize: '0.8rem', color: th.muted, marginTop: 2 }}>
            {x.email}{x.phone ? ` · ${x.phone}` : ''} · asked by {x.requestedBy}, {when(x.requestedAt)}{x.note ? ` · "${x.note}"` : ''}
            {x.approvedBy && !x.selfApproved ? ` · approved by ${x.approvedBy}, ${when(x.approvedAt)}` : ''}{x.selfApproved && W4 ? ' · sent by an approver (no approval needed)' : ''}
            {x.status === 'signed' ? ` · signed as "${x.signedName}" · ${x.tin}` : ''}{x.status === 'rejected' ? ` · not approved by ${x.rejectedBy}: "${x.decisionNote}"` : ''}{x.status === 'cancelled' ? ` · cancelled by ${x.cancelledBy}, ${when(x.cancelledAt)}` : ''}
          </span></span>
        <span style={{ display: 'flex', gap: '0.7rem', alignItems: 'center', flexWrap: 'wrap', fontSize: '0.85rem', fontWeight: 700 }}>{right}</span>
      </div>
      {extra}
    </div>);
  const link = (label, onClick, color = O, disabled) => <button type="button" className="fin-btn" disabled={disabled} onClick={onClick} style={{ ...S.link, color }}>{label}</button>;
  const canView = W4 ? data.viewW4 : data.viewW9;

  return (
    <div style={{ maxWidth: 940, margin: '0 auto', fontFamily: FONTS.body }}>
      {onBack && <button type="button" className="fin-btn" onClick={onBack} style={{ ...S.link, color: th.muted, fontWeight: 600, marginBottom: '0.4rem' }}>Back to Tools</button>}
      <h2 style={S.title}>W-4 / W-9</h2>
      <p style={S.lede}>Send the official IRS forms to fill in and sign on a phone, no login. W-4s go to an approver first; W-9s go straight to the vendor. Signed forms are encrypted, filed in Google Drive, and payroll / payables are told. Social Security and tax ID numbers only ever show as the last 4.</p>
      {!data.cryptoReady && <FinBanner th={th} tone="warn">Encryption isn't set up yet (TAX_FORMS_KEY), so nothing can be sent. Tell IT.</FinBanner>}
      {msg && <FinBanner th={th} tone="success">{msg}</FinBanner>}
      {err && <FinBanner th={th} tone="error">{err}</FinBanner>}
      {(data.canW9 || data.viewW9) && (data.canW4 || data.viewW4) && (
        <div role="tablist" style={{ display: 'flex', gap: '0.35rem', margin: '0.4rem 0 0.9rem' }}>
          {[['w4', 'W-4 (employees)'], ['w9', 'W-9 (vendors)']].map(([k, l]) => <button key={k} type="button" role="tab" aria-selected={kind === k} className="fin-btn" onClick={() => setKind(k)}
            style={{ ...S.ghost, minHeight: 38, padding: '0.4rem 1rem', fontWeight: 800, background: kind === k ? th.text : th.card3, color: kind === k ? th.bg : th.text, borderColor: kind === k ? th.text : th.cardBorder }}>{l}</button>)}
        </div>)}
      {(W4 ? data.canW4 : data.canW9) && data.cryptoReady && <SendForm key={kind} th={th} S={S} kind={kind} data={data} setErr={setErr} onSent={(m) => { setMsg(m); setTab(W4 && !data.w4Approver ? 'pending' : 'complete'); load(); }} />}
      <div role="tablist" style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap', margin: '0.2rem 0 0.9rem' }}>
        {tabs.map(([k, l]) => <button key={k} type="button" role="tab" aria-selected={curTab === k} className="fin-btn" onClick={() => setTab(k)}
          style={{ ...S.ghost, minHeight: 36, padding: '0.35rem 0.9rem', background: curTab === k ? O : th.card3, color: curTab === k ? '#fff' : th.text, borderColor: curTab === k ? O : th.cardBorder }}>{l}</button>)}
      </div>

      <div style={{ display: 'grid', gap: '0.55rem' }}>
        {curTab === 'pending' && ((L.pending || []).length ? L.pending.map(x => row(x, data.w4Approver ? <>
            {link(busyId === x.id ? 'Sending…' : 'Approve & send', () => act(x, { action: 'approve' }, `Approved. ${x.name} was emailed the link.`), O, busyId === x.id)}
            {link('Don\'t send…', () => setBacking({ id: x.id, note: '' }), '#dc2626')}
          </> : <span style={{ color: th.muted }}>Waiting for a W-4 approver{x.mine ? link('Cancel', () => act(x, { action: 'cancel' }, 'Cancelled.'), '#dc2626') : ''}</span>,
          backing?.id === x.id && <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.6rem', flexWrap: 'wrap' }}>
            <input className="fin-input" autoFocus value={backing.note} onChange={e => setBacking({ ...backing, note: e.target.value })} placeholder="Why isn't it being sent?" style={{ ...S.input, flex: 1, minWidth: 200 }} />
            <button type="button" className="fin-btn" disabled={backing.note.trim().length < 3} onClick={() => { act(x, { action: 'reject', note: backing.note }, 'Not sent; whoever asked was told why.'); setBacking(null); }} style={{ ...S.primary, background: '#b91c1c' }}>Don't send</button>
            <button type="button" className="fin-btn" onClick={() => setBacking(null)} style={S.ghost}>Back</button>
          </div>)) : <p style={{ color: th.muted }}>Nothing waiting for approval.</p>)}

        {curTab === 'approved' && ((L.approved || []).length ? L.approved.map(x => row(x, <span style={{ color: x.status === 'signed' ? '#15803d' : th.muted }}>{x.status === 'signed' ? 'Signed' : x.status === 'sent' ? 'Out for signing' : x.status}</span>))
          : <p style={{ color: th.muted }}>Nothing approved yet.</p>)}

        {curTab === 'complete' && ((L.complete || []).length ? L.complete.map(x => row(x, x.status === 'signed' ? <>
            {canView && x.hasPdf && link('View form', () => setViewing({ ...x, doc: 'form' }))}
            {canView && x.hasAttest && link('View attestation', () => setViewing({ ...x, doc: 'attest' }))}
            {x.driveLink && <a href={x.driveLink} target="_blank" rel="noreferrer" style={{ color: O }}>Form in Drive</a>}
            {x.attestDriveLink && <a href={x.attestDriveLink} target="_blank" rel="noreferrer" style={{ color: O }}>Attestation in Drive</a>}
            {!x.driveLink && x.driveError && data.admin && link(busyId === x.id ? 'Filing…' : 'Not in Drive: file again', () => act(x, { action: 'refile' }, `Filed: ${x.name}.`), '#dc2626', busyId === x.id)}
          </> : <>
            {link(busyId === x.id ? 'Sending…' : 'Send again', () => act(x, { action: 'resend' }, `Sent again to ${x.name}.`), O, busyId === x.id)}
            {link('Fix email', () => { const e = window.prompt(`Correct email for ${x.name}:`); if (e) act(x, { action: 'resend', email: e }, `Sent to the new address.`); })}
            {link('Cancel', () => { if (window.confirm(`Cancel ${x.name}'s link? It will stop working.`)) act(x, { action: 'cancel' }, 'Cancelled.'); }, '#dc2626')}
          </>, <Tracker th={th} t={x.track} signed={x.status === 'signed'} />))
          : <p style={{ color: th.muted }}>Nothing sent yet.</p>)}

        {curTab === 'closed' && ((L.closed || []).length ? L.closed.map(x => row(x, null)) : <p style={{ color: th.muted }}>Nothing here.</p>)}
      </div>
      {viewing && <FormModal th={th} id={`${FN}?pdf=${viewing.id}${viewing.doc === 'attest' ? '&doc=attest' : ''}`} title={`${W4 ? 'W-4' : 'W-9'} ${viewing.doc === 'attest' ? 'attestation' : 'form'}: ${viewing.name}`} onClose={() => setViewing(null)} />}
    </div>);
}
