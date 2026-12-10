// Property Management: the critical-date alert job. Shared by pm-alerts-cron.mjs (daily, scheduled)
// and pm.mjs `alertPreview` (what the job would send right now; sends and writes nothing).
// The rules are in alerts.mjs (pure, tested); this file reads the tables, builds the messages,
// hands them to the channels it is given, and records what went out.
//
// ── Rollout switch: env PM_ALERTS_LIVE ───────────────────────────────────────────────────────────
//   unset     log-only: works out and logs what it would send. Sends nothing, records no alert as sent.
//   "shadow"  every message goes ONLY to PM_ALERTS_SHADOW_EMAIL, by email, labelled with who it would
//             really reach. No push, bell or text. What was sent is recorded under mode 'shadow'.
//   "true"    real: the owners (and, once escalated, the other exec / IT users).
// Shadow and live keep separate records (pm_date_alerts.mode), so a shadow trial never uses up a real
// alert: switching to "true" starts from a clean slate.
//
// Nothing is sent in any mode until the default owners are picked in Property Management ›
// Alert settings. Recipients are always re-checked against the users table: active exec / IT only.
import { ensureTables } from './schema.mjs';
import {
  etDay, alertMode, dueAlerts, planRecipients, adminsOf, cleanUserIds, buildDigest, isDigestDay,
  fmtDay, whenPhrase, reasonPhrase, tierDefaults, cleanUserTiers,
} from './alerts.mjs';

export const PORTAL = 'https://uop.peoplecapitalgroup.com';
export const OWNERS_KEY = 'alert_owners';
export const TIERS_KEY = 'alert_tiers';            // { major: number[] | null, minor: number[] | null }; null = the standard days
export const USER_TIERS_KEY = 'alert_user_tiers';  // { [userId]: number[] }: "only send me first warnings at these day counts"
/** Where a message's link lands: the Property Management screen, on one lease when there is just one. */
export const PM_PATH = '/property';
export const leasePath = (leaseId) => (/^[1-9]\d{0,17}$/.test(String(leaseId ?? '')) ? `${PM_PATH}?lease=${leaseId}` : PM_PATH);
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;');
const oneLine = (s, max = 80) => String(s ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, max);
const rows = async (db, text, params = []) => (await db.query(text, params)).map(x => x.r);

// ── Read ─────────────────────────────────────────────────────────────────────────────────────────
export const DATES_SQL = `
  SELECT to_jsonb(d) || jsonb_build_object('lease_name', l.name, 'lease_status', l.status, 'lease_deleted_at', l.deleted_at,
    'property_name', p.name) AS r
  FROM pm_dates d LEFT JOIN pm_leases l ON l.id = d.lease_id
  LEFT JOIN pm_properties p ON p.id = COALESCE(l.property_id, d.property_id)`;

export async function loadOwnerIds(db) {
  const r = await db.query(`SELECT value FROM pm_settings WHERE key = $1`, [OWNERS_KEY]);
  return cleanUserIds(r[0]?.value?.user_ids);
}
/**
 * The saved warning days. → { saved, defaults, userTiers }: `saved` is what is stored for the two
 * classes (null where a class is on the standard days), `defaults` is what is in force,
 * `userTiers` the per-person choices. Nothing saved = the standard days and no personal choices.
 */
export async function loadTierSettings(db) {
  const found = await db.query(`SELECT key, value FROM pm_settings WHERE key = ANY($1)`, [[TIERS_KEY, USER_TIERS_KEY]]);
  const get = (key) => (found || []).find(r => r?.key === key)?.value ?? null;
  const defaults = tierDefaults(get(TIERS_KEY));
  const raw = get(TIERS_KEY) || {};
  const kept = (cls) => (Array.isArray(raw[cls]) && raw[cls].length ? defaults[cls] : null);
  return { saved: { major: kept('major'), minor: kept('minor') }, defaults, userTiers: cleanUserTiers(get(USER_TIERS_KEY)) };
}
/** The last week of changes for the digest (8 days fetched; changes.mjs keeps the 7 that count). No import rows. */
export const HISTORY_SQL = `
  SELECT to_jsonb(h) || jsonb_build_object('lease_name', l.name, 'date_type', d.type) AS r
  FROM pm_history h LEFT JOIN pm_leases l ON l.id = h.lease_id
  LEFT JOIN pm_dates d ON h.entity = 'date' AND d.id = h.entity_id
  WHERE h.at >= now() - interval '8 days' AND h.action <> 'import' AND h.entity <> 'import' AND l.deleted_at IS NULL
  ORDER BY h.at DESC, h.id DESC LIMIT 2000`;
