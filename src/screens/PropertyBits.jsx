// src/screens/PropertyBits.jsx — Property Management: the small shared pieces of the phase 3 screens
// (lease list, search, rent roll, map, occupancy cost). Same look as PropertyMgmt.jsx.
import { btn, pill, microLabel, card, FONTS, O } from '../theme.js';

export const GREEN = '#16a34a', RED = '#dc2626', AMBER = '#d97706', BLUE = '#2563eb', PURPLE = '#7c3aed';
export const money = (n) => (n === null || n === undefined || n === '' ? '—' : '$' + Number(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
export const dollars = (n) => (n === null || n === undefined || n === '' ? '—' : '$' + Math.round(Number(n)).toLocaleString());
export const whole = (n) => (n === null || n === undefined || n === '' ? '—' : Number(n).toLocaleString(undefined, { maximumFractionDigits: 0 }));
export const small = (th, extra) => btn(th, { padding: '0.4rem 0.8rem', fontSize: '0.8rem', ...extra });
export const ghost = (th, extra) => small(th, { background: 'transparent', color: th.text, border: `1px solid ${th.cardBorder}`, ...extra });
export const linkButton = (th, extra) => ({ background: 'none', border: 'none', padding: 0, color: O, cursor: 'pointer', fontSize: '0.85rem', fontWeight: 600, textAlign: 'left', fontFamily: FONTS.body, ...extra });

export function ErrorLine({ error, onRetry, th }) {
  if (!error) return null;
  return (
    <div role="alert" style={{ color: RED, fontSize: '0.85rem', margin: '0.5rem 0', display: 'flex', gap: '0.6rem', alignItems: 'center', flexWrap: 'wrap' }}>
      <span>{error}</span>
      {onRetry && <button style={ghost(th)} onClick={onRetry}>Retry</button>}
    </div>
  );
}

/** A press-to-toggle chip, as on the lease list. */
export function Chip({ th, on, label, onClick, title }) {
  return (
    <button onClick={onClick} aria-pressed={!!on} title={title}
      style={{ ...pill(on ? O : th.muted), cursor: 'pointer', fontSize: '0.75rem', padding: '0.3rem 0.7rem', background: on ? `${O}22` : 'transparent' }}>{label}</button>
  );
}

/** A headline number in a card. */
export function Tile({ th, label, value, sub, color }) {
  return (
    <div style={{ ...card(th), padding: '0.9rem 1rem', flex: '1 1 160px', minWidth: 150 }}>
      <div style={microLabel(th)}>{label}</div>
      <div style={{ fontFamily: FONTS.head, fontWeight: 800, fontSize: '1.35rem', color: color || th.text, marginTop: 4 }}>{value}</div>
      {sub && <div style={{ fontSize: '0.72rem', color: th.muted, marginTop: 2 }}>{sub}</div>}
    </div>
  );
}
