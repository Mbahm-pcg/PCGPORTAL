// crew-schedule-clash-cron.mjs — every 2 hours, 7am–9pm ET (v23.42): crew members on the posted schedule
// during time off their manager already approved → tell the manager (then the DM). Off / Test / Live is
// the switch in Tools · Crew Time Off. See _shared/crew-schedule-clash.mjs.
import { sql } from './_shared/db.mjs';
import { runClashCheck } from './_shared/crew-schedule-clash.mjs';

export const config = { schedule: '5 * * * *' };

export default async () => {
  const h = Number(new Date().toLocaleString('en-US', { timeZone: 'America/New_York', hour: 'numeric', hourCycle: 'h23' }));
  if (h < 7 || h > 21 || h % 2 === 0) return new Response('outside hours'); // 7, 9, 11 … 9pm ET
  try {
    const r = await runClashCheck(sql());
    console.log('[crew-schedule-clash-cron]', JSON.stringify({ mode: r.mode, requests: r.requests, stores: r.stores, clashes: r.clashes.length, alerts: r.alerts, errors: r.errors }));
    return new Response(JSON.stringify(r), { headers: { 'Content-Type': 'application/json' } });
  } catch (e) {
    console.error('[crew-schedule-clash-cron]', e.message);
    return new Response('error', { status: 500 });
  }
};
