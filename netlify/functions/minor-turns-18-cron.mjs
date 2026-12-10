// netlify/functions/minor-turns-18-cron.mjs — daily, 9am ET (v23.74).
// Finds employees (active AND terminated — every Paycor status) who turned 18 (today, or in the last 7 days if a run was missed) and
// emails Admin · Notifications · "Turned 18" (pcg_minor_turns18_notify_v1) so the office can take
// the minor policy off their profile in Paycor. Paycor's API can't change an employee's policy,
// so this only tells people; it never says the portal removed anything.
//
// Birthdays and status come from employee_directory, which employee-directory-cron-background.mjs
// copies from Paycor at 4am ET (every store, every status). Logic: src/minor-turns-18.mjs.
// Everyone is emailed at most once (pcg_minor_turns18_sent_v1). If the list is empty nothing is
// sent and nothing is marked, so people added within the week still get caught up.
import { neon } from '@neondatabase/serverless';
import { getStore } from '@netlify/blobs';
import { ALL_STORES } from './labor-cron.mjs';
import { sendHtmlEmail } from './_shared/channels.mjs';
import { dueTurned18, oldestBirthDateToRead, pruneSent, sentKey, turned18Html, turned18Subject } from '../../src/minor-turns-18.mjs';

export const config = { schedule: '0 14 * * *' }; // 9am EST / 10am EDT, well after the 4am sync

const NOTIFY_KEY = 'pcg_minor_turns18_notify_v1';
const SENT_KEY = 'pcg_minor_turns18_sent_v1';

const blobs = () => getStore({ name: 'pcg-portal', siteID: process.env.PCG_SITE_ID, token: process.env.PCG_AUTH_TOKEN });
async function blobLoad(key) {
  try { const raw = await blobs().get(key, { type: 'json' }); return raw ? (raw.data !== undefined ? raw.data : raw) : null; } catch { return null; }
}
const blobSave = (key, data) => blobs().setJSON(key, { savedAt: Date.now(), data });

const todayEt = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const json = (code, obj) => new Response(JSON.stringify(obj), { status: code, headers: { 'Content-Type': 'application/json' } });

export default async () => {
  const today = todayEt();
  const sql = neon(process.env.NEON_DATABASE_URL);
  let dbRows;
  try {
    dbRows = await sql`SELECT paycor_employee_id, first_name, last_name, birth_date, status, store_pc
      FROM employee_directory
      WHERE birth_date ~ '^\\d{4}-\\d{2}-\\d{2}' AND left(birth_date, 10) >= ${oldestBirthDateToRead(today)}`;
  } catch (e) {
    console.error('[minor-turns-18] employee_directory read failed, nothing sent:', e.message);
    return json(503, { ok: false, error: 'directory read failed' });
  }
  const storeName = (pc) => ALL_STORES.find(s => String(s.pc) === String(pc))?.name || (pc ? `PC ${pc}` : '');
  const rows = dbRows.map(r => ({
    paycorEmployeeId: r.paycor_employee_id, firstName: r.first_name || '', lastName: r.last_name || '',
    birthDate: String(r.birth_date).slice(0, 10), status: r.status || '', store: storeName(r.store_pc),
  }));

  const [sentRaw, listRaw] = await Promise.all([blobLoad(SENT_KEY), blobLoad(NOTIFY_KEY)]);
  const sent = sentRaw && typeof sentRaw === 'object' ? sentRaw : {};
  const due = dueTurned18(rows, today, sent);
  const emails = Array.isArray(listRaw?.emails) ? listRaw.emails.filter(Boolean) : [];
  if (!due.length) { console.log(`[minor-turns-18] ${today}: nobody new turned 18`); return json(200, { ok: true, due: 0 }); }
  if (!emails.length) {
    console.warn(`[minor-turns-18] ${today}: ${due.length} turned 18 but Admin · Notifications · Turned 18 is empty — nothing sent`);
    return json(200, { ok: true, due: due.length, sent: false, reason: 'no recipients' });
  }

  const ok = await sendHtmlEmail(emails, turned18Subject(due), turned18Html(due));
  if (!ok) { console.error(`[minor-turns-18] email failed for ${due.length} people — will retry next run`); return json(502, { ok: false, due: due.length }); }

  const at = new Date().toISOString();
  const next = pruneSent(sent);
  for (const r of due) next[sentKey(r)] = at;
  await blobSave(SENT_KEY, next);
  console.log(`[minor-turns-18] ${today}: emailed ${emails.length} recipient(s) about ${due.length} employee(s)`);
  return json(200, { ok: true, due: due.length, sent: true });
};
