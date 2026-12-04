// src/close-form-ui.jsx — the shared "Close…" control (v23.56, user 2026-12-04 — Roxy: "if she decides
// not to push it to Paycor she can just close it; if it's closed, don't keep sending her a notification").
// Only on the tools that SEND TO PAYCOR — Pay Rate Change (approval + office step) and Missing Hours
// (user: Time Off / Transfer / Crew Time Off don't go to Paycor, so no Close there). The server
// (form-approval.mjs closeProblem / closeStampLine) does the rest: stamp,
// file in Drive, nothing to Paycor, no more reminders, the sender told.
import { FONTS } from './theme.js';

const { useState } = React;

/** @param {{ th: any, S: any, onConfirm: (note: string) => Promise<any>, disabled?: boolean }} props */
export function CloseForm({ th, S, onConfirm, disabled = false }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  if (!open) {
    return <button type="button" className="fin-btn" style={S.ghost} disabled={disabled} onClick={() => setOpen(true)}
      title="Handled outside the portal: file it as Closed and stop the reminders">Close…</button>;
  }
  const ok = note.trim().length >= 3 && !busy;
  return (
    <div style={{ flexBasis: '100%', display: 'grid', gap: '0.4rem', marginTop: '0.3rem', textAlign: 'left' }}>
      <label style={{ fontWeight: 700, color: th.text }}>Why are you closing it?</label>
      <span style={{ fontSize: '0.8rem', color: th.muted }}>For one that's handled outside the portal (for example, done in Paycor directly). It's filed in Google Drive marked Closed with your reason, nothing is sent to Paycor, and the reminders stop.</span>
      <textarea value={note} maxLength={300} rows={2} autoFocus onChange={e => setNote(e.target.value)} placeholder='e.g. "Done in Paycor directly"'
        style={{ width: '100%', boxSizing: 'border-box', borderRadius: 8, border: `1px solid ${th.cardBorder}`, background: th.card, color: th.text, padding: '0.5rem', fontFamily: FONTS.body }} />
      {err && <span style={{ color: '#dc2626', fontSize: '0.85rem' }}>{err}</span>}
      <div style={{ display: 'flex', gap: '0.5rem', justifyContent: 'flex-end' }}>
        <button type="button" className="fin-btn" style={S.ghost} disabled={busy} onClick={() => { setOpen(false); setNote(''); setErr(null); }}>Cancel</button>
        <button type="button" className="fin-btn" disabled={!ok} style={{ ...S.primary, background: '#4b5563', opacity: ok ? 1 : 0.5 }}
          onClick={async () => { setBusy(true); setErr(null); try { await onConfirm(note.trim()); } catch (e) { setErr(e.message); setBusy(false); } }}>{busy ? 'Closing…' : 'Close it'}</button>
      </div>
    </div>);
}

/** The line shown in a list / on screen for a closed one. */
export const closedText = (by, note) => `Closed by ${by || 'the office'}${note ? `: ${note}` : ''}. Not sent to Paycor.`;
