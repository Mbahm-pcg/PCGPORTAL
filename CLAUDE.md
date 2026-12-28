# PCG Company Portal — CLAUDE.md

## Project Overview
**PCG Unified Operations Portal (UOP)** — A React single-page application serving as the internal operations dashboard for People Capital Group, a Dunkin' franchise operator with 45+ stores across 8 districts in the Philadelphia region.

**Live URL:** https://pcg-ops.netlify.app
**Hosting:** Netlify (Pro plan) — bundled static SPA + serverless functions + Netlify Blobs + Neon Postgres
**Version:** Single source of truth is the `APP_VERSION` constant in `app.jsx` (v23.61 at the time of writing; read the constant, not this line), rendered in both the sidebar footer and the Admin · System "Portal version / live build" field. **Increment on every code change.**

---

## Architecture

### Tech Stack
- **Frontend:** React 18.2.0 (loaded from CDN), authored in JSX, bundled with **esbuild**
- **Backend:** Netlify Functions (Node.js serverless)
- **Storage:** Netlify Blobs (`pcg-portal` store) + **Neon Postgres** (relational) + localStorage (client state)
- **ORM:** Drizzle ORM + drizzle-kit (schema in `db/schema.ts`)
- **Styling:** Inline `style={}` objects — no CSS framework (no Tailwind, no Bootstrap)
- **Fonts:** Google Fonts — Raleway (headings, 600-900), Source Sans 3 (body, 300-700)
- **PWA:** Service worker for push notifications, manifest.json for installability

### Build Step (IMPORTANT — this changed)
The app **is bundled**. You edit JSX source, then build to `app.js`, which `index.html` loads.

```bash
npm run build      # esbuild app.jsx --bundle --outfile=app.js --jsx=transform --platform=browser
npm run watch      # same, with --watch for live rebuilds during development
```

- **Source of truth:** `app.jsx` (~1.8MB, the bulk of the app) + `src/icons.jsx` + `src/theme.js`
- **Build output:** `app.js` — **committed and served**. Always rebuild before committing/deploying so `app.js` matches the JSX source.
- React/ReactDOM and other libs (pdf.js, xlsx, jspdf, html2pdf, Chart.js, reveal.js, pptxgenjs, Google GSI) are loaded via CDN `<script>` tags in `index.html` and referenced as globals (`React`, `window.Chart`, etc.) — they are **not** bundled.
- `index.html` is a thin shell: `<div id="root"></div>` + `<script src="app.js"></script>`.
- `build:babel` (legacy Babel build) and `build:src` (future `src/main.jsx` entry) scripts exist but the **active build is esbuild on `app.jsx`**.

### File Structure
```
app.jsx                 — Main app source (~1.8MB, most components inline)
src/icons.jsx           — Icon, OrionIcon, ICONS, CAT_ICONS_SVG (SVG icon system)
src/theme.js            — BRAND_CONFIG, DARK/LIGHT themes, getTheme(), btn/inp/card helpers
app.js                  — esbuild bundle output (committed, served)
index.html              — Thin HTML shell (CDN libs + #root + app.js)
sw.js                   — Service worker (push notifications)
manifest.json           — PWA manifest
netlify.toml            — Build config, scheduled functions, headers
package.json            — Dependencies + build scripts
drizzle.config.ts       — Drizzle config (postgresql, schema → netlify/database/migrations)
db/
  schema.ts             — Postgres schema (users, tickets, chat, notifications, audit_log, …)
  index.ts              — DB client export
netlify/functions/      — Serverless functions (see below)
docs/                   — Roadmaps, specs, update logs
```

---

## Netlify Functions

