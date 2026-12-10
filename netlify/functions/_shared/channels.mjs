// netlify/functions/_shared/channels.mjs
// Best-effort delivery helpers (SMS via Textbelt, email via Resend, web push via VAPID).
// Same patterns as pulse-notify.mjs / system-health-cron.mjs. None of these ever throw,
// so one failing channel can't block the others.
import https from 'node:https';
import webpush from 'web-push';
import { logTexts } from './sms-log.mjs';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// v23.27: opts { replyWebhookUrl, webhookData } — Textbelt posts the person's reply to that address
// (textbelt-reply.mjs), with webhookData (max 100 chars) to tell which question it answers.
// v23.77: opts.reason — short label saved with every text in sms_log (_shared/sms-log.mjs) so
// Admin · Data shows where the texts go. Always pass one.
export async function sendSms(numbers, message, opts = {}) {
  const KEY = process.env.TEXTBELT_API_KEY;
  const list = (Array.isArray(numbers) ? numbers : [numbers]).filter(Boolean);
  if (!KEY || !list.length) return { sent: 0, results: [] };
  const results = [];
  for (const number of list) {
    let cleaned = String(number).replace(/\D/g, '');
    if (cleaned.length === 10) cleaned = '1' + cleaned;
    const phone = '+' + cleaned;
    const params = { phone, message, key: KEY };
    if (opts.replyWebhookUrl) params.replyWebhookUrl = opts.replyWebhookUrl;
    if (opts.webhookData) params.webhookData = String(opts.webhookData).slice(0, 100);
    const postData = new URLSearchParams(params).toString();
    const r = await new Promise((resolve) => {
      const req = https.request(
        { hostname: 'textbelt.com', port: 443, path: '/text', method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(postData) } },
        (res) => { let raw = ''; res.on('data', d => raw += d); res.on('end', () => { let j = {}; try { j = JSON.parse(raw); } catch {} resolve({ number: phone, success: !!j.success, error: j.error, textId: j.textId || null }); }); });
      req.on('error', (e) => resolve({ number: phone, success: false, error: e.message }));
      req.write(postData); req.end();
    });
    results.push(r);
  }
  await logTexts(opts.reason, results);
  return { sent: results.filter(r => r.success).length, results };
}

// Same as sendEmail but with ready-made HTML (caller escapes its own content).
export function sendHtmlEmail(to, subject, html) {
  return new Promise((resolve) => {
    const key = process.env.RESEND_API_KEY;
    const list = (to || []).filter(Boolean);
    if (!key || !list.length) return resolve(false);
    const payload = JSON.stringify({ from: process.env.NOTIFY_FROM || 'PCG Portal <noreply@pcgops.com>', to: list, subject, html });
    const req = https.request({ hostname: 'api.resend.com', path: '/emails', method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}`, 'Content-Length': Buffer.byteLength(payload) },
    }, (res) => { res.on('data', () => {}); res.on('end', () => resolve(res.statusCode < 300)); });
    req.on('error', () => resolve(false)); req.write(payload); req.end();
  });
}

// Same as sendHtmlEmail, but resolves { ok, id } — Resend's email id, which its delivered /
// bounced / opened webhook events carry (resend-webhook.mjs). v22.91
export function sendHtmlEmailTracked(to, subject, html) {
  return new Promise((resolve) => {
    const key = process.env.RESEND_API_KEY;
    const list = (to || []).filter(Boolean);
    if (!key || !list.length) return resolve({ ok: false, id: null });
    const payload = JSON.stringify({ from: process.env.NOTIFY_FROM || 'PCG Portal <noreply@pcgops.com>', to: list, subject, html });
    const req = https.request({ hostname: 'api.resend.com', path: '/emails', method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}`, 'Content-Length': Buffer.byteLength(payload) },
    }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => { let id = null; try { id = JSON.parse(body).id || null; } catch {} resolve({ ok: res.statusCode < 300, id }); });
    });
    req.on('error', () => resolve({ ok: false, id: null })); req.write(payload); req.end();
  });
}

export function sendEmail(to, subject, text) {
  return new Promise((resolve) => {
    const key = process.env.RESEND_API_KEY;
    const list = (to || []).filter(Boolean);
    if (!key || !list.length) return resolve(false);
    const payload = JSON.stringify({
      from: process.env.NOTIFY_FROM || 'PCG Portal <noreply@pcgops.com>',
      to: list, subject, html: `<p>${esc(text)}</p>`,
    });
    const req = https.request({ hostname: 'api.resend.com', path: '/emails', method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}`, 'Content-Length': Buffer.byteLength(payload) },
    }, (res) => { res.on('data', () => {}); res.on('end', () => resolve(res.statusCode < 300)); });
    req.on('error', () => resolve(false)); req.write(payload); req.end();
  });
}

// v23.22: optional url — where tapping the notification opens (a path on the portal); home by default.
export async function sendPush(blobStore, userIds, title, body, tag, url) {
  try {
    if (!userIds.length) return { sent: 0 };
    const vpub = process.env.VAPID_PUBLIC_KEY, vpriv = process.env.VAPID_PRIVATE_KEY;
    if (!vpub || !vpriv) return { sent: 0 };
    const w = await blobStore.get('pcg_push_subscriptions_v1', { type: 'json' });
    const subs = (w && w.data) ? w.data : {};
    webpush.setVapidDetails(process.env.VAPID_SUBJECT || `mailto:${process.env.VAPID_EMAIL || 'noreply@pcgops.com'}`, vpub, vpriv);
    const payload = JSON.stringify({ title, body: body || '', icon: '/apple-touch-icon.png', url: (typeof url === 'string' && url.startsWith('/')) ? url : '/', tag: tag || undefined });
    let sent = 0;
    for (const uid of userIds) for (const sub of (subs[String(uid)] || [])) {
      try { await webpush.sendNotification(sub, payload); sent++; } catch { /* expired subscription */ }
    }
    return { sent };
  } catch { return { sent: 0 }; }
}
