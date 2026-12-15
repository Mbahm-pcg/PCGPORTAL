// src/screens/WhatsNew.jsx — "What's new" pop-up (v23.94). Content + rules: src/whats-new.mjs.
// A card over the portal: one slide at a time (drawn preview, title, a line or two), Back / Next,
// and "Got it" on the last slide acknowledges it. No close button: the user asked that people go
// through to the end and acknowledge. No version numbers anywhere.
import { O } from '../theme.js';

const { useState, useEffect } = React;

const GREEN = '#16a34a', AMBER = '#d97706', RED = '#dc2626';

// ── Drawn previews (inline, theme-aware; no screenshots so no real data is ever shown) ──
function Frame({ th, children }) {
  return (
    <div style={{ background: th.dark ? '#0f1520' : '#f6f3ef', borderRadius: 14, padding: '1rem', minHeight: 170, display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: '0.5rem' }}>
      {children}
    </div>
  );
}
const Chip = ({ th, children, color, strong }) => (
  <div style={{ background: th.card, border: `1px solid ${th.cardBorder}`, borderLeft: `4px solid ${color || th.cardBorder}`, borderRadius: 10, padding: '0.55rem 0.75rem', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem', fontSize: '0.85rem', fontWeight: strong ? 800 : 600, color: th.text }}>
    {children}
  </div>
);
const Step = ({ th, label, color, active }) => (
  <div style={{ flex: 1, textAlign: 'center', padding: '0.45rem 0.2rem', borderRadius: 9, fontSize: '0.72rem', fontWeight: 800, background: active ? `${color}22` : th.card, color: active ? color : th.muted, border: `1.5px solid ${active ? color : th.cardBorder}` }}>{label}</div>
);
const Arrow = ({ th }) => <div style={{ color: th.muted, fontSize: '0.8rem', flexShrink: 0 }}>→</div>;

const ART = {
  violationFlow: ({ th }) => (
    <Frame th={th}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
        <Step th={th} label="Manager" color={O} active /><Arrow th={th} /><Step th={th} label="HR" color={O} active /><Arrow th={th} /><Step th={th} label="Employee" color={O} active />
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', justifyContent: 'center', marginTop: '0.35rem' }}>
        <div style={{ width: 34, height: 34, borderRadius: '50%', border: `3px solid ${AMBER}`, display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 900, color: AMBER }}>3</div>
        <div style={{ fontSize: '0.8rem', color: th.text }}><b>days to sign</b><div style={{ color: th.muted, fontSize: '0.74rem' }}>Not signed → back to HR</div></div>
      </div>
    </Frame>
  ),
  violationHr: ({ th }) => (
    <Frame th={th}>
      <Chip th={th} color={AMBER} strong><span>Didn't sign</span><span style={{ color: AMBER, fontSize: '0.75rem' }}>Back with HR</span></Chip>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.5rem' }}>
        <div style={{ background: th.card, border: `1.5px solid ${th.cardBorder}`, borderRadius: 10, padding: '0.6rem', textAlign: 'center', fontSize: '0.78rem', fontWeight: 800, color: th.text }}>File<div style={{ fontWeight: 600, color: th.muted, fontSize: '0.7rem' }}>"No witness"</div></div>
        <div style={{ background: `${O}14`, border: `1.5px solid ${O}`, borderRadius: 10, padding: '0.6rem', textAlign: 'center', fontSize: '0.78rem', fontWeight: 800, color: O }}>Send to witness<div style={{ fontWeight: 600, color: th.muted, fontSize: '0.7rem' }}>they sign</div></div>
      </div>
      <div style={{ textAlign: 'center', fontSize: '0.75rem', color: th.muted }}>Both end up in Drive</div>
    </Frame>
  ),
  depositReview: ({ th }) => (
    <Frame th={th}>
      {[['Store A', '$922.78', '$922.78', GREEN, 'Match'], ['Store B', '$640.00', '$655.10', AMBER, 'Off $15.10'], ['Store C', '—', '$480.25', RED, 'No slip']].map(([n, slip, pos, c, t]) => (
        <Chip key={n} th={th} color={c}>
          <span style={{ flex: 1 }}>{n}</span>
          <span style={{ fontSize: '0.74rem', color: th.muted, fontWeight: 600 }}>slip {slip} · POS {pos}</span>
          <span style={{ fontSize: '0.74rem', color: c, fontWeight: 800, minWidth: 64, textAlign: 'right' }}>{t}</span>
        </Chip>
      ))}
    </Frame>
  ),
  // ── Deposit slip how-to (managers / DMs / DOs) ──
  depositOpen: ({ th }) => (
    <Frame th={th}>
      <div style={{ margin: '0 auto', width: 170, borderRadius: 22, border: `2px solid ${th.cardBorder}`, background: th.card, padding: '0.7rem 0.6rem 0.5rem', display: 'grid', gap: '0.4rem' }}>
        <div style={{ height: 8, width: '60%', borderRadius: 4, background: th.cardBorder }} />
        <div style={{ height: 34, borderRadius: 8, background: th.dark ? '#1b2330' : '#efe9e2' }} />
        <div style={{ height: 22, borderRadius: 8, background: th.dark ? '#1b2330' : '#efe9e2' }} />
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 4, marginTop: 4, borderTop: `1px solid ${th.cardBorder}`, paddingTop: 6 }}>
          {['Home', 'Deposit', 'More'].map(t => (
            <div key={t} style={{ textAlign: 'center', fontSize: '0.62rem', fontWeight: 800, padding: '0.3rem 0', borderRadius: 7, color: t === 'Deposit' ? '#fff' : th.muted, background: t === 'Deposit' ? O : 'transparent', boxShadow: t === 'Deposit' ? `0 0 0 4px ${O}33` : 'none' }}>{t}</div>
          ))}
        </div>
      </div>
    </Frame>
  ),
  depositPhoto: ({ th }) => (
    <Frame th={th}>
      <div style={{ position: 'relative', margin: '0 auto', width: 200, height: 120, borderRadius: 12, background: th.dark ? '#1b2330' : '#e9e3db', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <div style={{ width: 92, background: '#fff', borderRadius: 4, padding: '8px 7px', boxShadow: '0 4px 12px rgba(0,0,0,0.18)', display: 'grid', gap: 4 }}>
          <div style={{ height: 4, background: '#cfcfcf', borderRadius: 2 }} />
          <div style={{ height: 4, width: '70%', background: '#cfcfcf', borderRadius: 2 }} />
          <div style={{ fontFamily: 'monospace', fontSize: 9, color: '#333', fontWeight: 700 }}>DEP $922.78</div>
          <div style={{ height: 4, width: '50%', background: '#cfcfcf', borderRadius: 2 }} />
        </div>
        {[[0, 0], [1, 0], [0, 1], [1, 1]].map(([x, y]) => (
          <div key={`${x}${y}`} style={{ position: 'absolute', [x ? 'right' : 'left']: 10, [y ? 'bottom' : 'top']: 10, width: 18, height: 18, borderColor: O, borderStyle: 'solid', borderWidth: 0, [y ? 'borderBottomWidth' : 'borderTopWidth']: 3, [x ? 'borderRightWidth' : 'borderLeftWidth']: 3 }} />
        ))}
      </div>
      <div style={{ display: 'flex', gap: '0.4rem', justifyContent: 'center' }}>
        <span style={{ padding: '0.35rem 0.8rem', borderRadius: 10, fontSize: '0.74rem', fontWeight: 800, background: O, color: '#fff' }}>Take photo</span>
        <span style={{ padding: '0.35rem 0.8rem', borderRadius: 10, fontSize: '0.74rem', fontWeight: 700, background: th.card, color: th.text, border: `1px solid ${th.cardBorder}` }}>Choose from photos</span>
      </div>
    </Frame>
  ),
  depositCheck: ({ th }) => (
    <Frame th={th}>
      <div style={{ fontSize: '0.72rem', color: th.muted, fontWeight: 700 }}>Amount deposited</div>
      <div style={{ background: th.card, border: `1px solid ${th.cardBorder}`, borderRadius: 10, padding: '0.45rem 0.7rem', fontSize: '1.25rem', fontWeight: 900, color: th.text }}>$922.78</div>
      <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
        {[['Sat 12/12', true], ['Sun 12/13', false], ['Fri 12/11', false]].map(([d, on]) => (
          <span key={d} style={{ padding: '0.3rem 0.65rem', borderRadius: 999, fontSize: '0.72rem', fontWeight: on ? 800 : 600, border: `1.5px solid ${on ? O : th.cardBorder}`, background: on ? `${O}1f` : th.card, color: on ? O : th.text }}>{d}</span>
        ))}
      </div>
      <div style={{ background: O, color: '#fff', borderRadius: 10, padding: '0.5rem', textAlign: 'center', fontWeight: 800, fontSize: '0.85rem' }}>Submit deposit</div>
    </Frame>
  ),
  depositStores: ({ th }) => (
    <Frame th={th}>
      <div style={{ fontSize: '0.72rem', color: th.muted, fontWeight: 800 }}>District 3</div>
      {[['Store A', GREEN, '✓ Deposited'], ['Store B', AMBER, '! Short'], ['Store C', RED, '✕ Missing']].map(([n, c, t]) => (
        <Chip key={n} th={th} color={c}><span>{n}</span><span style={{ fontSize: '0.76rem', color: c, fontWeight: 800 }}>{t}</span></Chip>
      ))}
    </Frame>
  ),
  depositEmail: ({ th }) => (
    <Frame th={th}>
      <div style={{ background: th.card, border: `1px solid ${th.cardBorder}`, borderRadius: 12, padding: '0.75rem 0.85rem', display: 'grid', gap: '0.35rem' }}>
        <div style={{ fontSize: '0.72rem', color: th.muted, fontWeight: 700 }}>8:00 PM · Deposits</div>
        <div style={{ fontSize: '0.86rem', fontWeight: 800, color: th.text }}>40 deposited · <span style={{ color: RED }}>3 missing</span> · <span style={{ color: AMBER }}>2 short</span></div>
        <div style={{ height: 6, borderRadius: 3, background: th.cardBorder, overflow: 'hidden', display: 'flex' }}>
          <div style={{ width: '89%', background: GREEN }} /><div style={{ width: '7%', background: RED }} /><div style={{ width: '4%', background: AMBER }} />
        </div>
      </div>
      <div style={{ display: 'flex', gap: '0.35rem', justifyContent: 'center' }}>
        {['Off', 'Test', 'Live'].map((m, i) => <span key={m} style={{ padding: '0.3rem 0.8rem', borderRadius: 999, fontSize: '0.74rem', fontWeight: 800, background: i === 0 ? O : th.card, color: i === 0 ? '#fff' : th.muted, border: `1px solid ${i === 0 ? O : th.cardBorder}` }}>{m}</span>)}
      </div>
    </Frame>
  ),
};

export function WhatsNewPopup({ th, release, onAcknowledge }) {
  const [i, setI] = useState(0);
  const slides = release?.slides || [];
  const s = slides[i];
  const last = i === slides.length - 1;
  useEffect(() => { setI(0); }, [release?.id]);
  useEffect(() => { // ← → on a keyboard
    const k = (e) => { if (e.key === 'ArrowRight' && !last) setI(x => x + 1); if (e.key === 'ArrowLeft' && i > 0) setI(x => x - 1); };
    window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k);
  }, [i, last]);
  if (!s) return null;
  const Art = ART[s.art];
  return (
    <div role="dialog" aria-modal="true" aria-label="What's new"
      style={{ position: 'fixed', inset: 0, zIndex: 9998, background: `radial-gradient(110% 70% at 50% 25%, ${O}26, transparent 60%), ${th.bg}`, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1rem', fontFamily: "'Source Sans 3', sans-serif" }}>
      <style>{`@keyframes pcgWnIn{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}
        .pcg-wn-slide{animation:pcgWnIn .28s ease-out both}
        @media (prefers-reduced-motion: reduce){.pcg-wn-slide{animation:none}}`}</style>
      <div style={{ width: '100%', maxWidth: 440, maxHeight: '92dvh', overflowY: 'auto', background: th.card, color: th.text, borderRadius: 20, border: `1px solid ${th.cardBorder}`, boxShadow: th.dark ? '0 30px 80px rgba(0,0,0,0.6)' : '0 30px 80px rgba(10,16,32,0.25)', display: 'flex', flexDirection: 'column' }}>
        <div style={{ padding: '1rem 1.25rem 0', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <span style={{ fontFamily: "'Raleway'", fontWeight: 900, fontSize: '0.95rem', color: O }}>What's new</span>
          <span style={{ fontSize: '0.78rem', color: th.muted, fontWeight: 600 }}>{i + 1} of {slides.length}</span>
        </div>
        <div style={{ display: 'flex', gap: 4, padding: '0.6rem 1.25rem 0' }}>
          {slides.map((_, n) => <div key={n} style={{ flex: 1, height: 4, borderRadius: 2, background: n <= i ? O : th.cardBorder, transition: 'background-color .25s' }} />)}
        </div>
        <div key={`${release.id}-${i}`} className="pcg-wn-slide" style={{ padding: '1rem 1.25rem 0.5rem', display: 'grid', gap: '0.85rem' }}>
          {Art && <Art th={th} />}
          <div>
            <div style={{ fontFamily: "'Raleway'", fontWeight: 800, fontSize: '1.2rem', lineHeight: 1.25, marginBottom: '0.4rem' }}>{s.title}</div>
            <div style={{ fontSize: '0.95rem', lineHeight: 1.55, color: th.text }}>{s.text}</div>
          </div>
        </div>
        <div style={{ padding: '1rem 1.25rem 1.25rem', display: 'flex', gap: '0.6rem', alignItems: 'center' }}>
          {i > 0
            ? <button onClick={() => setI(x => x - 1)} style={{ background: 'none', border: `1px solid ${th.cardBorder}`, color: th.text, borderRadius: 12, padding: '0.75rem 1rem', fontWeight: 700, cursor: 'pointer', touchAction: 'manipulation' }}>Back</button>
            : <span />}
          <button onClick={() => (last ? onAcknowledge() : setI(x => x + 1))}
            style={{ marginLeft: 'auto', background: O, color: '#fff', border: 'none', borderRadius: 12, padding: '0.8rem 1.6rem', fontSize: '1rem', fontWeight: 800, cursor: 'pointer', touchAction: 'manipulation' }}>
            {last ? 'Got it' : 'Next'}
          </button>
        </div>
      </div>
    </div>
  );
}
