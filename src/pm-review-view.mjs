// @ts-check
// src/pm-review-view.mjs — AI lease review: the wording and grouping behind the review screen.
// No fetches, no React; tested in pm-review-view.test.mjs.
import { fmtDate } from './pm-view.mjs';

const usd = (n) => '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const blank = (v) => v === null || v === undefined || v === '';
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** "About $3.05 for 3 documents (about 50 pages)". */
export function costLine(est) {
  if (!est || !est.documents) return 'There are no PDF documents on this lease to read.';
  const pages = `${est.pages_exact ? '' : 'about '}${plural(est.pages, 'page', 'pages')}`;
  return `About ${usd(est.usd)} for ${plural(est.documents, 'document', 'documents')} (${pages}).`;
}
/** What a finished or failed review actually cost, or '' when nothing was sent. */
export function actualCostLine(run) {
  const u = run?.usage;
  if (!u || !u.requests) return '';
  return `Cost of this review: ${usd(u.usd ?? run.cost_estimate ?? 0)}.`;
}

/** One value as a person reads it. */
export function showValue(type, v) {
  if (blank(v)) return 'Nothing recorded';
  if (type === 'date') return fmtDate(v);
  if (type === 'money') return usd(v);
  if (type === 'number') return Number(v).toLocaleString('en-US');
  if (type === 'rent_step') return `${usd(v.monthly_amount)} a month from ${fmtDate(v.start_date)}${v.end_date ? ` to ${fmtDate(v.end_date)}` : ''}${v.kind && v.kind !== 'base' ? ` (${v.kind === 'option' ? `option${v.option_number ? ` ${v.option_number}` : ''}` : 'free or reduced rent'})` : ''}`;
  if (type === 'renewal_option') return [
    `Option ${v.option_number}`,
    v.term_months ? `${v.term_months} months` : null,
    v.notice_start || v.notice_end ? `notice ${v.notice_start ? `from ${fmtDate(v.notice_start)} ` : ''}${v.notice_end ? `by ${fmtDate(v.notice_end)}` : ''}`.trim() : null,
    v.notice_method || null, v.rent_terms ? `rent: ${v.rent_terms}` : null, v.description || null,
  ].filter(Boolean).join(' · ');
  return String(v);
}

export const QUOTE_BADGE = {
  found: { tone: 'good', text: 'Quote found on this page' },
  not_found: { tone: 'bad', text: 'Quote not found on this page. Read the page before approving.' },
  no_text: { tone: 'warn', text: 'Scanned page. The quote could not be checked automatically.' },
};
export const quoteBadge = (check) => QUOTE_BADGE[check] || QUOTE_BADGE.not_found;
export const CONFIDENCE_LABEL = { high: 'High confidence', medium: 'Medium confidence', low: 'Low confidence' };
export const STATUS_LABEL = { approved: 'Approved', edited: 'Approved with a change', rejected: 'Rejected' };

/**
 * Proposals → topics → terms. Each term holds the value in force (`current`: the newest, not
 * replaced), any others still standing, and the replaced ones, which the screen shows collapsed.
 * @param {any[]} proposals  as pm-review `get` returns them (already in display order)
 * @param {[string, string][]} groups
 */
export function groupProposals(proposals, groups) {
  const topics = new Map((groups || []).map(([key, label]) => [key, { key, label, terms: [] }]));
  const terms = new Map();
  for (const p of proposals || []) {
    if (!topics.has(p.group)) topics.set(p.group, { key: p.group, label: p.group_label || p.group, terms: [] });
    const id = `${p.group}|${p.item_key}`;
    if (!terms.has(id)) { const t = { key: p.item_key, label: p.label, type: p.type, live: [], replaced: [] }; terms.set(id, t); topics.get(p.group).terms.push(t); }
    (p.superseded ? terms.get(id).replaced : terms.get(id).live).push(p);
  }
  return [...topics.values()].filter(t => t.terms.length);
}

/** Counts for the header: what is waiting, what "approve all" would take, what is decided. */
export function tally(proposals) {
  const live = (proposals || []).filter(p => !p.superseded);
  return {
    total: live.length,
    waiting: live.filter(p => p.status === 'pending').length,
    safe: live.filter(p => p.status === 'pending' && p.bulk_safe).length,
    decided: live.filter(p => p.status !== 'pending').length,
    replaced: (proposals || []).length - live.length,
  };
}

/** Where the review stands, in a sentence. */
export function runLine(run) {
  if (!run) return 'This lease has not been reviewed yet.';
  if (run.status === 'queued') return 'Starting the review…';
  if (run.status === 'running') return `${run.progress || 'Reading the documents'}… This usually takes a few minutes. You can leave this page and come back.`;
  if (run.status === 'failed') return `The last review did not finish. ${run.error || ''}`.trim();
  return '';
}
export const isActive = (run) => !!run && (run.status === 'queued' || run.status === 'running');

const words = (s) => String(s ?? '').toLowerCase().match(/[\p{L}\p{N}.$%/-]+/gu) || [];
/**
 * The proposed text cut into pieces, each marked as new or already in the record, so the screen can
 * highlight what is different. With nothing in the record, everything is new.
 * @returns {{ text: string, changed: boolean }[]}
 */
export function diffWords(current, proposed) {
  const have = new Set(words(current));
  const out = [];
  for (const piece of String(proposed ?? '').split(/(\s+)/)) {
    if (!piece) continue;
    const key = words(piece)[0];
    const changed = !!key && !have.has(key);
    const last = out[out.length - 1];
    if (last && (last.changed === changed || !key)) last.text += piece; else out.push({ text: piece, changed });
  }
  return out;
}
