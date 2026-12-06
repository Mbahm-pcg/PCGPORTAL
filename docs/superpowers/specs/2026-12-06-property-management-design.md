# Property Management — Design Spec

Date: 2026-12-06
Status: draft for review. Nothing in this spec is built yet.
Base: `main` at v23.57 (synced with Ahmed's work on 2026-12-06).

## 1. Goal

Add a **Property Management** section to the portal that replaces Occupier for the
Rao Group portfolio: lease administration, critical dates with alerts, documents,
search, AI lease review, owned-property tracking, and (last) lease accounting.

## 2. Scope

In scope:

- The 61 leases in Occupier's "Rao Group Leases" view: 40 where a Rao entity is the
  tenant, 21 on owned properties where a Rao entity is the landlord.
- Both directions in one model: leases we pay (**payable**) and leases that pay us
  (**receivable**).
- Future leases and purchases: upload documents, AI extracts the terms, a person approves.

Out of scope:

- Pie Investments and PJ leases (the other 145 in the Occupier account).
- Occupier's Deal Tracker (the portal already has the Deal Pipeline).
- Equipment leases, Assets, Payables approval, Percentage Rent module: unused or empty
  in the Occupier account. The schema leaves room; no screens in the first build.

## 3. What Occupier holds today (measured 2026-12-06)

| Item | Count | Notes |
|---|---|---|
| Leases | 61 | 59 active, 2 expired; all "NNN"; 60 fixed term, 1 monthly |
| Critical dates | 217 | all status "unactioned"; types: Lease Commencement 61, Right to Renew 64, Lease Expiration 60, Rent Deposit Return 18, Auto-renewal 9, Right to Terminate 4, Security Deposit Burndown 1 |
| Clauses | 1,091 | 25 clause types; only 39 leases have any |
| Contacts | 56 | only 38 leases have any |
| Documents | 153 files | 4 leases have none; 21 leases have an "Amendments" folder |

Per lease, Occupier has: details, month-by-month rent schedule, clauses quoted from the
documents, critical dates (notice start, notice end, effective date, status), contacts,
amendments, comments, tasks, documents, change history, tags, and custom fields
(Group, Owned?, Lease Type, Payment Type, and expense fields that are blank).

Known data problems, which is why import is followed by a re-check (section 9):

- 12 leases tagged "Review - Estimated/Placeholder Term Dates".
- At least 11 owned-property records are shells: default dates (2025-01-01 to
  2026-12-31), $0 rent, 0.1 sf.
- 10PH_10500 Roosevelt shows expiration 2026-12-31 while its amendment text says
  2029-12-31, and its auto-renewal notice date (2026-03-31) passed unactioned.
- 11 leases tagged "Accounting relevant change post adoption date - potential
  additional measurement needed".

Extracted files live outside the repo in `ClaudePro/PCG/occupier-export/`
(lease data must never be committed or deployed as static files).

## 4. Architecture

Follows the post-v23.36 conventions: new screens in their own files, pure logic in
tested modules, Neon tables for records.

| Layer | Files | Responsibility |
|---|---|---|
| Screen | `src/screens/PropertyMgmt.jsx` (+ sub-screens `PropertyLease.jsx`, `PropertyReview.jsx`) | UI only. Imported by `app.jsx`. Inline styles, must work in the iOS shell. |
| Client logic | `src/pm-dates.mjs`, `src/pm-rent.mjs`, `src/pm-search.mjs`, `src/pm-api.mjs` (+ `*.test.mjs`) | Date rules, rent schedule math, filter/sort, fetch wrappers. |
| API | `netlify/functions/pm.mjs` | CRUD for properties, leases, dates, contacts, clauses, notes. One function, `action` switch, like `deals.mjs`. |
| Documents | `netlify/functions/pm-docs.mjs` | Chunked upload/download. New blob store `pcg-property`. Same chunking and allowlist as `deal-docs.mjs`. |
| Alerts | `netlify/functions/pm-alerts-cron.mjs` + `pm-alerts-run.mjs` (manual twin) | Daily tiered alerts and weekly digest. |
| AI | `netlify/functions/pm-abstract-background.mjs` | Lease abstraction (15-minute background function, polled). |
| Calendar | `netlify/functions/pm-calendar.mjs` | Tokenized ICS feed. |
| Server lib | `netlify/functions/pm-lib/*.mjs` (+ tests; folder added to `npm test`) | Table creation, validation, merge rules, alert selection, extraction schema. |

Registration: tab id `property`, label "Property Management", its own entry in
`ADMIN_GROUPS` (top-level, not under team-hub), render line beside Deals, `SLUG` entry
in `src/routes.mjs`, listed in `ACCESS_DEFAULT_OFF` so nobody sees it until granted.

Auth: every function calls `requireActiveUser`. Access is **exec and IT only**
(decided 2026-12-06). Store managers, DMs and every other role see nothing: no tab,
no tile, and the functions return 403. Three levels stored in `pm_access`
(view / edit / admin), with exec and IT as admin by default; the table exists so a
named person can be added later without a code change. Financial fields and
documents require view; edits require edit; access changes, deletes and accounting
require admin. Every write is logged (section 5, `pm_history`).

Reuse, not fork: the Deal Pipeline's tier logic (`src/deal-dates.mjs`) and chunking are
imported or copied into `pm-lib` with tests; Deal Pipeline tables are not shared. A deal
with status `handed_off` gets a "Create lease" action that pre-fills a lease from the
deal's fields and links back by `deal_id`.

## 5. Data model (Neon, created by `ensureTables` in `pm-lib`)

All tables have `id`, `created_at`, `updated_at`, `updated_by`. Money is `numeric(14,2)`.

- **pm_properties**: name, address, city, state, zip, lat, lng, `pc_number` (links to the
  store list), ownership (`leased` | `owned` | `ground_lease` | `sublease`), owner_entity,
  sqft, parcel_id, notes.
- **pm_leases**: property_id, name, `direction` (`payable` | `receivable`), status
  (`active` | `committed` | `expired` | `terminated`), lessee, lessor, suite, sqft,
  space_type, rent_structure, term_type, execution/possession/commencement/
  rent_commencement/expiration dates, security_deposit, description, tags (text[]),
  custom (jsonb), parent_lease_id (subleases), deal_id, occupier_id, `verified_at`,
  `verified_by`.
- **pm_amendments**: lease_id, execution_date, name, description, document_id.
- **pm_rent_steps**: lease_id, start_date, end_date, monthly_amount, kind (`base` |
  `abatement` | `option`), source (`occupier` | `ai` | `manual`), option_number.
- **pm_charges**: lease_id, type (cam, tax, insurance, admin, marketing, water, trash,
  other), amount, frequency, cap_note, start_date, end_date.
- **pm_dates**: lease_id (nullable) or property_id, type, description, anchor
  (`commencement` | `expiration` | `none`), offset_days, notice_start, notice_end,
  effective_date, `manual_override` bool, status (`open` | `acknowledged` | `exercised` |
  `declined` | `done`), owner_user, next_steps, warning_tiers (jsonb), alerted_tiers
  (jsonb), acknowledged_by/at.
- **pm_clauses**: lease_id, type, section, title, text, summary, document_id, page.
- **pm_contacts** and **pm_lease_contacts** (role: landlord, property manager, tenant,
  broker, attorney, lender).
- **pm_documents**: lease_id or property_id, folder, name, mime, size, sha256, blob_key,
  chunks, page_count, text_extracted bool, uploaded_by. Files are never overwritten; a
  replacement is a new row.
- **pm_doc_pages**: document_id, page, text, `tsv` (full-text index). Feeds search and
  quote checking.
- **pm_extractions**: lease_id, document_ids, model, status (`queued` | `running` |
  `review` | `approved` | `failed`), result (jsonb), error.
- **pm_field_sources**: lease_id, field, value, document_id, page, quote, confidence,
  status (`proposed` | `approved` | `rejected` | `superseded`), reviewed_by/at.
- **pm_history**: entity, entity_id, action, before (jsonb), after (jsonb), user, at.
  Append-only; no update or delete path in the API.
- **pm_saved_views**, **pm_notify** (per-user alert settings), **pm_access**.
- Owned-property tables (phase 5): **pm_tax** (assessed value, bill, due dates, appeal
  deadline), **pm_insurance**, **pm_loans** (lender, balance, rate, maturity, covenants),
  **pm_permits**. Their deadlines are written into `pm_dates` so one alert engine covers
  everything.

## 6. Critical dates and notifications

- A date is either anchored (computed from the lease: e.g. notice_end = expiration minus
  270 days) or manual. When an amendment changes the anchor, open anchored dates are
  recomputed and the change is logged. Acknowledged, exercised, declined, done and
  overridden dates are never recomputed.
- Alerts count down to the **notice deadline**, not the expiration.
- Default tiers: 365, 270, 180, 90, 30, 14 and 7 days before the deadline for options
  and expirations; 60, 30 and 7 for smaller deadlines (insurance, tax appeal, permits).
  Tiers are editable per date type and per user.
- Each date has owners. The default owners for every date are Mike and Sam (decided
  2026-12-06); both receive every alert, and either can acknowledge. A date can be
  reassigned individually. An alert that nobody acknowledges within 7 days escalates to
  the remaining admins. Inside 30 days it repeats weekly until someone marks it.
- Channels: email (Resend), push, the in-app bell, and SMS for anything inside 14 days,
  all via `_shared/channels.mjs`. De-duplication uses `alerted_tiers`, as the deal cron does.
- Weekly digest email: what is due in the next 90 days, what is overdue, what changed.
- ICS calendar feed per user through a tokenized URL (64-hex token, revocable).
- Problem alerts beyond dates: expired lease still marked active, lease with no
  documents, lease with unverified data, option deadline passed with status still open,
  insurance certificate expired.

## 7. Search and views

- One search box: lease and property names, addresses, store numbers, landlords,
  tenants, contacts, clause text, and document text (Postgres full-text over
  `pm_doc_pages` and `pm_clauses`). Document hits show the page snippet and open the
  PDF at that page.
- Portfolio grid with filters (direction, ownership, status, state, landlord, expiration
  range, rent range, tag, verified or not), column chooser, saved views, CSV export.
- Preset views: "Expiring in 12 months", "Notices due in 90 days", "Leases that pay
  us", "Needs review", "No documents".
- Map view using existing store coordinates; rent roll by month with money out and
  money in shown separately; occupancy cost per store (rent plus charges as a percent
  of sales, joined on `pc_number`).
- Lease page tabs: Summary, Rent, Dates, Clauses, Documents, Contacts, Notes, History.

## 8. AI lease review

Used for (a) checking every imported lease and (b) all future leases and purchases.

1. Upload PDFs to a lease (or to a new draft). Page text is stored in `pm_doc_pages`.
2. A background function sends the PDFs themselves to Claude (native PDF input, so
   scans and tables are read as pages) with a fixed extraction schema. The model id is
   one constant in `pm-lib`, set to the current Claude model at build time.
3. Each field comes back as: value, document, page, verbatim quote, confidence.
4. Server check: the quote must appear on the cited page's text (normalized
   whitespace). If it does not, the field is flagged "quote not found".
