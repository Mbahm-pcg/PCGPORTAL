// _shared/paycor-phone.mjs — one person's phone number from their Paycor person record (v23.69).
// Used by Admin · Users › Phones from Paycor (employee-directory.mjs `leaderPhones`) and by
// users.mjs `create` (a new Store Manager / DM / Director left without a phone).
// The person record also holds SSN and other private fields: ONLY the phone (and its type)
// is picked out here; the rest is dropped and never returned or logged.
// Paycor link: the account's paycor_employee_id, else exactly ONE active employee_directory
// row with the same full name (two or none → not found, never a guess).
import { callPaycorProxy } from '../tips-report-cron-background.mjs';

export const LEADER_ROLES = ['manager', 'dm', 'director'];

export async function paycorPhoneFor(sql, { name, paycorEmployeeId }) {
  let pid = String(paycorEmployeeId || '').trim();
  let by = pid ? 'linked' : null;
  if (!pid) {
    const m = await sql`SELECT paycor_employee_id FROM employee_directory
      WHERE status = 'Active' AND lower(trim(first_name || ' ' || last_name)) = lower(trim(${name || ''})) LIMIT 2`.catch(() => []);
    if (m.length !== 1) return { found: false, why: m.length ? 'Two people in Paycor with this name' : 'Not found in Paycor' };
    pid = m[0].paycor_employee_id; by = 'name';
  }
  if (!/^[0-9a-f-]{20,}$/i.test(pid)) return { found: false, why: 'Bad Paycor link' };
  const emp = JSON.parse(await callPaycorProxy('raw', { path: `/employees/${pid}?include=All` }) || '{}');
  const personPath = String(emp?.person?.url || '').replace(/^.*\/v1(?=\/)/, '');
  if (!personPath.startsWith('/')) return { found: false, why: 'Paycor had no person record', by };
  const person = JSON.parse(await callPaycorProxy('raw', { path: `${personPath}${personPath.includes('?') ? '&' : '?'}include=All` }) || '{}');
  const phones = (Array.isArray(person.phones) ? person.phones : []).map(p => ({
    type: String(p?.type || ''),
    digits: `${p?.areaCode || ''}${p?.phoneNumber || p?.subscriberNumber || ''}`.replace(/\D/g, '').replace(/^1(?=\d{10}$)/, ''),
  })).filter(p => p.digits.length === 10);
  const p = phones.find(x => /mobile|cell/i.test(x.type)) || phones.find(x => /home/i.test(x.type)) || phones[0] || null;
  if (!p) return { found: false, why: 'No phone number in Paycor', by };
  const d = p.digits;
  return { found: true, by, phone: `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`, type: p.type || 'Phone', mobile: /mobile|cell/i.test(p.type) };
}
