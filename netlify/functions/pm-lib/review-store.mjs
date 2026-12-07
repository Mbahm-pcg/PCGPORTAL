// Property Management · AI lease review: every SQL statement the review uses, in one place, and the
// reader for stored documents. `db` is the neon client (db.query(text, params), db.transaction([...])).
// Nothing here deletes. Tables: pm-lib/schema.mjs (pm_doc_pages, pm_review_runs, pm_review_proposals).
import { staleReason } from './review-config.mjs';

const rowsOf = async (db, text, params = []) => (await db.query(text, params)).map(x => x.r);
const isId = (v) => /^[1-9]\d{0,17}$/.test(String(v ?? ''));
const J = (v) => (v === undefined ? null : JSON.stringify(v));
const BATCH = 60;
const TABLE = { date: 'pm_dates', clause: 'pm_clauses' };

export function reviewStore(db) {
  const one = async (text, params) => (await rowsOf(db, text, params))[0] || null;
  const store = {
    getLease: (id) => (!isId(id) ? null : one(`SELECT to_jsonb(t) AS r FROM pm_leases t WHERE t.id = $1 AND t.deleted_at IS NULL`, [id])),
    getRun: (id) => (!isId(id) ? null : one(`SELECT to_jsonb(t) AS r FROM pm_review_runs t WHERE t.id = $1`, [id])),
    /** Stored, finished documents of a lease, with how many of their pages have been read (0 = not yet). */
    listDocuments: (leaseId) => rowsOf(db, `
      SELECT jsonb_build_object('id', d.id, 'name', d.name, 'folder', d.folder, 'size', d.size, 'chunks', d.chunks, 'created_at', d.created_at,
        'pages', (SELECT count(*) FROM pm_doc_pages p WHERE p.document_id = d.id)) AS r
      FROM pm_documents d WHERE d.lease_id = $1 AND d.deleted_at IS NULL AND d.status = 'ready' ORDER BY d.id`, [leaseId]),
    listAmendments: (leaseId) => rowsOf(db, `SELECT jsonb_build_object('document_id', t.document_id, 'execution_date', t.execution_date) AS r FROM pm_amendments t WHERE t.lease_id = $1 AND t.document_id IS NOT NULL`, [leaseId]),

    /** Page text, kept once per page: a second review of the same document leaves it as it is. */
    async savePages(documentId, texts) {
      for (let i = 0; i < texts.length; i += BATCH) {
        const slice = texts.slice(i, i + BATCH);
        await db.query(`INSERT INTO pm_doc_pages (document_id, page, text)
                        SELECT $1::bigint, x.page, x.text FROM unnest($2::int[], $3::text[]) AS x(page, text)
                        ON CONFLICT (document_id, page) DO NOTHING`, [documentId, slice.map((_, k) => i + k + 1), slice]);
      }
    },

    // ── Runs ──
    /** Mark runs that can no longer be going as failed (review-config.mjs staleReason). Called before every read and start. */
    async failStale(nowMs = Date.now()) {
      const active = await rowsOf(db, `SELECT to_jsonb(t) AS r FROM pm_review_runs t WHERE t.status IN ('queued', 'running')`);
      for (const run of active) {
        const reason = staleReason(run, nowMs);
        if (reason) await db.query(`UPDATE pm_review_runs SET status = 'failed', error = $2, finished_at = now(), progress = NULL WHERE id = $1 AND status IN ('queued', 'running')`, [run.id, reason]);
      }
    },
    activeCount: async () => Number((await db.query(`SELECT count(*)::int AS n FROM pm_review_runs WHERE status IN ('queued', 'running')`))[0].n),
    runsFor: (leaseId, limit = 5) => rowsOf(db, `SELECT to_jsonb(t) AS r FROM pm_review_runs t WHERE t.lease_id = $1 ORDER BY t.id DESC LIMIT $2`, [leaseId, limit]),
    /** A new queued run. Throws code 23505 when the lease already has one queued or running (unique index). */
    createRun: async (leaseId, by, model, estimate) => (await rowsOf(db, `
      INSERT INTO pm_review_runs AS t (lease_id, status, model, estimate, requested_by, requested_by_id)
      VALUES ($1, 'queued', $2, $3::jsonb, $4, $5) RETURNING to_jsonb(t) AS r`, [leaseId, model, J(estimate), by.name, by.id]))[0],
    /** queued → running, once. → the run, or null when it was not waiting (already started, finished or failed). */
    claimRun: (id) => (!isId(id) ? null : one(`UPDATE pm_review_runs t SET status = 'running', started_at = now(), progress = 'Starting' WHERE t.id = $1 AND t.status = 'queued' RETURNING to_jsonb(t) AS r`, [id])),
    progress: (id, text) => db.query(`UPDATE pm_review_runs SET progress = $2 WHERE id = $1 AND status = 'running'`, [id, String(text).slice(0, 200)]),
    finish: (id, { status, error = null, usage = null, summary = null, model = null }) => db.query(`
      UPDATE pm_review_runs SET status = $2, error = $3, finished_at = now(), progress = NULL, usage = $4::jsonb,
        cost_estimate = $5, summary = $6::jsonb, model = COALESCE($7, model)
      WHERE id = $1 AND status IN ('queued', 'running')`, [id, status, error ? String(error).slice(0, 1000) : null, J(usage), usage?.usd ?? null, J(summary), model]),

    // ── Proposals ──
    /** Insert a run's proposals, then point each replaced value at the one that replaced it. */
    async saveProposals(runId, leaseId, proposals) {
      const ids = [];
      for (let i = 0; i < proposals.length; i += BATCH) {
        const done = await db.transaction(proposals.slice(i, i + BATCH).map(p => db.query(`
          INSERT INTO pm_review_proposals (run_id, lease_id, field_key, item_key, proposed_value, document_id, page, quote, confidence, quote_check, superseded)
          VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9, $10, $11) RETURNING id`,
          [runId, leaseId, p.field_key, p.item_key, J(p.proposed_value), p.document_id, p.page, p.quote, p.confidence, p.quote_check, !!p.superseded])));
        for (const r of done) ids.push(r[0].id);
      }
      const links = proposals.map((p, i) => (p.superseded_by_index == null ? null : db.query(`UPDATE pm_review_proposals SET superseded_by = $2 WHERE id = $1`, [ids[i], ids[p.superseded_by_index]]))).filter(Boolean);
      for (let i = 0; i < links.length; i += BATCH) await db.transaction(links.slice(i, i + BATCH));
      return ids;
    },
    proposalsFor: (runId) => rowsOf(db, `
      SELECT to_jsonb(p) || jsonb_build_object('document_name', d.name) AS r
      FROM pm_review_proposals p LEFT JOIN pm_documents d ON d.id = p.document_id WHERE p.run_id = $1 ORDER BY p.id`, [runId]),
    getProposal: (id) => (!isId(id) ? null : one(`
      SELECT to_jsonb(p) || jsonb_build_object('document_name', d.name, 'run_status', r.status) AS r
      FROM pm_review_proposals p JOIN pm_review_runs r ON r.id = p.run_id LEFT JOIN pm_documents d ON d.id = p.document_id WHERE p.id = $1`, [id])),
    /** Record a decision, once. → the proposal, or null when someone decided it first. */
    decide: (id, by, d) => one(`
      UPDATE pm_review_proposals p SET status = $2, decided_by = $3, decided_by_id = $4, decided_at = now(),
        applied_value = $5::jsonb, applied_entity = $6, applied_entity_id = $7
      WHERE p.id = $1 AND p.status = 'pending' RETURNING to_jsonb(p) AS r`,
      [id, d.status, by.name, by.id, J(d.applied_value ?? null), d.applied_entity ?? null, d.applied_entity_id ?? null]),
    /** The record an approval should update instead of adding a second one. → its id, or null. */
    async findExisting(find, leaseId, entity) {
      if (find.by === 'rent_step') return (await db.query(`SELECT id FROM pm_rent_steps WHERE lease_id = $1 AND start_date = $2::date AND kind = $3 ORDER BY id LIMIT 1`, [leaseId, find.start_date, find.kind]))[0]?.id ?? null;
      if (find.by === 'import_key' && TABLE[entity]) return (await db.query(`SELECT id FROM ${TABLE[entity]} WHERE import_key = $1 LIMIT 1`, [find.import_key]))[0]?.id ?? null;
      return null;
    },
    history: (by, leaseId, entityId, action, before, after) => db.query(
      `INSERT INTO pm_history (entity, entity_id, lease_id, action, before, after, user_id, user_name) VALUES ('review', $1, $2, $3, $4::jsonb, $5::jsonb, $6, $7)`,
      [entityId ?? null, leaseId, action, before ? J(before) : null, after ? J(after) : null, by.id, by.name]),
  };
  return store;
}

/** Reads a stored document back out of the 'pcg-property' blob store (pieces written by pm-docs.mjs). */
export function documentBlobs(blobStore) {
  return {
    async load(doc) {
      const n = Number(doc.chunks);
      if (!Number.isInteger(n) || n < 1) throw new Error('document has no stored pieces');
      const parts = [];
      for (let i = 0; i < n; i++) {
        const data = await blobStore.get(`doc/${doc.id}/c${i}`);
        if (data == null) throw new Error(`piece ${i + 1} of ${n} is missing`);
        parts.push(Buffer.from(data, 'base64'));
      }
      return Buffer.concat(parts);
    },
  };
}
