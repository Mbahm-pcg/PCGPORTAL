// src/screens/PropertyCalendarFeed.jsx — Property Management › Alert settings › "Calendar feed" card.
// A private link that puts the signed-in person's critical dates in Google Calendar, Apple Calendar or
// Outlook. The link is shown once, when it is made; after that only "made on / last used" is known,
// because the server keeps a fingerprint of the link and not the link (pm.mjs `calendarFeed`,
// `createCalendarFeed`, `revokeCalendarFeed`; the feed itself is pm-calendar.mjs). Exec / IT only.
import { btn, card, inp, sectionTitle, microLabel } from '../theme.js';
import { pmCall } from '../pm-api.mjs';
import { fmtStamp } from '../pm-view.mjs';

const { useEffect, useState, useCallback, useRef } = React;

const GREEN = '#16a34a', RED = '#dc2626', AMBER = '#d97706';
const small = (th, extra) => btn(th, { padding: '0.4rem 0.8rem', fontSize: '0.8rem', ...extra });
const ghost = (th, extra) => small(th, { background: 'transparent', color: th.text, border: `1px solid ${th.cardBorder}`, ...extra });

export function CalendarFeed({ th }) {
  const [feed, setFeed] = useState(null);     // { exists, created_at, last_used_at }
  const [url, setUrl] = useState('');         // only right after the link is made
  const [confirm, setConfirm] = useState(''); // '' | 'replace' | 'off'
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState('');   // '' | 'yes' | 'no'
  const field = useRef(null);

  const load = useCallback(async () => {
    setError('');
    try { setFeed(await pmCall('calendarFeed')); } catch (e) { setError(e.message); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const run = async (fn) => {
    setBusy(true); setError(''); setCopied('');
    try { await fn(); setConfirm(''); await load(); } catch (e) { setError(e.message); } finally { setBusy(false); }
  };
  const create = () => run(async () => {
    setUrl('');
    const r = await pmCall('createCalendarFeed');
    setUrl(`${window.location.origin}${r.url}`);
  });
  const turnOff = () => run(async () => { await pmCall('revokeCalendarFeed'); setUrl(''); });
  const copy = async () => {
    try { await navigator.clipboard.writeText(url); setCopied('yes'); }
    catch {
      // No clipboard permission: select the link so it can be copied by hand.
      field.current?.focus(); field.current?.select(); setCopied('no');
    }
  };

  const box = { ...card(th), padding: '1rem', marginBottom: '1rem' };
  const note = { color: th.muted, fontSize: '0.82rem' };
  const ask = (text, yesLabel, onYes) => (
    <div role="group" aria-label="Confirm" style={{ borderLeft: `3px solid ${AMBER}`, padding: '0.5rem 0.8rem', marginTop: '0.7rem', fontSize: '0.85rem', color: th.text }}>
      <div style={{ marginBottom: '0.5rem' }}>{text}</div>
      <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
        <button style={small(th, { background: RED })} disabled={busy} onClick={onYes}>{busy ? 'Working…' : yesLabel}</button>
        <button style={ghost(th)} disabled={busy} onClick={() => setConfirm('')}>Cancel</button>
      </div>
    </div>
  );

  return (
    <div style={box}>
      <div style={sectionTitle(th, { marginBottom: 4 })}>Calendar feed</div>
      <div style={{ ...note, marginBottom: '0.6rem' }}>
        See your property dates in your own calendar. You get a private link; your calendar app reads it and keeps itself up to date.
        It shows the dates you are an owner of, each on its deadline day. The link is yours alone: each person makes their own.
      </div>
      {error && (
        <div role="alert" style={{ color: RED, fontSize: '0.85rem', margin: '0.5rem 0', display: 'flex', gap: '0.6rem', alignItems: 'center', flexWrap: 'wrap' }}>
          <span>{error}</span>{!feed && <button style={ghost(th)} onClick={load}>Retry</button>}
        </div>
      )}
      {!feed ? (!error && <div style={note}>Loading…</div>) : (
        <>
          {url && (
            <div style={{ marginBottom: '0.9rem' }}>
              <div style={microLabel(th, { marginBottom: 4 })}>Your calendar link</div>
              <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
                <input ref={field} readOnly value={url} aria-label="Your calendar link" onFocus={e => e.target.select()}
                  style={inp(th, { flex: '1 1 320px', minWidth: 0, fontFamily: 'monospace', fontSize: '0.78rem' })} />
                <button style={small(th)} onClick={copy}>Copy</button>
                <span aria-live="polite" style={{ fontSize: '0.8rem', color: copied === 'yes' ? GREEN : th.muted }}>
                  {copied === 'yes' ? 'Copied.' : copied === 'no' ? 'The link is selected. Copy it with Ctrl+C or Cmd+C.' : ''}
                </span>
              </div>
              <div style={{ borderLeft: `3px solid ${AMBER}`, padding: '0.5rem 0.8rem', margin: '0.7rem 0', fontSize: '0.85rem', color: th.text }}>
                <b>Copy it now. It will not be shown again.</b> Anyone who has this link can see these dates without signing in, so do not forward or post it.
                If it gets out, or you lose it, choose Replace link.
              </div>
              <div style={{ color: th.text, fontSize: '0.85rem' }}>
                <div style={{ fontWeight: 700, marginBottom: 4 }}>Add it to your calendar</div>
                <ul style={{ margin: 0, paddingLeft: '1.1rem', lineHeight: 1.6 }}>
                  <li><b>Google Calendar</b> (on a computer): next to "Other calendars" click +, choose "From URL", paste the link, then "Add calendar".</li>
                  <li><b>Apple Calendar</b> (Mac): File, then "New Calendar Subscription", paste the link, then Subscribe. On an iPhone: Settings, Calendar, Accounts, Add Account, Other, "Add Subscribed Calendar".</li>
                  <li><b>Outlook</b>: Add calendar, then "Subscribe from web", paste the link, then Import.</li>
                </ul>
                <div style={{ ...note, marginTop: 6 }}>New and changed dates can take a few hours to appear. How often it checks is up to your calendar app.</div>
              </div>
            </div>
          )}

          {!feed.exists ? (
            <div>
              <div style={{ ...note, marginBottom: '0.6rem' }}>You do not have a calendar link yet.</div>
              <button style={small(th)} disabled={busy} onClick={create}>{busy ? 'Working…' : 'Create calendar link'}</button>
            </div>
          ) : (
            <div>
              <div style={{ color: th.text, fontSize: '0.88rem' }}>
                {url ? 'Your calendar link is on.' : 'You have a calendar link.'} Made on {fmtStamp(feed.created_at)}.{' '}
                {feed.last_used_at ? `A calendar last read it on ${fmtStamp(feed.last_used_at)}.` : 'No calendar has read it yet.'}
              </div>
              {!url && <div style={{ ...note, marginTop: 4 }}>The link itself is not kept here, so it cannot be shown again. If you need it again, choose Replace link and add the new one to your calendar.</div>}
              {!confirm && (
                <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginTop: '0.7rem' }}>
                  <button style={ghost(th)} disabled={busy} onClick={() => setConfirm('replace')}>Replace link</button>
                  <button style={ghost(th)} disabled={busy} onClick={() => setConfirm('off')}>Turn off link</button>
                </div>
              )}
              {confirm === 'replace' && ask('Replace your link? The current link stops working right away. Any calendar using it stops updating until you add the new link.', 'Yes, replace it', create)}
              {confirm === 'off' && ask('Turn off your link? It stops working right away and any calendar using it stops updating. You can make a new link later.', 'Yes, turn it off', turnOff)}
            </div>
          )}
        </>
      )}
    </div>
  );
}
