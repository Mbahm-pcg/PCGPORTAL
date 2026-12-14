// src/screens/DepositSlip.jsx — Bank deposit slip, phone only (v23.79).
// Manager / DM / Director: pick the store (managers with one store skip this), take a photo of the
// bank's receipt slip, the AI reads it, check and fix the numbers, pick the day(s) of cash it
// covers, submit. "Add another deposit for this store" goes straight back to the camera.
// Server: netlify/functions/deposit-slips.mjs. Rules: src/deposit-slips.mjs.
import { O, btn, inp } from '../theme.js';
import { authHeader } from '../portal-auth.mjs';

const { useEffect, useRef, useState } = React;

const call = async (payload) => {
  const r = await fetch('/.netlify/functions/deposit-slips', {
    method: 'POST', credentials: 'include', cache: 'no-store',
    headers: { 'Content-Type': 'application/json', ...authHeader() }, body: JSON.stringify(payload),
  });
  let b = {};
  try { b = await r.json(); } catch {}
  return { status: r.status, ok: r.ok, body: b };
};

// Long side up to 2000px, JPEG 0.9: enough detail for faint dot-matrix print, still well under 1 MB.
function compressPhoto(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, 2000 / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      resolve(c.toDataURL('image/jpeg', 0.9));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('That photo could not be opened. Take it again.')); };
    img.src = url;
  });
}

