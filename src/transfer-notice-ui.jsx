// src/transfer-notice-ui.jsx — Tools · Transfer Notice (v22.50).
//
// The screen IS HR's Employee Transfer letter: same wording, same order, the blanks filled
// in place. The DM fills it in with the employee present: picks the employee in the first
// blank (search by name or store) — their name, current position, current PC# and hourly
// wage then come only from Paycor and are locked — fills the rest in the sentences, and
// both sign on the signature lines (finger, stylus or mouse). A signature is void if the
// letter changes after it was given. The signed PDF matches the template
// (src/transfer-notice-pdf.mjs). Data from transfer-notice.mjs, scoped server-side.
import { O, FONTS } from './theme.js';
import { ApprovalQueue } from './approval-queue-ui.jsx';
import { authHeader } from './portal-auth.mjs';
import { FIN_CSS, FinBanner, finStyles, finMoney } from './finance-ui.jsx';
import { buildTransferNoticePdf, TRANSFER_FONT, TRANSFER_CHROME, formatLetterDate } from './transfer-notice-pdf.mjs';
import { transferLetterValues, missingTransferFields, letterFingerprint } from './transfer-notice.mjs';

const { useState, useEffect, useRef } = React;

const todayIso = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
const POSITIONS = ['Crew Member', 'Shift Leader', 'Assistant Manager', 'Store Manager'];

const api = async (qs = '') => {
  const res = await fetch('/.netlify/functions/transfer-notice' + qs, { credentials: 'include', headers: { ...authHeader() } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
  return body;
};

// The letter's font, fetched once per page load (for the PDF; the page uses @font-face).
let fontsPromise = null;
// v22.70: never download before sending. On an iPhone (especially the home-screen app) a download
// replaces the portal with the PDF, so the page was gone before the form was ever sent, and the
// sessionStorage login went with it — confirmed with a Director's Pay Rate Change, 2026-11-10. On
// phones we don't auto-download at all: after the send, a button opens the PDF in its own tab.
export const isPhoneLike = () => {
  try {
    return (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || window.navigator.standalone === true
      || /iPhone|iPad|iPod|Android/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent));
  } catch { return false; }
};
// After a successful send: computers download as before; phones get a URL for the "Open the signed PDF" button.
export function deliverPdf(doc, fileName) {
  if (!isPhoneLike()) { doc.save(fileName); return null; }
  return URL.createObjectURL(doc.output('blob'));
}
export function PdfOpenButton({ url, style }) {
  if (!url) return null;
  return <a href={url} target="_blank" rel="noopener" className="fin-btn" style={{ display: 'inline-block', textDecoration: 'none', ...style }}>Open the signed PDF</a>;
}

export const toB64 = (buf) => { let s = ''; const b = new Uint8Array(buf); for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000)); return btoa(s); };
const loadFonts = () => fontsPromise || (fontsPromise = Promise.all([TRANSFER_FONT.regular, TRANSFER_FONT.italic].map(f =>
  fetch('/fonts/' + f).then(r => { if (!r.ok) throw new Error('font ' + f); return r.arrayBuffer(); }).then(toB64)))
  .then(([regular, italic]) => ({ regular, italic }))
  .catch(e => { fontsPromise = null; throw e; }));
let sealPromise = null;
const loadSeal = () => sealPromise || (sealPromise = fetch('/' + TRANSFER_CHROME.watermark.src)
  .then(r => { if (!r.ok) throw new Error('watermark'); return r.arrayBuffer(); })
  .then(b => 'data:image/png;base64,' + toB64(b))
  .catch(e => { sealPromise = null; throw e; }));

