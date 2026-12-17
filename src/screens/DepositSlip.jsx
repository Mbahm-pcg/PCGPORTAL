// src/screens/DepositSlip.jsx — Bank deposit slip, phone only (v23.79).
// Manager / DM / Director: pick the store (managers with one store skip this), take a photo of the
// bank's receipt slip, the AI reads it, check and fix the numbers, pick the day(s) of cash it
// covers, submit. "Add another deposit for this store" goes straight back to the camera.
// v24.01 (simpler flow): store list opens on "Needs deposit"; one "Add slip photo" button (the phone
// offers camera or library); a clear read is one "Looks right?" card with Submit — the fields open only
// on "Fix something" or when the read is unsure; the done screen offers the next open day.
// Server: netlify/functions/deposit-slips.mjs. Rules: src/deposit-slips.mjs.
import { O, btn, inp } from '../theme.js';
import { authHeader } from '../portal-auth.mjs';
import { groupByDistrict } from '../deposit-slips.mjs';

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
const timeLabel = (t) => {
  const m = /^(\d{1,2}):(\d{2})/.exec(t || '');
  if (!m) return '';
  const h = Number(m[1]);
  return `${h % 12 || 12}:${m[2]} ${h < 12 ? 'AM' : 'PM'}`;
};
const shortDate = (iso) => (/^\d{4}-\d{2}-\d{2}$/.test(iso || '') ? `${Number(iso.slice(5, 7))}/${Number(iso.slice(8, 10))}` : '');
const weekday = (iso) => new Date(iso + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'long' });
// A store still owes something: the day due now isn't fully in, or an older day is open.
const needsDeposit = (s) => s.pc === 'TEST' || (s.olderOpen || []).length > 0 || ['missing', 'short', 'partial'].includes(s.deposit?.status);
const money = (n) => '$' + Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// v23.90: the mark beside each store for the cash day(s) due now (server: storeDepositStatus).
const MARK = {
  deposited: { color: '#16a34a', icon: '✓', label: 'Deposited' },
  short: { color: '#d97706', icon: '!', label: 'Short' },
  partial: { color: '#d97706', icon: '!', label: 'Part done' },
  missing: { color: '#dc2626', icon: '✕', label: 'Missing' },
  nocash: { color: '#94a3b8', icon: '–', label: 'No cash' },
};

// v23.92: where this store stands — the cash due now, plus older days still open (missing / short).
function StoreStatusCard({ th, store, dueDates }) {
  const d = store.deposit, m = MARK[d.status];
  const due = dueDates.map(dayLabel).join(' + ');
  const line = d.status === 'deposited' ? `Deposited ${money(d.amount)}`
    : d.status === 'short' ? `Deposited ${money(d.amount)}, ${money(d.shortBy)} short`
    : d.status === 'partial' ? `${(d.missingDays || []).map(dayLabel).join(', ')} not deposited yet`
    : d.status === 'nocash' ? 'No cash sales' : 'Not deposited yet';
  const older = store.olderOpen || [];
  return (
    <div style={{ background: th.card, border: `1px solid ${th.cardBorder}`, borderLeft: `4px solid ${m.color}`, borderRadius: 14, padding: '0.8rem 1rem', display: 'grid', gap: '0.3rem' }}>
      <div style={{ fontSize: '0.8rem', color: th.muted }}>Cash for {due}</div>
      <div style={{ fontWeight: 800, color: m.color }}>{m.icon} {line}</div>
      {older.map(o => (
        <div key={o.date} style={{ fontSize: '0.85rem', color: MARK.missing.color, fontWeight: 600 }}>
          {dayLabel(o.date)}: {o.status === 'short' ? `${money(o.shortBy)} short` : 'not deposited'}
        </div>
      ))}
    </div>
  );
}