const dayLabel = (iso) => {
  const d = new Date(iso + 'T12:00:00');
  return `${d.toLocaleDateString('en-US', { weekday: 'short' })} ${d.getMonth() + 1}/${d.getDate()}`;
};
const money = (n) => '$' + Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function DepositSlip({ th, onClose }) {
  const [ctx, setCtx] = useState(null);       // context from the server, or { error }
  const [pc, setPc] = useState('');
  const [step, setStep] = useState('store');  // store | photo | reading | check | done
  const [photo, setPhoto] = useState(null);   // data URL shown on the check screen
  const [draftKey, setDraftKey] = useState('');
  const [readNote, setReadNote] = useState(null); // { tone, text }
  const [form, setForm] = useState({ amount: '', slipDate: '', slipTime: '', last4: '', sequence: '' });
  const [days, setDays] = useState([]);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmList, setConfirmList] = useState(null); // slips already on those days
  const [sent, setSent] = useState([]);       // slips sent in this session
  const fileRef = useRef(null);

  useEffect(() => {
    call({ action: 'context' }).then(({ ok, body }) => {
      if (!ok) { setCtx({ error: body.error || 'Could not load your stores.' }); return; }
      setCtx(body);
      setDays(body.defaultDates || []);
      if ((body.stores || []).length === 1) { setPc(body.stores[0].pc); setStep('photo'); }
    }).catch(() => setCtx({ error: 'Could not load your stores. Check your connection.' }));
  }, []);

  const store = (ctx?.stores || []).find(s => s.pc === pc);
  const field = { ...inp(th), fontSize: '1.05rem', padding: '0.7rem 0.85rem' };
  const label = { fontSize: '0.78rem', fontWeight: 700, color: th.muted, marginBottom: '0.3rem', display: 'block' };

  const startPhoto = () => { setErr(''); fileRef.current && fileRef.current.click(); };

  const onFile = async (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    setErr(''); setStep('reading');
    try {
      const dataUrl = await compressPhoto(file);
      setPhoto(dataUrl);
      const { ok, body } = await call({ action: 'read', image: dataUrl });
      if (!ok) throw new Error(body.error || 'The photo could not be sent. Try again.');
      setDraftKey(body.draftKey);
      const r = body.read;
      if (r) {
        setForm({ amount: r.amount, slipDate: r.slipDate, slipTime: r.slipTime, last4: r.last4, sequence: r.sequence });
        if (!r.isDepositSlip) setReadNote({ tone: 'bad', text: "This doesn't look like a deposit slip. Check the photo, or type the numbers yourself." });
        else if (r.confidence !== 'high' || !r.amount || !r.slipDate) setReadNote({ tone: 'warn', text: `Some of it was hard to read${r.notes ? `: ${r.notes}` : ''}. Check every number against the slip.` });
        else setReadNote({ tone: 'ok', text: 'Read from the slip. Check the numbers before you submit.' });
      } else {
        setForm({ amount: '', slipDate: ctx?.today || '', slipTime: '', last4: '', sequence: '' });
        setReadNote({ tone: 'warn', text: body.readError || 'The slip could not be read. Type the numbers from the slip.' });
      }
      setStep('check');
    } catch (e2) {
      setErr(e2.message); setStep('photo');
    }
  };

  const submit = async (confirm = false) => {
    setErr(''); setBusy(true);
    try {
      const { status, ok, body } = await call({ action: 'submit', pc, businessDates: days, draftKey, confirm, ...form });
      if (status === 409 && body.needsConfirm) { setConfirmList(body.existing || []); return; }
      if (!ok) throw new Error(body.error || 'Could not submit. Try again.');
      setSent(list => [body.slip, ...list]);
      setConfirmList(null); setStep('done');
    } catch (e2) { setErr(e2.message); }
    finally { setBusy(false); }
  };

  const anotherForStore = () => {
    setPhoto(null); setDraftKey(''); setReadNote(null); setConfirmList(null); setErr('');
    setForm({ amount: '', slipDate: '', slipTime: '', last4: '', sequence: '' });
    setDays([]); // a second slip is usually another day: they pick it
    setStep('photo');
  };

  const toggleDay = (d) => setDays(ds => ds.includes(d) ? ds.filter(x => x !== d) : [...ds, d].sort());

  const tone = { ok: '#16a34a', warn: '#d97706', bad: '#dc2626' };
  const shell = { position: 'fixed', inset: 0, zIndex: 80, background: th.bg, color: th.text, overflowY: 'auto', fontFamily: "'Source Sans 3', sans-serif" };

  return (
    <div style={shell} className="pcg-sheet">
      <input ref={fileRef} type="file" accept="image/*" capture="environment" onChange={onFile} style={{ display: 'none' }} />
      <div style={{ position: 'sticky', top: 0, zIndex: 2, background: th.bg, borderBottom: `1px solid ${th.cardBorder}`, padding: 'calc(env(safe-area-inset-top, 0px) + 0.75rem) 1rem 0.75rem', display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
        <button onClick={onClose} style={{ background: 'none', border: 'none', color: O, fontWeight: 700, fontSize: '1rem', cursor: 'pointer', padding: '0.3rem 0' }}>‹ Back</button>
        <div style={{ fontFamily: "'Raleway'", fontWeight: 800, fontSize: '1.15rem' }}>Deposit slip</div>
        {store && step !== 'store' && <div style={{ marginLeft: 'auto', fontSize: '0.85rem', color: th.muted, textAlign: 'right' }}>{store.name}</div>}
      </div>

      <div style={{ padding: '1rem', maxWidth: 520, margin: '0 auto', display: 'grid', gap: '1rem', paddingBottom: 'calc(env(safe-area-inset-bottom, 0px) + 2rem)' }}>
        {ctx === null && <div style={{ color: th.muted, textAlign: 'center', padding: '2rem 0' }}>Loading…</div>}
        {ctx?.error && <div style={{ color: '#dc2626', textAlign: 'center', padding: '2rem 0' }}>{ctx.error}</div>}
        {ctx && !ctx.error && !ctx.canSubmit && (
          <div style={{ color: th.muted, textAlign: 'center', padding: '2rem 0' }}>Deposit slips are not switched on for your account yet.</div>
        )}
        {ctx && !ctx.error && ctx.canSubmit && (ctx.stores || []).length === 0 && (
          <div style={{ color: th.muted, textAlign: 'center', padding: '2rem 0' }}>No store is linked to your account. Ask IT to link one.</div>
        )}

        {ctx?.canSubmit && step === 'store' && (ctx.stores || []).length > 0 && (
          <>
            <div style={{ fontSize: '1rem', fontWeight: 700 }}>Which store are you depositing for?</div>
            <div style={{ display: 'grid', gap: '0.5rem' }}>
              {ctx.stores.map(s => (
                <button key={s.pc} onClick={() => { setPc(s.pc); setDays(ctx.defaultDates || []); setStep('photo'); }}
                  style={{ textAlign: 'left', background: th.card, border: `1px solid ${th.cardBorder}`, borderRadius: 14, padding: '0.9rem 1rem', color: th.text, cursor: 'pointer', fontSize: '1rem' }}>
                  <div style={{ fontWeight: 700 }}>{s.name}</div>
                  <div style={{ fontSize: '0.8rem', color: th.muted }}>PC {s.pc} · District {s.district}</div>
                </button>
              ))}
            </div>
          </>
        )}

        {ctx?.canSubmit && step === 'photo' && (
          <>
            <div style={{ fontSize: '0.95rem', color: th.muted, lineHeight: 1.45 }}>Lay the bank's receipt slip flat in good light and take the photo straight on, with the printed line clear.</div>
            <button onClick={startPhoto} style={{ ...btn(th), padding: '1.1rem', fontSize: '1.1rem', fontWeight: 800, borderRadius: 16 }}>Take photo of the slip</button>
            {(ctx.stores || []).length > 1 && <button onClick={() => { setPc(''); setStep('store'); }} style={{ background: 'none', border: 'none', color: th.muted, cursor: 'pointer', fontSize: '0.9rem' }}>Pick a different store</button>}
          </>
        )}

        {step === 'reading' && (
          <div style={{ textAlign: 'center', padding: '2.5rem 0', color: th.muted }}>
            <div style={{ fontSize: '1.05rem', fontWeight: 700, color: th.text, marginBottom: '0.4rem' }}>Reading the slip…</div>
            <div style={{ fontSize: '0.9rem' }}>This takes a few seconds.</div>
          </div>
        )}

        {step === 'check' && (
          <>
            {photo && <img src={photo} alt="Deposit slip" style={{ width: '100%', borderRadius: 12, border: `1px solid ${th.cardBorder}` }} />}
            {readNote && <div style={{ fontSize: '0.9rem', color: tone[readNote.tone], fontWeight: 600 }}>{readNote.text}</div>}
            <div>
              <span style={label}>Amount deposited</span>
              <input inputMode="decimal" value={form.amount} onChange={e => setForm(f => ({ ...f, amount: e.target.value }))} placeholder="0.00" style={{ ...field, fontSize: '1.4rem', fontWeight: 800 }} />
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.6rem' }}>
              <div><span style={label}>Date on the slip</span><input type="date" value={form.slipDate} max={ctx?.today} onChange={e => setForm(f => ({ ...f, slipDate: e.target.value }))} style={field} /></div>
              <div><span style={label}>Time on the slip</span><input type="time" value={form.slipTime} onChange={e => setForm(f => ({ ...f, slipTime: e.target.value }))} style={field} /></div>
            </div>
            <div><span style={label}>Account (last 4)</span><input inputMode="numeric" maxLength={4} value={form.last4} onChange={e => setForm(f => ({ ...f, last4: e.target.value.replace(/\D/g, '') }))} style={field} /></div>
            <div>
              <span style={label}>Which day's cash is this? Pick every day this deposit covers.</span>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem' }}>
                {(ctx?.pickable || []).map(d => {
                  const on = days.includes(d);
                  return (
                    <button key={d} type="button" onClick={() => toggleDay(d)}
                      style={{ padding: '0.55rem 0.8rem', borderRadius: 999, border: `1.5px solid ${on ? O : th.cardBorder}`, background: on ? `${O}1f` : th.card, color: on ? O : th.text, fontWeight: on ? 800 : 600, fontSize: '0.92rem', cursor: 'pointer' }}>
                      {dayLabel(d)}
                    </button>
                  );
                })}
              </div>
            </div>

            {confirmList && (
              <div style={{ background: '#d9770614', border: '1px solid #d9770666', borderRadius: 12, padding: '0.85rem 1rem', display: 'grid', gap: '0.5rem' }}>
                <div style={{ fontWeight: 700, color: '#d97706' }}>These days already have a slip:</div>
                {confirmList.map((x, i) => (
                  <div key={i} style={{ fontSize: '0.9rem' }}>{money(x.amount)} for {(x.businessDates || []).map(dayLabel).join(', ')}{x.by ? ` (sent by ${x.by})` : ''}</div>
                ))}
                <div style={{ fontSize: '0.88rem', color: th.muted }}>Submit this one too only if it's a separate deposit.</div>
                <div style={{ display: 'flex', gap: '0.5rem' }}>
                  <button disabled={busy} onClick={() => submit(true)} style={{ ...btn(th), flex: 1, padding: '0.75rem' }}>{busy ? 'Sending…' : 'Submit this one too'}</button>
                  <button disabled={busy} onClick={() => setConfirmList(null)} style={{ ...btn(th, { background: th.card, color: th.text, border: `1px solid ${th.cardBorder}` }), flex: 1, padding: '0.75rem' }}>Go back</button>
                </div>
              </div>
            )}

            {err && <div style={{ color: '#dc2626', fontWeight: 600, fontSize: '0.92rem' }}>{err}</div>}
            {!confirmList && (
              <div style={{ display: 'grid', gap: '0.5rem' }}>
                <button disabled={busy || !days.length} onClick={() => submit(false)} style={{ ...btn(th), padding: '1rem', fontSize: '1.05rem', fontWeight: 800, borderRadius: 14, opacity: busy || !days.length ? 0.6 : 1 }}>{busy ? 'Sending…' : 'Submit deposit'}</button>
                <button onClick={startPhoto} style={{ background: 'none', border: 'none', color: th.muted, cursor: 'pointer', fontSize: '0.92rem' }}>Retake photo</button>
              </div>
            )}
          </>
        )}

        {step === 'done' && sent[0] && (
          <>
            <div style={{ background: '#16a34a14', border: '1px solid #16a34a55', borderRadius: 14, padding: '1rem', textAlign: 'center' }}>
              <div style={{ fontSize: '1.15rem', fontWeight: 800, color: '#16a34a' }}>Sent to Finance</div>
              <div style={{ marginTop: '0.3rem' }}>{money(sent[0].amount)} · {sent[0].store}</div>
              <div style={{ fontSize: '0.88rem', color: th.muted }}>Cash for {(sent[0].businessDates || []).map(dayLabel).join(', ')}</div>
            </div>
            <button onClick={anotherForStore} style={{ ...btn(th), padding: '1rem', fontSize: '1.02rem', fontWeight: 800, borderRadius: 14 }}>Add another deposit for this store</button>
            {(ctx?.stores || []).length > 1 && <button onClick={() => { anotherForStore(); setPc(''); setStep('store'); }} style={{ ...btn(th, { background: th.card, color: th.text, border: `1px solid ${th.cardBorder}` }), padding: '0.9rem', borderRadius: 14 }}>Deposit for a different store</button>}
            <button onClick={onClose} style={{ background: 'none', border: 'none', color: th.muted, cursor: 'pointer', fontSize: '0.95rem' }}>Done</button>
            {sent.length > 1 && (
              <div style={{ fontSize: '0.85rem', color: th.muted }}>
                Sent this time: {sent.map(x => `${money(x.amount)} (${x.store})`).join(', ')}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
