// @ts-check
// Property Management · AI lease review: the model, its limits, its prices, and the cost guard.
// Pure: no I/O. Everything that decides what a review may cost lives in this one file.
//
// Where the numbers come from (checked 2026-12-06 against the claude-api skill bundled with Claude Code,
// models table cached 2026-11-03):
//   model id, context window, output cap, prices .... "Current Models" table
//   PDF input limits (32 MB per request, 600 pages) . "Document & File Input"
//   cache prices (read $0.20 / MTok, write 1.25x) ... "Prompt Caching" economics
//   TOKENS_PER_PAGE is NOT from the skill (it gives no per-page figure). It is a deliberately high
//   planning number; replace it with what the first real runs report (pm_review_runs.usage / summary.pages).

/** The one place the model is named. The most capable widely released Claude model. */
export const PM_REVIEW_MODEL = 'claude-fable-5-2';
/** Ceiling on what one request may write back (thinking included). Streaming is required at this size. */
export const PM_REVIEW_MAX_OUTPUT_TOKENS = 64000;
/** Thinking depth. Thinking is always on for this model; effort is the only control. */
export const PM_REVIEW_EFFORT = 'high';
/**
 * If the model's safety check declines a request, let the API answer with its default fallback model
 * instead of failing the run. null = off (a declined request then fails the run with a plain reason).
 */
export const PM_REVIEW_FALLBACKS = 'default';
export const PM_REVIEW_FALLBACK_BETA = 'server-side-fallback-2026-07-01';