// Paper is always paper: these don't follow the dark theme.
const INK = '#111';
const FILL = '#fdf3ea';
const LETTER_CSS = `
@font-face { font-family: 'Caladea'; src: url('/fonts/Caladea-Regular.ttf') format('truetype'); font-style: normal; font-display: swap; }
@font-face { font-family: 'Caladea'; src: url('/fonts/Caladea-Italic.ttf') format('truetype'); font-style: italic; font-display: swap; }
.tn-paper { font-family: 'Caladea', Cambria, Georgia, serif; color: ${INK}; background: #fff; }
.tn-paper p { margin: 0; }
.tn-blank { font: inherit; color: ${INK}; border: none; border-bottom: 1px solid ${INK}; border-radius: 0; background: ${FILL}; padding: 0 0.25em; margin: 0 0.1em; min-height: 1.35em; line-height: 1.35; vertical-align: baseline; text-align: center; -webkit-appearance: none; appearance: none; }
.tn-blank:focus-visible { outline: 2px solid ${O}; outline-offset: 1px; }
.tn-blank::placeholder { color: #9a8f86; font-style: italic; }
.tn-locked { display: inline-block; border-bottom: 1px solid ${INK}; padding: 0 0.3em; margin: 0 0.1em; text-align: center; line-height: 1.35; }
.tn-locked.tn-empty { color: #9a8f86; font-style: italic; }
select.tn-blank { cursor: pointer; text-align-last: center; }
.tn-sigline { display: inline-flex; align-items: flex-end; justify-content: flex-start; border-bottom: 1px solid ${INK}; height: 3.2em; vertical-align: bottom; margin-left: 0.3em; }
.tn-sigbtn { font: inherit; font-family: ${FONTS.body}; font-size: 0.85rem; color: ${O}; font-weight: 700; background: ${FILL}; border: 1px dashed ${O}; border-radius: 6px; padding: 0.35rem 0.8rem; margin: 0 0 0.3rem 0.2rem; cursor: pointer; }
.tn-sigbtn:focus-visible, .tn-sigimg:focus-visible { outline: 2px solid ${O}; outline-offset: 2px; }
.tn-sigimg { background: none; border: none; padding: 0; cursor: pointer; height: 100%; display: flex; align-items: flex-end; }
@media (prefers-reduced-motion: reduce) { .tn-blank, .tn-sigbtn { transition: none; } }`;

// Signature capture (every form + the emailed signing link). v23.16 (user, 2026-11-24): TYPE or
// DRAW, like the Pay Rate Change office step. Typing renders the name in a handwriting font
// (Dancing Script, loaded in index.html so it looks the same on iPhone / Android / PC); drawing is a
// high-DPI canvas with pointer events (finger, stylus, mouse). Either way: a cropped PNG data URL.
export const SIG_FONT = '"Dancing Script", "Segoe Script", "Snell Roundhand", "Lucida Handwriting", "Brush Script MT", cursive';

// Crop a canvas to its ink (+ a little padding). null when it's empty.
function cropInk(c) {
  const g = c.getContext('2d');
  const { data, width, height } = g.getImageData(0, 0, c.width, c.height);
  let x0 = width, y0 = height, x1 = -1, y1 = -1;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (data[(y * width + x) * 4 + 3] > 10) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  if (x1 < 0) return null;
  const pad = 6, out = document.createElement('canvas');
  x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad); x1 = Math.min(width - 1, x1 + pad); y1 = Math.min(height - 1, y1 + pad);
  out.width = x1 - x0 + 1; out.height = y1 - y0 + 1;
  out.getContext('2d').drawImage(c, x0, y0, out.width, out.height, 0, 0, out.width, out.height);
  return out.toDataURL('image/png');
}

// A typed name as a signature image.
export async function typedSignaturePng(name) {
  const text = String(name || '').trim();
  try { await document.fonts?.load(`600 72px "Dancing Script"`, text); } catch {}
  const c = document.createElement('canvas');
  c.width = 1000; c.height = 220;
  const x = c.getContext('2d');
  let size = 92;
  const f = (n) => `600 ${n}px ${SIG_FONT}`;
  x.font = f(size);
  while (size > 30 && x.measureText(text).width > 950) { size -= 2; x.font = f(size); }
  x.fillStyle = INK; x.textBaseline = 'middle';
  x.fillText(text, 24, 112);
  return cropInk(c);
}

