# Property Management Phase 1 (Foundation and Import) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A working, exec/IT-only "Property Management" section holding the 61 Rao Group leases imported from Occupier, with a portfolio list, a lease page, and documents.

**Architecture:** Neon tables created lazily by a `pm-lib` module; one API function (`pm.mjs`) with an `action` switch; one document function (`pm-docs.mjs`) on a new blob store; a screen in `src/screens/`; pure logic in tested `src/pm-*.mjs` and `netlify/functions/pm-lib/*.mjs` modules. The import is a local Node script that reads `ClaudePro/PCG/occupier-export/` and posts to the API.

**Tech Stack:** React 18 (CDN global), esbuild, Netlify Functions v2 (`.mjs`), Neon Postgres (`@neondatabase/serverless`), Netlify Blobs, `node --test`.

**Spec:** `docs/superpowers/specs/2026-12-06-property-management-design.md` (read sections 2, 4, 5 and 9 first).

## Global Constraints

- Access is **executive and it only**. Every other role: no tab, no tile, API returns 403. Use `realUserType || userType`.
- Bump `APP_VERSION` in `app.jsx` (currently `v23.57`; use the next free number above whatever `origin/main` has) and run `npm run build`; commit `app.js` with the source.
- Before every push or deploy: `git fetch`, merge `origin/main`, re-check the version number. One git command at a time (the repo is in iCloud and git is slow; allow 5 minutes).
- Inline styles only, theme helpers from `src/theme.js` (`btn`, `card`, `inp`, `O`). Must render inside the iOS shell.
- Dates are ISO `YYYY-MM-DD` strings in the API and DB (`date` columns). Display as `MM/DD/YYYY`.
- Money is `numeric(14,2)` in the DB, numbers in JSON.
- Lease data never goes in the repo. The import reads from `../occupier-export/` relative to the repo's parent (`ClaudePro/PCG/occupier-export/`).
- Every write records a row in `pm_history`. There is no API path that updates or deletes `pm_history`.
- Do not deploy untracked files in `netlify/functions/` (move `apns.mjs` and the stale `analyst-lib/*.js` / `_shared/db.js` copies aside for the deploy, then back).
- No python on this machine; BSD sed. Use node for scripts.

## File Structure

| File | Responsibility |
|---|---|
| `netlify/functions/pm-lib/schema.mjs` | `ensureTables(db)`: all `CREATE TABLE IF NOT EXISTS` statements, memoized. |
| `netlify/functions/pm-lib/access.mjs` (+test) | `pmLevel(claims)` → `'admin'` or `null`. |
| `netlify/functions/pm-lib/clean.mjs` (+test) | Validate and normalize incoming property, lease, date, contact, rent-step payloads. |
| `netlify/functions/pm-lib/import-map.mjs` (+test) | Pure mapping from Occupier CSV rows to records. |
| `netlify/functions/pm.mjs` | API: list, lease, save*, note, history, import. |
| `netlify/functions/pm-docs.mjs` | Document list, chunked upload, download. Blob store `pcg-property`. |
| `src/pm-api.mjs` | Browser fetch wrappers. |
| `src/pm-view.mjs` (+test) | Pure list filter, sort, totals, date formatting. |
| `src/screens/PropertyMgmt.jsx` | Portfolio list and lease page. |
| `scripts/pm-import.mjs` | Local one-time import runner. |
| `app.jsx` | Registration lines only (import, tab entry, sidebar group, render line, version). |
| `package.json` | Add `netlify/functions/pm-lib/*.test.mjs` to `test`. |

---

### Task 1: Schema and access

**Files:**
- Create: `netlify/functions/pm-lib/schema.mjs`, `netlify/functions/pm-lib/access.mjs`, `netlify/functions/pm-lib/access.test.mjs`
- Modify: `package.json` (`test` script: append ` \"netlify/functions/pm-lib/*.test.mjs\"`)

**Interfaces:**
- Produces: `ensureTables(db): Promise<void>`; `pmLevel(claims): 'admin' | null`; `PM_TABLES: string[]`.

- [ ] **Step 1: Write the failing test** (`access.test.mjs`)

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { pmLevel } from './access.mjs';

