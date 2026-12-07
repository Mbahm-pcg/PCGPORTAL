// AI lease review: wording and grouping for the screen. Made-up names and amounts only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { costLine, actualCostLine, showValue, quoteBadge, groupProposals, tally, runLine, isActive, diffWords } from './pm-review-view.mjs';

test('the cost line reads "About $X for N documents"', () => {
  assert.equal(costLine({ documents: 3, pages: 50, pages_exact: true, usd: 3.05 }), 'About $3.05 for 3 documents (50 pages).');
  assert.equal(costLine({ documents: 1, pages: 1, pages_exact: false, usd: 1.09 }), 'About $1.09 for 1 document (about 1 page).');
  assert.match(costLine({ documents: 0 }), /no PDF documents/);
  assert.match(costLine(null), /no PDF documents/);
  assert.equal(actualCostLine({ usage: { requests: 1, usd: 1.1234 } }), 'Cost of this review: $1.12.');
  assert.equal(actualCostLine({ usage: { requests: 0, usd: 0 } }), '');
  assert.equal(actualCostLine(null), '');
});
test('values are shown the way a person writes them', () => {
  assert.equal(showValue('date', '2030-06-30'), '06/30/2030');
  assert.equal(showValue('money', 12500), '$12,500.00');
  assert.equal(showValue('money', 0), '$0.00');
  assert.equal(showValue('number', 2100), '2,100');
  assert.equal(showValue('text', null), 'Nothing recorded');
  assert.equal(showValue('rent_step', { start_date: '2021-01-01', end_date: '2021-12-31', monthly_amount: 1200, kind: 'base' }), '$1,200.00 a month from 01/01/2021 to 12/31/2021');
  assert.match(showValue('rent_step', { start_date: '2031-01-01', end_date: null, monthly_amount: 1500, kind: 'option', option_number: 1 }), /\(option 1\)$/);
  assert.equal(showValue('renewal_option', { option_number: 1, term_months: 60, notice_start: null, notice_end: '2029-12-31', notice_method: 'in writing', rent_terms: null }), 'Option 1 · 60 months · notice by 12/31/2029 · in writing');
});
test('quote badges: found, not found, scanned; anything unknown reads as not found', () => {
  assert.equal(quoteBadge('found').tone, 'good');
  assert.equal(quoteBadge('no_text').tone, 'warn');
  assert.equal(quoteBadge('not_found').tone, 'bad');
  assert.equal(quoteBadge(undefined).tone, 'bad');
});
const P = (over) => ({ id: 1, group: 'term', group_label: 'Term dates', item_key: 'expiration_date', label: 'Expiration', type: 'date', superseded: false, status: 'pending', bulk_safe: false, ...over });
test('proposals are grouped by topic, with replaced values kept apart', () => {
  const g = groupProposals([
    P({ id: 1, superseded: true }), P({ id: 2 }),
    P({ id: 3, group: 'use', item_key: 'signage', label: 'Signage', type: 'text', bulk_safe: true }),
    P({ id: 4, group: 'mystery', group_label: 'Other', item_key: 'x', label: 'X' }),
  ], [['use', 'Use and restrictions'], ['term', 'Term dates'], ['rent', 'Rent']]);
  assert.deepEqual(g.map(t => t.label), ['Use and restrictions', 'Term dates', 'Other']);
  assert.deepEqual([g[1].terms[0].live.map(p => p.id), g[1].terms[0].replaced.map(p => p.id)], [[2], [1]]);
  assert.deepEqual(groupProposals([], [['use', 'Use']]), []);
});
test('the header counts leave replaced values out', () => {
  assert.deepEqual(tally([P({ superseded: true }), P({}), P({ bulk_safe: true }), P({ status: 'approved', bulk_safe: true })]), { total: 3, waiting: 2, safe: 1, decided: 1, replaced: 1 });
});
test('the status sentence', () => {
  assert.match(runLine(null), /not been reviewed/);
  assert.match(runLine({ status: 'running', progress: 'Opening document 1 of 3' }), /^Opening document 1 of 3…/);
  assert.match(runLine({ status: 'failed', error: 'The AI service took too long to answer.' }), /did not finish\. The AI service took too long/);
  assert.equal(runLine({ status: 'done' }), '');
  assert.equal(isActive({ status: 'queued' }), true); assert.equal(isActive({ status: 'done' }), false); assert.equal(isActive(null), false);
});
test('differences from the record are marked word by word', () => {
  assert.deepEqual(diffWords('Maple Holdings LLC', 'Maple Holdings Two LLC'), [{ text: 'Maple Holdings ', changed: false }, { text: 'Two ', changed: true }, { text: 'LLC', changed: false }]);
  assert.deepEqual(diffWords(null, 'One panel'), [{ text: 'One panel', changed: true }]);
  assert.deepEqual(diffWords('same words', 'Same  words'), [{ text: 'Same  words', changed: false }]);
  assert.deepEqual(diffWords('x', ''), []);
});