5. Documents are processed oldest to newest. Later amendments override earlier values;
   the overridden value is kept as `superseded` so the history of a term is visible.
6. Review screen: PDF page on one side, proposed values on the other, with the
   difference from the current record highlighted. Approve, edit or reject per field.
7. Dates, rent steps and options always require a person's approval. Nothing proposed
   by AI changes a lease or fires an alert until approved.
8. Every approval or edit is logged, and the edits become a test set for prompt changes.

Extraction fields: parties, guarantor, premises and sqft, all term dates, renewal
options (count, length, notice window, method, rent), rent steps, escalation type,
percentage rent, CAM/tax/insurance terms and caps, audit window, deposit, guaranty,
use/exclusive/radius, co-tenancy, go-dark, assignment and franchisor rights,
maintenance split (HVAC, roof, structure, lot), insurance requirements, default and
cure periods, holdover, relocation, ROFR/ROFO/purchase option, surrender, signage,
drive-thru. For deeds and loans: owner, parcel, lender, maturity, covenants.

## 9. Import from Occupier

One-time script, run locally, idempotent on `occupier_id` (safe to re-run):

1. Leases CSV → `pm_properties` (one per distinct address) and `pm_leases`. "Owned? =
   Yes" sets direction `receivable`. Match addresses to store numbers.
