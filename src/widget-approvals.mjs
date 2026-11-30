// widget-approvals.mjs — "Waiting for your approval" as the iPhone widget shows it (v23.40). Pure.
//
// Takes the same items the sign-in popup gets (netlify/functions/approval-inbox.mjs
// collectApprovalItems — only what THIS person may decide) and turns them into counts by type plus
// how many have waited longer than the 3-hour reminder window (pay-increase-reminder-cron).

export const APPROVAL_LABELS = {
  pay: 'Pay rate changes',
  payoffice: 'Pay rate (office step)',
  transfer: 'Transfer notices',
  timeoff: 'Time off requests',
  violation: 'Violation notices',
  missing: 'Missing hours',
  crewmgr: 'Crew time off',
  crewoffice: 'Crew time off (office)',
};

export const OVERDUE_HOURS = 3;

export function summarizeApprovals(items, now = new Date()) {
  const list = Array.isArray(items) ? items : [];
  const counts = new Map();
  let overdue = 0;
  let oldest = null;
  for (const it of list) {
    counts.set(it.kind, (counts.get(it.kind) || 0) + 1);
    const at = Date.parse(it.at);
    if (Number.isFinite(at)) {
      if (now.getTime() - at >= OVERDUE_HOURS * 3600e3) overdue++;
      if (oldest == null || at < oldest) oldest = at;
    }
  }
  return {
    total: list.length,
    overdue,
    overdueHours: OVERDUE_HOURS,
    oldestAt: oldest == null ? null : new Date(oldest).toISOString(),
    byKind: [...counts.entries()]
      .map(([kind, count]) => ({ kind, label: APPROVAL_LABELS[kind] || kind, count }))
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)),
  };
}