/** Dollars per million tokens. A fallback model answers at its own price, so those are listed too. */
export const PRICING = {
  'claude-fable-5-2': { input: 8, output: 40, cacheRead: 0.2, cacheWrite: 10 },
  'claude-opus-5-5':  { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  'claude-opus-5':    { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  'claude-opus-4-8':  { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
};

// ── API limits, with room to spare ──────────────────────────────────────────────────────────────
export const API_MAX_REQUEST_BYTES = 32 * 1024 * 1024; // whole request, after base64
export const API_MAX_PDF_PAGES = 600;
/** PDF bytes we put in one request. base64 adds a third: 20 MB of PDF is about 26.7 MB on the wire. */
export const MAX_REQUEST_BYTES = 20 * 1024 * 1024;
/** Pages we put in one request. The 1M-token context fills long before the 600-page limit does. */
export const MAX_PAGES_PER_REQUEST = 150;
export const MAX_REQUESTS_PER_RUN = 4;
export const MAX_PAGES_PER_RUN = 450;

// ── Cost planning numbers ───────────────────────────────────────────────────────────────────────
export const TOKENS_PER_PAGE = 5000;            // text plus the page image; high on purpose
export const PROMPT_OVERHEAD_TOKENS = 6000;     // instructions and the answer format, per request
export const OUTPUT_TOKENS_PER_REQUEST = 25000; // the answer plus thinking
export const BYTES_PER_PAGE_GUESS = 75 * 1024;  // only used before a document's pages have been counted
/** A run whose estimate is above this is refused before anything is sent. */
export const RUN_COST_CEILING_USD = 20;
/** Reviews in progress across all leases. There is no bulk start; this stops a script from making one. */
export const MAX_ACTIVE_RUNS = 2;

// ── Time ────────────────────────────────────────────────────────────────────────────────────────
export const RUN_BUDGET_MS = 13.5 * 60 * 1000;      // a background function is stopped at 15 minutes
export const MIN_REQUEST_MS = 90 * 1000;            // do not start a request with less than this left
export const QUEUED_STALE_MS = 3 * 60 * 1000;       // queued this long = the background job never started
export const RUNNING_STALE_MS = 17 * 60 * 1000;     // running this long = the background job was stopped

const cents = (n) => Math.ceil(n * 100 - 1e-9) / 100;
const priceOf = (model) => PRICING[model] || PRICING[PM_REVIEW_MODEL];

/** Pages in one document: the counted number when we have it, otherwise a guess from its size. */
export function pagesOf(doc) {
  const known = Number(doc?.pages);
  if (Number.isInteger(known) && known > 0) return { pages: known, exact: true };
  const size = Number(doc?.size) || 0;
  return { pages: Math.max(1, Math.ceil(size / BYTES_PER_PAGE_GUESS)), exact: false };
}

/**
 * What a review of these documents should cost, before it runs.
 * @param {{ size?: number|string, pages?: number|null }[]} documents
 * @returns {{ documents: number, pages: number, pages_exact: boolean, bytes: number, requests: number,
 *   input_tokens: number, output_tokens: number, usd: number, ceiling_usd: number, over_ceiling: boolean,
 *   too_large: boolean, model: string }}
 */
export function estimateCost(documents, model = PM_REVIEW_MODEL) {
  const docs = Array.isArray(documents) ? documents : [];
  let pages = 0, bytes = 0, exact = docs.length > 0;
  for (const d of docs) {
    const p = pagesOf(d);
    pages += p.pages; bytes += Number(d?.size) || 0;
    if (!p.exact) exact = false;
  }
  const requests = docs.length ? Math.max(1, Math.ceil(pages / MAX_PAGES_PER_REQUEST), Math.ceil(bytes / MAX_REQUEST_BYTES)) : 0;
  const input_tokens = pages * TOKENS_PER_PAGE + requests * PROMPT_OVERHEAD_TOKENS;
  const output_tokens = requests * OUTPUT_TOKENS_PER_REQUEST;
  const p = priceOf(model);
  const usd = cents((input_tokens * p.input + output_tokens * p.output) / 1e6);
  return {
    documents: docs.length, pages, pages_exact: exact, bytes, requests, input_tokens, output_tokens, usd,
    ceiling_usd: RUN_COST_CEILING_USD, over_ceiling: usd > RUN_COST_CEILING_USD,
    too_large: pages > MAX_PAGES_PER_RUN || requests > MAX_REQUESTS_PER_RUN, model,
  };
}

/** Why this estimate may not run, in plain words, or null when it may. */
export function guardReason(est) {
  if (!est || !est.documents) return 'This lease has no PDF documents to read.';
  if (est.too_large) return `These documents are too long to read in one review (about ${est.pages} pages; the limit is ${MAX_PAGES_PER_RUN}).`;
  if (est.over_ceiling) return `The estimated cost ($${est.usd.toFixed(2)}) is above the $${RUN_COST_CEILING_USD.toFixed(2)} limit for one review.`;
  return null;
}

/**
 * What the requests actually cost, from the token counts the API reported.
 * @param {{ model?: string, input_tokens?: number, output_tokens?: number, cache_creation_input_tokens?: number, cache_read_input_tokens?: number }[]} calls
 */
export function costFromUsage(calls) {
  const total = { requests: 0, input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, usd: 0, models: [] };
  let raw = 0;
  for (const c of Array.isArray(calls) ? calls : []) {
    const p = priceOf(c.model);
    const n = (k) => (Number.isFinite(Number(c[k])) ? Math.max(0, Number(c[k])) : 0);
    total.requests++;
    for (const k of ['input_tokens', 'output_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens']) total[k] += n(k);
    raw += (n('input_tokens') * p.input + n('output_tokens') * p.output + n('cache_creation_input_tokens') * p.cacheWrite + n('cache_read_input_tokens') * p.cacheRead) / 1e6;
    if (c.model && !total.models.includes(c.model)) total.models.push(c.model);
  }
  total.usd = Math.round(raw * 10000) / 10000;
  return total;
}

/**
 * A run that can no longer be going. → the reason to record, or null while it may still be alive.
 * @param {{ status?: string, created_at?: string|Date|null, started_at?: string|Date|null }} run
 */
export function staleReason(run, nowMs = Date.now()) {
  if (!run) return null;
  const age = (v) => { const t = v ? new Date(v).getTime() : NaN; return Number.isFinite(t) ? nowMs - t : null; };
  if (run.status === 'queued') {
    const a = age(run.created_at);
    return a !== null && a > QUEUED_STALE_MS ? 'The review did not start. Nothing was sent and nothing was charged. Try again.' : null;
  }
  if (run.status === 'running') {
    const a = age(run.started_at ?? run.created_at);
    return a !== null && a > RUNNING_STALE_MS ? 'The review stopped before it finished (it ran out of time). Try again.' : null;
  }
  return null;
}
