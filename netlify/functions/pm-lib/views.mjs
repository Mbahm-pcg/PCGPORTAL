// @ts-check
// pm-lib/views.mjs — Property Management: saved views of the lease list (phase 3).
// A view is one person's named copy of the list set-up: search text, filters, sort and which columns
// show. The checks at the top are pure (tested in views.test.mjs) and shared with the screen through
// src/pm-view.mjs, so what the screen can build is exactly what the server will store. The storage
// functions at the bottom only ever touch the caller's own rows.

/** Every column the lease list can show. The screen's labels live in src/pm-view.mjs. */
export const VIEW_COLUMNS = ['name', 'property_name', 'address', 'city', 'state', 'zip', 'pc_number', 'direction',
  'ownership', 'status', 'counterparty', 'lessor', 'lessee', 'monthly_base_rent', 'security_deposit', 'sqft',
  'commencement_date', 'expiration_date', 'next_date', 'next_notice', 'doc_count', 'verified', 'tags', 'flags'];
export const DEFAULT_COLUMNS = ['name', 'address', 'direction', 'counterparty', 'monthly_base_rent', 'expiration_date', 'next_date', 'doc_count', 'flags'];
export const DEFAULT_SORT = { key: 'name', dir: 'asc' };
export const MAX_VIEWS_PER_USER = 50;
export const MAX_VIEW_NAME = 60;

const isIso = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));
const TEXT_FILTERS = { ownership: 60, status: 40, state: 40, landlord: 200, tag: 120 };

/** A view's name: trimmed, single-spaced, 1 to 60 characters. → { ok, value } */
export function cleanViewName(v) {
  const value = typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '';
  return { ok: value.length >= 1 && value.length <= MAX_VIEW_NAME, value };
}

/**
 * The filters of the lease list. Unknown keys are dropped; an empty value means "not filtered" and
 * is dropped too; a value of the wrong kind is a problem.
 * → { value, problems }
 */
export function cleanFilters(input) {
  const f = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const value = {}, problems = [];
  const empty = (v) => v === undefined || v === null || v === '';
  if (!empty(f.direction)) { if (f.direction === 'payable' || f.direction === 'receivable') value.direction = f.direction; else problems.push('direction'); }
  for (const [key, max] of Object.entries(TEXT_FILTERS)) {
    if (empty(f[key])) continue;
    if (typeof f[key] === 'string' && f[key].trim() && f[key].length <= max) value[key] = f[key].trim(); else problems.push(key);
  }
  for (const key of ['expFrom', 'expTo']) {
    if (empty(f[key])) continue;
    if (isIso(f[key])) value[key] = f[key]; else problems.push(key);
  }
  for (const key of ['rentMin', 'rentMax']) {
    if (empty(f[key])) continue;
    const n = typeof f[key] === 'number' ? f[key] : typeof f[key] === 'string' && /^\d+(\.\d+)?$/.test(f[key].trim()) ? Number(f[key]) : NaN;
    if (Number.isFinite(n) && n >= 0 && n <= 1e9) value[key] = n; else problems.push(key);
  }
  for (const key of ['verified', 'hasDocs']) {
    if (empty(f[key])) continue;
    if (typeof f[key] === 'boolean') value[key] = f[key]; else problems.push(key);
  }
  if (!empty(f.needsReview) && f.needsReview !== false) { if (f.needsReview === true) value.needsReview = true; else problems.push('needsReview'); }
  for (const key of ['expiringWithinDays', 'noticeWithinDays']) {
    if (empty(f[key])) continue;
    if (Number.isInteger(f[key]) && f[key] >= 1 && f[key] <= 3650) value[key] = f[key]; else problems.push(key);
  }
  if (value.expFrom && value.expTo && value.expFrom > value.expTo) problems.push('expTo');
  if (value.rentMin != null && value.rentMax != null && value.rentMin > value.rentMax) problems.push('rentMax');
  return { value, problems };
}

/**
 * A whole view: { q, filters, sort: { key, dir }, columns }. Anything left out gets the standard
 * value, so an older saved view still opens after a column is added.
 * → { ok, value, problems }
 */