test('exec and IT are admins', () => {
  assert.equal(pmLevel({ userType: 'executive' }), 'admin');
  assert.equal(pmLevel({ userType: 'it' }), 'admin');
});
test('everyone else has no access', () => {
  for (const t of ['office_staff', 'dm', 'director', 'manager', 'construction', 'maintenance', 'vendor', 'kiosk_pulse', undefined])
    assert.equal(pmLevel({ userType: t }), null);
  assert.equal(pmLevel(null), null);
});
test('the real role wins over a viewed-as role', () => {
  assert.equal(pmLevel({ userType: 'dm', realUserType: 'executive' }), 'admin');
  assert.equal(pmLevel({ userType: 'executive', realUserType: 'director' }), null);
});
```

- [ ] **Step 2: Run** `node --test netlify/functions/pm-lib/access.test.mjs` — expect FAIL (module not found).

- [ ] **Step 3: Implement** `access.mjs`

```js
// @ts-check
// Property Management is exec / IT only (user decision 2026-12-06).
const ADMINS = new Set(['executive', 'it']);
export function pmLevel(claims) {
  if (!claims) return null;
  return ADMINS.has(claims.realUserType || claims.userType) ? 'admin' : null;
}
```

- [ ] **Step 4: Implement** `schema.mjs`

```js
// Property Management tables. Created lazily (same pattern as tax-forms-lib / crew-time-off-lib).
let ready = null;
const COMMON = `id bigserial PRIMARY KEY, created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by text`;
export const PM_TABLES = ['pm_properties', 'pm_leases', 'pm_amendments', 'pm_rent_steps', 'pm_dates',
  'pm_clauses', 'pm_contacts', 'pm_lease_contacts', 'pm_documents', 'pm_notes', 'pm_history'];

