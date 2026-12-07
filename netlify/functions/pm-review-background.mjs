// pm-review-background.mjs — Property Management · AI lease review: runs ONE queued review.
// A background function ("-background": Netlify answers 202 at once and gives it 15 minutes).
//
//   POST { run_id }   with the caller's portal sign-in (pm-review.mjs `start` forwards it)
//
// This URL can be reached directly, so it repeats every check itself and fails closed:
//   - an active portal session AND Property Management access (exec / IT, role re-read now);
//   - env PM_REVIEW_ENABLED=true;
//   - the run must be waiting ('queued'). It is claimed in one UPDATE, so a run starts once, and only
//     runs that pm-review.mjs created (after its cost guard and confirmation) can start at all.
// The work itself is pm-lib/review-run.mjs. Whatever happens, the run ends 'done' or 'failed' with a
// plain reason; if this function is killed mid-way, pm-lib/review-config.mjs staleReason fails it later.
import { getStore } from '@netlify/blobs';
import { sql } from './_shared/db.mjs';
import { requireActiveUser } from './auth-lib/require-user.js';
import { ensureTables } from './pm-lib/schema.mjs';
import { pmLevelFresh } from './pm-lib/access.mjs';
import { reviewStore, documentBlobs } from './pm-lib/review-store.mjs';
import { runReview } from './pm-lib/review-run.mjs';
import { makeClaudeClient, readableApiError } from './pm-lib/review-claude.mjs';
import { inspectPdf, splitPdf } from './pm-lib/review-pdf.mjs';

const answer = (status) => new Response(null, { status });

export default async (request) => {
  if (request.method !== 'POST') return answer(405);
  const db = sql();
  const authed = await requireActiveUser({ headers: Object.fromEntries(request.headers.entries()) }, db);
  if (!authed) return answer(401);
  let level;
  try { level = await pmLevelFresh(db, authed); }
  catch (e) { console.error('[pm-review-bg] access check failed', e?.message || e); return answer(503); }
  if (!level) return answer(403);
  if (process.env.PM_REVIEW_ENABLED !== 'true') return answer(403);
  let body; try { body = await request.json(); } catch { return answer(400); }

  let store, run = null;
  try {
    await ensureTables(db);
    store = reviewStore(db);
    run = await store.claimRun(body?.run_id);
    if (!run) return answer(409);
    const result = await runReview({
      runId: run.id, store,
      blobs: documentBlobs(getStore({ name: 'pcg-property', consistency: 'strong', siteID: process.env.PCG_SITE_ID, token: process.env.PCG_AUTH_TOKEN })),
      claude: makeClaudeClient(),
      pdf: { inspect: inspectPdf, split: splitPdf },
      readable: readableApiError,
      log: (...a) => console.error('[pm-review-bg]', run.id, ...a),
    });
    console.log('[pm-review-bg]', run.id, result.status, result.error || `${result.proposals} proposals`);
  } catch (e) {
    console.error('[pm-review-bg]', run?.id, e?.message || e);
    if (store && run) { try { await store.finish(run.id, { status: 'failed', error: readableApiError(e) }); } catch { /* the staleness rule will close it */ } }
  }
  return answer(202);
};