export function cleanView(input) {
  const problems = [];
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, value: null, problems: ['view'] };
  let q = '';
  if (input.q !== undefined && input.q !== null) { if (typeof input.q === 'string' && input.q.length <= 200) q = input.q.trim(); else problems.push('q'); }
  const filters = cleanFilters(input.filters);
  problems.push(...filters.problems);
  let sort = { ...DEFAULT_SORT };
  if (input.sort !== undefined && input.sort !== null) {
    const s = input.sort;
    if (s && typeof s === 'object' && VIEW_COLUMNS.includes(s.key) && (s.dir === 'asc' || s.dir === 'desc')) sort = { key: s.key, dir: s.dir };
    else problems.push('sort');
  }
  let columns = [...DEFAULT_COLUMNS];
  if (input.columns !== undefined && input.columns !== null) {
    const list = Array.isArray(input.columns) ? [...new Set(input.columns)] : null;
    if (list && list.length >= 1 && list.every(k => VIEW_COLUMNS.includes(k))) columns = VIEW_COLUMNS.filter(k => list.includes(k));
    else problems.push('columns');
  }
  return problems.length ? { ok: false, value: null, problems } : { ok: true, value: { q, filters: filters.value, sort, columns }, problems: [] };
}

// ── Storage: one row per saved view, always scoped to the caller's own user id ───────────────────
const ROW = `jsonb_build_object('id', t.id, 'name', t.name, 'view', t.view, 'updated_at', t.updated_at) AS r`;
export const VIEWS_LIST_SQL = `SELECT ${ROW} FROM pm_saved_views t WHERE t.user_id = $1 ORDER BY lower(t.name), t.id`;
export const VIEWS_COUNT_SQL = `SELECT count(*)::int AS n FROM pm_saved_views t WHERE t.user_id = $1`;
export const VIEWS_INSERT_SQL = `INSERT INTO pm_saved_views AS t (user_id, name, view) VALUES ($1, $2, $3::jsonb) RETURNING ${ROW}`;
export const VIEWS_UPDATE_SQL = `UPDATE pm_saved_views t SET name = $1, view = $2::jsonb, updated_at = now() WHERE t.id = $3 AND t.user_id = $4 RETURNING ${ROW}`;
export const VIEWS_RENAME_SQL = `UPDATE pm_saved_views t SET name = $1, updated_at = now() WHERE t.id = $2 AND t.user_id = $3 RETURNING ${ROW}`;
export const VIEWS_DELETE_SQL = `DELETE FROM pm_saved_views t WHERE t.id = $1 AND t.user_id = $2 RETURNING t.id`;

const isId = (v) => /^[1-9]\d{0,17}$/.test(String(v ?? ''));
const BAD_NAME = { status: 400, body: { error: `Give the view a name of up to ${MAX_VIEW_NAME} characters.`, problems: ['name'] } };
const TAKEN = { status: 409, body: { error: 'You already have a view with that name. Pick another name.', problems: ['name'] } };
const GONE = { status: 404, body: { error: 'That saved view is no longer there.' } };
// The unique index on (user_id, lower(name)) is the real guard against two views with one name.
const guarded = async (run) => { try { return await run(); } catch (e) { if (e?.code === '23505') return TAKEN; throw e; } };

export async function listViews(db, userId) {
  return (await db.query(VIEWS_LIST_SQL, [userId])).map(x => x.r);
}

/** Create (no id) or replace (id) one of the caller's views. → { status, body } */
export async function saveView(db, userId, body) {
  const name = cleanViewName(body?.name);
  if (!name.ok) return BAD_NAME;
  const view = cleanView(body?.view);
  if (!view.ok) return { status: 400, body: { error: 'That view could not be saved.', problems: view.problems } };
  return guarded(async () => {
    if (body.id != null) {
      if (!isId(body.id)) return GONE;
      const rows = await db.query(VIEWS_UPDATE_SQL, [name.value, JSON.stringify(view.value), body.id, userId]);
      return rows.length ? { status: 200, body: { ok: true, view: rows[0].r } } : GONE;
    }
    const have = (await db.query(VIEWS_COUNT_SQL, [userId]))[0]?.n || 0;
    if (have >= MAX_VIEWS_PER_USER) return { status: 400, body: { error: `You can keep up to ${MAX_VIEWS_PER_USER} saved views. Delete one you no longer use first.` } };
    const rows = await db.query(VIEWS_INSERT_SQL, [userId, name.value, JSON.stringify(view.value)]);
    return { status: 200, body: { ok: true, view: rows[0].r } };
  });
}

export async function renameView(db, userId, body) {
  const name = cleanViewName(body?.name);
  if (!name.ok) return BAD_NAME;
  if (!isId(body?.id)) return GONE;
  return guarded(async () => {
    const rows = await db.query(VIEWS_RENAME_SQL, [name.value, body.id, userId]);
    return rows.length ? { status: 200, body: { ok: true, view: rows[0].r } } : GONE;
  });
}

export async function deleteView(db, userId, body) {
  if (!isId(body?.id)) return GONE;
  const rows = await db.query(VIEWS_DELETE_SQL, [body.id, userId]);
  return rows.length ? { status: 200, body: { ok: true, deleted: true } } : GONE;
}
