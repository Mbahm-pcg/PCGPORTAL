// pulse-history.mjs — Pulse sales history for the Compare section of the Pulse page.
//
//   POST { action: 'compare', mode, pc? }
//     mode  wtd | mtd | qtd | ytd | lastWeek | lastMonth | lastQuarter   (src/pulse-history.mjs)
//     pc    one store only (it must be one the caller may see)
//   → { ready, through, ranges, totals, stores, filledFrom, partial }
//     ready false = no history on file yet. partial = the history does not reach back as far as this
//     comparison needs yet (the backfill is still running): filledFrom is the earliest day on file.
//
// Signed in only, and scoped on the server the same way the Pulse page is: exec / IT / office staff /
// auditor see every store, a DM or Director their districts, a manager their own store.
import { sql } from './_shared/db.mjs';
import { requireActiveUser, claimDistricts } from './auth-lib/require-user.js';
import { todayET } from './_shared/store-status.mjs';
import { ensureTables, allStores } from './pulse-history-lib/store.mjs';
import { compareRanges, rangeSpan, comparePeriods, historyScope, COMPARE_MODES } from '../../src/pulse-history.mjs';

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

export default async (request) => {
  if (request.method !== 'POST') return json(405, { error: 'method' });
  const db = sql();
  const claims = await requireActiveUser({ headers: Object.fromEntries(request.headers.entries()) }, db);
  if (!claims) return json(401, { error: 'unauthorized' });
  let body; try { body = await request.json(); } catch { return json(400, { error: 'bad json' }); }
  if (body?.action !== 'compare') return json(400, { error: 'unknown action' });
  if (!COMPARE_MODES.includes(body.mode)) return json(400, { error: 'unknown mode' });

  try {
    const stores = await allStores();
    let scope = historyScope(claims, stores, claimDistricts(claims));
    if (!scope) return json(403, { error: 'forbidden' });
    if (body.pc != null) {
      const pc = String(body.pc);
      if (!scope.includes(pc)) return json(403, { error: 'forbidden' });
      scope = [pc];
    }
    await ensureTables(db);
    const [edge] = await db.query(`SELECT max(bus_dt) FILTER (WHERE has_data AND bus_dt < $1::date)::text AS through, min(bus_dt)::text AS earliest FROM pulse_daily_sales`, [todayET()]);
    if (!edge?.through) return json(200, { ok: true, ready: false });

    const ranges = compareRanges(body.mode, edge.through), span = rangeSpan(ranges);
    const R = (k) => (ranges[k] ? [ranges[k].start, ranges[k].end] : ['0001-01-01', '0001-01-01']);
    const sums = await db.query(`
      SELECT pc,
        coalesce(sum(net_sales) FILTER (WHERE bus_dt BETWEEN $2::date AND $3::date), 0)::float8 AS cur_net,   coalesce(sum(guests) FILTER (WHERE bus_dt BETWEEN $2::date AND $3::date), 0)::float8 AS cur_g,
        coalesce(sum(net_sales) FILTER (WHERE bus_dt BETWEEN $4::date AND $5::date), 0)::float8 AS prior_net, coalesce(sum(guests) FILTER (WHERE bus_dt BETWEEN $4::date AND $5::date), 0)::float8 AS prior_g,
        coalesce(sum(net_sales) FILTER (WHERE bus_dt BETWEEN $6::date AND $7::date), 0)::float8 AS ly_net,    coalesce(sum(guests) FILTER (WHERE bus_dt BETWEEN $6::date AND $7::date), 0)::float8 AS ly_g
      FROM pulse_daily_sales WHERE has_data AND pc = ANY($1::text[]) AND bus_dt BETWEEN $8::date AND $9::date GROUP BY pc`,
      [scope, ...R('cur'), ...R('prior'), ...R('ly'), span.start, span.end]);
    // One summed row per store per period, dated at the period's first day, so the tested comparison does the rest.
    const rows = sums.flatMap(s => ['cur', 'prior', 'ly'].filter(k => ranges[k]).map(k => ({ pc: s.pc, d: ranges[k].start, net: s[`${k}_net`], guests: s[`${k}_g`] })));
    const result = comparePeriods(rows, ranges, stores.filter(s => scope.includes(s.pc)));
    return json(200, { ok: true, ready: true, through: edge.through, ranges, ...result, filledFrom: edge.earliest, partial: !!edge.earliest && edge.earliest > span.start });
  } catch (e) {
    console.error('[pulse-history]', e?.message || e);
    return json(500, { error: 'Sales history is unavailable right now. Try again in a minute.' });
  }
};
