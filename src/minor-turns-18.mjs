// src/minor-turns-18.mjs — who just turned 18, for the "turned 18" office email (v23.74).
// The birthdays come from Paycor: employee-directory-cron-background.mjs copies every store's
// employees (name, birth date, status) into employee_directory at 4am ET each day.
// minor-turns-18-cron.mjs reads that copy after the sync and emails Admin · Notifications ·
// "Turned 18" so the office can take the minor policy off in Paycor by hand. Paycor's API has no
// call for changing an employee's policy, so the portal never claims it removed anything.

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** 'YYYY-MM-DD' (or a longer timestamp) → the date they turn 18, as 'YYYY-MM-DD'; null if unreadable.
 *  Born Feb 29: Mar 1 in a non-leap year (they stay a minor the extra day, the safe side). */
export function eighteenthBirthday(birthDate) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(birthDate || ''));
  if (!m) return null;
  const y = Number(m[1]) + 18, mo = Number(m[2]), d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.toISOString().slice(0, 10); // Feb 29 in a non-leap year rolls to Mar 1
}

const addDays = (iso, n) => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

/** Earliest birth date that could still be due (used to narrow the database read). */
export function oldestBirthDateToRead(todayIso, windowDays = 7) {
  const from = addDays(todayIso, -(windowDays + 1));
  return `${Number(from.slice(0, 4)) - 18}${from.slice(4)}`;
}

/** The person's key in the "already emailed" record. */
export const sentKey = (r) => `${r.paycorEmployeeId || `${r.firstName}|${r.lastName}`}|${String(r.birthDate).slice(0, 10)}`;

/**
 * Employees (any Paycor status: active, terminated, on leave…) whose 18th birthday is today or in the last `windowDays` days (so a missed
 * run catches up), who haven't been emailed yet. Sorted by date, then name.
 */
export function dueTurned18(rows, todayIso, sent = {}, windowDays = 7) {
  const from = addDays(todayIso, -windowDays);
  const out = [];
  for (const r of rows || []) {
    const turns = eighteenthBirthday(r.birthDate);
    if (!turns || turns > todayIso || turns < from) continue;
    if (sent[sentKey(r)]) continue;
    out.push({ ...r, turned18On: turns });
  }
  return out.sort((a, b) => a.turned18On.localeCompare(b.turned18On) || `${a.lastName} ${a.firstName}`.localeCompare(`${b.lastName} ${b.firstName}`));
}

/** Drop "already emailed" entries older than `keepDays` so the record doesn't grow forever. */
export function pruneSent(sent, nowMs = Date.now(), keepDays = 60) {
  const cut = nowMs - keepDays * 86400000;
  return Object.fromEntries(Object.entries(sent || {}).filter(([, at]) => Date.parse(at) >= cut));
}

const mdy = (iso) => `${iso.slice(5, 7)}/${iso.slice(8, 10)}/${iso.slice(0, 4)}`;

export function turned18Subject(list) {
  return list.length === 1
    ? `Turned 18: ${list[0].firstName} ${list[0].lastName}, remove the minor policy in Paycor`
    : `${list.length} employees turned 18: remove the minor policy in Paycor`;
}

/** The email, in the same orange frame notify.mjs uses. */
export function turned18Html(list) {
  const rows = list.map(r => `
        <tr>
          <td style="padding:8px 10px;border-bottom:1px solid #eee;font-size:14px;"><strong>${esc(r.firstName)} ${esc(r.lastName)}</strong></td>
          <td style="padding:8px 10px;border-bottom:1px solid #eee;font-size:14px;">${esc(r.store || '')}</td>
          <td style="padding:8px 10px;border-bottom:1px solid #eee;font-size:14px;">${mdy(String(r.birthDate).slice(0, 10))}</td>
          <td style="padding:8px 10px;border-bottom:1px solid #eee;font-size:14px;">${mdy(r.turned18On)}</td>
          <td style="padding:8px 10px;border-bottom:1px solid #eee;font-size:14px;">${esc(r.status || 'Unknown')}</td>
        </tr>`).join('');
  return `
      <div style="font-family: Arial, sans-serif; max-width: 640px; margin: 0 auto;">
        <div style="background: #FF671F; padding: 16px 24px; border-radius: 8px 8px 0 0;">
          <h2 style="color: #fff; margin: 0; font-size: 18px;">People Capital Group</h2>
        </div>
        <div style="padding: 24px; border: 1px solid #e5e5e5; border-top: none; border-radius: 0 0 8px 8px;">
          <h2 style="color:#333;margin:0 0 8px;font-size:18px;">${list.length === 1 ? 'An employee turned 18' : `${list.length} employees turned 18`}</h2>
          <p style="color:#555;font-size:15px;margin:0 0 16px;">Paycor shows ${list.length === 1 ? 'this employee is' : 'these employees are'} now 18. Please remove the minor policy from ${list.length === 1 ? 'their profile' : 'each profile'} in Paycor.</p>
          <table style="width:100%;border-collapse:collapse;">
            <tr style="background:#f8f8f8;">
              <th style="padding:8px 10px;text-align:left;font-size:12px;color:#777;">Employee</th>
              <th style="padding:8px 10px;text-align:left;font-size:12px;color:#777;">Store</th>
              <th style="padding:8px 10px;text-align:left;font-size:12px;color:#777;">Birthday</th>
              <th style="padding:8px 10px;text-align:left;font-size:12px;color:#777;">Turned 18</th>
              <th style="padding:8px 10px;text-align:left;font-size:12px;color:#777;">Paycor status</th>
            </tr>${rows}
          </table>
          <hr style="border: none; border-top: 1px solid #eee; margin: 24px 0;" />
          <p style="color: #999; font-size: 12px;">This is an automated notification from People Capital Group Portal. You get it because you are on Admin · Notifications · Turned 18.</p>
        </div>
      </div>`;
}