```
netlify/functions/
  # ── Pulse POS (sales) ──
  pulse.js                    — Pulse POS API proxy (CORS bypass)
  pulse-cron.js               — Scheduled daily sales notification wrapper
  pulse-hourly-snapshot.js    — Hourly sales + weather snapshot
  pulse-notify.js             — Daily sales notification builder (push + email)
  # ── Labor (Paycor) ──
  paycor.js                   — Paycor API OAuth proxy
  labor-cron.js               — Scheduled labor cost aggregation
  labor-cron-background.js    — Background wrapper for manual refresh (15-min timeout)
  labor-cron-warmup.js        — Saturday pre-warm
  schedule-alerts.js          — Labor schedule risk alerts (≥26% projected → DM/mgr push+email)
  no-clockin-cron.mjs         — No clock-in alerts: 30 min → manager, 60 min → absent to manager + DM (SMS + push + email)
  no-clockin.mjs              — Manual exec/IT endpoint for it: dry run + `?sendTest=1` (scheduled fns can't be hit over HTTP — empty 403)
  no-clockin-lib/run.mjs      — Shared engine used by both
  # ── Minor Timecard Compliance (PA minor labor law) ──
  minor-timecard-detect-cron-background.mjs — Sunday: scans every store's under-18 crew for the
                                closed week, flags hours strictly OVER 5 (exactly 5.0h is the limit,
                                not a violation of it) with no qualifying 30-min break, emails the
                                manager — or the DM immediately if the store has no manager account/
                                email on file at all, rather than silently notifying nobody until
                                Monday (`-background` = 15-min budget; it WILL exceed 60s)
  minor-timecard-followup-cron.mjs — Daily: re-checks each open issue against live Paycor (same
                                strictly-over-5-hours rule), auto-resolves, escalates from the Monday
                                after the week closes to DM + the manually-curated "Minor Timecard"
                                notify list (Admin · Notifications tab, `pcg_minor_timecard_notify_v1`
                                — NOT every office_staff account; add/remove exactly who should get
                                it). A manager or DM's own email is hard-excluded from this curated
                                list in code (not just convention) — confirmed real 2026-10-06: the
                                list has no store/district scoping at all, so a manager/DM account
                                sitting in it (the original 43-manager bulk-add, or later 4 real DMs
                                added on purpose) got paged for every store/district network-wide
                                instead of just their own. Explicit requirement: a DM only ever sees
                                their own district's stores, a manager only ever their own store — no
                                code path may widen that. See `resolveNotificationRecipients`
                                (src/minor-timecard-lifecycle.mjs) for the exact manager/DM-fallback/
                                escalation/exclusion recipient logic.
                                `applyResolutionCheck` (src/minor-timecard-lifecycle.mjs) now refreshes
                                `consecutiveHours`/`longestGapMinutes` on an issue from the SAME live
                                re-check every day it stays open, not just on resolve (fixed
                                2026-10-05: a manager correcting a timecard in Paycor AFTER detection —
                                e.g. adding a missed meal punch — left the issue's displayed hours/
                                break frozen at whatever was true at first detection, forever, even
                                though the email's clock-in/out text was already re-derived fresh each
                                time; confirmed live with Jessup Charlotte/Tollgate, 9/27 and 10/3).
  minor-timecard-resolve.mjs  — Manual "Mark Resolved" endpoint (exec/IT/DM, DM district-scoped)
  minor-turns-18-cron.mjs     — daily 9am ET (v23.76): employees (active and terminated) who turned 18 (today, or the last 7 days
                                if a run was missed) → one email to Admin · Notifications · Turned 18
                                (`pcg_minor_turns18_notify_v1`) to remove the minor policy in Paycor BY HAND —
                                Paycor's API has no policy-assignment call, so the portal never removes it.
                                Birthdays from employee_directory (4am Paycor sync); each person emailed once
                                (`pcg_minor_turns18_sent_v1`); empty list = nothing sent or marked.
                                Logic + tests: src/minor-turns-18.mjs.
  # ── Office Hourly Time Clock (office/corporate staff, Paycor legal entity 193872) ──
  office-clock-punch.mjs      — office_staff's own punch (clock in/meal/clock out) + today's list;
                                409s if the caller isn't linked (paycor_employee_id + paycor_department_id
                                both set) — the real enablement gate in the feature, re-checked live.
                                Tab/tile VISIBILITY is also per-person now (2026-10-02, not just role):
                                `user.officeClockLinked` (set at login in portal-auth.mjs's `issue()`
                                from those same two columns) decides whether an office_staff account
                                sees the tab/mobile-landing/tile at all — someone not yet linked sees
                                nothing to click, rather than a tile that would just 409. Stale until
                                next login/token refresh if linked/unlinked mid-session, same as every
                                other session field here.
  office-clock-review.mjs     — exec/IT: pay-period review/edit + fires the background Paycor send.
                                Locking (revised 2026-10-02): the CURRENT period only is freely
                                editable — any other period locks automatically the instant it's no
                                longer current ("9/26 or 9/12 is the actual past"), regardless of
                                whether it was ever sent to/confirmed by Paycor. `isPeriodFinalized`
                                (fully sent + every punch `confirmed`) still exists but is now just one
                                of two reasons a period can be locked, kept for the background sender's
                                own I1 check and for UI messaging. exec/IT can deliberately reopen an
                                old period (`unlockPeriod`) and re-close it (`lockPeriod`) — both
                                audit-logged (`office_clock_period_overrides` table + `audit_log`).
                                Unlocking NEVER bypasses the separate, unconditional per-punch check: a
                                punch Paycor has already confirmed can still only be corrected in
                                Paycor's own timecard editor — there is no delete/undo API for it, so
                                this app refuses to silently diverge from what Paycor actually has.
                                Linking an office_staff account to Paycor is a live name/employee-
                                number search against Paycor's own roster (`employeeSearch` action) —
                                IT picks a match, the real employee/department GUIDs are saved via
                                `users.mjs`'s `update` action, never hand-typed (an earlier paste-the-
                                display-value form caused a real CreatePunches 400 — Paycor's GUID
                                isn't what its own UI shows)
  office-clock-send-background.mjs — stages each linked employee's exact worked hours into Paycor's
                                PAYGRID (`stagePayrollHours`, v2, employeeId-keyed) — NOT CreatePunches
                                (switched 2026-10-02: CreatePunches for this legal entity returned
                                inconsistent "tparnerhubapi"-tagged errors, including a confirmed-valid
                                EmployeeId rejected outright and a request that returned an ambiguous
                                2xx then "duplicate request" on retry with nothing ever created, and
                                has no delete/undo API at all). Paygrid staging is synchronous (no
                                tracking-ID/polling) and, per Paycor's own confirmation, only stages
                                data for human review — a human still reviews/submits in Paycor's own
                                UI, and a re-stage (stable processId + replaceData:true) safely
                                corrects a mistake any time before that real submit — strictly safer
                                than CreatePunches ever was. Hours still come entirely from the real
                                clock-in/clock-out data; this file's own added responsibility is
                                splitting each of the period's two Sunday-Saturday workweeks into
                                Reg (<=40 hrs) / OT (>40 hrs) independently at the standard weekly
                                FLSA threshold (`weeklyRegOtFromPunches`, src/office-clock-lib.mjs) —
                                CreatePunches would have left that to Paycor's own Time Policy engine
  office-clock-compare.mjs    — exec/IT: read-only validation — app punch counts vs. Paycor's own
                                employeePunches for the same linked employees/date range
  # ── Orion Analyst (AI) ──
  analyst.js                  — Analyst entry
  analyst-cron.js             — Scheduled analyst runs (DM briefs, anomaly scans, exec reports)
  analyst-cron-background.js  — Background analyst wrapper
  analyst-report-background.js— Long-running report generation
  analyst-lib/                — Analyst modules: anomaly, audit, cache, cases, claude,
                                data, kb, prompts, reports, reports-gen
  # ── Knowledge Base ──
  kb-search.js / kb-manage.js / kb-embed.js / kb-sync.js / kb-sync-background.js
  # ── Reports / P&L / Reconciliation ──
  pnl-cron.js / pnl-cron-background.js
  reconciliation.js / reconciliation-cron.js
  reports-backup.js
  employee-hours-report-background.mjs — exec/IT/office_staff, on-demand (Tools hub): one store, any
                                date range, per-employee hours in weekly columns + total. Combines raw
                                Paycor punches (who worked) with employeePunches (the "timecard" copy,
                                authoritative whenever available) — see this file's header for the
                                exact merge rule. Fetches the punches side ONE WEEK AT A TIME, not the
                                whole range in one call — confirmed 2026-10-08 that a busy store's full
                                multi-week punch history can take longer than Paycor's own 20s timeout
                                to assemble in a single response.
  weekly-hours-schedule-report-cron.mjs — scheduled Mon 7am ET: emails Ahmed a network-wide (all 45
                                stores) workbook for the previous Sun-Sat week — Timecard sheet (raw
                                Paycor punches only, NOT the employeePunches-reconciled version the
                                on-demand tool above uses, to keep a 45-store weekly job fast) + Schedule
                                sheet (posted Paycor shifts). Recipient is hardcoded, not a notify list.
                                Dates shown as MM/DD/YYYY; internal logic/Paycor calls stay ISO.
  weekly-hours-schedule-report-manual-background.mjs — exec/IT manual trigger for the above, for a
                                specific past week (`{ weekStart?, weekEnd? }`, ISO, defaults to the
                                same previous-week calc) — scheduled fns can't be hit over HTTP, same
                                reason no-clockin.mjs exists alongside no-clockin-cron.mjs.
  paycor-webhook-background.mjs — receives Paycor's Time.Punch.Data webhook events and runs a
                                targeted tips reconcile (runReconcileForDates, tips-reconcile-cron.mjs)
                                for just the affected store the moment a DM/manager manually edits a
                                punch in Paycor — real-time fix for the gap where a manual mid-period
                                correction older than the daily reconcile's 3-day window would
                                otherwise only self-correct once that period's finalize-gate settle
                                pass runs at period close (2026-10-02). UNVERIFIED payload shape
                                (built from Paycor's publicly documented event fields, not a
                                confirmed real delivery yet) — defensive by design: logs the full raw
                                payload every time, debounces per store (60s), and only ever reconciles
                                a bounded 3-day window for the one affected store even if parsing is
                                incomplete. Signature verification via `PAYCOR_WEBHOOK_SECRET` is
                                skipped (with a loud warning) until that env var is set — safe to
                                deploy ahead of actually registering the webhook with Paycor, but set
                                it immediately once registered. Registration itself is manual, via
                                paycor.mjs's `registerWebhook`/`listWebhooks` actions (exec/it only) —
                                not yet exercised against production.
  # ── W-4 / W-9 (v23.52) ──
  tax-forms.mjs               — Tools · W-4 / W-9 staff side: W-4 request → W-4 approval list (an approver's own
                                skips it) → private link emailed (Resend-tracked) → Complete; W-9 (W-9 senders list,
                                any role) goes straight out. Lists: pcg_w4_approvers_v1, pcg_w4_done_v1 (payroll),
                                pcg_w9_senders_v1, pcg_w9_done_v1 (payables). Tile starts OFF for manager/dm/director
                                (src/access-defaults.mjs — default-off Access Matrix entries).
  tax-forms-form.mjs          — the no-login form (?taxform=<token>): fills the OFFICIAL IRS form (embedded by
                                scripts/embed-irs-forms.mjs → _shared/irs-forms.mjs), encrypts answers + PDF
                                (_shared/tax-crypto.mjs), files in Drive, tells the completed list a Drive link only.
                                The SSN/TIN is typed by the person and never logged / emailed / shown unmasked.
  # ── Bank Deposit Slip (v23.79, phone only) ──
  deposit-slips.mjs           — manager / DM / Director (and exec/IT) photograph the TD deposit receipt on the phone
                                (src/screens/DepositSlip.jsx: store → photo → AI read → confirm → submit). `read` asks
                                Claude to read amount/date/time/last-4 (costs API money per photo); the person confirms
                                or fixes it and picks the ONE cash day the slip is for (v23.98, user: each day is its own deposit; suggests the oldest due day with no slip yet — Saturday, then Sunday on a Monday).
                                Exact duplicate = refused; another slip for the same day = warn + confirm. Table
                                `deposit_slips` (self-created; `edited_fields` = what the person changed from the AI read).
                                Photos in their OWN blob store `pcg-deposit-slips`. Role + stores re-read from `users` every
                                call. Starts OFF for manager/dm/director (Access Matrix `tools-hub:deposit-slip`).
                                Finance view: Cash Management › Deposit Slips (src/screens/DepositSlipsReview.jsx) —
                                slip vs POS cash (`compareToPos`) and vs bank file (`findInBankFile`), src/deposit-slips.mjs.
  deposit-watch-cron-background.mjs — v23.87, 8 PM ET daily (schedule 0 0,1 UTC, runs only at ET hour 20; once
                                per evening). End-of-day list → Admin · Notifications › Deposit end-of-day list
                                (`pcg_deposit_summary_notify_v1`). Missing or short by ANY amount (slip total < POS cash
                                for the days it covers): manager + DM + DO every evening until fixed; from the day after
                                it was due also `pcg_deposit_escalation_notify_v1`. Cash day D due D+1 (Sat/Sun → Mon).
                                Switch Off/Test/Live + start date + "Send a test now" + Clear (exec/IT) on Cash Management ›
                                Deposit Slips (blob `pcg_deposit_watch_v1`). POS cash cached in `deposit_pos_cash`;
                                clears in `deposit_watch_clears`. Rules + tests: src/deposit-watch.mjs.
                                v23.88: running balance per store — extra in a later deposit pays off the oldest open
                                short/missing first ("made up", reminders stop); leftover extra carries forward.
                                Slips sharing any cash day are checked as one group.
                                v23.89: every slip photo is also copied to Google Drive (Shared Drive DEPOSIT_DRIVE_FOLDER_ID,
                                default 0AHbX-c7Av5eWUk9PVA; store → month), on submit and caught up by the 8 PM run
                                (_shared/deposit-drive.mjs; tagged, never twice). Removed slip → Drive copy renamed "REMOVED - …".
                                The service account must be a member (Content manager) of that Shared Drive.
                                v23.90: phone store list grouped by district with a mark per store for the cash day(s) due
                                (green Deposited / amber Short or Part done / red Missing; `storeDepositStatus`), POS from the
                                8 PM cache only. exec/IT also get a "Test store" (pc TEST, not in STORES).
                                v23.91: "Choose from photos" beside the camera. v23.92: bank holidays (Fed calendar,
                                `bankHoliday`) move the due day; open missing/short days never drop off (from start date,
                                no 14-day limit); same photo (sha256 `photo_hash`) or same slip sequence at another store
                                refused, same date+time+amount at another store asks to confirm; older open days shown on
                                the phone list + a status card on the photo step; a store with no leader email → escalation
                                list from day one.
                                v24.01: simpler phone flow: store list opens on "Needs deposit"; one "Add slip photo" button (no capture
                                attr, phone offers camera/library); clear read = "Does this look right?" card + Submit, fields only on
                                "Fix something" or an unsure read (empty field amber); done screen offers the next open day.
  # ── Violation Notice signing flow (v23.79–86) ──
  violation-notice.mjs / violation-sign.mjs — manager/DM/DO → HR approves ('awaiting_employee') → employee signs
                                → Drive. Employee doesn't sign (3 days after approval, "I don't want to sign" on the
                                link, or "Refused" in person) → back to HR ('hr_unsigned', approvers emailed + texted,
                                daily reminder): file with "No witness", or send to a witness ('awaiting_witness'; witness
                                link unsigned 3 days → filed automatically). 3-day steps: `fileUnsignedNotices`, run from
                                pay-increase-reminder-cron. Link signatures stamp onto violation_notices.pdf (current copy).
                                exec/IT can delete an unfiled notice (status 'deleted').
  # ── Property Management (v23.58, exec/IT only) ──
  pm.mjs                      — Admin · Property Management API: leases we pay and leases that pay us, properties,
                                critical dates, clauses, contacts, notes, change history, and the one-time
                                Occupier import (`importPrepare` parses the export text and writes nothing;
                                `import` is idempotent on occupier_id / import_key and skips what is there).
                                Access is `pmLevelFresh` (pm-lib/access.mjs): role re-read from `users` on EVERY
                                request, and it fails CLOSED (503) on a DB error — unlike requireActiveUser.
                                Every write is validated (pm-lib/clean.mjs) and appended to `pm_history`.
                                Changing a term field (dates, rent) clears `verified_at` in the same UPDATE.
  pm-docs.mjs                 — lease documents: create / chunk / finalize / download, 3 MB pieces, in their OWN
                                blob store `pcg-property` (never `pcg-portal`: storage.mjs has no sign-in check).
                                MIME type comes from the file extension only, never from the uploader.
  pm-alerts-cron.mjs          — daily 12:15 UTC critical-date alerts + Monday digest (v23.62). Rules in
                                pm-lib/alerts.mjs, delivery in pm-lib/alerts-run.mjs. Sends nothing until default
                                owners are picked (Property Management › Alert settings) AND `PM_ALERTS_LIVE` is set.
                                Sent-state lives in `pm_date_alerts` per mode, so a shadow trial can't use up real alerts.
  pm-calendar.mjs             — GET ?t=<64 hex>: per-user ICS feed of the dates that user owns (v23.63). Token stored as a
                                sha256 hash in pm_calendar_tokens; role re-read on every request; 404 on anything invalid.
                                Logic in pm-lib/calendar-feed.mjs + pm-lib/ics.mjs. Created/revoked via pm.mjs calendar* actions.
  pm-review.mjs               — AI lease review (v23.65): get / status / start / approve / edit / reject / approveAll.
                                Claude reads a lease's PDFs and PROPOSES values (page + verbatim quote, quote checked
                                against pm_doc_pages). Nothing changes a lease until a person approves; approvals go
                                through pm.mjs `save` (same validation + history). Dates, rent, deposit, rent steps and
                                options are never in "approve all". OFF until env `PM_REVIEW_ENABLED=true`; one lease
                                per start, no bulk start; cost ceiling per run in pm-lib/review-config.mjs.
  pm-review-background.mjs    — the 15-minute runner for one review run (pm-lib/review-run.mjs). Costs API money.
  pm-lib/                     — schema.mjs (`ensureTables`), access.mjs, clean.mjs, import-map.mjs (Occupier
                                CSV → records), import-build.mjs (whole export → import payload)
  # ── Construction / Projects (Philadelphia open data) ──
  philly-data.js              — 6 city APIs: property, licenses, violations, 311, crime, appeals
  philly-zoning.js            — Zoning + AIS address normalization (OPA lookup)
  # ── Food Cost ──
  food-cost.js                — Food cost catalog + recipe/BOM matching
  # ── Notifications / Comms ──
  notify.js                   — Email via Resend
  email-send.js               — Email via Google SMTP (nodemailer)
  email-sync-cron.js          — Hourly Gmail inbox poll (Google service account)
  push.js                     — Web push subscription mgmt + send (VAPID)
  sms.js                      — SMS via Textbelt (open endpoint: { to, message, reason } sends; { action:'quota' };
                                { action:'log' } exec/IT = this month's text log)
  _shared/sms-log.mjs         — v23.77: EVERY text is saved in `sms_log` (when, reason, number, ok/failed) — via
                                channels.mjs sendSms (pass `{ reason }`), pulse-notify's own sender, and sms.mjs.
                                Shown in Admin · Data "Texts by reason, this month". Interview reminders, hire
                                alerts (INTERVIEW_TEXTS_ON), vehicle + food license alerts (TEXTS_ON) are EMAIL ONLY
                                since v23.77 (user: texts cost too much).
  # ── Storage / DB / Auth / Misc ──
  storage.js                  — Netlify Blobs CRUD wrapper
  db.js                       — Neon Postgres client (NEON_DATABASE_URL)
  db-migrate.js               — Manual schema migration trigger
  trusted-devices.js          — 2FA trusted-device registry (Netlify Blobs)
  mcp.js                      — MCP endpoint: exposes Pulse/Labor/Analyst as MCP tools
  weather-forecast-cron.js    — Daily weather forecast
  reviews-cron.js / reviews-cron-background.js — Google Reviews + sentiment
  daily-feed.js               — Daily quotes + news headlines
  # ── iOS app ──
  widget.mjs                  — iPhone home/lock-screen sales widget (v23.40). POST {action:'token'} with a
                                portal session → 90-day READ-ONLY widget key (kind 'portal-widget', never
                                accepted as a portal session); GET with that key → today's sales, vs same
                                time last week, labor %, WTD, top 5 stores (src/widget-summary.mjs over
                                execToday). Scope = the Joy rule: manager → own store, DM/Director → own
                                districts, exec/IT/office → network, others → 403. Role/store/district are
                                re-read from Neon on every call, and a deactivated or signed-out-everywhere
                                user stops getting data at once; fails CLOSED on a DB error. iOS side:
                                ios/App/PCGWidget + ios/App/Shared, see docs/IOS_APP.md.
                                Also ?view=clock + POST {action:'punch'} (office time clock widget; office_staff
                                + linked only, next-punch-only, source 'widget') and ?view=approvals (counts from
                                approval-inbox.mjs collectApprovalItems — shared with the sign-in popup).
                                Keys carry a per-device id (`did`, kept through renewals); POST {action:'revoke'}
                                (app Sign out) adds it to `widget_revoked_devices` (self-created table) and that
                                device's key stops working server-side.
                                v23.41: usernames in env `WIDGET_DEMO_USERNAMES` (App Store reviewer) get sample
                                sales/approvals and a practice clock (`widget_demo_punches` table, never
                                office_clock_punches/Paycor) — src/widget-demo.mjs. Inside the app (UA
                                `PCGPortalApp/`, src/native-app.mjs `IN_IOS_APP`) the portal hides Google
                                sign-in, web push and Face ID/passkeys (until IOS_PASSKEYS_READY).
```