export function SignatureModal({ th, title, onDone, onCancel, name = '', defaultMode = 'type' }) {
  const S = finStyles(th);
  const ref = useRef(null);
  const drawing = useRef(false);
  const last = useRef(null);
  const [mode, setMode] = useState(defaultMode === 'draw' ? 'draw' : 'type');
  const [typed, setTyped] = useState(name || '');
  const [inked, setInked] = useState(false);
  const [busy, setBusy] = useState(false);
  const typedOk = typed.trim().length >= 2;

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onCancel(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  // The canvas is set up each time Draw is shown (it isn't in the page while typing).
  useEffect(() => {
    if (mode !== 'draw') return;
    const c = ref.current; if (!c) return;
    const dpr = window.devicePixelRatio || 1;
    const r = c.getBoundingClientRect();
    c.width = Math.round(r.width * dpr); c.height = Math.round(r.height * dpr);
    const g = c.getContext('2d');
    g.scale(dpr, dpr); g.lineCap = 'round'; g.lineJoin = 'round'; g.strokeStyle = INK; g.lineWidth = 2.4;
    setInked(false);
  }, [mode]);

  const pt = (e) => { const r = ref.current.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  const down = (e) => { ref.current.setPointerCapture(e.pointerId); drawing.current = true; last.current = pt(e); const g = ref.current.getContext('2d'); g.beginPath(); g.arc(last.current.x, last.current.y, 1.1, 0, Math.PI * 2); g.fillStyle = INK; g.fill(); setInked(true); };
  const move = (e) => {
    if (!drawing.current) return;
    const g = ref.current.getContext('2d'); const p = pt(e);
    g.beginPath(); g.moveTo(last.current.x, last.current.y); g.lineTo(p.x, p.y); g.stroke();
    last.current = p;
  };
  const up = () => { drawing.current = false; };
  const clear = () => { const c = ref.current; c.getContext('2d').clearRect(0, 0, c.width, c.height); setInked(false); };
  const ready = mode === 'type' ? typedOk : inked;
  const done = async () => {
    if (!ready || busy) return;
    if (mode === 'draw') { const png = cropInk(ref.current); if (png) onDone(png); return; }
    setBusy(true);
    const png = await typedSignaturePng(typed);
    setBusy(false);
    if (png) onDone(png);
  };
  const tab = (k, label) => (
    <button type="button" role="tab" aria-selected={mode === k} className="fin-btn" onClick={() => setMode(k)}
      style={{ ...S.ghost, minHeight: 36, padding: '0.35rem 1rem', background: mode === k ? O : th.card3, color: mode === k ? '#fff' : th.text, borderColor: mode === k ? O : th.cardBorder }}>{label}</button>
  );

  return (
    <div role="dialog" aria-modal="true" aria-label={title} onClick={e => { if (e.target === e.currentTarget) onCancel(); }}
      style={{ position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(20,16,12,0.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
      <div className="pcg-pop" style={{ ...S.panel, width: 'min(640px, 100%)', padding: '1.1rem' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap', marginBottom: '0.5rem' }}>
          <div style={S.panelTitle}>{title}</div>
          <div role="tablist" aria-label="How to sign" style={{ display: 'flex', gap: '0.35rem' }}>{tab('type', 'Type')}{tab('draw', 'Draw')}</div>
        </div>
        {mode === 'type' ? (<>
          <div style={{ color: th.muted, fontSize: '0.85rem', marginBottom: '0.6rem' }}>Type your full name. It's turned into your signature.</div>
          <input className="fin-input" autoFocus value={typed} onChange={e => setTyped(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); done(); } }}
            placeholder="Your full name" aria-label="Type your full name to sign" maxLength={60} autoComplete="name" style={{ ...S.input, fontSize: '1rem' }} />
          <div aria-hidden="true" style={{ height: 120, marginTop: '0.7rem', background: '#fff', border: `1px solid ${th.cardBorder}`, borderRadius: 10, display: 'flex', alignItems: 'center', padding: '0 1rem', overflow: 'hidden',
            backgroundImage: 'linear-gradient(transparent 88px, #d9d2cb 88px, #d9d2cb 89px, transparent 89px)' }}>
            <span style={{ fontFamily: SIG_FONT, fontWeight: 600, fontSize: 'clamp(1.8rem, 7vw, 2.8rem)', color: INK, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{typed.trim() || ' '}</span>
          </div>
        </>) : (<>
          <div style={{ color: th.muted, fontSize: '0.85rem', marginBottom: '0.6rem' }}>Sign in the box with your finger, a stylus or the mouse.</div>
          <canvas ref={ref} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
            style={{ width: '100%', height: 200, display: 'block', background: '#fff', border: `1px solid ${th.cardBorder}`, borderRadius: 10, touchAction: 'none', cursor: 'crosshair', backgroundImage: `linear-gradient(transparent 150px, #d9d2cb 150px, #d9d2cb 151px, transparent 151px)` }} />
        </>)}
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.6rem', marginTop: '0.9rem', flexWrap: 'wrap' }}>
          {mode === 'draw' ? <button type="button" className="fin-btn" style={S.ghost} onClick={clear} disabled={!inked}>Clear</button> : <span />}
          <div style={{ display: 'flex', gap: '0.6rem' }}>
            <button type="button" className="fin-btn" style={S.ghost} onClick={onCancel}>Cancel</button>
            <button type="button" className="fin-btn" style={{ ...S.primary, opacity: ready && !busy ? 1 : 0.5 }} onClick={done} disabled={!ready || busy}>Use this signature</button>
          </div>
        </div>
      </div>
    </div>
  );
}

// v23.19 (user, 2026-11-24): sign RIGHT ON THE LINE, like the Pay Rate Change office step — type
// your name (it shows in handwriting as you type) and tap Sign / press Enter, or "Draw instead" for
// the drawing pad. Until the form is ready the line says why (blockedText). Hands back a PNG.
const INLINE_SIGN_CSS = `
.pcg-sign { display: inline-flex; flex-wrap: wrap; align-items: flex-end; gap: 0.3em 0.5em; padding: 0 0 0.15em 0.2em; }
.pcg-sign-in { font-family: ${SIG_FONT}; font-weight: 600; font-size: 1.35rem; line-height: 1.2; color: ${INK}; width: 10em; max-width: 62vw; min-width: 0; background: ${FILL}; border: none; border-bottom: 1px dashed ${O}; border-radius: 4px 4px 0 0; padding: 0.05em 0.35em; }
.pcg-sign-in::placeholder { font-family: ${FONTS.body}; font-weight: 600; font-size: 0.8rem; color: #b07a5c; }
.pcg-sign-in:focus-visible, .pcg-sign-btn:focus-visible { outline: 2px solid ${O}; outline-offset: 1px; }
.pcg-sign-btn { font: inherit; font-family: ${FONTS.body}; font-size: 0.78rem; font-weight: 700; border-radius: 6px; padding: 0.25rem 0.6rem; cursor: pointer; white-space: nowrap; }
.pcg-sign-off { font-family: ${FONTS.body}; font-size: 0.8rem; font-weight: 700; color: ${O}; opacity: 0.5; padding: 0 0 0.25em 0.3em; white-space: nowrap; }`;

export function InlineSign({ th, can, blockedText = 'Fill in the form first', label = '', onSign, name = '' }) {
  const [typed, setTyped] = useState(name);
  const [drawing, setDrawing] = useState(false);
  const [busy, setBusy] = useState(false);
  const ok = typed.trim().length >= 2;
  const sign = async () => {
    if (!ok || busy) return;
    setBusy(true);
    const png = await typedSignaturePng(typed);
    setBusy(false);
    if (png) onSign(png);
  };
  return (
    <span className="pcg-sign">
      <style>{INLINE_SIGN_CSS}</style>
      {!can ? <span className="pcg-sign-off">{blockedText}</span> : (<>
        <input className="pcg-sign-in" value={typed} maxLength={60} autoComplete="name" onChange={e => setTyped(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); sign(); } }}
          placeholder="Type your name to sign" aria-label={`Type your full name to sign${label ? ` (${label})` : ''}`} />
        <button type="button" className="pcg-sign-btn" onClick={sign} disabled={!ok || busy}
          style={{ background: O, color: '#fff', border: `1px solid ${O}`, opacity: ok && !busy ? 1 : 0.45, cursor: ok && !busy ? 'pointer' : 'not-allowed' }}>Sign</button>
        <button type="button" className="pcg-sign-btn" onClick={() => setDrawing(true)} style={{ background: 'none', color: O, border: `1px dashed ${O}` }}>Draw instead</button>
      </>)}
      {drawing && <SignatureModal th={th} title={`${label || 'Your'} signature`} defaultMode="draw" name={typed} onCancel={() => setDrawing(false)} onDone={(png) => { setDrawing(false); onSign(png); }} />}
    </span>
  );
}

export function TransferNotice({ th, isMobile, onBack }) {
  const S = finStyles(th);
  const [stores, setStores] = useState([]);
  const [employees, setEmployees] = useState(null);
  const [error, setError] = useState(null);
  const [query, setQuery] = useState('');
  const [listOpen, setListOpen] = useState(false);
  const [picked, setPicked] = useState(null); // { id, name, jobTitle, pc } from the roster
  const [employee, setEmployee] = useState(null); // live Paycor detail
  const [loadingEmp, setLoadingEmp] = useState(false);
  const [toPC, setToPC] = useState('');
  const [toTitle, setToTitle] = useState('');
  const [employmentType, setEmploymentType] = useState('');
  const [fromTitle, setFromTitle] = useState(''); // only used when Paycor has no job title
  const [effectiveDate, setEffectiveDate] = useState('');
  const [supervisorName, setSupervisorName] = useState('');
  const [supervisorTitle, setSupervisorTitle] = useState('Store Manager');
  const [dmName, setDmName] = useState('');
  const [me, setMe] = useState(null); // v22.96 { name, approverTitle } — approverTitle null = a Store Manager (the DM approves)
  const [date, setDate] = useState(todayIso());
  const [employeeSig, setEmployeeSig] = useState(null); // { image, date, fp }
  const [dmSig, setDmSig] = useState(null);
  const [signing, setSigning] = useState(null); // 'employee' | 'dm'
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(null); // v22.54: Drive save + alert result for the last download

  useEffect(() => {
    api().then(b => { setStores(b.stores || []); setEmployees(b.employees || []); if (b.me) { setMe(b.me); if (b.me.approverTitle) setDmName(n => n || b.me.name || ''); } })
      .catch(e => { setError(e.message); setEmployees([]); });
  }, []);

  useEffect(() => {
    setEmployee(null);
    if (!picked) return;
    let live = true;
    setLoadingEmp(true); setError(null);
    api(`?pc=${encodeURIComponent(picked.pc)}&employeeId=${encodeURIComponent(picked.id)}`)
      .then(b => { if (!live) return; setEmployee(b.employee); setEmploymentType(b.employee?.employmentType || ''); })
      .catch(e => live && setError(e.message))
      .finally(() => live && setLoadingEmp(false));
    return () => { live = false; };
  }, [picked]);

  useEffect(() => {
    if (!toPC) return;
    let live = true;
    api(`?dest=${encodeURIComponent(toPC)}`).then(b => { if (!live) return; setSupervisorName(b.manager || ''); if (!me?.approverTitle) setDmName(b.dm || ''); }).catch(() => {});
    return () => { live = false; };
  }, [toPC]);

  const storeName = (pc) => stores.find(s => s.pc === String(pc))?.name || '';
  const approverTitle = me?.approverTitle || 'District Manager';
  const fromPC = picked?.pc || '';
  const hourly = employee && /hour/i.test(employee.payType || 'Hourly') && employee.payRate > 0;
  const base = transferLetterValues({ employee, fromTitle, fromPC, toPC, toTitle, employmentType, effectiveDate, supervisorName, supervisorTitle, dmName, date, approverTitle });
  const fp = letterFingerprint(base);
  useEffect(() => { setSaved(null); }, [fp]); // a different letter → the last save status no longer applies
  // A signature only counts for the exact letter it was given on.
  const empSigOk = employeeSig && employeeSig.fp === fp ? employeeSig : null;
  const dmSigOk = dmSig && dmSig.fp === fp ? dmSig : null;
  const voided = (employeeSig && !empSigOk) || (dmSig && !dmSigOk);
  const values = transferLetterValues({ employee, fromTitle, fromPC, toPC, toTitle, employmentType, effectiveDate, supervisorName, supervisorTitle, dmName, date, approverTitle, employeeSig: empSigOk, dmSig: dmSigOk });
  const missing = missingTransferFields(values);
  const sameStore = fromPC && toPC && fromPC === toPC;
  const letterMissing = missingTransferFields(base).filter(m => !/signature/i.test(m));
  const canSign = !letterMissing.length && hourly && !sameStore && !loadingEmp;
  const ready = !missing.length && hourly && !sameStore && !busy && !loadingEmp;

  const q = query.trim().toLowerCase();
  const matches = q && employees ? employees.filter(e => e.name.toLowerCase().includes(q) || storeName(e.pc).toLowerCase().includes(q) || e.pc.includes(q)).slice(0, 40) : [];
  const pick = (e) => { setPicked(e); setFromTitle(''); setQuery(e.name); setListOpen(false); if (toPC === e.pc) setToPC(''); };

  const download = async () => {
    if (!ready) return;
    setBusy(true); setError(null);
    try {
      const JsPDF = (window.jspdf && window.jspdf.jsPDF) || window.jsPDF;
      if (!JsPDF) throw new Error('PDF library did not load — refresh the page.');
      const [fonts, watermark] = await Promise.all([loadFonts(), loadSeal()]);
      const doc = buildTransferNoticePdf(JsPDF, fonts, values, { watermark });
      const fileName = `Transfer-Notice-${values.employeeName.replace(/[^A-Za-z0-9]+/g, '-')}-${date}.pdf`;
      // v22.54: file it in Google Drive + alert the Admin · Notifications list.
      // v22.70: send FIRST, then hand over the PDF (see deliverPdf) — even if the send fails, the
      // signed letter is still offered, so it's never lost.
      setSaved({ state: 'saving' });
      try {
        const res = await fetch('/.netlify/functions/transfer-notice', {
          method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json', ...authHeader() },
          body: JSON.stringify({ values, employeeId: employee?.id, pdf: doc.output('datauristring') }),
        });
        const b = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(b.error || `HTTP ${res.status}`);
        setSaved({ state: 'done', ...b, pdfUrl: deliverPdf(doc, fileName) });
      } catch (e) { setSaved({ state: 'failed', error: e.message, pdfUrl: deliverPdf(doc, fileName) }); }
    } catch (e) { setError(e.message); }
    setBusy(false);
  };
  const savedLine = () => {
    if (!saved) return null;
    if (saved.state === 'saving') return <span style={{ color: th.muted }}>Sending for approval…</span>;
    if (saved.state === 'failed') return <span style={{ color: '#dc2626' }}>Not sent: {saved.error}. Press the button again to retry.</span>;
    // v23.22: it waits for approval (Mike); it's filed in Drive once approved.
    const who = (saved.approvers || []).length ? saved.approvers.join(' / ') : 'the approver';
    if (saved.already) return <span style={{ color: '#16a34a' }}>Already sent{saved.status === 'pending' ? `, waiting for ${who}` : saved.status === 'approved' ? ' and approved' : ''}.</span>;
    if (saved.autoApproved) return <span style={{ color: '#16a34a' }}>Sent and approved (you're the approver){saved.drive?.saved === false ? `, but NOT saved to Google Drive (${saved.drive?.error || 'error'}), tell IT` : ', and filed in Google Drive'}.</span>;
    return <span style={{ color: '#16a34a' }}>Sent to {who} for approval{saved.notified ? '' : ' (no approver could be reached, tell IT)'}. You'll get an email when it's approved; then it's filed in Google Drive.</span>;
  };

  // ── letter pieces ──
  const w = (ch) => ({ width: `${ch}ch`, maxWidth: '100%' });
  const locked = (value, placeholder, ch) => (
    <span className={`tn-locked${value ? '' : ' tn-empty'}`} style={{ minWidth: `${ch}ch` }} title="From Paycor — can't be changed here">{value || (loadingEmp ? '…' : placeholder)}</span>
  );
  const text = (value, set, ch, placeholder, extra = {}) => (
    <input className="tn-blank" style={w(ch)} value={value} onChange={e => set(e.target.value)} placeholder={placeholder} aria-label={placeholder} {...extra} />
  );
  const dateBlank = (value, set, label) => (
    <input type="date" className="tn-blank" style={{ width: isMobile ? '14ch' : '13.5ch' }} value={value} onChange={e => set(e.target.value)} aria-label={label} />
  );
  const sigLine = (who, sig, label) => (
    <span className="tn-sigline" style={{ width: isMobile ? '60%' : '22em' }}>
      {sig ? (
        <button type="button" className="tn-sigimg" onClick={() => setSigning(who)} title="Sign again">
          <img src={sig.image} alt={`${label} signature`} style={{ maxHeight: '2.9em', maxWidth: '100%', objectFit: 'contain' }} />
        </button>
      ) : (
        <InlineSign th={th} can={canSign} blockedText="Fill in the letter first" label={label}
          onSign={(image) => { const sig = { image, date: todayIso(), fp }; (who === 'employee' ? setEmployeeSig : setDmSig)(sig); }} />
      )}
    </span>
  );
  const signedDate = (sig) => <span className={`tn-locked${sig ? '' : ' tn-empty'}`} style={{ minWidth: '10ch' }}>{sig ? formatLetterDate(sig.date) : 'on signing'}</span>;
  const row = { marginTop: '1.15em' };

  const empSearch = (
    <span style={{ position: 'relative', display: 'inline-block', maxWidth: '100%' }}>
      <input className="tn-blank" style={w(isMobile ? 18 : 26)} value={query} role="combobox" aria-expanded={listOpen && matches.length > 0} aria-controls="tn-emp-list" autoComplete="off"
        aria-label="Employee name" placeholder={employees ? 'Search employee name' : 'Loading from Paycor…'} disabled={!employees}
        onChange={e => { setQuery(e.target.value); setListOpen(true); if (picked) setPicked(null); }}
        onFocus={() => setListOpen(true)} onBlur={() => setTimeout(() => setListOpen(false), 150)}
        onKeyDown={e => { if (e.key === 'Enter' && matches[0]) { e.preventDefault(); pick(matches[0]); } if (e.key === 'Escape') setListOpen(false); }} />
      {listOpen && matches.length > 0 && (
        <span id="tn-emp-list" role="listbox" style={{ position: 'absolute', zIndex: 30, left: 0, top: '100%', marginTop: 4, width: 'min(420px, 82vw)', maxHeight: 300, overflowY: 'auto', background: th.card, border: `1px solid ${th.cardBorder}`, borderRadius: 12, boxShadow: '0 10px 30px rgba(0,0,0,0.15)', textAlign: 'left' }}>
          {matches.map(e => (
            <button key={e.pc + e.id} type="button" role="option" aria-selected="false" className="fin-btn" onMouseDown={ev => ev.preventDefault()} onClick={() => pick(e)}
              style={{ display: 'flex', width: '100%', justifyContent: 'space-between', gap: '0.8rem', padding: '0.6rem 0.9rem', background: 'none', border: 'none', borderBottom: `1px solid ${th.cardBorder}`, color: th.text, textAlign: 'left', cursor: 'pointer', fontFamily: FONTS.body, fontSize: '0.88rem' }}>
              <span style={{ minWidth: 0 }}>{e.name}{e.jobTitle && <span style={{ color: th.muted }}> — {e.jobTitle}</span>}</span>
              <span style={{ color: th.muted, whiteSpace: 'nowrap' }}>{storeName(e.pc)} · {e.pc}</span>
            </button>
          ))}
        </span>
      )}
    </span>
  );

  return (
    <div className="fin-root" style={{ maxWidth: 900, margin: '0 auto' }}>
      <style>{FIN_CSS(th) + LETTER_CSS}</style>
      {onBack && <button type="button" className="fin-btn" onClick={onBack} style={{ ...S.link, color: th.muted, fontWeight: 600, marginBottom: '0.4rem' }}>Back to Tools</button>}
      <h2 style={S.title}>Transfer Notice</h2>
      <ApprovalQueue th={th} isMobile={isMobile} fn="transfer-notice" noun="Transfer notice" openKey="tn_open" refresh={saved && saved.state === 'done' ? saved.id : 0} />
      <p style={S.lede}>Fill in the letter with the employee. The tinted blanks are yours; the employee's name, current position, store and hourly wage come straight from Paycor. Then the employee and the DM each sign on their line. It goes to Mike for approval, then it's filed in Google Drive and the office is told.</p>

      {error && <FinBanner th={th} tone="error">{error}</FinBanner>}
      {employee && !hourly && <FinBanner th={th} tone="warn">Paycor has no hourly rate for {employee.name}{employee.payType ? ` (pay type: ${employee.payType})` : ''}, so this letter can't be made. Fix the rate in Paycor first.</FinBanner>}
      {voided && <FinBanner th={th} tone="warn">The letter changed after it was signed, so that signature no longer counts. Sign again.</FinBanner>}

      <div className="tn-paper" style={{ borderRadius: 6, boxShadow: '0 1px 3px rgba(0,0,0,0.12), 0 12px 32px rgba(0,0,0,0.08)', padding: isMobile ? '1.4rem 1.1rem' : '2.6rem 4.5rem 2rem', fontSize: isMobile ? '15px' : '16.5px', lineHeight: 1.85, marginBottom: '1.2rem',
        backgroundImage: `url('/${TRANSFER_CHROME.watermark.src}')`, backgroundRepeat: 'no-repeat', backgroundPosition: 'center 58%', backgroundSize: '77%' }}>
        <div style={{ textAlign: 'center', fontFamily: 'Times New Roman, Times, serif', lineHeight: 1.25 }}>
          <div style={{ fontWeight: 700, fontSize: '1.17em', color: '#111' }}>PEOPLE CAPITAL GROUP LLC</div>
          <div style={{ fontStyle: 'italic', fontSize: '0.83em', color: '#6b7280' }}>CONFIDENTIAL — INTERNAL USE ONLY</div>
        </div>
        <div style={{ borderTop: '1px solid #9aa5b1', margin: '0.9em -0.6em 2em' }} />
        <p>Date: {dateBlank(date, setDate, 'Letter date')}</p>

        <p style={{ marginTop: '1.6em', lineHeight: 1.4 }}>People Capital Group LLC<br />ATTN: Human Resources Department<br />Subject: Employee Transfer</p>

        <p style={{ marginTop: '2.4em', textAlign: isMobile ? 'left' : 'justify' }}>
          I, {empSearch}(<i>Employee Name</i>), am requesting to resign from my current position as a {employee && !employee.jobTitle ? text(fromTitle, setFromTitle, 14, 'current position', { list: 'tn-positions', title: 'Paycor has no job title for this employee — fill it in' }) : locked(employee?.jobTitle, 'from Paycor', 14)}(<i>position title</i>), located at PC# {locked(employee ? fromPC : '', 'from Paycor', 8)}, in order to voluntarily transfer to a better opportunity within the company located at PC#{' '}
          <select className="tn-blank" style={{ width: isMobile ? '14ch' : '9.5ch' }} value={toPC} onChange={e => setToPC(e.target.value)} aria-label="New store PC#" title={toPC ? storeName(toPC) : 'New store'}>
            <option value="">choose</option>
            {stores.filter(s => s.pc !== fromPC).map(s => <option key={s.pc} value={s.pc}>{s.pc} · {s.name}</option>)}
          </select>{' '}
          as a {text(toTitle, setToTitle, 14, 'new position', { list: 'tn-positions' })}(<i>position title</i>). I request that my{' '}
          <select className="tn-blank" style={{ width: '10ch' }} value={employmentType} onChange={e => setEmploymentType(e.target.value)} aria-label="Full or part time">
            <option value="">choose</option>
            <option>Full time</option>
            <option>Part time</option>
          </select>{' '}
          (<i>full/part time</i>) employment is effective starting {dateBlank(effectiveDate, setEffectiveDate, 'Effective date')}(<i>effective date</i>).
        </p>
        <datalist id="tn-positions">{POSITIONS.map(p => <option key={p} value={p} />)}</datalist>

        <p style={{ marginTop: '1.6em', textAlign: isMobile ? 'left' : 'justify' }}>
          I acknowledge that I will now report to {text(supervisorName, setSupervisorName, 16, 'supervisor name')}(<i>supervisor name</i>)/ {text(supervisorTitle, setSupervisorTitle, 14, 'supervisor title')}(<i>supervisor title</i>). I also acknowledge that I will be compensated at an hourly wage of {locked(hourly ? finMoney.format(employee.payRate) : '', 'from Paycor', 8)} per hour and paid on a biweekly basis.
        </p>

        <p style={{ marginTop: '1.6em', lineHeight: 1.4 }}>I ACCEPT THE ABOVE CONDITIONS AND AM INDICATING MY ACCEPTANCE BY SIGNING THIS LETTER AND RETURNING IT VIA EMAIL TO THE HUMAN RESOURCES DEPARTMENT.</p>

        <p style={row}>Employee Name: {locked(employee?.name, 'from Paycor', 22)}</p>
        <p style={row}>Employee Signature:{sigLine('employee', empSigOk, 'employee')}</p>
        <p style={row}>Date: {signedDate(empSigOk)}</p>

        <p style={{ marginTop: '2.2em' }}>ACCEPTED AND APPROVED BY:</p>
        <p style={row}>{approverTitle} Name: {text(dmName, setDmName, 22, `${approverTitle} name`)}</p>
        <p style={row}>{approverTitle} Signature:{sigLine('dm', dmSigOk, approverTitle)}</p>
        <p style={row}>Date: {signedDate(dmSigOk)}</p>
        <div style={{ textAlign: 'right', fontFamily: 'Times New Roman, Times, serif', fontSize: '0.75em', lineHeight: 1.3, color: '#111', marginTop: '2.4em' }}>
          {TRANSFER_CHROME.footer.map(f => <div key={f.text}>{f.text}</div>)}
        </div>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: '0.9rem', flexWrap: 'wrap', marginBottom: '2rem' }}>
        {!ready && <span style={{ color: th.muted, fontSize: '0.82rem' }}>{sameStore ? 'The new store must be different.' : missing.length ? `Still needed: ${missing.join(', ')}` : ''}</span>}
        <button type="button" className="fin-btn" style={{ ...S.primary, opacity: ready ? 1 : 0.5, cursor: ready ? 'pointer' : 'not-allowed' }} disabled={!ready} onClick={download}>
          {busy ? 'Sending…' : 'Send for approval & download'}
        </button>
      </div>
      {saved && <div style={{ textAlign: 'right', fontSize: '0.85rem', marginTop: '-1.4rem', marginBottom: '2rem' }}>{savedLine()}{saved.pdfUrl && <div style={{ marginTop: '0.6rem' }}><PdfOpenButton url={saved.pdfUrl} style={{ ...S.ghost }} /></div>}</div>}

      {signing && (
        <SignatureModal th={th} title={signing === 'employee' ? `Employee signature — ${employee?.name || ''}` : `${approverTitle} signature — ${dmName}`}
          onCancel={() => setSigning(null)}
          onDone={(image) => { const sig = { image, date: todayIso(), fp }; (signing === 'employee' ? setEmployeeSig : setDmSig)(sig); setSigning(null); }} />
      )}
    </div>
  );
}
