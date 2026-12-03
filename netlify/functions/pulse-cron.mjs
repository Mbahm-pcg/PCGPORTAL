// PCG Portal — Scheduled cron entry for Pulse notifications — always 10 PM America/New_York.
// Netlify cron is UTC-only, so 10 PM ET is 02:00 UTC in summer (EDT) and 03:00 UTC in winter
// (EST). We schedule BOTH and let only the run whose New York wall-clock hour is 22 through,
// so exactly one send per night all year, with no change needed at a daylight-saving switch.
// (v23.49, 2026-12-03: moved from 9 PM — every store but the 24-hour one closes 8-9 PM, so
// 10 PM reports the full day.) Invokes pulse-notify in SCHEDULED mode via x-pcg-invocation,
// so it still honors its dedup + disabled-config checks (isManual=false).
import pulseNotify from './pulse-notify.mjs';

export const config = { schedule: '0 2,3 * * *' };

const SEND_HOUR_ET = 22;

function nyHour(d = new Date()) {
  const h = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', hourCycle: 'h23' }).format(d);
  return Number(h);
}

export default async (request, context) => {
  const hour = nyHour();
  console.log('Pulse cron triggered at', new Date().toISOString(), '— New York hour', hour);
  if (hour !== SEND_HOUR_ET) {
    console.log(`Not ${SEND_HOUR_ET}:00 in New York (daylight-saving twin of the real run) — skipping.`);
    return;
  }
  return pulseNotify(
    new Request('https://pcg.internal/pulse-notify', {
      method: 'POST',
      headers: { 'x-pcg-invocation': 'scheduled', 'x-pcg-cron-secret': process.env.PCG_AUTH_TOKEN || '' },
    }),
    context,
  );
};
