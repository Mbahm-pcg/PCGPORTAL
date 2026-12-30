// src/screens/PulseCompare.jsx — Pulse: compare a period with the one before it and with the same
// period last year. The figures come from the sales history table through pulse-history.mjs, which
// limits them to the stores this person may see; the periods and sums are in ../pulse-history.mjs.
import { card, thCell, tdCell } from '../theme.js';
import { authHeader } from '../portal-auth.mjs';

const { useEffect, useState } = React;

const MODES = [['wtd', 'WTD'], ['mtd', 'MTD'], ['qtd', 'QTD'], ['ytd', 'YTD'], ['lastWeek', 'Last week'], ['lastMonth', 'Last month'], ['lastQuarter', 'Last quarter']];
const UP = '#16a34a', DOWN = '#dc2626', ACCENT = '#00d084';
const money = (n) => '$' + Math.round(Number(n) || 0).toLocaleString();
const whole = (n) => Math.round(Number(n) || 0).toLocaleString();
const cents = (n) => '$' + (Number(n) || 0).toFixed(2);
const day = (iso, year) => new Date(`${iso}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(year ? { year: 'numeric' } : {}) });
const span = (r, year) => (!r ? '' : r.start === r.end ? day(r.start, year) : `${day(r.start)} – ${day(r.end, year)}`);

function Delta({ v, th }) {
  if (v === null || v === undefined) return <span style={{ color: th.muted }}>—</span>;
  return <span style={{ color: v >= 0 ? UP : DOWN, fontWeight: 700, whiteSpace: 'nowrap' }}>{v >= 0 ? '▲' : '▼'}{Math.abs(v).toFixed(1)}%</span>;
}

async function load(mode, pc) {
  const res = await fetch('/.netlify/functions/pulse-history', {
    method: 'POST', credentials: 'include', cache: 'no-store',
    headers: { 'Content-Type': 'application/json', ...authHeader() },
    body: JSON.stringify({ action: 'compare', mode, ...(pc ? { pc } : {}) }),
  });
  if (!res.ok) throw new Error(String(res.status));
  return res.json();
}

/** `pc` = one store only (the store page); without it, every store this person may see. */
export function PulseCompare({ th, pc }) {
  const [mode, setMode] = useState('wtd');
  const [data, setData] = useState(null);
  const [error, setError] = useState(false);
  const [showStores, setShowStores] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let on = true;
    setError(false);
    load(mode, pc).then(d => { if (on) setData({ mode, ...d }); }).catch(() => { if (on) setError(true); });
    return () => { on = false; };
  }, [mode, pc, attempt]);

  const fresh = data && data.mode === mode ? data : null;
  const t = fresh?.totals, r = fresh?.ranges;
  const hasPrior = !!r?.prior;
  const partialSide = [t?.prior, t?.ly].filter(Boolean).some(x => x.comparable < x.of);
  const rows = t ? [
    ['Net sales', money(t.cur.net), t.prior && money(t.prior.net), t.prior?.netPct, money(t.ly.net), t.ly.netPct],
    ['Guests', whole(t.cur.guests), t.prior && whole(t.prior.guests), t.prior?.guestsPct, whole(t.ly.guests), t.ly.guestsPct],
    ['Avg check', cents(t.cur.avgCheck), t.prior && cents(t.prior.avgCheck), t.prior?.avgCheckPct, cents(t.ly.avgCheck), t.ly.avgCheckPct],
  ] : [];
  const num = { textAlign: 'right', whiteSpace: 'nowrap' };

  return (
    <div style={{ ...card(th), padding: '1rem 1.125rem', marginBottom: '1.25rem' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap', marginBottom: '0.75rem' }}>
        <div style={{ fontFamily: "'Raleway'", fontWeight: 800, color: th.text, fontSize: '1rem' }}>Compare</div>
        <div role="group" aria-label="Period to compare" style={{ display: 'flex', gap: '0.3rem', flexWrap: 'wrap' }}>
          {MODES.map(([id, label]) => (
            <button key={id} onClick={() => setMode(id)} aria-pressed={mode === id}
              style={{ padding: '0.28rem 0.7rem', borderRadius: 999, fontSize: '0.76rem', fontWeight: 700, cursor: 'pointer',
                border: `1px solid ${mode === id ? ACCENT : th.cardBorder}`, background: mode === id ? ACCENT : 'transparent', color: mode === id ? '#04261a' : th.text }}>{label}</button>
          ))}
        </div>
      </div>

      {error && (
        <div style={{ fontSize: '0.85rem', color: th.muted }}>
          The comparison could not be loaded. <button onClick={() => setAttempt(n => n + 1)} style={{ background: 'none', border: 'none', padding: 0, color: ACCENT, fontWeight: 700, cursor: 'pointer' }}>Try again</button>
        </div>
      )}
      {!error && !fresh && <div style={{ fontSize: '0.85rem', color: th.muted }}>Loading…</div>}
      {!error && fresh && !fresh.ready && <div style={{ fontSize: '0.85rem', color: th.muted }}>Sales history is still being loaded from the POS. Check back in about an hour.</div>}

      {!error && fresh?.ready && (
        <>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.85rem' }}>
              <thead><tr>
                <th style={thCell(th)}></th>
                <th style={thCell(th, num)}>This period<div style={{ fontWeight: 400, color: th.muted }}>{span(r.cur)}</div></th>
                {hasPrior && <th style={thCell(th, num)} colSpan={2}>Period before<div style={{ fontWeight: 400, color: th.muted }}>{span(r.prior)}</div></th>}
                <th style={thCell(th, num)} colSpan={2}>Last year<div style={{ fontWeight: 400, color: th.muted }}>{span(r.ly, true)}</div></th>
              </tr></thead>
              <tbody>
                {rows.map(([label, cur, prior, priorPct, ly, lyPct]) => (
                  <tr key={label} style={{ borderTop: `1px solid ${th.cardBorder}` }}>
                    <td style={tdCell(th, { fontWeight: 700 })}>{label}</td>
                    <td style={tdCell(th, { ...num, fontWeight: 800 })}>{cur}</td>
                    {hasPrior && <td style={tdCell(th, num)}>{prior}</td>}
                    {hasPrior && <td style={tdCell(th, num)}><Delta v={priorPct} th={th} /></td>}
                    <td style={tdCell(th, num)}>{ly}</td>
                    <td style={tdCell(th, num)}><Delta v={lyPct} th={th} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div style={{ fontSize: '0.72rem', color: th.muted, marginTop: '0.5rem', lineHeight: 1.5 }}>
            Through {day(fresh.through, true)}, the last closed day.
            {partialSide && ' Percent changes count only stores with sales in both periods, so the totals beside them can include stores that opened or closed.'}
            {fresh.partial && ` History is still loading and reaches back to ${day(fresh.filledFrom, true)}, so this comparison is incomplete.`}
          </div>

          {!pc && fresh.stores.length > 1 && (
            <div style={{ marginTop: '0.6rem' }}>
              <button onClick={() => setShowStores(v => !v)} aria-expanded={showStores}
                style={{ background: 'none', border: 'none', padding: 0, color: ACCENT, fontWeight: 700, fontSize: '0.8rem', cursor: 'pointer' }}>
                {showStores ? 'Hide stores' : `Show ${fresh.stores.length} stores`}
              </button>
              {showStores && (
                <div style={{ overflowX: 'auto', marginTop: '0.5rem' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.82rem' }}>
                    <thead><tr>
                      <th style={thCell(th)}>Store</th><th style={thCell(th, num)}>Net sales</th><th style={thCell(th, num)}>Guests</th>
                      {hasPrior && <th style={thCell(th, num)}>vs period before</th>}<th style={thCell(th, num)}>vs last year</th>
                    </tr></thead>
                    <tbody>
                      {fresh.stores.map(s => (
                        <tr key={s.pc} style={{ borderTop: `1px solid ${th.cardBorder}` }}>
                          <td style={tdCell(th, { fontWeight: 600 })}>{s.name}</td>
                          <td style={tdCell(th, num)}>{s.net > 0 ? money(s.net) : <span style={{ color: th.muted }}>No sales</span>}</td>
                          <td style={tdCell(th, num)}>{s.net > 0 ? whole(s.guests) : ''}</td>
                          {hasPrior && <td style={tdCell(th, num)}><Delta v={s.vsPrior} th={th} /></td>}
                          <td style={tdCell(th, num)}><Delta v={s.vsLy} th={th} /></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