### MCP Endpoint
`mcp.mjs` exposes Pulse, Labor, and Orion Analyst data as MCP tools over HTTP at
`https://uop.peoplecapitalgroup.com/.netlify/functions/mcp` (auth: `Bearer $PCG_MCP_SECRET`).
Compatible with Claude Desktop / Claude Code / any MCP client. v22.18 added the read-only
executive tools `get_exec_today`, `get_exec_week`, `get_exec_districts`, `get_exec_development`,
`get_exec_health`, `get_exec_attention` — the same builders (`netlify/functions/exec-lib/exec-data.mjs`)
that feed the portal's Executive page (`src/executive-view.jsx`, `analyst.mjs` action `exec`), so an
agent and the page always read the same numbers. Blob/Neon reads only; no live POS or Paycor calls.

### Executive view (v22.18)
Admin > Executive (exec/IT; pinnable; default-pinned). Five tabs — Today, Week, Districts & DMs,
Development & supply, Data health — one `exec` read per tab. House rule for every sales figure:
current, then vs last week, then vs last year, compared like for like (same hours / same days).
Day-level vs-last-year is not held in any blob (history is 30/90 days), so it appears only on the
Week tab (uploaded weekly report).

---

## Deployment

### Commands
```bash
npm run build                # Rebuild app.js from app.jsx (DO THIS before deploying)
npx netlify deploy --prod    # Production deploy (from project root)
npx netlify deploy           # Preview deploy
npx netlify status           # Check auth + site link
```