/** Every exec / IT account, active or not (callers filter with adminsOf). */
export const loadAdminUsers = (db) => db.query(`SELECT id, name, email, phone, user_type, active FROM users WHERE user_type IN ('executive', 'it') ORDER BY lower(name)`);

export async function loadAlertInputs(db, stateMode) {
  const [dates, leases, state, ownerIds, users, tiers, history] = await Promise.all([
    rows(db, DATES_SQL),
    rows(db, `SELECT jsonb_build_object('id', l.id, 'name', l.name, 'status', l.status, 'expiration_date', l.expiration_date, 'deleted_at', l.deleted_at,
      'verified_at', l.verified_at,
      'doc_count', (SELECT count(*) FROM pm_documents d WHERE d.lease_id = l.id AND d.deleted_at IS NULL AND d.status = 'ready')) AS r FROM pm_leases l`),
    rows(db, `SELECT to_jsonb(t) AS r FROM pm_date_alerts t WHERE t.mode = $1`, [stateMode]),
    loadOwnerIds(db),
    loadAdminUsers(db),
    loadTierSettings(db),
    rows(db, HISTORY_SQL),
  ]);
  return { dates, leases, state: new Map(state.map(s => [String(s.date_id), s])), ownerIds, users, tierDefaults: tiers.defaults, userTiers: tiers.userTiers, history };
}

// ── Plan (pure) ──────────────────────────────────────────────────────────────────────────────────
export function planRun(inputs, today) {
  const admins = adminsOf(inputs.users);
  const allowed = new Set(admins.map(u => String(u.id)));
  const owners = cleanUserIds(inputs.ownerIds).filter(id => allowed.has(id));
  // The same warning days decide what is due, what an acknowledgement covers and what the digest lists.
  const defaults = tierDefaults(inputs.tierDefaults);
  const due = dueAlerts(inputs.dates, inputs.state, today, defaults);
  // No default owners → nothing goes to anybody, whatever a single date says.
  const plan = owners.length ? planRecipients(due, owners, inputs.users, cleanUserTiers(inputs.userTiers)) : { recipients: [], unowned: due, quiet: [] };
  return {
    today, due, owners, ownerUsers: admins.filter(u => owners.includes(String(u.id))),
    recipients: plan.recipients, unowned: plan.unowned,
    // Due, but every recipient chose not to get this warning: nothing is sent, and it is recorded as handled.
    quiet: plan.quiet || [],
    digest: buildDigest({ dates: inputs.dates, leases: inputs.leases, today, tierDefaults: defaults, history: inputs.history || [] }),
  };
}

// ── Messages ─────────────────────────────────────────────────────────────────────────────────────
const TH = 'padding:6px 10px;text-align:left;background:#f3f4f6';
const TD = 'padding:6px 10px;border-top:1px solid #e5e7eb';
const where = (d) => d.lease_name || d.property_name || 'Property';
const whenCell = (n) => `<span style="font-weight:700;color:${n < 0 ? '#dc2626' : n <= 30 ? '#d97706' : '#111'}">${esc(whenPhrase(n))}</span>`;
// The lease's name as a link straight to that lease (plain text when the date is not on a lease).
const whereLink = (d) => (d.lease_id ? `<a href="${PORTAL}${leasePath(d.lease_id)}" style="color:#c2410c">${esc(where(d))}</a>` : esc(where(d)));
const wrap = (inner) => `<div style="font-family:Arial,sans-serif;font-size:14px;color:#222">${inner}
  <p><a href="${PORTAL}${PM_PATH}" style="display:inline-block;background:#FF671F;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none;font-weight:bold">Open Property Management</a></p>
  <p style="color:#666;font-size:12px">Admin › Property Management. Sent to the owners of these dates; exec / IT only.</p></div>`;

export function headline(items) {
  const top = items[0];
  const more = items.length - 1;
  return `${oneLine(where(top.date))}: ${oneLine(top.date.type, 60)} ${whenPhrase(top.daysLeft)}${more > 0 ? ` +${more} more` : ''}`;
}

