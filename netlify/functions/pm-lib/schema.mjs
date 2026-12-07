// Property Management tables. Created lazily (same pattern as tax-forms-lib / crew-time-off-lib).
// Uses db.query(text): the neon() client (@neondatabase/serverless 1.1.0) exposes .query(string, params?)
// for plain strings; the tagged-template form cannot take an interpolated DDL fragment like COMMON.
let ready = null;
const COMMON = `id bigserial PRIMARY KEY, created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by text`;
export const PM_TABLES = ['pm_properties', 'pm_leases', 'pm_amendments', 'pm_rent_steps', 'pm_dates',
  'pm_clauses', 'pm_contacts', 'pm_lease_contacts', 'pm_documents', 'pm_notes', 'pm_history',
  'pm_settings', 'pm_date_alerts', 'pm_alert_runs', 'pm_calendar_tokens'];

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

  // Phase 2 (critical-date alerts). Additive only: these tables hold live data.
  //   owner_user_ids   portal user ids for this one date; NULL = the default owners (pm_settings 'alert_owners')
  //   warning_tiers    days-before list for this one date; NULL = the default for its kind (pm-lib/alerts.mjs)
  //   acknowledged_key the deadline and warning tier the acknowledgement covers, e.g. '2027-03-31:90'
  await db.query(`ALTER TABLE pm_dates
    ADD COLUMN IF NOT EXISTS owner_user_ids jsonb,
    ADD COLUMN IF NOT EXISTS warning_tiers jsonb,
    ADD COLUMN IF NOT EXISTS acknowledged_at timestamptz,
    ADD COLUMN IF NOT EXISTS acknowledged_by text,
    ADD COLUMN IF NOT EXISTS acknowledged_by_id text,
    ADD COLUMN IF NOT EXISTS acknowledged_key text`);
  await db.query(`CREATE TABLE IF NOT EXISTS pm_settings (key text PRIMARY KEY, value jsonb NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(), updated_by text)`);
  // What the alert job has already sent, per date and per mode ('shadow' and 'live' never share a record).
  await db.query(`CREATE TABLE IF NOT EXISTS pm_date_alerts (
    date_id bigint NOT NULL REFERENCES pm_dates(id), mode text NOT NULL, deadline date,
    alerted_tiers jsonb NOT NULL DEFAULT '[]', last_alert_on date, alert_since date, escalated_on date,
    updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (date_id, mode))`);
  await db.query(`CREATE TABLE IF NOT EXISTS pm_alert_runs (id bigserial PRIMARY KEY, at timestamptz NOT NULL DEFAULT now(),
    day date NOT NULL, kind text NOT NULL, mode text NOT NULL, sent boolean NOT NULL DEFAULT false, summary jsonb)`);
  await db.query(`CREATE INDEX IF NOT EXISTS pm_alert_runs_at ON pm_alert_runs (at DESC)`);

  // Calendar feed links (pm-lib/calendar-feed.mjs). token_hash = SHA-256 hex of the link's token; the
  // token itself is never stored. One live (not revoked) link per user.
  await db.query(`CREATE TABLE IF NOT EXISTS pm_calendar_tokens (id bigserial PRIMARY KEY, user_id text NOT NULL,
    token_hash text NOT NULL UNIQUE, created_at timestamptz NOT NULL DEFAULT now(), last_used_at timestamptz, revoked_at timestamptz)`);
  await db.query(`CREATE UNIQUE INDEX IF NOT EXISTS pm_calendar_tokens_live ON pm_calendar_tokens (user_id) WHERE revoked_at IS NULL`);
}