### Scheduled Functions
| Function | Schedule (UTC) | Notes |
|----------|----------------|-------|
| `labor-cron` | `0 11,16,21 * * *` | 7am/12pm/5pm ET labor aggregation |
| `labor-cron-warmup` | `45 3 * * 0` | Sat 11:45pm ET warmup |
| `pulse-cron` | `0 2 * * *` | 9pm ET daily sales notify |
| `pulse-hourly-snapshot-background` | `30 2 * * *` | sales + weather snapshot (v22.18: scheduled on the `-background` wrapper — the sync run was cut off at 15 s and retried 3x nightly) |
| `pulse-compare-cron-background` | `*/30 * * * *` | "today so far" Pulse cache (`pcg_pulse_today_v1`); renamed to `-background` in v22.18 (p99 was at the 15 s wall) |
| `analyst-cron-background` | `0 11,14 * * *` | DM briefs + anomaly/exec reports + DM scorecard (daily since v22.18). The schedule lives on the `-background` wrapper; `analyst-cron.mjs` has none (manual POST = smoke test only). Run lock `analyst/cron-lock`, heartbeat `recordHealth('analyst')`. Auto-close of cleared "New" cases is limited to the anomaly types that hour's run could evaluate (`evaluableAnomalyTypes`, v22.19) — the 7 AM run judges zero-sales/overtime only, labor and sales drops start at 9 AM ET |
| `schedule-alerts` | `0 10 * * 1,4` | Mon/Thu 6am ET labor risk alerts |
| `weekly-hours-schedule-report-cron` | `0 11 * * 1` | Mon 7am ET; emails Ahmed a network-wide (all 45 stores) workbook — Timecard sheet (raw Paycor punches, not the employeePunches-reconciled version the Tools-hub Hours Report uses) + Schedule sheet (posted shifts), both for the previous Sun–Sat week |
| `no-clockin-cron` | `*/15 * * * *` | log-only until `NO_CLOCKIN_LIVE=true`; scheduled shifts with no punch |
| `minor-timecard-detect-cron-background` | `0 10 * * 0` | Sun 6am ET; log-only until `MINOR_TIMECARD_LIVE` is set; PA under-18 break violations for the closed week |
| `minor-timecard-followup-cron` | `30 11 * * *` | 7:30am ET daily re-check/escalation; **90 min after detect on purpose** — both write `pcg_minor_timecard_issues_v1` |
| `minor-turns-18-cron` | `0 14 * * *` (inline `config`) | 9am EST daily; "turned 18 — remove the minor policy in Paycor" email to Admin · Notifications · Turned 18 |
| `reports-backup` | `59 4 * * *` | nightly rolling 7-day backup |
| `pay-increase-reminder-cron` | `*/15 * * * *` | Daily reminders (every 3 hours until v23.78), 8am–9pm ET, for anything waiting on an approver: Pay Rate Change (approval + office step), Violation Notice, Missing Hours, Transfer Notice and Time Off Request (v23.22) |
| `pay-rate-queue-cron` | `*/15 * * * *` (inline `config`, 7am–9pm ET) | Pay Rate Change → Paycor: on a raise's effective date reads Paycor (read-only) and tells Admin · Notifications · Pay Increase Paycor update "starts today" / "check Paycor"; also sends anything left `queued`. Writes to Paycor only through `pushPayRate`, and only while exec/IT's "Update Paycor" switch (`pcg_payrate_write_v1`) is on |
| `leader-termination-cron` | `*/15 * * * *` (inline `config`) | A Store Manager / DM / Director newly terminated in Paycor (live `/employees/{id}` for linked portal leaders; the morning Terminations list as backstop) → texts Admin · Notifications · Leader termination (7am–9pm ET, only while Tools · Leader Terminations is Live). Replies come back through `textbelt-reply.mjs` (Textbelt-signed); the first YES turns off the portal login and tells the (IT) list. `_shared/leader-terminations.mjs` |
| `crew-schedule-clash-cron` | `5 * * * *` (inline `config`; runs 7,9…21 ET) | Crew Time Off: a crew member on Paycor's posted schedule during time off their manager approved → store manager (email/text/push/bell); still there a day later or shift within a day → manager + DM, once. Live (Off switch) + Check now in Tools · Crew Time Off › Schedule alerts (exec/IT). `_shared/crew-schedule-clash.mjs`, rules `src/crew-schedule-clash.mjs` |
| `joy-cron-background` | **OFF since v24.00** (was `7 * * * *`) | Joy campaign over (user, 2026-12-17); schedule removed, blob kept. Was: Joy in Childhood leaderboard: pulls each store's $1 donations (Pulse service charge #1010, `getServiceChargeDailyTotals`) for today + yesterday + missing days of a rolling 100-day window into `pcg_joy_daily_v1`; read by `joy.mjs` (scoped by role) for the dashboard / phone cards |
| `kb-sync-background` | `0 10 * * 1` | Mon weekly Drive KB sync |
| `reconciliation-cron` | `1 4 * * 0,2` | Sun snapshot / Tue compare |
| `weather-forecast-cron` | `0 12 * * *` | 8am ET forecast |
| `reviews-cron` | `0 5 * * 0` | Sun Google Reviews + sentiment |
| `pnl-cron` | `0 11 1 * *` | 1st-of-month P&L |
| `kb-embed` | manual (60s timeout) | embed after KB article approval |
| `db-migrate` | manual (30s timeout) | create/update Postgres schema |

