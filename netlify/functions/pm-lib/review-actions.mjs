// @ts-check
// Property Management · AI lease review: what happens when a person decides on a proposal.
//
// An approval never writes to a lease itself. It hands the value to `save` — pm.mjs's own save, the
// one a manual edit goes through — so the same validation runs, the same history row is written, a
// changed date or rent clears "verified", and dates set automatically from a lease date move with it.
// The decision is then recorded on the proposal and in pm_history.
// `store`, `save` and `readRecord` are handed in, so this is tested with fakes.
import { fieldDef, groupLabel, parseFieldValue, parseRentStep, parseRenewalOption } from './review-fields.mjs';
import { applyPlan, currentValue, bulkBlockReason, isManualOnly, FIELD_ORDER } from './review-plan.mjs';

const reply = (status, body) => ({ status, body });
const sameJson = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Proposals as the screen needs them: label, topic, what the record holds now, and whether "approve all" may take it. */
export function decorate(proposals, record) {
  const rows = (proposals || []).map(p => {
    const def = fieldDef(p.field_key);
    const { current, differs } = currentValue(p, record);
    const row = { ...p, label: def?.label || p.field_key, group: def?.group || 'other', group_label: groupLabel(def?.group || 'other'), type: def?.type || 'text', manual: isManualOnly(p.field_key), current, differs };
    const why = bulkBlockReason(row);
    return { ...row, bulk_safe: !why, bulk_reason: why };
  });
  const order = (k) => { const i = FIELD_ORDER.indexOf(k); return i < 0 ? 999 : i; };
  return rows.sort((a, b) => order(a.field_key) - order(b.field_key) || String(a.item_key).localeCompare(String(b.item_key)) || Number(a.superseded) - Number(b.superseded) || a.id - b.id);
}

function editedValue(def, raw) {
  if (def.type === 'rent_step') return parseRentStep(raw);
  if (def.type === 'renewal_option') return parseRenewalOption(raw);
  return parseFieldValue(def, raw);
}

/**
 * Approve, edit or reject one proposal.
 * @param {{ store: any, save: (entity: string, input: object) => Promise<{ status: number, body: any }>, readRecord: (leaseId: any) => Promise<any>, by: { id: string, name: string } }} deps
 * @param {{ id: any, decision: 'approve' | 'edit' | 'reject', value?: any, bulk?: boolean }} req
 *   bulk = this call comes from "approve all"; dates, rent and options are refused outright on that path.
 */
export async function decideProposal({ store, save, readRecord, by }, { id, decision, value, bulk = false }) {
  if (!['approve', 'edit', 'reject'].includes(decision)) return reply(400, { error: 'unknown decision' });
  const p = await store.getProposal(id);
  if (!p) return reply(404, { error: 'not found' });
  if (p.run_status !== 'done') return reply(409, { error: 'That review did not finish, so its values cannot be used.' });
  if (p.status !== 'pending') return reply(409, { error: 'This value has already been decided.' });
  const def = fieldDef(p.field_key);
  if (!def) return reply(400, { error: 'This value cannot be applied.' });
  const record = await readRecord(p.lease_id);
  if (!record) return reply(404, { error: 'lease not found' });
  const { current } = currentValue(p, record);
  const source = { run_id: p.run_id, document: p.document_name ?? null, page: p.page ?? null, quote_check: p.quote_check, confidence: p.confidence };

  if (decision === 'reject') {
    const done = await store.decide(p.id, by, { status: 'rejected' });
    if (!done) return reply(409, { error: 'This value has already been decided.' });
    await store.history(by, p.lease_id, p.id, 'reject', { field: p.field_key, proposed: p.proposed_value }, { field: p.field_key, decision: 'rejected', ...source });
    return reply(200, { ok: true, proposal: done });
  }

  // Spec point 7, enforced here as well as in the list "approve all" builds.
  if (bulk && (decision !== 'approve' || isManualOnly(p.field_key))) return reply(400, { error: 'Dates, rent and options can only be approved one at a time.' });
  if (p.superseded) return reply(400, { error: 'A later document replaced this value. Approve the newer one instead.' });

  let applied = p.proposed_value;
  if (decision === 'edit') {
    const parsed = editedValue(def, value);
    if (!parsed.ok) return reply(400, { error: 'That value is not valid for this field.', problems: [parsed.problem || p.field_key] });
    applied = parsed.value;
  }
  const edited = decision === 'edit' && !sameJson(applied, p.proposed_value);

  const plan = applyPlan(p, applied, { lease: record.lease, source: { document: p.document_name, page: p.page } });
  if (!plan) return reply(400, { error: 'This value cannot be applied.' });
  if (plan.find.by !== 'id') {
    const existing = await store.findExisting(plan.find, record.lease.id, plan.entity);
    if (existing) plan.input.id = existing;
  }
  const saved = await save(plan.entity, plan.input);
  if (saved.status !== 200) return reply(saved.status, { error: saved.body?.error || 'The value could not be saved.', problems: saved.body?.problems || [] });
  const row = saved.body[plan.entity];

  const done = await store.decide(p.id, by, { status: edited ? 'edited' : 'approved', applied_value: applied, applied_entity: plan.entity, applied_entity_id: row?.id ?? null });
  // Decided by someone else in the same moment: the record already holds an approved value, and saving it twice changes nothing.
  if (!done) return reply(409, { error: 'This value has already been decided.' });
  await store.history(by, p.lease_id, p.id, bulk ? 'approve-all' : edited ? 'edit' : 'approve',
    { field: p.field_key, value: current ?? null },
    { field: p.field_key, value: applied, ...(edited ? { proposed: p.proposed_value } : {}), written_to: plan.entity, ...source });
  return reply(200, { ok: true, proposal: done, unchanged: !!saved.body.unchanged, recomputed: saved.body.recomputed || [] });
}

export const MAX_BULK = 60;
/**
 * Approve every "safe" proposal of one finished run in one go: text terms whose quote was found on
 * the cited page, with high confidence, that change the record. Never a date, rent, money or an option.
 * @param {{ store: any, save: Function, readRecord: Function, by: any }} deps
 * @param {{ lease_id: any, run_id: any }} req
 */
export async function approveAll(deps, { lease_id, run_id }) {
  const run = await deps.store.getRun(run_id);
  if (!run || String(run.lease_id) !== String(lease_id)) return reply(404, { error: 'not found' });
  if (run.status !== 'done') return reply(409, { error: 'That review did not finish, so its values cannot be used.' });
  const record = await deps.readRecord(lease_id);
  if (!record) return reply(404, { error: 'lease not found' });
  const pending = decorate(await deps.store.proposalsFor(run.id), record).filter(p => p.status === 'pending');
  const safe = pending.filter(p => p.bulk_safe);
  const approved = [], failed = [];
  for (const p of safe.slice(0, MAX_BULK)) {
    const r = await decideProposal(deps, { id: p.id, decision: 'approve', bulk: true });
    if (r.status === 200) approved.push(p.id); else failed.push({ id: p.id, field: p.label, error: r.body?.error || 'failed' });
  }
  return reply(200, { ok: true, approved: approved.length, failed, left_for_you: pending.length - safe.length, remaining: Math.max(0, safe.length - MAX_BULK) });
}