export function ensureTables(db) {
  if (!ready) ready = create(db).catch((e) => { ready = null; throw e; });
  return ready;
}
async function create(db) {
  await db.query(`CREATE TABLE IF NOT EXISTS pm_properties (${COMMON},
    name text NOT NULL, address text, city text, state text, zip text, lat double precision, lng double precision,
    pc_number text, ownership text NOT NULL DEFAULT 'leased', owner_entity text, sqft numeric(12,2),
    parcel_id text, notes text, deleted_at timestamptz)`);
  await db.query(`CREATE TABLE IF NOT EXISTS pm_leases (${COMMON},
    property_id bigint NOT NULL REFERENCES pm_properties(id), name text NOT NULL,
    direction text NOT NULL, status text NOT NULL DEFAULT 'active', lessee text, lessor text, suite text,
    sqft numeric(12,2), space_type text, rent_structure text, term_type text,
    execution_date date, possession_date date, commencement_date date, rent_commencement_date date,
    expiration_date date, monthly_base_rent numeric(14,2), security_deposit numeric(14,2),
    description text, tags text[] NOT NULL DEFAULT '{}', custom jsonb NOT NULL DEFAULT '{}',
    parent_lease_id bigint, deal_id bigint, occupier_id text UNIQUE,
    verified_at timestamptz, verified_by text, deleted_at timestamptz)`);
  await db.query(`CREATE TABLE IF NOT EXISTS pm_amendments (${COMMON},
    lease_id bigint NOT NULL REFERENCES pm_leases(id), execution_date date, name text, description text, document_id bigint)`);
  await db.query(`CREATE TABLE IF NOT EXISTS pm_rent_steps (${COMMON},
    lease_id bigint NOT NULL REFERENCES pm_leases(id), start_date date NOT NULL, end_date date,
    monthly_amount numeric(14,2) NOT NULL, kind text NOT NULL DEFAULT 'base', source text NOT NULL DEFAULT 'manual', option_number int)`);
  await db.query(`CREATE TABLE IF NOT EXISTS pm_dates (${COMMON},
    lease_id bigint REFERENCES pm_leases(id), property_id bigint REFERENCES pm_properties(id),
    type text NOT NULL, description text, anchor text NOT NULL DEFAULT 'none', offset_days int,
    notice_start date, notice_end date, effective_date date, manual_override boolean NOT NULL DEFAULT false,
    status text NOT NULL DEFAULT 'open', next_steps text, import_key text UNIQUE)`);
  await db.query(`CREATE TABLE IF NOT EXISTS pm_clauses (${COMMON},
    lease_id bigint NOT NULL REFERENCES pm_leases(id), type text, section text, title text, body text,
    summary text, source_document text, page text, import_key text UNIQUE)`);
  await db.query(`CREATE TABLE IF NOT EXISTS pm_contacts (${COMMON},
    first_name text, last_name text, company text, job_title text, email text, mobile_phone text, work_phone text,
    address text, city text, state text, zip text, import_key text UNIQUE)`);
  await db.query(`CREATE TABLE IF NOT EXISTS pm_lease_contacts (
    lease_id bigint NOT NULL REFERENCES pm_leases(id), contact_id bigint NOT NULL REFERENCES pm_contacts(id),
    role text NOT NULL DEFAULT 'landlord', PRIMARY KEY (lease_id, contact_id))`);
  await db.query(`CREATE TABLE IF NOT EXISTS pm_documents (${COMMON},
    lease_id bigint REFERENCES pm_leases(id), property_id bigint REFERENCES pm_properties(id),
    folder text NOT NULL DEFAULT '', name text NOT NULL, mime text, size bigint, sha256 text,
    blob_key text, chunks int NOT NULL DEFAULT 0, status text NOT NULL DEFAULT 'uploading',
    uploaded_by text, deleted_at timestamptz)`);
  await db.query(`CREATE UNIQUE INDEX IF NOT EXISTS pm_documents_dedupe ON pm_documents (lease_id, folder, name, sha256) WHERE deleted_at IS NULL`);
  await db.query(`CREATE TABLE IF NOT EXISTS pm_notes (${COMMON}, lease_id bigint NOT NULL REFERENCES pm_leases(id), body text NOT NULL, author text)`);
  await db.query(`CREATE TABLE IF NOT EXISTS pm_history (id bigserial PRIMARY KEY, at timestamptz NOT NULL DEFAULT now(),
    entity text NOT NULL, entity_id bigint, lease_id bigint, action text NOT NULL, before jsonb, after jsonb, user_id text, user_name text)`);
  await db.query(`CREATE INDEX IF NOT EXISTS pm_history_lease ON pm_history (lease_id, at DESC)`);
}
```

Check before relying on `db.query(...)`: confirm the installed `@neondatabase/serverless` version exposes `sql.query(text)`; if it does not, use the tagged form with `db.unsafe`/template strings the way `_shared/tax-forms-lib.mjs` `ensureTable` does, and keep the same statements.

- [ ] **Step 5:** Add the pm-lib glob to `package.json` `test`; run `npm test` — expect all passing, 3 new tests.
- [ ] **Step 6: Commit** `git add netlify/functions/pm-lib package.json && git commit -m "feat(pm): schema and access gate"`

---

### Task 2: Payload cleaning

**Files:** Create `netlify/functions/pm-lib/clean.mjs`, `clean.test.mjs`

**Interfaces:**
- Produces: `cleanProperty(input) → { ok, value, problems }`, `cleanLease(input)`, `cleanDate(input)`, `cleanContact(input)`, `cleanRentStep(input)`, `isoDate(s) → 'YYYY-MM-DD' | null`, `money(v) → number | null`. Constants `DIRECTIONS = ['payable','receivable']`, `OWNERSHIPS = ['leased','owned','ground_lease','sublease']`, `LEASE_STATUSES = ['active','committed','expired','terminated']`, `DATE_STATUSES = ['open','acknowledged','exercised','declined','done']`.

- [ ] **Step 1: Write the failing tests**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { isoDate, money, cleanLease, cleanProperty, cleanDate, cleanRentStep } from './clean.mjs';

test('isoDate accepts ISO and US dates, rejects junk', () => {
  assert.equal(isoDate('2026-12-31'), '2026-12-31');
  assert.equal(isoDate('12/31/2026'), '2026-12-31');
  assert.equal(isoDate('2026-02-30'), null);
  assert.equal(isoDate(''), null);
  assert.equal(isoDate('soon'), null);
});
test('money parses numbers and currency strings', () => {
  assert.equal(money('$5,041.67'), 5041.67);
  assert.equal(money(4000), 4000);
  assert.equal(money(''), null);
  assert.equal(money('abc'), null);
});
test('cleanLease requires name, property and a valid direction', () => {
  const bad = cleanLease({ name: ' ', direction: 'sideways' });
  assert.equal(bad.ok, false);
  assert.deepEqual(bad.problems.sort(), ['direction', 'name', 'property_id']);
  const good = cleanLease({ name: ' 10PH_10500 Roosevelt ', property_id: 7, direction: 'payable',
    expiration_date: '12/31/2029', monthly_base_rent: '$5,041.67', tags: ['a', '', 'a'], junk: 1 });
  assert.equal(good.ok, true);
  assert.equal(good.value.name, '10PH_10500 Roosevelt');
  assert.equal(good.value.expiration_date, '2029-12-31');
  assert.equal(good.value.monthly_base_rent, 5041.67);
  assert.deepEqual(good.value.tags, ['a']);
  assert.equal('junk' in good.value, false);
});
test('cleanLease rejects expiration before commencement', () => {
  const r = cleanLease({ name: 'x', property_id: 1, direction: 'payable', commencement_date: '2026-01-01', expiration_date: '2025-01-01' });
  assert.deepEqual(r.problems, ['expiration_date']);
});
test('cleanProperty defaults ownership and trims', () => {
  const r = cleanProperty({ name: ' 5801 Oxford Ave ', state: 'pa' });
  assert.equal(r.ok, true);
  assert.equal(r.value.ownership, 'leased');
  assert.equal(r.value.state, 'PA');
});
test('cleanDate needs a type and at least one date', () => {
  assert.equal(cleanDate({ type: 'Right to Renew' }).ok, false);
  assert.equal(cleanDate({ type: 'Right to Renew', lease_id: 3, notice_end: '2026-03-31' }).ok, true);
});
test('cleanRentStep needs a start date and an amount', () => {
  assert.equal(cleanRentStep({ lease_id: 1, start_date: '2025-01-01', monthly_amount: '5,041.67' }).value.monthly_amount, 5041.67);
  assert.equal(cleanRentStep({ lease_id: 1, monthly_amount: 5 }).ok, false);
});
```

