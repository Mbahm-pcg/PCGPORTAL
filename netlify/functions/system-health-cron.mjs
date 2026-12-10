// netlify/functions/system-health-cron.mjs
// Every 30 min: classify all FEEDS by blob freshness, diff vs the previous
// snapshot, push+email critical transitions (6h re-alert guard), and persist.
import https from 'node:https';
import { getStore } from '@netlify/blobs';
import webpush from 'web-push';
import { sql } from './_shared/db.mjs';
import { buildSnapshot, diffForAlerts, FEEDS, probeDatabase } from '../../src/system-health.mjs';
import { recipients } from './system-health-lib/recipients.mjs';
import { sendSms } from './_shared/channels.mjs';

export const config = { schedule: '*/30 * * * *' };

const SNAPSHOT_KEY = 'pcg_system_health_v1';
const ALERTS_KEY = 'pcg_system_health_alerts_v1';
const BEATS_KEY = 'pcg_system_health_beats_v1';
const REALERT_MS = 6 * 60 * 60 * 1000;
const RECIPIENTS_CACHE_KEY = 'pcg_system_health_recipients_cache_v1'; // last good { pushIds, emails, phones }

function healthStore() {
  return getStore({ name: 'pcg-portal', consistency: 'strong', siteID: process.env.PCG_SITE_ID, token: process.env.PCG_AUTH_TOKEN });
}

// ── recipient lookup: see system-health-lib/recipients.mjs (re-exported here so
// system-health-diag.mjs's existing import keeps working) ──
export { recipients };

