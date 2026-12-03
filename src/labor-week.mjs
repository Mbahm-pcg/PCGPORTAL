// @ts-check
// src/labor-week.mjs — Labor page "pick a week" (v23.49, user 2026-12-02: "i kinda need one for past
// weekly pov … like the day function"). Pure; tested in src/labor-week.test.mjs; used by labor-day.mjs.
//
// The week is Sunday–Saturday (user 2026-12-02: "for the American business, they start the new labor from
// Sunday till Saturday night" — the same Sun–Sat the store cards' day strip already shows).
// A week = the 7 days added up per store, from the same sources the Day view uses: each day's
// end-of-day snapshot (pcg_labor_day_{date}), else that store's daily history (pcg_labor_store_{pc},
// last ~30 days). Employees = distinct people who worked that week where the history names them,
// else the busiest day's head-count; overtime = people over 40 hours that week (history only).

const r2 = (/** @type {any} */ n) => Math.round((Number(n) || 0) * 100) / 100;

/** Sunday (YYYY-MM-DD) of the Sun–Sat week holding `iso`. */
export function sundayOf(iso) {
  const d = new Date(String(iso).slice(0, 10) + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() - d.getUTCDay()); // 0 = Sun
  return d.toISOString().slice(0, 10);
}
/** The 7 dates Sunday → Saturday. */
export function weekDates(sunday) {
  const d = new Date(sunday + 'T12:00:00Z');
  return Array.from({ length: 7 }, (_, i) => new Date(d.getTime() + i * 864e5).toISOString().slice(0, 10));
}

/**
 * @param {Array<{ date: string, stores: Record<string, { name?: string, district?: any, paycorId?: any,
 *   today: { laborDollars?: number, sales?: number, hoursWorked?: number, employees?: number },
 *   people?: Array<{ name?: string, employeeId?: any, hoursToday?: number }> }> }>} days
 *   one entry per day that has data (a day with no data is simply left out)
 */
export function aggregateWeek(days) {
  /** @type {Record<string, any>} */
  const acc = {};
  for (const day of days) {
    for (const [pc, s] of Object.entries(day.stores || {})) {
      if (!s?.today) continue;
      const a = acc[pc] ||= { name: s.name, district: s.district, paycorId: s.paycorId, labor: 0, sales: 0, hours: 0, maxHead: 0, days: 0, people: new Map(), namedDays: 0 };
      a.labor += Number(s.today.laborDollars) || 0;
      a.sales += Number(s.today.sales) || 0;
      a.hours += Number(s.today.hoursWorked) || 0;
      a.maxHead = Math.max(a.maxHead, Number(s.today.employees) || 0);
      a.days++;
      if (Array.isArray(s.people) && s.people.length) {
        a.namedDays++;
        for (const p of s.people) {
          const k = String(p.employeeId ?? p.name ?? '').trim().toLowerCase();
          if (!k) continue;
          a.people.set(k, (a.people.get(k) || 0) + (Number(p.hoursToday) || 0));
        }
      }
    }
  }
  /** @type {Record<string, any>} */
  const stores = {};
  for (const [pc, a] of Object.entries(acc)) {
    const fullHistory = a.namedDays === a.days && a.days > 0;
    stores[pc] = {
      name: a.name, district: a.district, paycorId: a.paycorId,
      today: {
        laborDollars: r2(a.labor), sales: r2(a.sales),
        laborPct: a.sales > 0 ? Math.round((a.labor / a.sales) * 1000) / 10 : 0,
        hoursWorked: r2(a.hours),
        employees: a.people.size || a.maxHead,
        employeesOnClock: 0, scheduledNow: 0, scheduledToday: 0,
        // over 40 h that week — only when every day of it named who worked
        overtimeCount: fullHistory ? [...a.people.values()].filter(h => h > 40).length : 0,
      },
      daysWithData: a.days,
    };
  }
  const list = Object.values(stores);
  const labor = list.reduce((t, s) => t + s.today.laborDollars, 0), sales = list.reduce((t, s) => t + s.today.sales, 0);
  return {
    stores,
    network: {
      laborDollars: r2(labor), sales: r2(sales), laborPct: sales > 0 ? Math.round((labor / sales) * 1000) / 10 : 0,
      totalEmployees: list.reduce((t, s) => t + s.today.employees, 0),
      employeesOnClock: 0, scheduledNow: 0, scheduledToday: 0,
      overtimeCount: list.reduce((t, s) => t + s.today.overtimeCount, 0),
    },
  };
}