- [ ] **Step 2: Run** — expect FAIL.
- [ ] **Step 3: Implement** `clean.mjs`: each `clean*` copies only known fields (the column list from Task 1), trims strings (max 500 chars, `description`/`body`/`notes` max 20,000), runs dates through `isoDate` (a non-empty value that fails to parse is a problem named after the field), money through `money`, validates enums, de-duplicates `tags`, and returns `{ ok: problems.length === 0, value, problems }`. `isoDate` must reject impossible dates by round-tripping through `Date.UTC`.
- [ ] **Step 4: Run** — expect PASS (7 tests).
- [ ] **Step 5: Commit** `feat(pm): payload validation`

---

### Task 3: Occupier import mapping

**Files:** Create `netlify/functions/pm-lib/import-map.mjs`, `import-map.test.mjs`

**Interfaces:**
- Consumes: `isoDate`, `money` from `clean.mjs`.
- Produces:
  - `parseCsv(text) → string[][]` (RFC 4180: quoted fields, doubled quotes, embedded newlines).
  - `rowsToObjects(rows) → object[]` keyed by header; a repeated header gets a ` (2)` suffix (the leases export has `Pie investments 2026` twice).
  - `mapLease(row, occupierId) → { property, lease }` 
  - `mapDate(row) → date | null`, `mapClause(row) → clause | null`, `mapContact(row) → { contact, leaseNames }`
  - `propertyKey(p) → string` (lowercased `address|city|state|zip`, punctuation and repeated spaces removed) so tenants at the same address share one property.

Mapping rules (exact CSV headers on the left):

