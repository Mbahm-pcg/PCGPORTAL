// @ts-check
// src/deposit-watch.mjs — v23.87 (user, 2026-12-14): end-of-day deposit list + missing / short
// reminders. Pure rules (tested in deposit-watch.test.mjs); netlify/functions/deposit-watch-cron-background.mjs
// reads the data and sends the emails.
//
// The user's rules:
//  - Cash earned on day D is deposited the next day; the bank is closed Sunday, so Saturday's cash
//    (and Sunday's) is due Monday.
//  - Every day at 8 PM ET, the chosen list gets every store: who deposited, who is missing, who is short.
//  - A store missing a deposit, or short by ANY amount (slip total below POS cash), gets an email every
//    day until it's fixed: manager + DM + DO from the due day; the escalation list too from the next day.
//  - Only cash days on or after the start date (when the switch was turned on) count.

const pad = (n) => String(n).padStart(2, '0');
/** @param {string} iso @param {number} n */
export function addDays(iso, n) {
  const d = new Date(iso + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}
/** 0 = Sunday … 6 = Saturday */
export const dow = (iso) => new Date(iso + 'T12:00:00Z').getUTCDay();

// v23.92: bank holidays (Federal Reserve calendar — what banks close for). A holiday on a Sunday is
// observed the Monday; one on a Saturday is not moved (the Fed doesn't). If a bank is actually open on
// one of these, the deposit is simply due a day later — never a false "missing".
const nth = (y, m, weekday, n) => { // n-th weekday of month m (1-12); n = -1 → last
  if (n > 0) { const first = dow(`${y}-${pad(m)}-01`); return `${y}-${pad(m)}-${pad(1 + ((weekday - first + 7) % 7) + (n - 1) * 7)}`; }
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const last = dow(`${y}-${pad(m)}-${pad(lastDay)}`);
  return `${y}-${pad(m)}-${pad(lastDay - ((last - weekday + 7) % 7))}`;
};
const fixed = (y, m, d) => { const iso = `${y}-${pad(m)}-${pad(d)}`; return dow(iso) === 0 ? addDays(iso, 1) : iso; };
const holidayCache = new Map();
/** @param {number} y @returns {Map<string,string>} date → holiday name */
export function bankHolidays(y) {
  if (!holidayCache.has(y)) holidayCache.set(y, new Map([
    [fixed(y, 1, 1), "New Year's Day"], [nth(y, 1, 1, 3), 'Martin Luther King Jr. Day'], [nth(y, 2, 1, 3), "Presidents' Day"],
    [nth(y, 5, 1, -1), 'Memorial Day'], [fixed(y, 6, 19), 'Juneteenth'], [fixed(y, 7, 4), 'Independence Day'],
    [nth(y, 9, 1, 1), 'Labor Day'], [nth(y, 10, 1, 2), 'Columbus Day'], [fixed(y, 11, 11), 'Veterans Day'],
    [nth(y, 11, 4, 4), 'Thanksgiving'], [fixed(y, 12, 25), 'Christmas'],
  ]));
  return holidayCache.get(y);
}
/** @param {string} iso */
export const bankHoliday = (iso) => bankHolidays(Number(iso.slice(0, 4))).get(iso) || null;
/** Bank closed: Sunday or a bank holiday. @param {string} iso */
export const bankClosed = (iso) => dow(iso) === 0 || !!bankHoliday(iso);

/** The day cash earned on `businessDate` should be deposited: the next day the bank is open. */
export function dueDateFor(businessDate) {
  let d = addDays(businessDate, 1);
  while (bankClosed(d)) d = addDays(d, 1);
  return d;
}

/** Cash days due on `today` (Monday: Saturday + Sunday; day after a holiday: that day too; closed: none). */
export function businessDatesDueOn(today) {
  if (bankClosed(today)) return [];
  const out = [];
  for (let d = addDays(today, -1); dueDateFor(d) === today; d = addDays(d, -1)) out.unshift(d);
  return out;
}

/** Whole days from `a` to `b` (b − a). */
export function daysBetween(a, b) {
  return Math.round((Date.parse(b + 'T12:00:00Z') - Date.parse(a + 'T12:00:00Z')) / 86400000);
}

const cents = (v) => Math.round(Number(v) * 100);

/**
 * Status of every (store, cash day) whose deposit is due by today.
 * @param {{
 *   stores: Array<{ pc: string, name: string, district?: any }>,
 *   today: string, startDate: string, lookbackDays?: number|null,   // null = from startDate, never drop (v23.92)
 *   posCash: Map<string, number|null>,              // key `${pc}|${date}`; null = POS didn't answer
 *   slips: Array<{ pc: any, businessDates: string[], amount: number }>,
 *   cleared?: Set<string>,                          // key `${pc}|${date}` — exec / IT cleared it
 * }} p
 * @returns {Array<{ pc: string, name: string, district: any, date: string, dueDate: string, daysLate: number,
 *   status: 'ok'|'missing'|'short'|'madeup'|'nocash'|'unknown'|'cleared', posCash: number|null, deposited: number, shortBy: number,
 *   was?: string, originalShort?: number, madeUpBy?: string[], madeUpDue?: string|null }>}
 */
export function evaluate({ stores, today, startDate, lookbackDays = 14, posCash, slips, cleared = new Set() }) {
  const from = lookbackDays == null ? startDate : [addDays(today, -lookbackDays), startDate].sort()[1];
  const days = [];
  for (let d = from; d < today; d = addDays(d, 1)) if (dueDateFor(d) <= today) days.push(d);
  const inWindow = new Set(days);
  const cashOf = (pc, d) => (posCash.has(`${pc}|${d}`) ? posCash.get(`${pc}|${d}`) : null);
  const out = [];
  for (const s of stores) {
    const pc = String(s.pc);
    const base = (date) => ({ pc, name: s.name, district: s.district, date, dueDate: dueDateFor(date), daysLate: daysBetween(dueDateFor(date), today) });
    // v23.88: slips that share any cash day (directly or through another slip) are checked as one group.
    const mine = slips.filter(x => String(x.pc) === pc && (x.businessDates || []).some(d => inWindow.has(d)));
    const groups = [];
    for (const sl of mine) {
      const touching = groups.filter(g => sl.businessDates.some(d => g.days.has(d)));
      const g = { days: new Set(sl.businessDates.filter(d => inWindow.has(d))), dep: cents(sl.amount) };
      for (const t of touching) { t.days.forEach(d => g.days.add(d)); g.dep += t.dep; groups.splice(groups.indexOf(t), 1); }
      groups.push(g);
    }
    const covered = new Set(groups.flatMap(g => [...g.days]));
    // Every unit of the running balance, oldest first: a slip group, or a day with cash and no slip.
    const units = [];
    for (const g of groups) units.push({ days: [...g.days].sort(), dep: g.dep, kind: 'slip' });
    for (const d of days) if (!covered.has(d)) units.push({ days: [d], dep: 0, kind: 'none' });
    units.sort((a, b) => a.days[0].localeCompare(b.days[0]));
    // v23.88 (user, 2026-12-14): a short made up by extra in a later deposit is resolved — a running
    // balance per store. Extra pays off the oldest open short first; extra left over carries forward.
    let credit = 0;
    const open = [];
    for (const u of units) {
      u.items = u.days.map(base);
      if (u.days.some(d => cleared.has(`${pc}|${d}`))) { u.status = 'cleared'; continue; }
      const cashes = u.days.map(d => cashOf(pc, d));
      if (cashes.some(v => v == null)) { u.status = 'unknown'; continue; }
      u.exp = cashes.reduce((t, v) => t + cents(v), 0);
      if (u.kind === 'none' && u.exp <= 0) { u.status = 'nocash'; continue; }
      let diff = u.dep - u.exp;
      u.madeUpBy = [];
      if (diff < 0) {
        u.status = u.kind === 'none' ? 'missing' : 'short';
        u.remaining = -diff;
        const take = Math.min(credit, u.remaining);
        if (take > 0) { credit -= take; u.remaining -= take; u.madeUpBy.push('an earlier deposit that was over'); }
        if (u.remaining > 0) open.push(u);
      } else {
        u.status = 'ok';
        let extra = diff;
        while (extra > 0 && open.length) {
          const o = open[0];
          const pay = Math.min(extra, o.remaining);
          o.remaining -= pay; extra -= pay;
          o.madeUpBy.push(u.days[0]);
          o.madeUpDue = dueDateFor(u.days[u.days.length - 1]);
          if (o.remaining <= 0) open.shift();
        }
        credit += extra;
      }
    }
    for (const u of units) {
      const posTotal = u.exp != null ? u.exp / 100 : null;
      for (const it of u.items) {
        if (u.status === 'cleared' || u.status === 'unknown' || u.status === 'nocash' || u.status === 'ok') {
          out.push({ ...it, status: u.status, posCash: u.status === 'unknown' ? null : (posTotal ?? cashOf(pc, it.date)), deposited: u.dep / 100, shortBy: 0 });
          continue;
        }
        const left = u.remaining / 100;
        out.push({ ...it, status: left > 0 ? u.status : 'madeup', was: u.status, posCash: posTotal, deposited: u.dep / 100,
          shortBy: left, originalShort: (u.exp - u.dep) / 100, madeUpBy: u.madeUpBy, madeUpDue: u.madeUpDue || null });
      }
    }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name));
}

