// pm-review.mjs — Property Management · AI lease review (phase 4): start a review of ONE lease, read
// its progress and proposals, and approve / edit / reject what it proposes.
//
// Exec / IT only, same gate as pm.mjs (pmLevelFresh: role re-read on every request, fails closed).
// A review costs money, so:
//   - it is OFF until env PM_REVIEW_ENABLED=true (everything else here works without it);
//   - `start` takes one lease and needs confirm: true after the caller has seen the estimate;
//   - there is no action that starts more than one, and at most MAX_ACTIVE_RUNS run at a time;
//   - a run whose estimate is over RUN_COST_CEILING_USD is refused (pm-lib/review-config.mjs).
// Nothing a review proposes touches a lease, a date or an alert until a person approves it here, and
// an approval is written by pm.mjs's own `save` (validation + pm_history), never directly.
//
//   POST { action: 'get', lease_id }
//        → { enabled, run, runs, proposals, groups, documents, estimate, blocked, limits }
//          run = the latest review (or null); proposals = those of the latest FINISHED review, each with
//          label, group, current (what the record holds), differs, manual, bulk_safe, bulk_reason, document_name
//   POST { action: 'status', lease_id }                → { run }                       (cheap; for polling)
//   POST { action: 'start', lease_id, confirm: true }  → { run }   409 if one is already queued or running
//   POST { action: 'approve', id }                     → { proposal, unchanged, recomputed }
//   POST { action: 'edit', id, value }                 → { proposal, unchanged, recomputed }
//          value = a string / number for a single field, { start_date, end_date, monthly_amount, kind, option_number }
//          for a rent period, { option_number, term_months, notice_start, notice_end, notice_method, rent_terms } for an option
//   POST { action: 'reject', id }                      → { proposal }
//   POST { action: 'approveAll', lease_id, run_id }    → { approved, failed, left_for_you, remaining }
//          only text terms with the quote found on the cited page and high confidence; never dates, rent, money or options
import { sql } from './_shared/db.mjs';
import { requireActiveUser } from './auth-lib/require-user.js';
import { ensureTables } from './pm-lib/schema.mjs';
import { pmLevelFresh } from './pm-lib/access.mjs';
import { save, readLease } from './pm.mjs';
import { reviewStore } from './pm-lib/review-store.mjs';
import { decideProposal, approveAll, decorate } from './pm-lib/review-actions.mjs';
import { isPdf } from './pm-lib/review-plan.mjs';
import { GROUPS } from './pm-lib/review-fields.mjs';
import { estimateCost, guardReason, PM_REVIEW_MODEL, RUN_COST_CEILING_USD, MAX_ACTIVE_RUNS, MAX_PAGES_PER_RUN } from './pm-lib/review-config.mjs';

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
const enabled = () => process.env.PM_REVIEW_ENABLED === 'true';
const NOT_ON = 'AI review is not switched on yet.';