2. Critical dates CSV → `pm_dates` (status mapped to `open`, since all are unactioned).
3. Clauses CSV → `pm_clauses`; rows reading "Occupier did not find this clause" are skipped.
4. Contacts CSV → `pm_contacts` and links.
5. Document zips → `pm_documents` and `pm_doc_pages`, keeping the Amendments folder.
6. Rent schedules and amendments: not in the CSV exports. Pulled per lease from
   Occupier, or rebuilt by step 8's AI pass from the documents; decided after testing
   both on five leases.
7. Every imported lease starts as **unverified**, and shows a banner saying so.
8. AI re-check of all leases with documents, then a person reviews each. Shells and
   placeholder-date leases are prioritised.

## 10. Lease accounting (last phase, inputs pending)

- Payable leases: classification, lease liability and right-of-use asset from the rent
  schedule and a discount rate, monthly schedule, remeasurement on amendment, renewal
  or termination, year-end disclosure figures.
- Receivable leases: rental income schedule (lessor accounting), not the calculation above.
- Output: journal entries in a Sage Intacct import format, plus schedules as CSV.
- Blocked on the finance team: discount rate policy, adoption date and opening
  balances, short-term lease policy, chart of accounts mapping. The company's Occupier
  accounting setup was in progress in June 2026 but is not visible from the login used
  for this research.