/** Who gets the reminder for one problem: manager + DM + DO always; the escalation list from day 2. */
export const escalates = (item) => item.daysLate >= 1;

const money = (v) => '$' + Number(v || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const usDate = (iso) => { const [y, m, d] = String(iso).split('-'); return `${m}/${d}/${y}`; };
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const STATUS_TEXT = { madeup: 'Made up', ok: 'Deposited', missing: 'MISSING', short: 'SHORT', nocash: 'No cash sales', unknown: 'POS cash not available', cleared: 'Cleared by office' };
const STATUS_COLOR = { madeup: '#15803d', ok: '#15803d', missing: '#b91c1c', short: '#b45309', nocash: '#6b7280', unknown: '#6b7280', cleared: '#6b7280' };

export const madeUpText = (r) => (r.madeUpBy || []).map(x => (/^\d{4}-/.test(x) ? `the ${usDate(x)} deposit` : x)).join(' and ');

function table(rows) {
  const td = 'padding:6px 10px;border-bottom:1px solid #eee;text-align:left;vertical-align:top';
  return `<table cellspacing="0" style="border-collapse:collapse;font-size:13px;min-width:520px">
<tr style="background:#f6f3ef"><th style="${td}">Store</th><th style="${td}">Cash day</th><th style="${td}">POS cash</th><th style="${td}">Deposited</th><th style="${td}">Status</th></tr>
${rows.map(r => `<tr><td style="${td}">${esc(r.name)} <span style="color:#888">(${esc(r.pc)})</span></td><td style="${td}">${usDate(r.date)}</td>
<td style="${td}">${r.posCash == null ? '—' : money(r.posCash)}</td><td style="${td}">${r.deposited ? money(r.deposited) : '—'}</td>
<td style="${td};color:${STATUS_COLOR[r.status]};font-weight:700">${STATUS_TEXT[r.status]}${r.status === 'short' ? ` by ${money(r.shortBy)}` : ''}${r.status === 'madeup' ? `: was ${r.was === 'missing' ? 'missing' : `short ${money(r.originalShort)}`}, made up by ${madeUpText(r)}` : ''}${(r.status === 'short' || r.status === 'missing') && r.madeUpBy?.length ? ` (part made up by ${madeUpText(r)})` : ''}${(r.status === 'missing' || r.status === 'short') && r.daysLate >= 1 ? ` (${r.daysLate} day${r.daysLate > 1 ? 's' : ''} late)` : ''}</td></tr>`).join('\n')}
</table>`;
}

/** The 8 PM list for the chosen notification list. */
export function summaryEmail(items, today, { test = false } = {}) {
  const dueToday = items.filter(i => i.dueDate === today);
  const order = { missing: 0, short: 1, unknown: 2, madeup: 3, ok: 3, cleared: 4, nocash: 5 };
  dueToday.sort((a, b) => order[a.status] - order[b.status] || a.name.localeCompare(b.name) || a.date.localeCompare(b.date));
  // v23.88: earlier shorts that today's deposits made up — shown once, the evening it happens.
  const madeUpToday = items.filter(i => i.dueDate < today && i.status === 'madeup' && i.madeUpDue === today);
  const older = items.filter(i => i.dueDate < today && (i.status === 'missing' || i.status === 'short'))
    .sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name));
  const n = (st) => dueToday.filter(i => i.status === st).length;
  const days = [...new Set(dueToday.map(i => i.date))].map(usDate).join(' and ');
  const subject = `${test ? '[TEST] ' : ''}Deposits ${usDate(today)}: ${n('ok')} deposited, ${n('missing')} missing, ${n('short')} short`;
  const html = `<div style="font-family:Arial,sans-serif;font-size:14px;color:#222">
${test ? '<p style="background:#fff7ed;padding:8px 12px;border-radius:6px"><b>Test mode:</b> only this list gets emails. Managers, DMs, DOs and the escalation list are not emailed yet.</p>' : ''}
<p>Bank deposits due today, ${usDate(today)}${days ? ` (cash from ${days})` : ''}. Checked against the deposit slips photographed in the portal and POS cash.</p>
<p><b>${n('ok')}</b> deposited &nbsp; <b style="color:#b91c1c">${n('missing')}</b> missing &nbsp; <b style="color:#b45309">${n('short')}</b> short${n('unknown') ? ` &nbsp; ${n('unknown')} without POS cash` : ''}</p>
${dueToday.length ? table(dueToday) : `<p>No deposits were due today (the bank is closed${bankHoliday(today) ? ` for ${bankHoliday(today)}` : ''}).</p>`}
${older.length ? `<h3 style="margin:22px 0 6px;font-size:15px">Still not fixed from earlier days</h3>${table(older)}` : ''}
${madeUpToday.length ? `<h3 style="margin:22px 0 6px;font-size:15px">Made up today (earlier shorts covered by extra in today's deposits)</h3>${table(madeUpToday)}` : ''}
<p style="color:#666;margin-top:18px">Open the portal: Finance, then Cash Management, then Deposit Slips.</p></div>`;
  return { subject, html };
}

/** The reminder to one store's manager + DM + DO (and the escalation list from day 2). */
export function reminderEmail(storeItems, { test = false, wouldGoTo = '' } = {}) {
  const s = storeItems[0];
  const late = Math.max(...storeItems.map(i => i.daysLate));
  const what = storeItems.some(i => i.status === 'missing') && storeItems.some(i => i.status === 'short') ? 'missing and short deposits'
    : storeItems.some(i => i.status === 'missing') ? (storeItems.length > 1 ? 'missing deposits' : 'a missing deposit') : (storeItems.length > 1 ? 'short deposits' : 'a short deposit');
  const subject = `${test ? '[TEST] ' : ''}${late >= 1 ? 'Overdue: ' : ''}${s.name} has ${what}`;
  const html = `<div style="font-family:Arial,sans-serif;font-size:14px;color:#222">
${test ? `<p style="background:#fff7ed;padding:8px 12px;border-radius:6px"><b>Test mode.</b> Live, this would go to: ${esc(wouldGoTo)}</p>` : ''}
<p>${esc(s.name)} (PC ${esc(s.pc)}) has ${what}. Please make the deposit (or the rest of it) and photograph the bank slip in the portal: open the portal on your phone and tap Deposit.</p>
${table(storeItems)}
<p style="color:#666;margin-top:14px">You'll get this every evening until it's fixed.${late >= 1 ? ' The office escalation list is copied because it is past due.' : ' From tomorrow, the office escalation list is copied too.'} If the POS cash is wrong, tell the office so they can clear it.</p></div>`;
  return { subject, html };
}
