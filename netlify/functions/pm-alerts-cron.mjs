// pm-alerts-cron.mjs — Property Management critical-date alerts. Daily at 12:15 UTC (8:15am ET in
// summer, 7:15am in winter); on Mondays the same run also sends the weekly digest.
//
// Everything it does is in pm-lib/alerts-run.mjs (the rules: pm-lib/alerts.mjs). Mode is env
// PM_ALERTS_LIVE: unset = log-only (sends nothing), "shadow" = everything to PM_ALERTS_SHADOW_EMAIL
// only, "true" = real. Safe to deploy with it unset. Nothing is sent in any mode until the default
// owners are picked in Property Management › Alert settings.
//
// A scheduled function can't be called over HTTP. To see what it would send, use
// Property Management › Alert settings › Preview (pm.mjs `alertPreview`, exec / IT only).
import { getStore } from '@netlify/blobs';
import { sql } from './_shared/db.mjs';
import { sendHtmlEmail, sendPush, sendSms } from './_shared/channels.mjs';
import { bell } from './_shared/form-approval.mjs';
import { runAlerts } from './pm-lib/alerts-run.mjs';

export const config = { schedule: '15 12 * * *' };

export default async () => {
  try {
    const blobStore = getStore({ name: 'pcg-portal', siteID: process.env.PCG_SITE_ID, token: process.env.PCG_AUTH_TOKEN });
    const result = await runAlerts({ db: sql(), channels: { sendHtmlEmail, sendPush, sendSms, bell }, blobStore });
    console.log('[pm-alerts] done', JSON.stringify(result));
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  } catch (e) {
    console.error('[pm-alerts] failed:', e?.message || e);
    return new Response(JSON.stringify({ ok: false }), { status: 500 });
  }
};