export function buildAlertEmail(items) {
  const body = items.map(a => `<tr><td style="${TD}">${whereLink(a.date)}</td><td style="${TD}">${esc(a.date.type)}</td>
    <td style="${TD};white-space:nowrap">${fmtDay(a.deadline)}</td><td style="${TD};white-space:nowrap">${whenCell(a.daysLeft)}</td><td style="${TD}">${esc(reasonPhrase(a))}</td></tr>`).join('');
  const html = wrap(`<h2 style="margin:0 0 6px">Property Management: critical dates</h2>
    <p>${items.length} date${items.length === 1 ? ' needs' : 's need'} attention. Days count down to the notice deadline where there is one.</p>
    <table style="border-collapse:collapse;font-size:13px"><tr><th style="${TH}">Lease</th><th style="${TH}">Date</th><th style="${TH}">Deadline</th><th style="${TH}">When</th><th style="${TH}">Why now</th></tr>${body}</table>
    <p>Acknowledge a date on its lease's Dates tab (or in Upcoming dates) to stop reminders until its next warning.</p>`);
  return { subject: `Property dates: ${headline(items)}`, html };
}

export function buildDigestEmail(digest, today) {
  const dateTable = (list) => `<table style="border-collapse:collapse;font-size:13px"><tr><th style="${TH}">Lease</th><th style="${TH}">Date</th><th style="${TH}">Deadline</th><th style="${TH}">When</th><th style="${TH}">Status</th></tr>${
    list.map(r => `<tr><td style="${TD}">${whereLink(r)}</td><td style="${TD}">${esc(r.type)}</td><td style="${TD};white-space:nowrap">${fmtDay(r.deadline)}</td><td style="${TD};white-space:nowrap">${whenCell(r.days_left)}</td><td style="${TD}">${esc(r.acknowledged ? 'acknowledged' : r.status === 'acknowledged' ? 'open' : r.status)}</td></tr>`).join('')}</table>`;
  const leaseName = (l) => `<a href="${PORTAL}${leasePath(l.id)}" style="color:#c2410c">${esc(l.name)}</a>`;
  const leaseList = (list, note) => `<ul style="margin:4px 0 0 18px;padding:0">${list.map(l => `<li>${leaseName(l)}${note(l) ? ` <span style="color:#666">(${esc(note(l))})</span>` : ''}</li>`).join('')}</ul>`;
  // A long list: the first few names and how many more there are.
  const firstFew = (list, n = UNVERIFIED_SHOWN) => `<p style="margin:0">${list.slice(0, n).map(leaseName).join(', ')}${list.length > n ? ` <span style="color:#666">and ${list.length - n} more</span>` : ''}</p>`;
  const c = digest.changes || { groups: [], total: 0, more: 0 };
  const changeList = `${c.groups.map(g => `<p style="margin:8px 0 2px"><b>${g.lease_id ? leaseName({ id: g.lease_id, name: g.lease_name }) : esc(g.lease_name)}</b></p>
      <ul style="margin:0 0 0 18px;padding:0">${g.lines.map(line => `<li>${esc(line)}</li>`).join('')}</ul>`).join('')}${
    c.more > 0 ? `<p style="color:#666;margin:8px 0 0">and ${c.more} more</p>` : ''}`;
  const section = (title, n, inner) => `<h3 style="margin:18px 0 6px">${esc(title)} (${n})</h3>${n ? inner : '<p style="color:#666;margin:0">None.</p>'}`;
  const p = digest.problems;
  const html = wrap(`<h2 style="margin:0 0 6px">Property Management: weekly digest</h2><p style="color:#666;margin:0">Week of ${fmtDay(today)}</p>
    ${section('Due in the next 90 days', digest.dueSoon.length, dateTable(digest.dueSoon))}
    ${section('Overdue', digest.overdue.length, dateTable(digest.overdue))}
    ${section('Option or notice deadline passed, status still open', p.deadlinePassedOpen.length, dateTable(p.deadlinePassedOpen))}
    ${section('Lease past its expiration but still marked active', p.expiredActive.length, leaseList(p.expiredActive, l => `expired ${fmtDay(l.expiration_date)}`))}
    ${section('Lease with no documents', p.noDocuments.length, leaseList(p.noDocuments, () => ''))}
    ${section('Insurance past its deadline', (p.insuranceExpired || []).length, dateTable(p.insuranceExpired || []))}
    ${section('Lease details not yet checked against the documents', (p.unverified || []).length, firstFew(p.unverified || []))}
    ${section('What changed this week', c.total, changeList)}`);
  return { subject: `Property Management weekly digest: ${digest.dueSoon.length} due in 90 days, ${digest.overdue.length} overdue`, html };
}

