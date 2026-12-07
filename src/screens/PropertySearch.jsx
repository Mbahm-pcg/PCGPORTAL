// src/screens/PropertySearch.jsx — Property Management: what the one search box found beyond the
// lease list itself (contacts, clause text; document text later). The server does the looking
// (pm.mjs `search`, pm-lib/search.mjs) and sends groups of results in one shape, so a new group
// shows up here without a change. Each result opens its lease at the right tab.
import { O, microLabel } from '../theme.js';
import { pmCall } from '../pm-api.mjs';
import { ErrorLine, linkButton } from './PropertyBits.jsx';

const { useEffect, useState } = React;
const FIRST = 5; // results shown per group before "Show all"

/**
 * @param {{ th: object, q: string, onOpen: (leaseId: number, at: object) => void, hideKinds?: string[] }} props
 * hideKinds: groups shown some other way by the caller (the lease list shows the leases).
 */
export function PropertySearch({ th, q, onOpen, hideKinds = [] }) {
  const text = String(q || '').trim();
  const [state, setState] = useState({ q: '', groups: null, error: '', busy: false });
  const [open, setOpen] = useState({});
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (text.length < 2) { setState({ q: '', groups: null, error: '', busy: false }); return undefined; }
    let live = true;
    setState(s => ({ ...s, busy: true, error: '' }));
    // Wait for a pause in typing, and ignore an answer that arrives after a newer question.
    const timer = setTimeout(async () => {
      try {
        const r = await pmCall('search', { q: text });
        if (live) { setState({ q: text, groups: r.groups || [], error: '', busy: false }); setOpen({}); }
      } catch (e) {
        if (live) setState({ q: text, groups: null, error: e.message, busy: false });
      }
    }, 300);
    return () => { live = false; clearTimeout(timer); };
  }, [text, attempt]);

  if (text.length < 2) return null;
  const groups = (state.groups || []).filter(g => !hideKinds.includes(g.kind));
  const found = groups.filter(g => g.results.length);
  const names = groups.map(g => g.label.toLowerCase());
  const where = names.length > 1 ? `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}` : names[0] || 'other records';

  return (
    <div aria-live="polite" style={{ borderLeft: `3px solid ${O}`, padding: '0.5rem 0.8rem', marginBottom: '0.7rem', background: th.card2 || 'transparent', borderRadius: 6 }}>
      <ErrorLine error={state.error} onRetry={() => setAttempt(n => n + 1)} th={th} />
      {!state.error && !state.groups && <div style={{ color: th.muted, fontSize: '0.82rem' }}>Searching…</div>}
      {state.groups && !found.length && <div style={{ color: th.muted, fontSize: '0.82rem' }}>{state.busy ? 'Searching…' : `Nothing in ${where} matches “${state.q}”.`}</div>}
      {found.map(g => {
        const all = !!open[g.kind];
        const list = all ? g.results : g.results.slice(0, FIRST);
        return (
          <div key={g.kind} style={{ marginBottom: '0.6rem', opacity: state.busy ? 0.6 : 1 }}>
            <div style={microLabel(th, { marginBottom: 4 })}>{g.label} ({g.results.length}{g.more ? '+' : ''})</div>
            {list.map(r => (
              <button key={r.key} onClick={() => onOpen(r.lease_id, r.open)}
                style={{ display: 'block', width: '100%', textAlign: 'left', background: 'none', border: 'none', borderTop: `1px solid ${th.cardBorder}`, padding: '0.45rem 0', cursor: 'pointer', color: th.text, fontFamily: 'inherit' }}>
                <div style={{ fontSize: '0.86rem', fontWeight: 700 }}>{r.title}</div>
                {r.subtitle && <div style={{ fontSize: '0.76rem', color: th.muted }}>{r.subtitle}</div>}
                {r.snippet && r.snippet.length > 0 && (
                  <div style={{ fontSize: '0.8rem', color: th.text, marginTop: 2, lineHeight: 1.45 }}>
                    {r.snippet.map((p, i) => (p.hit
                      ? <mark key={i} style={{ background: `${O}40`, color: 'inherit', borderRadius: 3, padding: '0 2px', fontWeight: 700 }}>{p.t}</mark>
                      : <span key={i}>{p.t}</span>))}
                  </div>
                )}
              </button>
            ))}
            {g.results.length > FIRST && (
              <button style={linkButton(th, { fontSize: '0.78rem', marginTop: 4 })} onClick={() => setOpen(o => ({ ...o, [g.kind]: !all }))}>
                {all ? 'Show fewer' : `Show all ${g.results.length}`}
              </button>
            )}
            {g.more && all && <div style={{ fontSize: '0.74rem', color: th.muted, marginTop: 4 }}>Only the first {g.results.length} are shown. Add another word to narrow it down.</div>}
          </div>
        );
      })}
    </div>
  );
}