> Note: `email-sync-cron` is in the codebase; its hourly schedule is currently commented out in `netlify.toml`.

### Manual Trigger Limitations
HTTP POST to functions has a **26-second timeout** (Pro plan). Heavy jobs (labor over 45 stores, analyst reports, P&L) use **background functions** (`*-background.js`, 15-min timeout): fire-and-forget POST, then poll the result blob every ~5s until it changes.

---

## External APIs

### Paycor (Payroll & HR)
- **Base URL:** `https://apis.paycor.com/v1`
- **Auth:** OAuth 2.0 refresh token flow. Tokens cached in-memory in the function.
- **Key Endpoints:** `/legalentities/{id}/employees?include=All`, `/employees/{id}/payrates`, `/legalentities/{id}/punches`, `/employees/{id}/employeePunches`, `/legalentities/{id}/schedulingShifts`
- **Critical Gotchas:**
  - Employee IDs differ between `/employees` and `/punches` — match by **name**, not ID
  - `schedulingShifts` and `employeePunches` share the same employee IDs
  - Filter employees on `statusData.status === 'Active'`
  - Token mutex in labor-cron prevents concurrent refresh races

### Pulse POS (Dunkin')
- **Base URL:** `https://pos-ra.dunkindonuts.com`
- **Routes:** `/p227` (Willits only), `/p228` (all others)
- **Auth:** `x-api-key` + `Api-Key` headers
- **Key Endpoints:** `getOperationsDailyTotals`, `getGuestChecks`, `getTenderMediaDailyTotals`, `getMenuItemDailyTotals`, `getOrderTypeDailyTotals`, `getLatestBusDt`

### Philadelphia Open Data (Construction/Projects)
- `philly-data.js` — property, licenses, violations, 311, crime, appeals (6 APIs)
- `philly-zoning.js` — zoning + AIS address normalization (e.g. `9375` → `9367-75` via OPA lookup)

### Other Services
| Service | Purpose | Auth | Function |
|---------|---------|------|----------|
| Anthropic (Claude) | Orion analyst AI | `@anthropic-ai/sdk` | analyst-lib/analyst-claude.js |
| Resend | Email | `RESEND_API_KEY` | notify.js |
| Google SMTP | Email (nodemailer) | `GOOGLE_SMTP_*` | email-send.js |
| Gmail API | Inbox sync | `GOOGLE_SERVICE_ACCOUNT_KEY` | email-sync-cron.js |
| Google Places | Reviews/location | `GOOGLE_PLACES_API_KEY` | reviews-cron.js |
| Twilio | SMS | SID + token | sms.js |
| Web Push | Browser push | VAPID keys | push.js |

---

## Data Storage