export const UNVERIFIED_SHOWN = 10;
// Whatever a push sender hands back ({ sent: n }, a number, or true), as a count of devices reached.
const pushCount = (r) => (typeof r === 'number' && r > 0 ? r : r === true ? 1 : Number(r?.sent) > 0 ? Number(r.sent) : 0);
const shadowBanner = (who) => `<div style="background:#fef3c7;border:1px solid #f59e0b;border-radius:8px;padding:10px 14px;margin-bottom:16px;font-family:Arial,sans-serif;font-size:13px;color:#92400e">SHADOW MODE. Would really go to: ${esc(who)}</div>`;
const person = (u) => `${u?.name || 'user ' + u?.id}${u?.email ? ` <${u.email}>` : ' (no email on file)'}`;

// ── Deliver ──────────────────────────────────────────────────────────────────────────────────────
/**
 * @param {ReturnType<typeof planRun>} plan
 * @param {{ mode: 'shadow' | 'live', shadowEmail?: string | null,
 *           channels: { sendHtmlEmail: Function, sendPush: Function, sendSms: Function, bell: Function }, blobStore?: any }} opts
 * @returns {Promise<{ delivered: object[], emailed: number, pushed: number, push_tried: number, texted: number, belled: number }>}
 *   delivered = the alerts whose email reached at least one person; only those are recorded as sent.
 *   pushed = devices a push notification reached; push_tried = people one was attempted for
 *   (a person with no device signed up for notifications counts in push_tried only).
 */
const bundlePath = (items) => {
  const leases = [...new Set(items.map(a => String(a.date?.lease_id ?? '')))];
  return leases.length === 1 ? leasePath(leases[0]) : PM_PATH;
};
export async function deliverAlerts(plan, { mode, shadowEmail, channels, blobStore }) {
  const out = { delivered: [], emailed: 0, pushed: 0, push_tried: 0, texted: 0, belled: 0 };
  const ok = new Set();
  for (const b of plan.recipients) {
    if (!b.user) continue;
    const { subject, html } = buildAlertEmail(b.items);
    const near = b.items.filter(a => a.sms);
    if (mode === 'shadow') {
      const also = `push + bell${near.length ? ` + text${b.user.phone ? '' : ' (no mobile number on file)'} for ${near.length} inside 14 days` : ''}`;
      if (await channels.sendHtmlEmail([shadowEmail], `[SHADOW] ${subject}`, shadowBanner(`${person(b.user)}; also ${also}`) + html)) { out.emailed++; b.items.forEach(a => ok.add(a)); }
      continue;
    }
    if (mode !== 'live') continue;
    const id = String(b.user.id);
    const line = `${b.items.length} critical date${b.items.length === 1 ? '' : 's'}. ${headline(b.items)}`;
    const [mailed, push, sms] = await Promise.all([
      b.user.email ? channels.sendHtmlEmail([b.user.email], subject, html) : false,
      // Tapping it opens Property Management, on the lease itself when every date is on the same one.
      channels.sendPush(blobStore, [id], 'Property Management: critical dates', line, 'pm_alerts', bundlePath(b.items)),
      near.length && b.user.phone ? channels.sendSms([b.user.phone], `PCG Property: ${near.length} lease date${near.length === 1 ? '' : 's'} inside 14 days. ${headline(near)}. Open ${PORTAL}${bundlePath(near)}`, { reason: 'Property lease date alert' }) : null,
    ]);
    await channels.bell([id], `Property Management: ${line}`, `alerts-${plan.today}`, 'property');
    out.belled++;
    if (mailed) { out.emailed++; b.items.forEach(a => ok.add(a)); }
    out.push_tried++;
    out.pushed += pushCount(push);
    out.texted += sms?.sent || 0;
  }
  out.delivered = plan.due.filter(a => ok.has(a));
  return out;
}

/** The Monday digest goes to the default owners. → true when at least one email went out. */
export async function deliverDigest(plan, { mode, shadowEmail, channels }) {
  const { subject, html } = buildDigestEmail(plan.digest, plan.today);
  if (mode === 'shadow') return !!(await channels.sendHtmlEmail([shadowEmail], `[SHADOW] ${subject}`, shadowBanner(plan.ownerUsers.map(person).join('; ')) + html));
  if (mode !== 'live') return false;
  const to = plan.ownerUsers.map(u => u.email).filter(Boolean);
  return to.length ? !!(await channels.sendHtmlEmail(to, subject, html)) : false;
}

