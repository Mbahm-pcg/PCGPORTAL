// src/violation-collect-ui.jsx — after HR approves a Violation Notice (new flow, v22.98).
// VnCollect: get the EMPLOYEE's signature (here on screen, by emailed link, or "refused to sign").
//   Used on Waiting on signatures by the supervisor who wrote it, HR, exec and IT.
// VnHrUnsigned (v23.84, user 2026-12-14): the employee didn't sign (refused, declined on their link,
//   or 3 days passed) so it's back with HR: file it with no witness, or send it to a witness who
//   signs here or by emailed link. A witness link left unsigned 3 days is filed automatically.
// The server stamps everything onto the approved PDF and files it (violation-notice.mjs).
import { O, FONTS } from './theme.js';
import { FinBanner, finStyles } from './finance-ui.jsx';
import { SignatureModal } from './transfer-notice-ui.jsx';

const { useState } = React;
const emailOk = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(e || '').trim());
const phoneOk = (p) => { const d = String(p || '').replace(/\D/g, ''); return !d || d.length === 10 || (d.length === 11 && d[0] === '1'); };
const whenText = (d) => d.toLocaleString('en-US', { weekday: 'short', month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' });

function useRunner(item, call, onDone) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const run = async (body, okText) => {
    setBusy(true); setMsg(null);
    try {
      const b = await call({ id: item.id, ...body });
      if (body.action === 'sendLink') {
        const s = b.sign || {};
        setMsg({ tone: s.sent ? 'success' : 'error', text: s.sent ? `Link emailed${s.texted ? ', with a reminder text' : s.phone ? '' : ' (no cell number, so no reminder text)'}. It expires ${new Date(s.expiresAt).toLocaleDateString('en-US')}.` : 'The email did not go through. Check the address.' });
      } else setMsg({ tone: 'success', text: b.filed ? `${okText} The notice is complete and filed in Google Drive.` : okText });
      onDone && onDone();
      return b;
    } catch (e) { setMsg({ tone: 'error', text: e.message }); }
    finally { setBusy(false); }
  };
  return { busy, msg, run };
}

function Btn({ S, busy, label, onClick, primary, danger, disabled }) {
  return (
    <button type="button" className="fin-btn" disabled={busy || disabled} onClick={onClick}
      style={{ ...(primary ? S.primary : S.ghost), minHeight: 34, padding: '0.35rem 0.8rem', fontSize: '0.85rem', ...(danger ? { color: '#b91c1c' } : {}), opacity: busy || disabled ? 0.5 : 1 }}>{label}</button>
  );
}

function LinkForm({ th, S, busy, who, onSend, extraOk = true }) {
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const inputStyle = { ...S.input, padding: '0.45rem 0.6rem', fontSize: '0.9rem' };
  return (
    <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'flex-end', marginTop: '0.5rem' }}>
      <label style={{ ...S.fieldLabel, flex: '1 1 14em' }}>{who} email<input type="email" inputMode="email" autoComplete="off" value={email} onChange={e => setEmail(e.target.value)} style={inputStyle} /></label>
      <label style={{ ...S.fieldLabel, flex: '1 1 10em' }}>Cell (optional)<input type="tel" inputMode="tel" autoComplete="off" value={phone} onChange={e => setPhone(e.target.value)} placeholder="(215) 555-0100" style={inputStyle} /></label>
      <Btn S={S} busy={busy} label="Send link" primary disabled={!emailOk(email) || !phoneOk(phone) || !extraOk} onClick={() => onSend(email.trim(), phone)} />
      <span style={{ flexBasis: '100%', fontSize: '0.8rem', color: th.muted }}>With a cell number they also get a reminder text and confirm its last 4 digits before signing. Without one, the email link alone opens it, and the signed notice says so.</span>
    </div>
  );
}

const boxStyle = (th) => ({ marginTop: '0.7rem', padding: '0.8rem 0.9rem', borderRadius: 10, background: th.card3, fontFamily: FONTS.body, fontSize: '0.9rem' });

