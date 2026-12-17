// joy-cron-background.mjs — hourly refresh of the Joy in Childhood leaderboard (v22.75).
// See joy-lib/run.mjs. Background (15 min) because a first run backfills the whole campaign.
import { runJoy } from './joy-lib/run.mjs';

// v24.00 (user, 2026-12-17): schedule removed — the Joy campaign is over. The data blob
// pcg_joy_daily_v1 is kept; re-add `export const config = { schedule: '7 * * * *' };` to restart.

export default async () => {
  try { await runJoy(); } catch (e) { console.error('[joy-cron]', e.message); }
  return new Response('ok');
};