// ── Record ───────────────────────────────────────────────────────────────────────────────────────
const BATCH = 80;
/** `quiet` = alerts nobody was sent because each recipient chose not to get them; recorded with quietState. */
export async function recordSent(db, mode, delivered, quiet = []) {
  const queries = [...delivered.map(a => ({ a, s: a.nextState })), ...quiet.map(a => ({ a, s: a.quietState || a.nextState }))].map(({ a, s }) => db.query(
    `INSERT INTO pm_date_alerts (date_id, mode, deadline, alerted_tiers, last_alert_on, alert_since, escalated_on, updated_at)
     VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, now())
     ON CONFLICT (date_id, mode) DO UPDATE SET deadline = EXCLUDED.deadline, alerted_tiers = EXCLUDED.alerted_tiers,
       last_alert_on = EXCLUDED.last_alert_on, alert_since = EXCLUDED.alert_since, escalated_on = EXCLUDED.escalated_on, updated_at = now()`,
    [a.date.id, mode, s.deadline, JSON.stringify(s.alerted_tiers), s.last_alert_on, s.alert_since, s.escalated_on]));
  for (let i = 0; i < queries.length; i += BATCH) await db.transaction(queries.slice(i, i + BATCH));
}
const recordRun = (db, day, kind, mode, sent, summary) => db.query(
  `INSERT INTO pm_alert_runs (day, kind, mode, sent, summary) VALUES ($1, $2, $3, $4, $5::jsonb)`, [day, kind, mode, sent, JSON.stringify(summary)]);

// ── The job ──────────────────────────────────────────────────────────────────────────────────────
/**
 * @param {{ db: any, env?: object, now?: Date, channels: object, blobStore?: any, log?: Function }} deps
 */
export async function runAlerts({ db, env = process.env, now = new Date(), channels, blobStore, log = console.log }) {
  const { mode, shadowEmail, note } = alertMode(env);
  if (note) log(`[pm-alerts] ${note}`);
  await ensureTables(db);
  const today = etDay(now);
  const plan = planRun(await loadAlertInputs(db, mode === 'shadow' ? 'shadow' : 'live'), today);
  const summary = { mode, day: today, due: plan.due.length, recipients: plan.recipients.length, owners_configured: plan.owners.length > 0, emailed: 0, pushed: 0, push_tried: 0, texted: 0, recorded: 0, quiet: plan.quiet.length };
  const digestDue = isDigestDay(today);

  if (!plan.owners.length) {
    log(`[pm-alerts] owners are not configured (Property Management › Alert settings); nothing sent. ${plan.due.length} alert(s) waiting.`);
    await recordRun(db, today, 'daily', mode, false, summary);
    return { ...summary, digest: digestDue ? 'skipped: owners not configured' : null };
  }

  if (mode === 'off') {
    for (const a of plan.due) {
      const to = (a.recipientIds || []).map(id => plan.recipients.find(b => String(b.user?.id) === id)?.user?.name || id).join(', ');
      log(`[pm-alerts] (log-only) would alert: date ${a.date.id} "${oneLine(where(a.date))}" ${oneLine(a.date.type, 60)}, ${whenPhrase(a.daysLeft)}, ${reasonPhrase(a)}${a.sms ? ', with text' : ''} → ${to || 'nobody (each owner chose not to get this warning)'}`);
    }
    log(`[pm-alerts] (log-only) ${plan.due.length} alert(s) to ${plan.recipients.length} people; nothing sent, nothing recorded as sent. Set PM_ALERTS_LIVE=shadow or =true to act.`);
  } else {
    const sent = await deliverAlerts(plan, { mode, shadowEmail, channels, blobStore });
    Object.assign(summary, { emailed: sent.emailed, pushed: sent.pushed, push_tried: sent.push_tried, texted: sent.texted, recorded: sent.delivered.length + plan.quiet.length });
    if (sent.delivered.length || plan.quiet.length) await recordSent(db, mode, sent.delivered, plan.quiet);
    const failed = plan.due.length - sent.delivered.length - plan.quiet.length;
    if (failed > 0) console.error(`[pm-alerts] ${failed} alert(s) could not be emailed; they will be tried again on the next run`);
    log(`[pm-alerts] ${mode}: ${plan.due.length} alert(s), ${sent.emailed} email(s), push to ${sent.pushed} device(s) for ${sent.push_tried} people, ${sent.texted} text${plan.quiet.length ? `, ${plan.quiet.length} held back by personal warning choices` : ''}`);
  }
  await recordRun(db, today, 'daily', mode, summary.emailed > 0, summary);

  let digest = null;
  if (digestDue) {
    const d = plan.digest;
    const counts = { due_soon: d.dueSoon.length, overdue: d.overdue.length, expired_active: d.problems.expiredActive.length, no_documents: d.problems.noDocuments.length, deadline_passed_open: d.problems.deadlinePassedOpen.length,
      unverified: d.problems.unverified.length, insurance_expired: d.problems.insuranceExpired.length, changes: d.changes.total };
    const already = mode === 'off' ? [] : await db.query(`SELECT 1 FROM pm_alert_runs WHERE kind = 'digest' AND day = $1 AND mode = $2 AND sent LIMIT 1`, [today, mode]);
    if (mode === 'off') log(`[pm-alerts] (log-only) would send the weekly digest to ${plan.ownerUsers.map(u => u.name).join(', ')}: ${JSON.stringify(counts)}`);
    if (already.length) digest = 'already sent today';
    else {
      const sent = await deliverDigest(plan, { mode, shadowEmail, channels });
      await recordRun(db, today, 'digest', mode, sent, counts);
      digest = { sent, ...counts };
    }
  }
  return { ...summary, digest };
}