export function VnCollect({ th, item, call, onDone }) {
  const S = finStyles(th);
  const { busy, msg, run } = useRunner(item, call, onDone);
  const [signing, setSigning] = useState(false);
  const [linkOpen, setLinkOpen] = useState(false);
  const empDone = item.employeeSigned || item.employeeRefused || item.employeeNoResponse;
  // v23.79: 3 days after HR approves, an unsigned notice goes back to HR (fileUnsignedNotices).
  const deadline = item.decidedAt ? new Date(new Date(item.decidedAt).getTime() + 3 * 86400000) : null;
  return (
    <div style={boxStyle(th)}>
      {msg && <div style={{ marginBottom: '0.6rem' }}><FinBanner th={th} tone={msg.tone}>{msg.text}</FinBanner></div>}
      <div style={{ fontWeight: 700, marginBottom: '0.35rem' }}>Employee: {item.employeeName}</div>
      {empDone
        ? <div style={{ color: '#16a34a', fontWeight: 600 }}>{item.employeeSigned ? 'Signed.' : 'Did not sign. It is with HR now.'}</div>
        : (<>
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
            <Btn S={S} busy={busy} label="Employee signs here" primary onClick={() => setSigning(true)} />
            <Btn S={S} busy={busy} label="Email the employee a link" onClick={() => setLinkOpen(x => !x)} />
            <Btn S={S} busy={busy} danger label="Employee refused to sign" onClick={() => { if (window.confirm(`Record that ${item.employeeName} refused to sign? It goes back to HR, who files it or sends it to a witness.`)) run({ action: 'refused', role: 'employee' }, 'Recorded as refused to sign. It went back to HR to file or send to a witness.'); }} />
          </div>
          {linkOpen && <LinkForm th={th} S={S} busy={busy} who="Employee" onSend={(email, phone) => { setLinkOpen(false); run({ action: 'sendLink', role: 'employee', email, phone }); }} />}
          {deadline && <div style={{ fontSize: '0.8rem', color: th.muted, marginTop: '0.5rem' }}>If {item.employeeName} hasn't signed by {whenText(deadline)}, it goes back to HR to file or send to a witness (a signing link sent later gets its full 3 days first).</div>}
        </>)}
      {signing && <SignatureModal th={th} title={`Employee signature — ${item.employeeName}`} onCancel={() => setSigning(false)}
        onDone={(image) => { setSigning(false); run({ action: 'signHere', role: 'employee', signature: image }, 'Employee signed.'); }} />}
    </div>
  );
}

export function VnHrUnsigned({ th, item, call, onDone }) {
  const S = finStyles(th);
  const { busy, msg, run } = useRunner(item, call, onDone);
  const [witnessName, setWitnessName] = useState(item.status === 'awaiting_witness' ? (item.witnessName || '') : '');
  const [signing, setSigning] = useState(false);
  const [linkOpen, setLinkOpen] = useState(false);
  const why = item.employeeDeclined ? 'chose "I don\'t want to sign" on their emailed link'
    : item.employeeRefused ? 'refused to sign (recorded in person)' : 'did not sign within 3 days';
  const witnessDeadline = item.witnessSentAt ? new Date(new Date(item.witnessSentAt).getTime() + 3 * 86400000) : null;
  const inputStyle = { ...S.input, padding: '0.45rem 0.6rem', fontSize: '0.9rem' };
  const fileNow = () => {
    const extra = item.status === 'awaiting_witness' ? ' The witness link will stop working.' : '';
    if (window.confirm(`File ${item.employeeName}'s notice in Google Drive now, with "No witness" on the witness line?${extra}`)) run({ action: 'fileNoWitness' }, 'Filed with no witness.');
  };
  return (
    <div style={boxStyle(th)}>
      {msg && <div style={{ marginBottom: '0.6rem' }}><FinBanner th={th} tone={msg.tone}>{msg.text}</FinBanner></div>}
      <div style={{ marginBottom: '0.7rem' }}>{item.employeeName} {why}. That's on the notice. Now either file it as it is, or have a witness sign it first.</div>
      {item.status === 'awaiting_witness' && (
        <div style={{ marginBottom: '0.7rem', color: th.muted, fontSize: '0.85rem' }}>
          Sent to the witness{item.witnessName ? `, ${item.witnessName},` : ''} {item.witnessSentAt ? new Date(item.witnessSentAt).toLocaleDateString('en-US') : ''}.
          {witnessDeadline ? ` If they haven't signed by ${whenText(witnessDeadline)}, it's filed automatically with "Did not sign" on the witness line.` : ''}
        </div>
      )}
      <div style={{ fontWeight: 700, marginBottom: '0.35rem' }}>Option 1: file it now</div>
      <Btn S={S} busy={busy} primary={item.status === 'hr_unsigned'} label="File in Drive, no witness" onClick={fileNow} />
      <div style={{ fontWeight: 700, margin: '0.9rem 0 0.35rem' }}>Option 2: {item.status === 'awaiting_witness' ? 'witness signs here, or send to a different witness' : 'send it to a witness'}</div>
      <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
        <input value={witnessName} onChange={e => setWitnessName(e.target.value)} placeholder="Witness name" aria-label="Witness name" maxLength={80} style={{ ...inputStyle, width: '13em' }} />
        <Btn S={S} busy={busy} label="Witness signs here" disabled={!witnessName.trim()} onClick={() => setSigning(true)} />
        <Btn S={S} busy={busy} label="Email the witness a link" disabled={!witnessName.trim()} onClick={() => setLinkOpen(x => !x)} />
      </div>
      {linkOpen && <LinkForm th={th} S={S} busy={busy} who="Witness" extraOk={!!witnessName.trim()} onSend={(email, phone) => { setLinkOpen(false); run({ action: 'sendLink', role: 'witness', email, phone, witnessName: witnessName.trim() }); }} />}
      {signing && <SignatureModal th={th} title={`Witness signature — ${witnessName}`} onCancel={() => setSigning(false)}
        onDone={(image) => { setSigning(false); run({ action: 'signHere', role: 'witness', signature: image, witnessName: witnessName.trim() }, 'Witness signed.'); }} />}
    </div>
  );
}
