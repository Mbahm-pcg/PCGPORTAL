// Property Management · AI lease review: the one place that talks to the Claude API.
//
// The runner (review-run.mjs) only ever sees `{ extract() }`, so tests hand it a fake and nothing in
// the test suite can reach the network. Nothing here retries: a retry would send (and pay for) the
// documents a second time, and the 15-minute background limit leaves no room for it. A failed run
// is started again by a person.
import Anthropic from '@anthropic-ai/sdk';
import { PM_REVIEW_MODEL, PM_REVIEW_MAX_OUTPUT_TOKENS, PM_REVIEW_EFFORT, PM_REVIEW_FALLBACKS, PM_REVIEW_FALLBACK_BETA } from './review-config.mjs';

/** An error whose message is fit to show an executive. */
export class ReviewError extends Error {
  constructor(message, detail) { super(message); this.name = 'ReviewError'; this.readable = true; this.detail = detail || null; }
}

/** Any failure from the SDK → one plain sentence. The technical text goes to the function log, not the screen. */
export function readableApiError(e) {
  if (e instanceof ReviewError) return e.message;
  if (e instanceof Anthropic.APIConnectionTimeoutError || e instanceof Anthropic.APIUserAbortError) return 'The AI service took too long to answer. Nothing was saved. Try again.';
  if (e instanceof Anthropic.AuthenticationError) return 'The AI service key is missing or no longer valid. Ask IT to check it.';
  if (e instanceof Anthropic.PermissionDeniedError) return 'The AI service refused this account. Ask IT to check the account.';
  if (e instanceof Anthropic.RateLimitError) return 'The AI service is busy or the account limit was reached. Wait a few minutes and try again.';
  if (e instanceof Anthropic.BadRequestError) return 'The AI service could not accept these documents (they may be damaged, password-protected or too large). Nothing was saved.';
  if (e instanceof Anthropic.APIConnectionError) return 'Could not reach the AI service. Nothing was saved. Try again.';
  if (e instanceof Anthropic.APIError) return (e.status ?? 0) >= 500 ? 'The AI service had a problem. Nothing was saved. Try again in a few minutes.' : 'The AI service turned the request down. Nothing was saved.';
  return 'The review failed unexpectedly. Nothing was saved.';
}

/**
 * @param {{ apiKey?: string }} [opts]
 * @returns {{ extract(req: { system: string, content: any[], schema: object, timeoutMs: number }): Promise<{ json: unknown, model: string, usage: object }> }}
 */
export function makeClaudeClient({ apiKey = process.env.ANTHROPIC_API_KEY } = {}) {
  if (!apiKey) throw new ReviewError('The AI service key is missing. Ask IT to check it.');
  const client = new Anthropic({ apiKey, maxRetries: 0 });
  return {
    async extract({ system, content, schema, timeoutMs }) {
      const params = {
        model: PM_REVIEW_MODEL,
        max_tokens: PM_REVIEW_MAX_OUTPUT_TOKENS,
        system,
        messages: [{ role: 'user', content }],
        // Thinking is always on for this model and takes no setting; effort is the control.
        output_config: { effort: PM_REVIEW_EFFORT, format: { type: 'json_schema', schema } },
      };
      const abort = new AbortController();
      const timer = setTimeout(() => abort.abort(), timeoutMs);
      let message;
      try {
        // Streamed, because an answer this size would otherwise run into HTTP timeouts.
        const stream = PM_REVIEW_FALLBACKS
          ? client.beta.messages.stream({ ...params, betas: [PM_REVIEW_FALLBACK_BETA], fallbacks: PM_REVIEW_FALLBACKS }, { signal: abort.signal, timeout: timeoutMs })
          : client.messages.stream(params, { signal: abort.signal, timeout: timeoutMs });
        message = await stream.finalMessage();
      } finally { clearTimeout(timer); }

      const usage = { model: message.model || PM_REVIEW_MODEL, ...(message.usage || {}) };
      if (message.stop_reason === 'refusal') throw Object.assign(new ReviewError('The AI service declined to read these documents. Nothing was saved.', message.stop_details?.category || null), { usage });
      if (message.stop_reason === 'max_tokens') throw Object.assign(new ReviewError('The answer was cut off before it finished (the documents hold more terms than fit in one answer). Nothing was saved.'), { usage });
      const text = (message.content || []).filter(b => b.type === 'text').map(b => b.text).join('');
      let json;
      try { json = JSON.parse(text); } catch { throw Object.assign(new ReviewError('The answer was not in the expected format. Nothing was saved.'), { usage }); }
      return { json, model: usage.model, usage };
    },
  };
}
