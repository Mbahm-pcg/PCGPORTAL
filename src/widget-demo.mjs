// widget-demo.mjs — sample data for the App Store reviewer's demo account (v23.41).
//
// Apple's reviewer needs a sign-in that shows every widget working, but must never see real PCG
// sales, approvals or anyone's time card, and must never create a real punch or touch Paycor.
// Usernames listed in the WIDGET_DEMO_USERNAMES env var (comma separated) get, from widget.mjs:
//   • sales      — the made-up stores below, growing through the day (Eastern time)
//   • approvals  — a fixed made-up inbox
//   • time clock — always offered; punches go to the separate widget_demo_punches table only,
//                  never office_clock_punches (so never Paycor, never IT's review screen).
// Everything else about the account (its portal screens) follows its real role — give it a limited one.

export function demoUsernames(env = process.env.WIDGET_DEMO_USERNAMES) {
  return new Set(String(env || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean));
}

export const isDemoUser = (username, list = demoUsernames()) =>
  !!username && list.has(String(username).toLowerCase());

const SAMPLE_STORES = [
  { pc: 'd1', name: 'Sample Store — Main St', district: 1, daily: 4200, laborPct: 21.4 },
  { pc: 'd2', name: 'Sample Store — Oak Ave', district: 1, daily: 3650, laborPct: 22.8 },
  { pc: 'd3', name: 'Sample Store — Center Sq', district: 2, daily: 3900, laborPct: 24.1 },
  { pc: 'd4', name: 'Sample Store — Park Rd', district: 2, daily: 2800, laborPct: 26.3 },
  { pc: 'd5', name: 'Sample Store — River Dr', district: 3, daily: 3100, laborPct: 20.9 },
  { pc: 'd6', name: 'Sample Store — Hill St', district: 3, daily: 2450, laborPct: 23.5 },
];

function etParts(now) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short', hour12: false });
  const p = Object.fromEntries(f.formatToParts(now).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) % 24, minute: Number(p.minute), weekday: p.weekday };
}

/** An execToday-shaped object (feed it to buildWidgetSummary) with sample stores only. */
export function demoToday(now = new Date()) {
  const { date, hour, minute, weekday } = etParts(now);
  // Stores open 5 AM – 9 PM; sales build up through the day.
  const dayShare = Math.min(1, Math.max(0, (hour + minute / 60 - 5) / 16));
  const daysIntoWeek = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(weekday);
  return {
    busDt: date, asOf: now.toISOString(), todayDataAsOf: now.toISOString(), laborThresholdPct: 23,
    stores: SAMPLE_STORES.map((s, i) => {
      const sales = Math.round(s.daily * dayShare * 100) / 100;
      const wtd = s.daily * Math.max(0, daysIntoWeek) + sales;
      return {
        pc: s.pc, name: s.name, district: s.district, sales,
        laborDollars: sales * s.laborPct / 100, laborPct: s.laborPct,
        wtdSales: wtd, wtdLastWeekSameDays: wtd * (i % 2 ? 0.97 : 1.04),
        sameTime: sales > 0 ? { today: sales, lastWeek: sales * (i % 3 ? 0.95 : 1.03), throughHour: hour } : null,
      };
    }),
  };
}

/** A fixed sample inbox (feed it to summarizeApprovals). */
export function demoApprovalItems(now = new Date()) {
  const ago = (h) => new Date(now.getTime() - h * 3600 * 1000).toISOString();
  return [
    { kind: 'pay', at: ago(5) },
    { kind: 'pay', at: ago(1) },
    { kind: 'timeoff', at: ago(4) },
    { kind: 'timeoff', at: ago(0.5) },
    { kind: 'violation', at: ago(2) },
  ];
}