- The first numbers must be reconciled to the books by the accountant before use.

## 11. Build order

1. **Foundation and import**: tables, access, section shell, portfolio grid, lease page,
   documents, import (section 9 steps 1 to 5 and 7).
2. **Dates and alerts**: date engine, tiers, cron, digest, ICS, problem alerts.
3. **Search and views**: full-text search, saved views, map, rent roll, occupancy cost.
4. **AI lease review**: extraction, review screen, re-check of all imported leases.
5. **Owned properties**: tax, insurance, loans, permits; tenant rent tracking.
6. **Lease accounting**: section 10.

Each phase ships on its own with a version bump, behind default-off access.

## 12. Testing

- Unit tests for date rules (anchors, recompute, tier selection, escalation), rent
  schedule math, merge and precedence rules, import mapping, quote checking.
- Import dry-run mode that writes a report (counts, unmatched addresses, skipped rows)
  and no rows.
- Alert cron has a manual twin with a "preview only" flag that returns what it would send.
- AI extraction is checked against five leases abstracted by hand before the full run.

## 13. Risks

- **A missed alert costs an option.** The cron records each run; a "last alert run"
  stamp is shown in the section and a missed day raises its own alert.
- **Wrong data looks official once it is in the portal.** Hence the unverified banner
  and mandatory review.
- **Retention.** Documents are never overwritten or hard-deleted from the UI; removal
  is an admin soft-delete.
- **Shared repo.** Ahmed is told before phase 1 starts. All work is in new files except
  the few registration lines in `app.jsx`; merge with `origin/main` before every deploy.
- **Sensitive data.** Rent and ownership details are restricted by `pm_access`;
  document downloads are logged.

## 14. Open questions

Answered 2026-12-06: access is exec and IT only; managers and DMs see nothing;
default alert owners are Mike and Sam.

1. Which portal account is Sam's, for alert delivery? (Occupier shows a Sam at two
   different email domains.)
2. Lease accounting inputs (section 10), deferred.
3. The four leases with no documents in Occupier: where is their paperwork?
