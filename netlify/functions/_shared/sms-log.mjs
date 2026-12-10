// netlify/functions/_shared/sms-log.mjs — every text the portal sends, with why (v23.77).
// Textbelt keeps no history we can read, so each send is written here: when, the reason (a short
// label such as "Approval reminder"), the number it went to, and whether Textbelt took it.
// Read by sms.mjs { action: 'log' } for Admin · Data · "Texts by reason, this month".
// Logging never throws and never blocks a text.
import { sql } from './db.mjs';

let ready = false;
async function ensure() {
  if (ready) return;
  await sql()`CREATE TABLE IF NOT EXISTS sms_log (
    id bigserial PRIMARY KEY,
    sent_at timestamptz NOT NULL DEFAULT now(),
    reason text NOT NULL,
    phone text,
    success boolean NOT NULL,
    error text
  )`;
  await sql()`CREATE INDEX IF NOT EXISTS sms_log_sent_at ON sms_log (sent_at)`;
  ready = true;
}

const digits = (p) => String(p || '').replace(/\D/g, '').replace(/^1(\d{10})$/, '$1');

/** results: [{ number, success, error }] as sendSms returns them. */
export async function logTexts(reason, results) {
  try {
    const list = (results || []).filter(Boolean);
    if (!list.length) return;
    await ensure();
    const why = String(reason || 'Other (no reason given)').slice(0, 120);
    for (const r of list) {
      await sql()`INSERT INTO sms_log (reason, phone, success, error)
        VALUES (${why}, ${digits(r.number) || null}, ${!!r.success}, ${r.error ? String(r.error).slice(0, 300) : null})`;
    }
  } catch (e) {
    console.warn('[sms-log] could not record texts:', e.message);
  }
}

/** This calendar month (Eastern): totals by reason and by recipient, plus the latest 50 texts. */
export async function monthSummary() {
  await ensure();
  const db = sql();
  const start = await db`SELECT (date_trunc('month', now() AT TIME ZONE 'America/New_York') AT TIME ZONE 'America/New_York') AS s`;
  const from = start[0].s;
  const [byReason, byPhone, recent, names] = await Promise.all([
    db`SELECT reason, count(*) FILTER (WHERE success)::int AS sent, count(*) FILTER (WHERE NOT success)::int AS failed, max(sent_at) AS last
       FROM sms_log WHERE sent_at >= ${from} GROUP BY reason ORDER BY count(*) DESC`,
    db`SELECT phone, count(*) FILTER (WHERE success)::int AS sent, array_agg(DISTINCT reason) AS reasons
       FROM sms_log WHERE sent_at >= ${from} GROUP BY phone ORDER BY count(*) DESC LIMIT 25`,
    db`SELECT sent_at, reason, phone, success, error FROM sms_log ORDER BY sent_at DESC LIMIT 50`,
    db`SELECT name, phone FROM users WHERE phone IS NOT NULL AND phone <> ''`,
  ]);
  const nameOf = new Map();
  for (const u of names) { const d = digits(u.phone); if (d && !nameOf.has(d)) nameOf.set(d, u.name); }
  const who = (p) => nameOf.get(p) || (p ? `(${p.slice(0, 3)}) ${p.slice(3, 6)}-${p.slice(6)}` : 'unknown');
  return {
    from,
    total: byReason.reduce((n, r) => n + r.sent, 0),
    failed: byReason.reduce((n, r) => n + r.failed, 0),
    byReason,
    byRecipient: byPhone.map(r => ({ who: who(r.phone), sent: r.sent, reasons: r.reasons })),
    recent: recent.map(r => ({ at: r.sent_at, reason: r.reason, who: who(r.phone), success: r.success, error: r.error })),
  };
}