// ── Preview for the screen ───────────────────────────────────────────────────────────────────────
/** What the job would send if it ran now, under the current mode. Sends nothing and writes nothing. */
export async function previewAlerts({ db, env = process.env, now = new Date() }) {
  const { mode, shadowEmail, note } = alertMode(env);
  const today = etDay(now);
  const inputs = await loadAlertInputs(db, mode === 'shadow' ? 'shadow' : 'live');
  const plan = planRun(inputs, today);
  const name = new Map(plan.recipients.map(b => [String(b.user?.id), b.user?.name || '']));
  const adminName = new Map(adminsOf(inputs.users).map(u => [String(u.id), u.name || '']));
  const dateRow = (r) => ({ date_id: r.id, lease_id: r.lease_id, lease_name: where(r), type: r.type, deadline: r.deadline, days_left: r.days_left, status: r.status, acknowledged: r.acknowledged });
  const leaseRow = (l) => ({ lease_id: l.id, lease_name: l.name, expiration_date: l.expiration_date });
  const d = plan.digest;
  return {
    mode, mode_note: note, shadow_email_set: !!shadowEmail, day: today,
    owners_configured: plan.owners.length > 0,
    owners: plan.ownerUsers.map(u => ({ id: String(u.id), name: u.name })),
    items: plan.due.map(a => ({
      date_id: a.date.id, lease_id: a.date.lease_id, lease_name: where(a.date), type: a.date.type, deadline: a.deadline, days_left: a.daysLeft,
      kind: a.kind, reason: reasonPhrase(a), escalated: a.escalated,
      channels: (a.recipientIds || []).length || !plan.owners.length ? ['email', 'push', 'bell', ...(a.sms ? ['text'] : [])] : [],
      recipients: (a.recipientIds || []).map(id => name.get(id) || id),
      // Owners who chose not to get this warning (My warnings). Nothing goes to them for it.
      skipped: (a.skippedIds || []).map(id => adminName.get(id) || id),
    })),
    recipients: plan.recipients.map(b => ({ id: String(b.user?.id), name: b.user?.name || '', has_email: !!b.user?.email, has_phone: !!b.user?.phone, count: b.items.length, text: b.sms })),
    is_digest_day: isDigestDay(today),
    digest: {
      due_soon: d.dueSoon.map(dateRow), overdue: d.overdue.map(dateRow),
      deadline_passed_open: d.problems.deadlinePassedOpen.map(dateRow),
      expired_active: d.problems.expiredActive.map(leaseRow), no_documents: d.problems.noDocuments.map(leaseRow),
      insurance_expired: d.problems.insuranceExpired.map(dateRow),
      unverified_count: d.problems.unverified.length, unverified: d.problems.unverified.slice(0, UNVERIFIED_SHOWN).map(leaseRow),
      changes: d.changes,
    },
  };
}