// v23.98: the cash day to suggest — the oldest due day this store still has no slip for (including
// slips sent in this session); otherwise the first due day.
function firstOpenDay(ctx, store, sent) {
  const open = (store?.openDays || []).filter(d => !(sent || []).some(x => String(x.pc) === String(store.pc) && (x.businessDates || []).includes(d)));
  return [open[0] || (ctx?.defaultDates || [])[0]].filter(Boolean);
}

// v24.01: the next due day this store still owes (no fallback) — for the done screen.
function nextOpenDay(store, sent) {
  return (store?.openDays || []).find(d => !(sent || []).some(x => String(x.pc) === String(store.pc) && (x.businessDates || []).includes(d))) || null;
}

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
  const [confirmList, setConfirmList] = useState(null); // { existing: slips already on those days, otherStore: same slip at another store }
  const [sent, setSent] = useState([]);       // slips sent in this session
  const [editing, setEditing] = useState(false); // v24.01: fields open (Fix something, or an unsure read)
  const [showDays, setShowDays] = useState(false); // v24.01: day chips behind "A different day?"
  const [listMode, setListMode] = useState('needs'); // v24.01: store list — needs | all
  const fileRef = useRef(null); // v24.01: one input, no capture attribute → the phone asks camera or library

  useEffect(() => {
    call({ action: 'context' }).then(({ ok, body }) => {
      if (!ok) { setCtx({ error: body.error || 'Could not load your stores.' }); return; }
      setCtx(body);
      setDays((body.defaultDates || []).slice(0, 1));
      if ((body.stores || []).length === 1) { setPc(body.stores[0].pc); setDays(firstOpenDay(body, body.stores[0], [])); setStep('photo'); }
    }).catch(() => setCtx({ error: 'Could not load your stores. Check your connection.' }));
  }, []);

  // v23.90: back on the store list after a submit → refresh the marks (quietly; keep the old list on failure).
  useEffect(() => {
    if ((step !== 'store' && step !== 'photo') || !sent.length) return;
    call({ action: 'context' }).then(({ ok, body }) => { if (ok) setCtx(c => ({ ...c, stores: body.stores })); }).catch(() => {});
  }, [step, sent.length]);

  const store = (ctx?.stores || []).find(s => s.pc === pc);
  const field = { ...inp(th), fontSize: '1.05rem', padding: '0.7rem 0.85rem' };
  const label = { fontSize: '0.78rem', fontWeight: 700, color: th.muted, marginBottom: '0.3rem', display: 'block' };

  const startPhoto = () => { setErr(''); fileRef.current && fileRef.current.click(); };

  const onFile = async (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    setErr(''); setStep('reading'); setShowDays(false);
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
        setEditing(!(r.isDepositSlip && r.confidence === 'high' && r.amount && r.slipDate && r.last4));
      } else {
        setForm({ amount: '', slipDate: ctx?.today || '', slipTime: '', last4: '', sequence: '' });
        setReadNote({ tone: 'warn', text: body.readError || 'The slip could not be read. Type the numbers from the slip.' });
        setEditing(true);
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
      if (status === 409 && body.needsConfirm) { setConfirmList({ existing: body.existing || [], otherStore: body.otherStore || [] }); return; }
      if (!ok) throw new Error(body.error || 'Could not submit. Try again.');
      setSent(list => [body.slip, ...list]);
      setConfirmList(null); setStep('done');
    } catch (e2) { setErr(e2.message); }
    finally { setBusy(false); }
  };

  const anotherForStore = () => {
    setPhoto(null); setDraftKey(''); setReadNote(null); setConfirmList(null); setErr(''); setEditing(false); setShowDays(false);
    setForm({ amount: '', slipDate: '', slipTime: '', last4: '', sequence: '' });
    setDays(firstOpenDay(ctx, store, sent)); // v23.98: the next due day still without a slip
    setStep('photo');
  };

  const toggleDay = (d) => setDays([d]); // v23.98: one slip = one cash day

  const tone = { ok: '#16a34a', warn: '#d97706', bad: '#dc2626' };
  const shell = { position: 'fixed', inset: 0, zIndex: 80, background: th.bg, color: th.text, overflowY: 'auto', fontFamily: "'Source Sans 3', sans-serif" };

  return (
    <div style={shell} className="pcg-sheet">
      <input ref={fileRef} type="file" accept="image/*" onChange={onFile} style={{ display: 'none' }} />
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

        {ctx?.canSubmit && step === 'store' && (ctx.stores || []).length > 0 && (() => {
          const real = ctx.stores.filter(s => s.pc !== 'TEST' && s.deposit && s.deposit.status !== 'nocash');
          const done = real.filter(s => s.deposit.status === 'deposited').length;
          const dueText = (ctx.defaultDates || []).map(dayLabel).join(' + ');
          const needs = ctx.stores.filter(needsDeposit);
          const showAll = listMode === 'all' || needs.length === 0;
          const shown = showAll ? ctx.stores : needs;
          const tab = (on) => ({ flex: 1, padding: '0.6rem 0', border: 'none', borderRadius: 10, cursor: 'pointer', fontSize: '0.92rem', fontWeight: on ? 800 : 600, background: on ? th.card : 'transparent', color: on ? th.text : th.muted, boxShadow: on ? '0 1px 3px rgba(0,0,0,0.12)' : 'none' });
          return (
            <>
              <div style={{ fontSize: '1rem', fontWeight: 700 }}>Which store are you depositing for?</div>
              {ctx.stores.length > 1 && (
                <div style={{ display: 'flex', gap: 4, padding: 4, borderRadius: 13, background: th.cardBorder }}>
                  <button type="button" onClick={() => setListMode('needs')} style={tab(!showAll)}>Needs deposit ({needs.length})</button>
                  <button type="button" onClick={() => setListMode('all')} style={tab(showAll)}>All ({ctx.stores.length})</button>
                </div>
              )}
              {real.length > 1 && (
                <div style={{ fontSize: '0.9rem', color: th.muted }}>
                  Cash for {dueText}: <b style={{ color: done === real.length ? MARK.deposited.color : th.text }}>{done} of {real.length} deposited</b>
                  {needs.length === 0 && ' · every store is done'}
                </div>
              )}
              {groupByDistrict(shown).map(g => (
                <div key={g.key} style={{ display: 'grid', gap: '0.5rem' }}>
                  <div style={{ fontSize: '0.78rem', fontWeight: 800, color: th.muted, marginTop: '0.4rem' }}>{g.label}</div>
                  {g.stores.map(s => {
                    const m = s.deposit ? MARK[s.deposit.status] : null;
                    return (
                      <button key={s.pc} onClick={() => { setPc(s.pc); setDays(firstOpenDay(ctx, s, sent)); setStep('photo'); }}
                        style={{ textAlign: 'left', background: th.card, border: `1px solid ${th.cardBorder}`, borderLeft: m ? `4px solid ${m.color}` : `1px solid ${th.cardBorder}`, borderRadius: 14, padding: '0.85rem 1rem', color: th.text, cursor: 'pointer', fontSize: '1rem', display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ fontWeight: 700 }}>{s.name}</div>
                          <div style={{ fontSize: '0.8rem', color: th.muted }}>PC {s.pc}</div>
                        </div>
                        {m && (
                          <div style={{ textAlign: 'right', flexShrink: 0 }}>
                            <div style={{ fontSize: '0.82rem', fontWeight: 800, color: m.color }}>{m.icon} {m.label}</div>
                            {s.deposit.status === 'deposited' && <div style={{ fontSize: '0.75rem', color: th.muted }}>{money(s.deposit.amount)}</div>}
                            {s.deposit.status === 'short' && <div style={{ fontSize: '0.75rem', color: th.muted }}>{money(s.deposit.shortBy)} short</div>}
                            {s.deposit.status === 'partial' && <div style={{ fontSize: '0.75rem', color: th.muted }}>{(s.deposit.missingDays || []).map(dayLabel).join(', ')} missing</div>}
                            {(s.olderOpen || []).length > 0 && <div style={{ fontSize: '0.75rem', fontWeight: 700, color: MARK.missing.color }}>+ {s.olderOpen.length} older day{s.olderOpen.length > 1 ? 's' : ''} open</div>}
                          </div>
                        )}
                      </button>
                    );
                  })}
                </div>
              ))}
              {!showAll && <div style={{ fontSize: '0.85rem', color: th.muted, textAlign: 'center' }}>Stores that are done are under All.</div>}
            </>
          );
        })()}

        {ctx?.canSubmit && step === 'photo' && (
          <>
            {store?.deposit && <StoreStatusCard th={th} store={store} dueDates={ctx.defaultDates || []} />}
            <button onClick={startPhoto} style={{ ...btn(th), padding: '1.6rem 1rem', fontSize: '1.15rem', fontWeight: 800, borderRadius: 18, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.5rem' }}>
              <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 8h3l2-3h6l2 3h3v11H4z" /><circle cx="12" cy="13" r="3.5" /></svg>
              Add slip photo
            </button>
            <div style={{ fontSize: '0.88rem', color: th.muted, lineHeight: 1.45, textAlign: 'center' }}>Take a new photo or pick one you already took. Lay the slip flat in good light.</div>
            {(ctx.stores || []).length > 1 && <button onClick={() => { setPc(''); setStep('store'); }} style={{ background: 'none', border: 'none', color: th.muted, cursor: 'pointer', fontSize: '0.9rem' }}>Pick a different store</button>}
          </>
        )}

        {step === 'reading' && (
          <div style={{ textAlign: 'center', padding: '2.5rem 0', color: th.muted }}>
            <div style={{ fontSize: '1.05rem', fontWeight: 700, color: th.text, marginBottom: '0.4rem' }}>Reading the slip…</div>
            <div style={{ fontSize: '0.9rem' }}>This takes a few seconds.</div>
          </div>
        )}

        {step === 'check' && (() => {
          // v24.01: an empty field is the one to check — outlined amber.
          const miss = (v) => (editing && !String(v || '').trim() ? { border: '2px solid #d97706' } : {});
          const dayChips = (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem' }}>
              {(ctx?.pickable || []).map(d => {
                const on = days.includes(d);
                return (
                  <button key={d} type="button" onClick={() => { toggleDay(d); setShowDays(false); }}
                    style={{ padding: '0.55rem 0.8rem', borderRadius: 999, border: `1.5px solid ${on ? O : th.cardBorder}`, background: on ? `${O}1f` : th.card, color: on ? O : th.text, fontWeight: on ? 800 : 600, fontSize: '0.92rem', cursor: 'pointer' }}>
                    {dayLabel(d)}
                  </button>
                );
              })}
            </div>
          );
          const dayLine = (
            <div style={{ fontSize: '0.95rem' }}>
              Cash for <b>{days[0] ? dayLabel(days[0]) : 'no day picked'}</b>
              {' '}<button type="button" onClick={() => setShowDays(v => !v)} style={{ background: 'none', border: 'none', color: O, fontWeight: 700, cursor: 'pointer', fontSize: '0.92rem', padding: 0, marginLeft: '0.25rem' }}>{showDays ? 'Keep this day' : (editing ? 'change' : 'A different day?')}</button>
            </div>
          );
          return (
          <>
            {photo && <img src={photo} alt="Deposit slip" style={{ width: '100%', maxHeight: editing ? 260 : 200, objectFit: 'cover', borderRadius: 14, border: `1px solid ${th.cardBorder}` }} />}
            {!editing ? (
              <div style={{ textAlign: 'center', display: 'grid', gap: '0.35rem', padding: '0.25rem 0' }}>
                <div style={{ fontSize: '0.85rem', color: th.muted, fontWeight: 700 }}>Does this look right?</div>
                <div style={{ fontSize: '2.6rem', fontWeight: 800, lineHeight: 1.1 }}>{money(form.amount)}</div>
                {dayLine}
                <div style={{ fontSize: '0.85rem', color: th.muted }}>
                  Slip {[shortDate(form.slipDate), timeLabel(form.slipTime), form.last4 ? `account …${form.last4}` : ''].filter(Boolean).join(' · ')}
                </div>
                {showDays && <div style={{ display: 'grid', gap: '0.4rem', justifyItems: 'center', marginTop: '0.4rem' }}><div style={{ fontSize: '0.82rem', color: th.muted }}>Each day's cash is its own deposit.</div>{dayChips}</div>}
              </div>
            ) : (
              <>
                {readNote && readNote.tone !== 'ok' && <div style={{ fontSize: '0.9rem', color: readNote.tone === 'bad' ? tone.bad : '#8a4a06', background: readNote.tone === 'bad' ? '#dc262614' : '#d9770618', borderRadius: 12, padding: '0.65rem 0.8rem', fontWeight: 600 }}>{readNote.text}</div>}
                <div>
                  <span style={label}>Amount deposited</span>
                  <input inputMode="decimal" value={form.amount} onChange={e => setForm(f => ({ ...f, amount: e.target.value }))} placeholder="0.00" style={{ ...field, fontSize: '1.4rem', fontWeight: 800, ...miss(form.amount) }} />
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: '0.6rem' }}>
                  <div><span style={label}>Date on the slip</span><input type="date" value={form.slipDate} max={ctx?.today} onChange={e => setForm(f => ({ ...f, slipDate: e.target.value }))} style={{ ...field, ...miss(form.slipDate) }} /></div>
                  <div><span style={label}>Time on the slip</span><input type="time" value={form.slipTime} onChange={e => setForm(f => ({ ...f, slipTime: e.target.value }))} style={{ ...field, ...miss(form.slipTime) }} /></div>
                </div>
                <div><span style={label}>Account (last 4)</span><input inputMode="numeric" maxLength={4} value={form.last4} onChange={e => setForm(f => ({ ...f, last4: e.target.value.replace(/\D/g, '') }))} style={{ ...field, ...miss(form.last4) }} /></div>
                {dayLine}
                {showDays && <div style={{ display: 'grid', gap: '0.4rem' }}><div style={{ fontSize: '0.82rem', color: th.muted }}>Each day's cash is its own deposit.</div>{dayChips}</div>}
              </>
            )}
            {confirmList && (
              <div style={{ background: '#d9770614', border: '1px solid #d9770666', borderRadius: 12, padding: '0.85rem 1rem', display: 'grid', gap: '0.5rem' }}>
                {confirmList.otherStore.length > 0 && <>
                  <div style={{ fontWeight: 700, color: '#d97706' }}>A slip with the same date, time and amount was sent for another store:</div>
                  {confirmList.otherStore.map((x, i) => (
                    <div key={'o' + i} style={{ fontSize: '0.9rem' }}>{x.store}: {money(x.amount)}{x.by ? ` (sent by ${x.by})` : ''}</div>
                  ))}
                  <div style={{ fontSize: '0.88rem', color: th.muted }}>One bank slip belongs to one store. Submit only if this is a different slip.</div>
                </>}
                {confirmList.existing.length > 0 && <>
                  <div style={{ fontWeight: 700, color: '#d97706' }}>These days already have a slip:</div>
                  {confirmList.existing.map((x, i) => (
                    <div key={i} style={{ fontSize: '0.9rem' }}>{money(x.amount)} for {(x.businessDates || []).map(dayLabel).join(', ')}{x.by ? ` (sent by ${x.by})` : ''}</div>
                  ))}
                  <div style={{ fontSize: '0.88rem', color: th.muted }}>Submit this one too only if it's a separate deposit.</div>
                </>}
                <div style={{ display: 'flex', gap: '0.5rem' }}>
                  <button disabled={busy} onClick={() => submit(true)} style={{ ...btn(th), flex: 1, padding: '0.75rem' }}>{busy ? 'Sending…' : 'Submit this one too'}</button>
                  <button disabled={busy} onClick={() => setConfirmList(null)} style={{ ...btn(th, { background: th.card, color: th.text, border: `1px solid ${th.cardBorder}` }), flex: 1, padding: '0.75rem' }}>Go back</button>
                </div>
              </div>
            )}

            {err && <div style={{ color: '#dc2626', fontWeight: 600, fontSize: '0.92rem' }}>{err}</div>}
            {!confirmList && (
              <div style={{ display: 'grid', gap: '0.5rem' }}>
                <button disabled={busy || !days.length} onClick={() => submit(false)} style={{ ...btn(th), padding: '1rem', fontSize: '1.1rem', fontWeight: 800, borderRadius: 16, opacity: busy || !days.length ? 0.6 : 1 }}>{busy ? 'Sending…' : 'Submit'}</button>
                <div style={{ display: 'flex', justifyContent: 'center', gap: '1.25rem' }}>
                  {!editing && <button onClick={() => setEditing(true)} style={{ background: 'none', border: 'none', color: th.text, fontWeight: 700, cursor: 'pointer', fontSize: '0.95rem' }}>Fix something</button>}
                  <button onClick={startPhoto} style={{ background: 'none', border: 'none', color: th.muted, cursor: 'pointer', fontSize: '0.92rem' }}>New photo</button>
                </div>
              </div>
            )}
          </>
          );
        })()}

        {step === 'done' && sent[0] && (() => {
          // v24.01: short done screen; if this store still owes a day, the main button goes straight to it.
          const next = nextOpenDay(store, sent);
          const ghost = { ...btn(th, { background: th.card, color: th.text, border: `1px solid ${th.cardBorder}` }), padding: '0.95rem', fontSize: '1rem', fontWeight: 700, borderRadius: 16 };
          return (
          <>
            <div style={{ display: 'grid', justifyItems: 'center', gap: '0.5rem', padding: '1.5rem 0 0.5rem' }}>
              <div style={{ width: 80, height: 80, borderRadius: '50%', background: '#16a34a1f', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <svg width="42" height="42" viewBox="0 0 24 24" fill="none" stroke="#16a34a" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
              </div>
              <div style={{ fontFamily: "'Raleway'", fontWeight: 900, fontSize: '1.6rem' }}>Sent</div>
              <div style={{ fontSize: '1rem' }}>{money(sent[0].amount)} · {(sent[0].businessDates || []).map(dayLabel).join(', ')}</div>
              {(ctx?.stores || []).length > 1 && <div style={{ fontSize: '0.88rem', color: th.muted }}>{sent[0].store}</div>}
            </div>
            {next ? (
              <>
                <div style={{ background: th.card, border: `1px solid ${th.cardBorder}`, borderRadius: 14, padding: '0.8rem 1rem' }}>
                  <div style={{ fontSize: '0.8rem', color: th.muted }}>Still to send for {store?.name || 'this store'}</div>
                  <div style={{ fontWeight: 800, color: MARK.missing.color }}>{dayLabel(next)}</div>
                </div>
                <button onClick={anotherForStore} style={{ ...btn(th), padding: '1rem', fontSize: '1.08rem', fontWeight: 800, borderRadius: 16 }}>Add {weekday(next)}'s deposit</button>
              </>
            ) : (
              <button onClick={anotherForStore} style={ghost}>Another deposit for this store</button>
            )}
            {(ctx?.stores || []).length > 1 && <button onClick={() => { anotherForStore(); setPc(''); setStep('store'); }} style={ghost}>A different store</button>}
            <button onClick={onClose} style={next || (ctx?.stores || []).length > 1 ? { background: 'none', border: 'none', color: th.muted, cursor: 'pointer', fontSize: '0.98rem', fontWeight: 700, padding: '0.6rem' } : { ...btn(th), padding: '1rem', fontSize: '1.05rem', fontWeight: 800, borderRadius: 16 }}>Done</button>
          </>
          );
        })()}
      </div>
    </div>
  );
}