| Leases CSV | Target |
|---|---|
| `Name` | lease.name |
| `Address Line One` + `Address Line Two`, `City`, `State`, `ZIP code` | property address fields; property.name = `Address Line One` + `, ` + `City` |
| `Owned?` = `Yes` | lease.direction `receivable`, property.ownership `owned`; otherwise `payable` / `leased` |
| `Status` (`Active`/`Expired`/`Committed`) | lease.status lowercased |
| `Description`, `Space Type`, `Term type`, `Rent structure` | same-named lease fields |
| `Area value` | lease.sqft, but values ≤ 1 are stored as null (0.1 is Occupier's placeholder) |
| `Execution date`, `Possession Date`, `Lease Commencement`, `Rent Commencement`, `Lease Expiration` | lease date fields |
| `Monthly Base Rent` | lease.monthly_base_rent (0 and 1 stay as given; flagged later by the unverified banner) |
| `Security Deposit` | lease.security_deposit |
| `Lessor name`, `Lessee name` | lessor, lessee |
| `Tags` | lease.tags, split on `;` or newline (not commas: tag text contains commas) |
| every remaining non-empty column | lease.custom[header] |

| Critical dates CSV | Target |
|---|---|
| `Lease` | matched to a lease by exact name |
| `Type`, `Description`, `Next Steps` | type, description, next_steps |
| `Notice Start`, `Notice End`, `Effective date` | notice_start, notice_end, effective_date |
| `Status` (always `unactioned`) | `open` |
| import_key | `occ:` + sha1 of `lease|type|notice_start|notice_end|effective_date|description` |

Clauses: `Clause Type`→type, `Section`, `Title`, `Description`→body, `Summary`, `Source Document`, `Page Number`→page. Return `null` when body is empty or equals `Occupier did not find this clause during abstraction.` import_key = `occ:` + sha1 of `lease|type|section|title|body`.

Contacts: one contact per distinct `email` or, when email is blank, per `first|last|company`. `Lease Name` gives the lease link (role `landlord` for payable leases, `tenant` for receivable; the caller decides using the lease's direction).

- [ ] **Step 1: Write the failing tests** covering: `parseCsv` on a field with a comma, a doubled quote and an embedded newline; duplicate-header suffixing; an owned row mapping to `receivable`/`owned`; `Area value` `0.1` → `sqft` null; tags `"Note - Entry starting on more recent term/agreement; Review - Estimated/Placeholder Term Dates"` → two tags; the "did not find this clause" row → `null`; two rows at `4462 Easton Avenue` giving the same `propertyKey`; `mapDate` producing a stable `import_key` for identical rows and a different one when `notice_end` differs. Use literal row objects in the tests, no file reads.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat(pm): Occupier import mapping`

---

### Task 4: API function

**Files:** Create `netlify/functions/pm.mjs`

**Interfaces:**
- Consumes: `ensureTables`, `pmLevel`, `clean*`, `requireActiveUser` (`./auth-lib/require-user.js`), `sql` (`./_shared/db.mjs`).
- Produces (all `POST` JSON `{ action, ... }`, responses `{ ok: true, ... }` or `{ error }` with 400/401/403/404):

| action | input | output |
|---|---|---|
| `probe` | – | `{ level }` (200 even when `level` is null, so the app can hide the tab) |
| `list` | – | `{ leases: [...], properties: [...] }`, leases joined with property address, `doc_count`, `next_date` (earliest open `notice_end` or `effective_date` ≥ today) |
| `lease` | `id` | `{ lease, property, amendments, rent_steps, dates, clauses, contacts, documents, notes }` |
| `saveProperty` | `property` (with `id` to update) | `{ property }` |
| `saveLease` | `lease` | `{ lease }` |
| `saveDate` / `saveRentStep` / `saveContact` (+ `lease_id`, `role`) | record | the saved record |
| `setVerified` | `id`, `verified` (bool) | `{ lease }` |
| `addNote` | `lease_id`, `body` | `{ note }` |
| `history` | `lease_id` | `{ history }` newest first, limit 500 |
| `import` | `{ dryRun, properties, leases, dates, clauses, contacts }` (mapped records; leases reference properties by `propertyKey`, children reference leases by `occupier_id` or lease name) | `{ report: { created, updated, skipped, unmatched: [...] } }` |

Handler skeleton (follow `tax-forms.mjs` exactly for the auth call shape):

```js
import { sql } from './_shared/db.mjs';
import { requireActiveUser } from './auth-lib/require-user.js';
import { ensureTables } from './pm-lib/schema.mjs';
import { pmLevel } from './pm-lib/access.mjs';

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

export default async (request) => {
  if (request.method !== 'POST') return json(405, { error: 'method' });
  const db = sql();
  const authed = await requireActiveUser({ headers: Object.fromEntries(request.headers.entries()) }, db);
  if (!authed) return json(401, { error: 'unauthorized' });
  const level = pmLevel(authed);
  let body; try { body = await request.json(); } catch { return json(400, { error: 'bad json' }); }
  if (body.action === 'probe') return json(200, { ok: true, level });
  if (!level) return json(403, { error: 'forbidden' });
  await ensureTables(db);
  const by = { id: String(authed.sub), name: authed.name || authed.username || '' };
  // switch (body.action) { ... }
};
```

Rules the implementation must follow:
- Every save: load the current row (if updating), run the cleaner, reject with 400 and `problems` if not ok, write, then insert `pm_history` (`entity`, `entity_id`, `lease_id`, `action` = `create` | `update`, `before`, `after`, `user_id`, `user_name`). An update whose cleaned value equals the stored row writes nothing and no history.
- `saveLease` sets `updated_at = now()`, `updated_by`. Changing any term date or `monthly_base_rent` on a verified lease clears `verified_at`/`verified_by`.
- No delete actions in phase 1.
- `import`: upsert properties by `propertyKey` (load the existing properties first and compute `propertyKey` for each in JS; no extra column), leases by `occupier_id`, dates and clauses by `import_key`, contacts by `import_key`. Imported leases keep `verified_at` null. With `dryRun: true`, run every check and return the report without writing. Batches are limited to 200 clauses per call (the script pages); the function must finish well inside 26 seconds.
- `history` and every read are admin-only like everything else.

- [ ] **Step 1:** Implement `pm.mjs` as specified.
- [ ] **Step 2: Verify locally** with `npx netlify dev` and a signed-in browser session: in the console, `fetch('/.netlify/functions/pm',{method:'POST',headers:{'Content-Type':'application/json',...authHeader},body:JSON.stringify({action:'list'})})` returns `{ ok:true, leases:[], properties:[] }`. Signed out returns 401.
- [ ] **Step 3: Commit** `feat(pm): API function`

---

### Task 5: Documents function

**Files:** Create `netlify/functions/pm-docs.mjs`. Read `netlify/functions/deal-docs.mjs` first and mirror its chunking, MIME/extension allowlist and size checks; the differences are the auth (portal session + `pmLevel`, not the deal token), the store name (`pcg-property`) and the table (`pm_documents`).

**Interfaces (POST JSON):**

| action | input | output |
|---|---|---|
| `create` | `lease_id`, `folder`, `name`, `mime`, `size`, `sha256` | `{ document_id, exists }` (`exists: true` and the existing id when the dedupe index already has that file: the import is re-runnable) |
| `chunk` | `document_id`, `index`, `data` (base64, ≤ 4 MB) | `{ ok }` |
| `finalize` | `document_id`, `chunks` | `{ document }` (verifies every chunk exists, total size matches, first bytes match the declared type; sets `status = 'ready'`) |
| `download` | `document_id`, `index` | `{ data, chunks, name, mime }` |

Blob keys: `doc/{document_id}/c{index}`. A document is never overwritten: `create` for a different sha256 under the same name makes a new row. `download` of a document whose `status` is not `ready` returns 404. Each `finalize` and `download` writes `pm_history` (`action` `upload` / `download`).

- [ ] **Step 1:** Implement. **Step 2:** Verify with one small PDF through `netlify dev` (create → chunk → finalize → download, compare sha256). **Step 3: Commit** `feat(pm): document storage`

---

### Task 6: Client logic

**Files:** Create `src/pm-api.mjs`, `src/pm-view.mjs`, `src/pm-view.test.mjs`

**Interfaces:**
- `pm-api.mjs`: `pmCall(action, body) → Promise<object>` (POST to `/.netlify/functions/pm` with `credentials: 'include'`, `cache: 'no-store'`, headers `{ 'Content-Type': 'application/json', ...authHeader() }` from `./portal-auth.mjs`; throws `Error(message)` carrying `.status` and `.problems` on a non-2xx); `pmDocs(action, body)`; `pmUploadDoc(leaseId, folder, file, onProgress)`; `pmDownloadDoc(documentId) → Blob`.
- `pm-view.mjs`: `fmtDate(iso) → 'MM/DD/YYYY' | '—'`; `daysUntil(iso, today)`; `filterLeases(leases, { q, direction, status, verified, expiringWithinDays }, today)`; `sortLeases(leases, key, dir)`; `totals(leases) → { count, payableMonthly, receivableMonthly, sqft }`; `leaseFlags(lease, today) → string[]` from: `expired-but-active` (expiration < today and status active), `no-documents` (`doc_count === 0`), `unverified`, `placeholder` (rent ≤ 1 or sqft null or tag contains `Placeholder`), `expiring-soon` (within 365 days).

- [ ] **Step 1: Write failing tests** for `fmtDate` (ISO → US, null → em dash, no timezone shift for `2026-12-31`), `daysUntil`, `filterLeases` (text search over name, address, city, lessor, lessee, store number; direction; verified; expiring window), `sortLeases` (nulls last in both directions), `totals` (payable and receivable summed separately, expired leases excluded), `leaseFlags` (each flag on and off).
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** `npm test` — PASS.
- [ ] **Step 5: Commit** `feat(pm): client logic`

---

### Task 7: Screen and registration

**Files:**
- Create: `src/screens/PropertyMgmt.jsx`
- Modify: `app.jsx` (import near line 49; tab entry in the executive and it arrays near lines 30343–30398; `ADMIN_GROUPS` near 53616; render line near 54711; `APP_VERSION`), `src/routes.mjs` (no `SLUG` entry needed: the address is `/property`)

**Interfaces:**
- Consumes: `pmCall`, `pmUploadDoc`, `pmDownloadDoc`, everything in `pm-view.mjs`, `btn`/`card`/`inp`/`O` from `../theme.js`, `fmtDollars` from `../../app.jsx`.
- Produces: `export function PropertyMgmt({ th, user })`.

Screen behaviour:

1. **Portfolio view** (default): header "Property Management"; four tiles from `totals` (Leases, Rent we pay / mo, Rent we collect / mo, Square feet); a search box; filter chips (All / We pay / Pays us; Active / Expired; Unverified only; Expiring in 12 months); a table: Name, Address, Side ("We pay" / "Pays us"), Landlord or Tenant (lessor for payable, lessee for receivable), Monthly rent, Expiration, Next date, Docs, Flags. Sortable headers. Row click opens the lease.
2. **Lease view**: back link; title with status and side badges; an orange banner "Not verified. Imported from Occupier on {created_at}; check against the lease documents." with a "Mark verified" button (and "Verified by {name} on {date}" with "Undo" when verified); tabs Summary, Rent, Dates, Clauses, Documents, Contacts, Notes, History.
   - Summary: fields in a two-column grid with an Edit button that turns them into inputs; Save calls `saveLease`; server `problems` highlight the fields.
   - Rent: `rent_steps` table with add/edit; empty state "No rent schedule yet."
   - Dates: table (Type, Notice start, Notice end, Effective, Days left, Status) sorted by the nearest of notice_end/effective_date; status dropdown saves through `saveDate`.
   - Clauses: type filter and text filter; each clause shows title, section, source document and page, body collapsed to 6 lines with "Show more".
   - Documents: grouped by folder; name, size, uploaded date; click downloads and opens in a new tab; "Upload" accepts multiple files with a progress line each.
   - Contacts, Notes (add a note), History (read-only list: when, who, what changed, field by field from `before`/`after`).
3. Loading and error states on every fetch (a red line with the server message and a Retry button). No silent failures.

Registration (make each change by matching how `deals` or `executive` is registered at the cited lines; verify the exact shape in the file first):

```jsx
// app.jsx, with the other screen imports
import { PropertyMgmt } from './src/screens/PropertyMgmt.jsx';
// executive and it tab arrays only
{ id: "property", label: "Property Management", icon: (c) => ICONS.checkCircle(c) },
// ADMIN_GROUPS: a top-level entry, shown only when the tab is in the user's tab list
{ key: 'property', id: 'property', icon: (c) => <Icon color={c} d={<><path d="M3 21h18"/><path d="M5 21V7l7-4 7 4v14"/><path d="M9 21v-6h6v6"/></>} />, label: 'Property', color: '#2E7D6B' },
// render
{tab === "property" && (user?.userType === 'executive' || user?.userType === 'it') && <PropertyMgmt th={th} user={user} />}
```

Confirm how `ADMIN_GROUPS` entries are filtered per role (read the code that maps over `ADMIN_GROUPS`) and make sure a role without the `property` tab never sees the group. If groups are not filtered by tab membership, add that filter for this entry only.

- [ ] **Step 1:** Build the screen. **Step 2:** Register, bump `APP_VERSION`, `npm run build` (must succeed with no new warnings).
- [ ] **Step 3: Verify in the browser** via `npx netlify dev`: as exec the "Property" group shows and `/property` loads an empty list; as a manager test account the group is absent and visiting `/property` shows nothing from this screen; the API returns 403.
- [ ] **Step 4: Commit** `feat(pm): Property Management screen (v23.xx)` including `app.js`.

---

### Task 8: Import runner

**Files:** Create `scripts/pm-import.mjs`

Usage:

```bash
PM_TOKEN='<portal session token>' node scripts/pm-import.mjs --base https://photos-test--pcg-ops.netlify.app --dry-run
PM_TOKEN='...' node scripts/pm-import.mjs --base https://uop.peoplecapitalgroup.com
PM_TOKEN='...' node scripts/pm-import.mjs --base https://uop.peoplecapitalgroup.com --documents
```

The token is the signed-in user's own session token, copied by the user from the browser (the script never asks for a password and never stores the token). The preview deploy uses the live database, so a dry run there is a real check and a non-dry run there is a real import.

Behaviour:
1. Read `../occupier-export/exports/*.csv` and `../occupier-export/manifest.json` (path resolved from the repo root's parent; `--export-dir` overrides).
2. Attach `occupier_id` to each lease by matching `manifest.json` names to the leases CSV `Name` (exact match after trim; abort listing any lease that does not match exactly one manifest entry).
3. Map with `import-map.mjs`. Print counts: properties, leases (payable / receivable), dates, clauses kept / skipped, contacts.
4. POST `import` in order: properties+leases (one call), contacts, dates, then clauses in pages of 200. With `--dry-run` every call carries `dryRun: true`. Print the server report after each call and exit non-zero on any error or any `unmatched` entry.
5. `--documents`: for each lease folder in `../occupier-export/documents/` (`{occupierId} - {name}`), resolve the lease id from a `list` call, then for each file compute sha256, `create` (skip when `exists`), upload 3 MB chunks, `finalize`. Subfolder name becomes `folder`. Print one line per file; at the end print totals and compare with the manifest count (153). Safe to re-run after an interruption.
6. Final check call `list` and print: leases 61, with documents 57, without documents 4.

- [ ] **Step 1:** Implement. **Step 2:** `--dry-run` against the preview deploy: expect 61 leases (40 payable, 21 receivable), 217 dates, 56 contacts, no unmatched. Fix mapping until clean.
- [ ] **Step 3: Commit** `feat(pm): Occupier import script`

---

### Task 9: Ship

- [ ] `npm test` (all passing) and `npm run build`.
- [ ] Run a code review of the full diff (auth on every path, no lease data in the repo, history on every write) and fix what it finds.
- [ ] `git fetch`; merge `origin/main`; resolve the `APP_VERSION` line (take theirs for `app.js`, rebuild); re-run tests.
- [ ] Preview deploy (`npx netlify deploy --alias photos-test`, with the untracked function files moved aside) and have the user check the empty section as exec.
- [ ] With the user's go-ahead: push to `main`, production deploy, confirm the live version string, confirm `/.netlify/functions/pm` returns 401 signed out.
- [ ] With the user's go-ahead and token: run the import (dry run, then real, then `--documents`); confirm the final counts; spot-check five leases against Occupier side by side.
- [ ] Update `CLAUDE.md`: add the section, functions, tables and blob store, and correct the stale version note and "Adding New Tabs" steps.

## Out of scope for phase 1

Alerts and digests, calendar feed, search across documents, saved views, map, rent roll, AI review, owned-property tables, accounting, `pm_access` (named non-exec users), deletes. Rent schedules stay empty until the phase 4 AI pass or a per-lease pull from Occupier.