export default async (request) => {
  if (request.method !== 'POST') return json(405, { error: 'method' });
  const db = sql();
  const authed = await requireActiveUser({ headers: Object.fromEntries(request.headers.entries()) }, db);
  if (!authed) return json(401, { error: 'unauthorized' });
  let level;
  try { level = await pmLevelFresh(db, authed); }
  catch (e) { console.error('[pm-review] access check failed', e?.message || e); return json(503, { error: 'Property Management is unavailable right now. Try again in a minute.' }); }
  if (!level) return json(403, { error: 'forbidden' });
  let body; try { body = await request.json(); } catch { return json(400, { error: 'bad json' }); }
  const by = { id: String(authed.sub), name: authed.name || authed.username || '' };

  try {
    await ensureTables(db);
    const store = reviewStore(db);
    const deps = { store, by, save: (entity, input) => save(db, by, entity, input), readRecord: (leaseId) => readLease(db, leaseId) };
    const done = (r) => json(r.status, r.body);

    switch (body?.action) {
      case 'approve':    return done(await decideProposal(deps, { id: body.id, decision: 'approve' }));
      case 'edit':       return done(await decideProposal(deps, { id: body.id, decision: 'edit', value: body.value }));
      case 'reject':     return done(await decideProposal(deps, { id: body.id, decision: 'reject' }));
      case 'approveAll': return done(await approveAll(deps, { lease_id: body.lease_id, run_id: body.run_id }));
      case 'get': case 'status': case 'start': break;
      default: return json(400, { error: 'unknown action' });
    }

    const lease = await store.getLease(body.lease_id);
    if (!lease) return json(404, { error: 'not found' });
    await store.failStale();

    if (body.action === 'status') return json(200, { ok: true, run: (await store.runsFor(lease.id, 1))[0] || null });

    const documents = (await store.listDocuments(lease.id)).map(d => ({ id: d.id, name: d.name, size: Number(d.size) || 0, pages: Number(d.pages) || null, is_pdf: isPdf(d) }));
    const estimate = estimateCost(documents.filter(d => d.is_pdf));
    const blocked = guardReason(estimate);

    if (body.action === 'get') {
      const runs = await store.runsFor(lease.id, 5);
      const finished = runs.find(r => r.status === 'done') || null;
      const record = finished ? await readLease(db, lease.id) : null;
      return json(200, {
        ok: true, enabled: enabled(), run: runs[0] || null, runs, shown_run_id: finished?.id ?? null,
        proposals: finished && record ? decorate(await store.proposalsFor(finished.id), record) : [],
        groups: GROUPS, documents, estimate, blocked,
        limits: { ceiling_usd: RUN_COST_CEILING_USD, max_pages: MAX_PAGES_PER_RUN, model: PM_REVIEW_MODEL },
      });
    }

    // start
    if (!enabled()) return json(400, { error: NOT_ON });
    if (blocked) return json(400, { error: blocked });
    if (body.confirm !== true) return json(400, { error: 'Confirm the cost before starting.', estimate });
    const latest = (await store.runsFor(lease.id, 1))[0];
    if (latest && ['queued', 'running'].includes(latest.status)) return json(409, { error: 'A review of this lease is already running.' });
    if ((await store.activeCount()) >= MAX_ACTIVE_RUNS) return json(409, { error: `${MAX_ACTIVE_RUNS} reviews are already running. Wait for one to finish, then start this one.` });
    let run;
    try { run = await store.createRun(lease.id, by, PM_REVIEW_MODEL, estimate); }
    catch (e) { if (e?.code === '23505') return json(409, { error: 'A review of this lease is already running.' }); throw e; }
    await store.history(by, lease.id, run.id, 'start', null, { run_id: run.id, documents: estimate.documents, pages: estimate.pages, estimated_usd: estimate.usd, model: PM_REVIEW_MODEL });

    // Hand the run to the 15-minute background function, with the caller's own sign-in so it can
    // repeat the access check before anything is sent (same pattern as office-clock-review.mjs).
    const headers = { 'Content-Type': 'application/json' };
    for (const h of ['authorization', 'cookie']) { const v = request.headers.get(h); if (v) headers[h] = v; }
    let started = false;
    try {
      const res = await fetch(new URL('/.netlify/functions/pm-review-background', request.url), { method: 'POST', headers, body: JSON.stringify({ run_id: run.id }) });
      started = res.status === 202 || res.ok;
    } catch (e) { console.error('[pm-review] could not start the background run', e?.message || e); }
    if (!started) {
      const error = 'The review could not be started. Nothing was sent and nothing was charged. Try again.';
      await store.finish(run.id, { status: 'failed', error });
      return json(502, { error });
    }
    return json(200, { ok: true, run });
  } catch (e) {
    console.error('[pm-review]', body?.action, e?.message || e);
    return json(500, { error: 'server error' });
  }
};