// ── email via Resend (copied from deal-alerts-cron.mjs:52-64) ──
function sendEmail(to, subject, html) {
  return new Promise((resolve) => {
    const key = process.env.RESEND_API_KEY;
    if (!key || !to.length) return resolve(false);
    const payload = JSON.stringify({ from: process.env.NOTIFY_FROM || 'PCG Portal <noreply@pcgops.com>', to, subject, html });
    const req = https.request({ hostname: 'api.resend.com', path: '/emails', method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}`, 'Content-Length': Buffer.byteLength(payload) },
    }, (res) => { res.on('data', () => {}); res.on('end', () => resolve(res.statusCode < 300)); });
    req.on('error', () => resolve(false)); req.write(payload); req.end();
  });
}

// ── web push (copied from deal-alerts-cron.mjs:89-102) ──
async function sendPush(pushIds, title, body, tag) {
  if (!pushIds.length) return { sent: 0 };
  const vpub = process.env.VAPID_PUBLIC_KEY, vpriv = process.env.VAPID_PRIVATE_KEY;
  if (!vpub || !vpriv) return { sent: 0 };
  const store = healthStore();
  const w = await store.get('pcg_push_subscriptions_v1', { type: 'json' });
  const subs = (w && w.data) ? w.data : {};
  webpush.setVapidDetails(process.env.VAPID_SUBJECT || `mailto:${process.env.VAPID_EMAIL || 'noreply@pcgops.com'}`, vpub, vpriv);
  const payload = JSON.stringify({ title, body: body || '', icon: '/apple-touch-icon.png', url: '/', tag: tag || undefined });
  let sent = 0;
  for (const uid of pushIds) for (const sub of (subs[String(uid)] || [])) {
    try { await webpush.sendNotification(sub, payload); sent++; } catch { /* expired sub, ignore */ }
  }
  return { sent };
}

export default async (request) => {
  const nowMs = Date.now();
  const store = healthStore();

  // Only monitor operational stores. A non-operational store (Temp Closed / Remodel /
  // Coming Soon) stops receiving fresh writes but keeps its old blobs, so it would be
  // falsely flagged STALE/DOWN. Read current statuses from pcg_stores_v1 (written by the
  // portal's Locations editor) and whitelist status === 'Open'. If the blob is missing,
  // openPcs stays null → no filtering (fail-open: better to over-report than silently hide
  // a real store's staleness).
  let openPcs = null;
  try {
    const raw = await store.get('pcg_stores_v1', { type: 'json' });
    const list = (raw && raw.data) ? raw.data : null;
    if (Array.isArray(list)) openPcs = new Set(list.filter(s => s && s.status === 'Open').map(s => String(s.pc)));
  } catch { openPcs = null; }
  const keepOpen = (pcs) => (openPcs ? pcs.filter(pc => openPcs.has(pc)) : pcs);

  // Discover active store pcs from the per-store labor blobs (no hardcoded list).
  let activePcs = [];
  try {
    const { blobs } = await store.list({ prefix: 'pcg_labor_store_' });
    activePcs = keepOpen(blobs.map(b => b.key.replace('pcg_labor_store_', '')));
  } catch { activePcs = []; }

  // Scope each per-store feed to the operational stores that actually have THAT feed's blob
  // (closed/remodel/coming-soon stores, and stores with no P&L blob, are excluded).
  const activePcsByKey = {};
  for (const f of FEEDS) {
    if (!f.perStore) continue;
    try {
      const { blobs } = await store.list({ prefix: f.blobKey });
      activePcsByKey[f.key] = keepOpen(blobs.map(b => b.key.slice(f.blobKey.length)));
    } catch { activePcsByKey[f.key] = []; }
  }

  // Injected reader: returns savedAt epoch ms or null (missing/error).
  const readSavedAt = async (key) => {
    try {
      const raw = await store.get(key, { type: 'json' });
      if (!raw || !raw.savedAt) return null;
      const ms = Date.parse(raw.savedAt);
      return Number.isFinite(ms) ? ms : null;
    } catch { return null; }
  };

  // Heartbeats (best-effort enrichment).
  let beats = {};
  try { const raw = await store.get(BEATS_KEY, { type: 'json' }); beats = (raw && raw.data) ? raw.data : {}; } catch {}

  // Previous snapshot for diffing.
  let prev = null;
  try { const raw = await store.get(SNAPSHOT_KEY, { type: 'json' }); prev = (raw && raw.data) ? raw.data : null; } catch {}

  // v22.20: also check the database itself answers (an outage stopped every sign-in).
  const snapshot = await buildSnapshot({ readSavedAt, activePcs, activePcsByKey, nowMs, beats, dbProbe: () => probeDatabase(() => sql()`SELECT 1`) });

  // Alert log { lastAlerted:{key:ms}, events:[...] }.
  let log = { lastAlerted: {}, events: [] };
  try { const raw = await store.get(ALERTS_KEY, { type: 'json' }); if (raw && raw.data) log = { lastAlerted: raw.data.lastAlerted || {}, events: raw.data.events || [] }; } catch {}

  // Transitions to alert on: critical status changes...
  const transitions = diffForAlerts(prev, snapshot).filter(t => t.critical);
  const alertKeys = new Map(transitions.map(t => [t.key, t]));
  // ...plus still-not-OK critical feeds whose last alert is older than the guard.
  for (const f of snapshot.feeds) {
    if (f.critical && f.status !== 'OK' && !alertKeys.has(f.key)) {
      const last = log.lastAlerted[f.key] || 0;
      if (nowMs - last >= REALERT_MS) alertKeys.set(f.key, { key: f.key, from: f.status, to: f.status, critical: true });
    }
  }

  // Recipients are looked up EVERY run (not only when alerting) so the saved copy
  // below is always fresh for the first database outage (v22.20).
  const dbUp = snapshot.feeds.find(f => f.key === 'database')?.status === 'OK';
  let alerted = 0;
  {
    let pushIds = [], emails = [], phones = [], recipientsOk = false;
    try {
      if (!dbUp) throw new Error('database down'); // straight to the saved list, no slow retries
      const db = sql();
      ({ pushIds, emails } = await recipients(db));
      const ids = pushIds.map(Number).filter(Number.isInteger);
      if (ids.length) phones = (await db`SELECT phone FROM users WHERE id = ANY(${ids}) AND phone IS NOT NULL`).map(r => r.phone);
      recipientsOk = true;
      // Keep the last good list so a DATABASE outage — the one alert that can't look
      // recipients up — still reaches people (v22.20).
      try { await store.setJSON(RECIPIENTS_CACHE_KEY, { savedAt: new Date().toISOString(), data: { pushIds, emails, phones } }); } catch {}
    } catch (e) {
      // DB unavailable: fall back to the last saved recipient list (v22.20). Only if
      // there's none do we skip notifications and leave the re-alert guard unarmed
      // (below) so the next run re-attempts once the DB recovers.
      try {
        const raw = await store.get(RECIPIENTS_CACHE_KEY, { type: 'json' });
        const c = raw && raw.data;
        if (c && (c.emails?.length || c.phones?.length || c.pushIds?.length)) {
          ({ pushIds = [], emails = [], phones = [] } = c);
          recipientsOk = true;
        }
      } catch {}
    }
    for (const t of alertKeys.values()) { // empty when there's nothing to alert
      const feed = snapshot.feeds.find(f => f.key === t.key) || {};
      const recovered = t.to === 'OK';
      const title = recovered ? `✅ System Health: ${feed.label} recovered` : `⚠️ System Health: ${feed.label} ${t.to}`;
      const detail = feed.error ? ` — ${feed.error}` : '';
      const body = t.key === 'database'
        ? (recovered ? 'The database is answering again — sign-in works.' : `The database isn't answering${detail}. New sign-ins will fail until it's back. Check the Neon dashboard (status, billing, usage).`)
        : (recovered ? `${feed.label} is OK again.` : `${feed.label} is ${t.to}${detail}.`);
      if (recipientsOk) {
        try { await sendPush(pushIds, title, body, 'system_health'); } catch {}
        try { await sendEmail(emails, title, `<p>${body}</p><p>As of ${new Date(nowMs).toISOString()}.</p>`); } catch {}
        // Database alerts also go by text: nobody can sign in to see them in the portal.
        if (t.key === 'database' && phones.length) { try { await sendSms(phones, `PCG Portal: ${title.replace(/^\S+\s/, '')}. ${body}`, { reason: 'System health: database down' }); } catch {} }
        log.lastAlerted[t.key] = recovered ? 0 : nowMs; // arm guard only when recipients were reachable
        log.events.unshift({ key: t.key, from: t.from, to: t.to, at: new Date(nowMs).toISOString(), delivered: true });
        alerted++;
      } else {
        // Recipients unavailable: do NOT arm the guard, so the next run re-alerts. Record the miss.
        log.events.unshift({ key: t.key, from: t.from, to: t.to, at: new Date(nowMs).toISOString(), delivered: false });
      }
    }
    log.events = log.events.slice(0, 200);
  }

  // Persist snapshot + alert log (alerting failures never block these writes).
  await store.setJSON(SNAPSHOT_KEY, { savedAt: new Date().toISOString(), data: snapshot });
  await store.setJSON(ALERTS_KEY, { savedAt: new Date().toISOString(), data: log });

  return new Response(JSON.stringify({ ok: true, overall: snapshot.overall, alerted }), {
    status: 200, headers: { 'Content-Type': 'application/json' },
  });
};
