import { test } from 'node:test';
import assert from 'node:assert/strict';
import { districtLeadersFor } from './district-leaders.mjs';

const stores = [{ pc: '100', district: 7 }, { pc: '200', district: 3 }];
const users = [
  { id: 1, name: 'Sharmin', user_type: 'dm', district: 7 },
  { id: 2, name: 'Nusrat', user_type: 'director', director_districts: '7, 8' },
  { id: 3, name: 'Other DM', user_type: 'dm', district: 3 },
  { id: 4, name: 'Other DO', user_type: 'director', director_districts: [1, 2, 3] },
  { id: 5, name: 'Old DM', user_type: 'dm', district: 7, active: false },
  { id: 6, name: 'Mike', user_type: 'executive' },
];
const names = (r) => [...r.dms, ...r.directors].map(u => u.name);

test('a Bustleton (district 7) manager → Sharmin (DM) + Nusrat (Director); inactive / other districts left out', () => {
  const r = districtLeadersFor({ id: 9, user_type: 'manager', store_pc: '100' }, users, stores);
  assert.equal(r.district, 7);
  assert.deepEqual(names(r), ['Sharmin', 'Nusrat']);
});

test('another district works the same way', () => {
  assert.deepEqual(names(districtLeadersFor({ id: 9, user_type: 'manager', store_pc: '200' }, users, stores)), ['Other DM', 'Other DO']);
});

test('a DM → their Director only (never themselves); Directors / office / unknown store → nobody', () => {
  assert.deepEqual(names(districtLeadersFor({ id: 1, user_type: 'dm', district: 7 }, users, stores)), ['Nusrat']);
  assert.deepEqual(names(districtLeadersFor({ id: 2, user_type: 'director', director_districts: '7' }, users, stores)), []);
  assert.deepEqual(names(districtLeadersFor({ id: 6, user_type: 'executive' }, users, stores)), []);
  assert.deepEqual(names(districtLeadersFor({ id: 9, user_type: 'manager', store_pc: '999' }, users, stores)), []);
});

test('NEVER another district’s DM or DO (user 2026-12-04) — including DMs / Directors with missing or odd districts', () => {
  const tricky = [...users,
    { id: 10, name: 'DM no district', user_type: 'dm', district: null },
    { id: 11, name: 'DM district "17"', user_type: 'dm', district: '17' },
    { id: 12, name: 'DO no districts', user_type: 'director', director_districts: null },
    { id: 13, name: 'DO 17 and 70', user_type: 'director', director_districts: '17,70' },
    { id: 14, name: 'Exec', user_type: 'executive', district: 7 },
    { id: 15, name: 'Office', user_type: 'office_staff', district: 7 },
  ];
  for (const [person, want] of [
    [{ id: 9, user_type: 'manager', store_pc: '100' }, ['Sharmin', 'Nusrat']],   // district 7 only
    [{ id: 9, user_type: 'manager', store_pc: '200' }, ['Other DM', 'Other DO']], // district 3 only
  ]) {
    const got = names(districtLeadersFor(person, tricky, stores));
    assert.deepEqual(got, want);
    for (const n of ['DM no district', 'DM district "17"', 'DO no districts', 'DO 17 and 70', 'Exec', 'Office', 'Old DM']) assert.ok(!got.includes(n), `${n} must not be told`);
  }
});

test('the notice: who, store, from / back in 12-hour time, hours, approver — never the type of leave', async () => {
  const { timeOffNotice } = await import('./district-leaders.mjs');
  const n = timeOffNotice({ employee_name: 'Danila Test', start_date: '2026-12-10', start_time: '08:00', return_date: '2026-12-12', return_time: '06:00', total_hours: 16, leave_type: 'Sick Leave' }, 'Bustleton', 'Mike Bahm');
  assert.equal(n.line, 'Time off approved: Danila Test (Bustleton) is off from Thu 12/10 8:00 AM, back Sat 12/12 6:00 AM (16 h). Approved by Mike Bahm.');
  assert.equal(n.title, 'Time off approved: Danila Test (Bustleton)');
  assert.ok(!/sick/i.test(n.line + n.title));
  assert.match(timeOffNotice({ employee_name: 'A', start_date: '2026-12-10', return_date: '2026-12-11', total_hours: 8 }, '', 'Mike').line, /is off from Thu 12\/10, back Fri 12\/11 \(8 h\)/);
});