### Neon Postgres (relational — `db/schema.ts`)
Tables: `users`, `tickets`, `ticket_comments`, `business_cases`, `chat_messages`, `chat_channels`, `notifications`, `audit_log`.
- Client: `netlify/functions/db.js` → `neon(process.env.NEON_DATABASE_URL)`
- Migrations: `db-migrate.js` (manual trigger) / drizzle-kit → `netlify/database/migrations`
- Office Hourly Time Clock adds 4 self-created tables (same `CREATE TABLE IF NOT EXISTS` pattern as
  `tickets.mjs`/`incident-reports.mjs` — not in `db/schema.ts`, created lazily by the functions that
  use them): `office_clock_punches` (every punch — live, manual edit, or admin-inserted; `paycor_status`
  tracks unsent/confirmed/failed — set per-user from a paygrid stage result, not per-punch from Paycor,
  since staging is one call per employee covering their whole period, not one call per punch),
  `office_clock_activity_types` (cached Work/Meal Paycor ActivityTypeId GUIDs per legal entity — a
  leftover from the original CreatePunches write path, unused by the current paygrid-staging path but
  kept in case CreatePunches is ever revisited), `office_clock_pay_period_sends` (audit trail of each
  "Send to Paycor" attempt), `office_clock_period_overrides` (manual lock/unlock per period, added
  2026-10-02 — see below). Only the CURRENT biweekly pay period (same anchor as Paycor's own pay-group
  frequency) is freely editable by default; every other period locks automatically the instant it's no
  longer current, regardless of send/confirm status — "the actual past shouldn't be editable." It is
  ALSO locked ("finalized") once a send has actually been triggered, at least one punch exists for the
  period (an empty period is never "finalized" just because nothing was outstanding), AND every punch
  for that period is `confirmed` (`isPeriodFinalized`, a DB-backed check in `office-clock-review.mjs`,
  shared with `office-clock-send-background.mjs`) — "confirmed" here means Paycor accepted that
  employee's staged paygrid entry, NOT that a human has reviewed/submitted it in Paycor's own UI (that
  real payroll-submit step still happens there, outside this app, by design — paygrid staging is
  deliberately non-destructive and correctable via the same stable processId + `replaceData:true` any
  time before it does). A send with any `unsent`/`pending`/`failed` punches left over keeps the period
  open so IT can fix and resend. exec/IT can deliberately unlock a past (not-current) period to add a
  forgotten punch or fix one Paycor hasn't confirmed yet (`unlockPeriod`/`lockPeriod` actions, audit-
  logged to both `office_clock_period_overrides` and `audit_log`) — this NEVER bypasses the separate,
  unconditional rule that a punch Paycor has already confirmed can only be corrected in Paycor's own
  timecard editor. `payPeriodEndFor` in `src/office-clock-lib.mjs` is still the single source of truth
  for period boundaries, shared by the punch, review, and send-background functions.

- Property Management adds self-created `pm_*` tables (same lazy `CREATE TABLE IF NOT EXISTS` pattern, in
  `netlify/functions/pm-lib/schema.mjs`, not in `db/schema.ts`): `pm_properties`, `pm_leases`
  (`direction` = payable | receivable; `occupier_id` UNIQUE), `pm_amendments`, `pm_rent_steps`, `pm_dates`,
  `pm_clauses`, `pm_contacts`, `pm_lease_contacts`, `pm_documents`, `pm_notes`, `pm_history` (append-only),
  plus `pm_settings`, `pm_date_alerts`, `pm_alert_runs` for alerts and `pm_calendar_tokens` for calendar links.
  Warning days: `pm_settings` keys `alert_tiers` ({major, minor}) and `alert_user_tiers` ({userId: days[]}); per-date `pm_dates.warning_tiers`.
  Automatic dates: `pm_dates.anchor` (commencement | rent_commencement | possession | expiration) + `offset_days`; rules in pm-lib/anchors.mjs,
  recomputed inside saveLease for open, non-overridden dates only. Digest "what changed" wording in pm-lib/changes.mjs.
  Alert links open `/property?lease=<id>`.
  They hold live data (61 Rao Group leases imported from Occupier 2026-12-06): schema changes must be additive.
  Rows are read as `to_jsonb(t)` so dates arrive as ISO strings and money as numbers.

### Netlify Blobs (`pcg-portal` store)
All blobs use `{ savedAt, data }` wrapper for `cloudLoad` compatibility.

| Key Pattern | Contents | Updated By |
|-------------|----------|------------|
| `pcg_labor_v1` | Network labor summary | labor-cron |
| `pcg_labor_store_{pc}` | Per-store daily/weekly labor history | labor-cron |
| `pcg_schedule_{pc}` | 7-day Paycor schedule per store | labor/schedule |
| `pcg_schedule_alerts_v1` | Schedule risk alert log | schedule-alerts |
| `pcg_push_subscriptions_v1` | Push subscriptions by user | push.js |
| `pcg_trusted_devices_v1` | 2FA trusted devices | trusted-devices.js |
| `pcg_pulse_notify_last_run` | Last pulse notify timestamp | pulse-notify.js |
| Scorecard/report/project keys | User uploads, daily reports, photos | storage.js |

---

## Store Configuration
45 stores across 8 districts. Each store has: `pc` (Pulse Cloud store #, primary key), `paycor` (Legal Entity ID), `name`, `district` (1-8), `mgr`/`mgrPhone`/`email`, `baseAsset` (DT/IL/FS/GS).
**Special case:** Willits (`pc: 345986`) uses Pulse route `p227`; all others use `p228`.
> Store lists are duplicated across functions (e.g. `labor-cron.js`, `schedule-alerts.js`) — keep them in sync.

---

## User Roles & Permissions

| userType | Label | Admin | Scope |
|----------|-------|-------|-------|
| `executive` | VP | Yes | Full access |
| `it` | IT/HR Admin | Yes | Full access + user management |
| `office_staff` | Office Staff | No | Base tabs + read-only admin views |
| `dm` | District Manager | No | Base tabs + admin views filtered to their district; DM Scorecard |
| `manager` | Store Manager | No | Base tabs + My Store mobile mode |
| `construction` | Construction | No | Projects / Construction (incl. mobile construction view) |
| `maintenance` | Maintenance | No | Tickets + Calendar + expense tracking/approvals |
| `vendor` | Vendor | No | Projects tab only |
| `kiosk_pulse` | Kiosk TV | No | Pulse TV display only |
| `kiosk_upload` | Kiosk Upload | No | Upload-only kiosk |

---

## Theme System
Two themes: **DARK** and **LIGHT** (defined in `src/theme.js`). Toggled via `ThemeToggle` with animated ripple.
- **Brand orange:** `#FF671F` (`O`); dark variant `#cc4f12` (`Od`)
- **Labor thresholds:** Green ≤22.9%, Yellow 23-25.9%, Red ≥26%
- `getTheme(dark)` returns the theme object (`bg`, `card`, `text`, `muted`, `sidebar`, …)
- Helpers (in `src/theme.js`): `btn(th, overrides)`, `inp(th)`, `card(th)`, `accentCard(th)`

---

## Major Sections

- **Dashboard** — links, todos, daily feed, store status grid, project status, announcements
- **Pulse** (`AdminPulse`) — POS sales: store grid, store detail (hourly chart, tender, menu, order types), district detail
- **Labor** (`AdminLabor` + `LaborDrillDown`) — KPI cards, store grid by labor %, hourly labor vs sales, daily/weekly history, live employee status; **Labor Optimizer** (smart staffing recommendations)
- **Map** — Real-Time Operations Map (full-page, store detail panel, legend)
- **Projects / Construction** (`AdminProjects`) — 7-phase construction pipeline, vendor mgmt (attorneys/architects/engineers/GC w/ $), Philly zoning/permit/property APIs, contractor roster, doc viewer (chunked upload for 11MB+ files), phase notes, inspections, At-A-Glance export
- **Maintenance** — tickets, calendar, expense tracking/approvals, photo log
- **Food Cost** — catalog + recipe/BOM matching, per-item unit cost, category drill-down
- **Cash Management** — deposit tracking, POS cash reconciliation, bank deposit verification
- **Chat** — channels per store/district + DMs, @mentions, notifications
- **Orion Analyst** — AI ops copilot: DM briefs, anomaly detection 2.0, action queue, auto P&L, weather correlation, review sentiment, KB-grounded answers

---

## Property Management (v23.58+)
Admin · Property Management (`tab === "property"`, exec/IT only — `isFullAdmin` on the screen, `pmLevelFresh`
on the server; store managers, DMs and office staff get nothing). Replaces Occupier for the Rao Group leases.
- Screens: `src/screens/PropertyMgmt.jsx` (portfolio list + lease page with Summary / Rent / Dates / Clauses /
  Documents / Contacts / Notes / History) and `src/screens/PropertyImport.jsx` ("Import from Occupier":
  pick the export folder, Check, Import records, Store documents — all re-runnable).
- Logic with tests: `src/pm-view.mjs` (filters, totals, flags), `src/pm-import-flow.mjs` (import order, which
  files in the export folder count), `netlify/functions/pm-lib/*.test.mjs`. Browser calls: `src/pm-api.mjs`.
- Totals keep "rent we pay" and "rent we collect" apart and leave out expired leases.
- Imported leases are "not verified" until a person marks them; never present imported terms as checked.
- **No lease data in the repo.** The Occupier export (CSVs, manifest, PDFs) lives outside the checkout in
  `../occupier-export`; tests use made-up names. `scripts/pm-import.mjs` is the command-line twin of the
  in-portal import.
- The document viewer is rendered with `ReactDOM.createPortal` on `<body>` so the page header can't cover it.
- v23.65: lease list is `src/screens/PropertyPortfolio.jsx` (search, filters, preset + saved views in `pm_saved_views`,
  column chooser, CSV); also PropertyRentRoll / PropertyMap / PropertyOccupancy / PropertyReview. Lease status
  `inactive` = kept on file, out of totals, rent roll, map, alerts. Locations store cards link to the store's
  lease for exec/IT (`src/pm-store-match.mjs`: pc_number first, else street number + ZIP).
- Spec and plan: `docs/superpowers/specs/2026-12-06-property-management-design.md`,
  `docs/superpowers/plans/2026-12-06-property-management-phase1.md`.

## Development Guidelines

### Workflow (build before commit!)
1. Edit `app.jsx` (or `src/icons.jsx` / `src/theme.js`)
2. `npm run build` (or run `npm run watch` while developing)
3. Bump the `APP_VERSION` constant in `app.jsx` (search `const APP_VERSION =`)
4. Commit **both** the JSX source and the regenerated `app.js`
5. `npx netlify deploy --prod`

### "What's new" pop-up (v23.94) — update it with every push people will notice
After sign-in, each person gets a few slides of what was added **for their role** and taps "Got it" on the last one
(`src/whats-new.mjs` = content + rules, `src/screens/WhatsNew.jsx` = pop-up + drawn previews in `ART`). The user's
choice: Claude writes a new release (newest first in `WHATS_NEW`) with each push that adds something users will see —
plain words, no version numbers, each slide's `roles` set so nobody sees what isn't theirs (e.g. never show managers a
feature still switched off for them in the Access Matrix). Never change a shipped release's `id` (acks are keyed on it).
Acks: localStorage + cloud dismissed map + ann-ack `whatsnew_<id>`, listed in Admin › Announcement Acknowledgments.
Releases older than 30 days are never shown. `?whatsnew=1` shows it again (to check it on a preview);
exec/IT can use `?whatsnew=manager|dm|director|office_staff` to see that role's pop-up (switch-gated slides on, nothing saved).

### Version Bumping
**Always increment `APP_VERSION`** (in `app.jsx`) on every code change. It feeds both the sidebar footer and the Admin · System "Portal version / live build" field, so they stay in sync.

### Code Style
- React components are plain functions; use `useState`/`useEffect` (destructured from `React` at top of `app.jsx`)
- Inline styles everywhere — `style={{ ... }}`
- No TypeScript in the frontend (DB schema/config is TS)
- Format numbers: `fmtDollars(n)` for currency, `fmtPct(n)` for percentages
- Icons and theme come from `src/` — import from `./src/icons.jsx` and `./src/theme.js`

### Adding New Tabs
1. Add to the role's tab array in `computeRoleTabs` and to `ADMIN_GROUPS` in `app.jsx` (a new screen goes in its own file under `src/screens/`)
2. Add the component function
3. Add routing in the main `PCGPortal` return (search `{tab ===`)
4. Gate visibility via `userType` checks

### Adding New Netlify Functions
1. Create `netlify/functions/myfunction.js` with `exports.handler`
2. Scheduled: add `[functions.myfunction]` + `schedule` in `netlify.toml`
3. Background (15-min timeout): name it `myfunction-background.js`
4. Deploy: `npx netlify deploy --prod`

### Data Flow Pattern
```
External API → Netlify Function (proxy/cron) → Netlify Blob / Neon → Frontend (cloudLoad / direct fetch)
```

### Environment Variables (Netlify)
| Variable | Purpose |
|----------|---------|
| `PAYCOR_CLIENT_ID` / `PAYCOR_CLIENT_SECRET` / `PAYCOR_SUBSCRIPTION_KEY` / `PAYCOR_REFRESH_TOKEN` | Paycor OAuth |
| `NEON_DATABASE_URL` | Neon Postgres connection |
| `PCG_SITE_ID` / `PCG_AUTH_TOKEN` | Netlify Blobs access |
| `PCG_MCP_SECRET` | Bearer auth for `mcp.js` endpoint |
| `RESEND_API_KEY` | Email (Resend) |
| `GOOGLE_SMTP_HOST` / `_PORT` / `_USER` / `_PASSWORD` | Email (nodemailer) |
| `GOOGLE_SERVICE_ACCOUNT_KEY` | Gmail inbox sync |
| `GOOGLE_PLACES_API_KEY` | Reviews / location |
| `GOOGLE_SHARED_MAILBOX` | Shared mailbox for email workspace |
| `NOTIFY_FROM` / `PULSE_NOTIFY_EMAIL` / `SMTP_FROM_DOMAIN` | Email sender config |
| `TWILIO_ACCOUNT_SID` / `TWILIO_AUTH_TOKEN` / `TWILIO_PHONE_NUMBER` | SMS |
| `NO_CLOCKIN_LIVE` / `NO_CLOCKIN_SHADOW_USER` / `TEXTBELT_API_KEY` | no-clockin-cron mode: unset = log-only, `shadow` = alerts go ONLY to the username in `NO_CLOCKIN_SHADOW_USER` (labelled with who they'd reach), `true` = real managers/DMs; Textbelt SMS key (what sms.mjs / pulse-notify / no-clockin actually use) |
| `MINOR_TIMECARD_LIVE` / `MINOR_TIMECARD_SHADOW_EMAIL` | Minor-timecard cron mode (same 3-state shape as `NO_CLOCKIN_LIVE`): unset = log-only (detects + logs, sends nothing, writes nothing — safe to deploy unconfigured), `shadow` = every email redirected to `MINOR_TIMECARD_SHADOW_EMAIL` labelled with who it would have reached (issue state still written), `true` = real manager/DM/office-staff/exec. **Before switching `shadow` → `true`, clear the `pcg_minor_timecard_issues_v1` blob** — shadow runs write real `escalatedAt` and real `exec_backstop` notification records, which would otherwise suppress the real backstop and make a manager's first-ever email an already-escalated "Day 12" notice. Full runbook in `minor-timecard-followup-cron.mjs`'s header |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` / `VAPID_EMAIL` / `VAPID_SUBJECT` | Web push |
| `PAYCOR_WEBHOOK_SECRET` | Event Secret for verifying `paycor-webhook-background.mjs` deliveries — unset = signature verification skipped (loud warning), only safe before the webhook is actually registered with Paycor via `registerWebhook`. Set it to the secret that registration call returns. |
| `TAX_FORMS_KEY` | Tools · W-4 / W-9 (v23.52): AES-256-GCM key (32 random bytes, base64) that encrypts every W-4 / W-9 answer set and signed PDF in `tax_forms`. **Never change or delete it** — signed forms can only be decrypted with it. Unset = the forms refuse to send / take a submission (fail closed). `W4_DRIVE_FOLDER_ID` / `W9_DRIVE_FOLDER_ID` = their Shared Drives (v23.99: no fallback — a W-4 is never filed in the Time Off drive; either form stays in the portal with "File again" until its folder is set). |
| `PM_REVIEW_ENABLED` | Property Management AI lease review: unset = the Start button is refused (nothing is sent to Claude). `true` = exec/IT can start a review for one lease at a time; each run is billed to `ANTHROPIC_API_KEY`. |
| `PM_ALERTS_LIVE` / `PM_ALERTS_SHADOW_EMAIL` | Property Management alerts (same 3-state shape): unset = log-only, `shadow` = email only, everything to `PM_ALERTS_SHADOW_EMAIL` labelled with who it would reach, `true` = real owners (email, push, bell, SMS inside 14 days). The first real run bundles every date already inside a warning tier; unacknowledged ones escalate to all exec/IT after 7 days. |
| `OFFICE_LEGAL_ENTITY_ID` | Office Hourly Time Clock: the office/corporate Paycor legal entity ID (`193872`, "People Capital Group LLC") — read server-side only, in `office-clock-send-background.mjs`; never client-supplied. |

---

## Common Gotchas

1. **Build before deploy** — `app.js` is the bundle of `app.jsx` + `src/*`. Edit JSX, run `npm run build`, commit both. Editing `app.js` directly will be overwritten.
2. **CDN globals** — React and libs (Chart.js, pdf.js, xlsx, jspdf, pptxgenjs, reveal.js, GSI) load from CDN in `index.html`, not bundled. Reference them as globals.
3. **Function timeout** — Manual POST = 26s max. Use background functions for heavy work.
4. **Paycor employee ID mismatch** — Different endpoints return different GUIDs for the same person. Match by name.
5. **Pulse POS routing** — Willits uses `p227`, all others `p228`.
6. **Token race condition** — Paycor token refresh uses a mutex.
7. **Blob wrapper** — All blobs stored as `{ savedAt, data }`; `cloudLoad` unwraps.
8. **Week start** — Labor uses Monday; Pulse uses Sunday.
9. **Duplicated store config** — Store arrays live in multiple functions. v24.04: the shared list the tools use
   (`ALL_STORES` in tips-report-cron-background.mjs, flagged `autoAddFromLocations`) picks up any store added in
   Locations / District Alignment that has a PC# and a numeric Paycor ID (`newStoresFromLocations`, src/store-status.mjs;
   applied by `refreshStoreList` / `syncDistricts`). Only Permanently Closed drops out. Other jobs' own lists (labor,
   analyst, pulse, …) still need a manual add.
10. **Daily Report photos (v23.11)** — a report photo is uploaded on its own (`project-photos.mjs`
    `createForReport`: a `project_photos` row with `source='daily_report'`, `report_id`, and two
    blobs — 1600px at `image_key`, 800px at `med_key`). The report blob `pcg_dr_{id}` keeps only a
    reference `{ photoId, fullKey, medKey, name, timestamp }`, so there is no photo ceiling.
    Reports from before v23.11 still carry their photos inline in `pcg_dr_{id}_photos` and are read
    unchanged; one work log can hold both kinds (legacy first). All split/merge rules are in
    `src/report-photos.mjs` (used by `app.jsx`, `storage.mjs`, `reports-backup.mjs`) — don't
    re-implement them. **Refs are reconciled server-side on every report save** (`storage.mjs` →
    `reconcileReportRefs`): the saving copy may be stale (second person with the report open,
    Force Sync, a browser on pre-v23 code), so refs it lacks are carried over from the stored
    copy, and a ref only leaves a report by being listed in the report's `removedPhotoIds`
    (tombstones written by the form it was removed in). Removed photos are soft-deleted
    (`deleted_at`) and purged 30 days later by the nightly `reports-backup` run — which first
    restores any soft-deleted photo a report still points at, and purges nothing on a night it
    couldn't read every report. Uploads are idempotent on `client_ref`. Both report screens (`DailyReportSection`, `ConstructionMobileView`)
    share `useReportPhotoUploads` / `ReportPhotoImg` in `app.jsx` and `src/report-photo-upload.mjs`.
    The PDF uses the 800px size; emailed reports are always a no-login link served by
    `report-pdf.mjs` (`?t=<64-hex token>`), never an attachment. Spec:
    `docs/superpowers/specs/2026-11-21-daily-report-photos-design.md`.
    **v23.13:** a ref may also carry `caption`, `takenAt` (camera's EXIF capture time, read in
    the browser BEFORE compression — `src/exif-date.mjs`; local wall clock, no timezone) and
    `uploadedAt`; `photoStampLabel()` is the one place that turns those into the line printed
    on a photo. Old reports are converted per project by an exec/IT-only strip above the report
    list (`ReportPhotoConvert` → `convertLegacyReportPhotos`): a converted report carries
    `legacyConvertedAt`, its photo map is ignored from then on (app, `storage.mjs` refuses to
    refill it, backup), and the old inline copies sit in `pcg_drbak_{id}_photos` for 30 days.
    **v23.14:** each photo in a report PDF links to its full-size image, served WITHOUT sign-in
    by `report-photo.mjs?t=<share_token>` (token minted by `project-photos.mjs` `shareLinks`
    when the PDF is built; a photo removed from its report stops being served).
    **v23.19:** the shared report list `pcg_daily_reports_index_v1` (and the legacy backup
    `pcg_daily_reports_v1`) is MERGED server-side on every save (`storage.mjs` →
    `src/report-index.mjs`), never replaced — a device with a stale list can't drop someone
    else's new report. Deleting a report records a tombstone (`pcg_daily_reports_deleted_v1`);
    tombstoned reports are refused on save and dropped from every device on its next poll.