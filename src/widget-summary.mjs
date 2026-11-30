// widget-summary.mjs — the numbers shown on the iPhone home-screen / lock-screen widget.
//
// Pure + testable. Takes the Executive "Today" build (exec-lib/exec-data.mjs → execToday) and a
// viewer scope, and returns only what the widget draws, re-totalled over the stores that viewer
// may see. Who sees what is the same rule as the Joy leaderboard (joy.mjs):
//   Store Manager → their own store; DM / Director → the stores in their districts;
//   exec / IT / office staff → the whole network. Nobody else gets a widget.
// Never widen a scope here: a DM only ever sees their own districts, a manager only their store.

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const r1 = (n) => Math.round((Number(n) || 0) * 10) / 10;
const pct = (part, whole) => (whole > 0 ? r1((part / whole) * 100) : null);
const delta = (cur, prev) => (prev > 0 ? r1(((cur - prev) / prev) * 100) : null);

export const WIDGET_TOP_STORES = 5;

/** Which stores a signed-in role may see on the widget, or null for "no widget". */
export function widgetScopeFor({ role, districts = [], storePC = null }) {
  if (role === 'manager' || role === 'store_tablet') {
    return storePC ? { kind: 'store', storePC: String(storePC) } : null;
  }
  if (role === 'dm' || role === 'director') {
    const ds = (districts || []).map(String).filter(Boolean);
    return ds.length ? { kind: 'district', districts: ds } : null;
  }
  if (['executive', 'it', 'office_staff'].includes(role)) return { kind: 'all' };
  return null;
}

function inScope(store, scope) {
  if (scope.kind === 'all') return true;
  if (scope.kind === 'store') return String(store.pc) === scope.storePC;
  if (scope.kind === 'district') return scope.districts.includes(String(store.district));
  return false;
}

function scopeLabel(scope, stores) {
  if (scope.kind === 'all') return 'PCG Network';
  if (scope.kind === 'store') return stores[0]?.name || 'My Store';
  const ds = [...scope.districts].sort((a, b) => Number(a) - Number(b));
  return ds.length === 1 ? `District ${ds[0]}` : `Districts ${ds.join(', ')}`;
}

/**
 * @param today  result of execToday()
 * @param scope  result of widgetScopeFor()
 */
export function buildWidgetSummary(today, scope) {
  if (!today || today.error) return { error: today?.error || 'No sales data yet.' };
  if (!scope) return { error: 'no-widget' };

  const stores = (Array.isArray(today.stores) ? today.stores : []).filter((s) => inScope(s, scope));
  const sum = (f) => stores.reduce((a, s) => a + (Number(s[f]) || 0), 0);
  const sales = r2(sum('sales'));
  const laborDollars = r2(sum('laborDollars'));

  const st = stores.filter((s) => s.sameTime);
  const stToday = st.reduce((a, s) => a + s.sameTime.today, 0);
  const stLastWeek = st.reduce((a, s) => a + s.sameTime.lastWeek, 0);

  const wtdSales = r2(sum('wtdSales'));
  const hasWtdLW = stores.some((s) => s.wtdLastWeekSameDays != null);
  const wtdLW = hasWtdLW ? stores.reduce((a, s) => a + (Number(s.wtdLastWeekSameDays) || 0), 0) : 0;

  return {
    scope: { kind: scope.kind, label: scopeLabel(scope, stores) },
    busDt: today.busDt || null,
    asOf: today.todayDataAsOf || today.asOf || null,
    storesReporting: stores.length,
    sales,
    laborPct: pct(laborDollars, sales),
    laborThresholdPct: today.laborThresholdPct ?? 23,
    vsLastWeek: stLastWeek > 0
      ? { pct: delta(stToday, stLastWeek), throughHour: st[0]?.sameTime?.throughHour ?? null }
      : null,
    wtd: { sales: wtdSales, pct: hasWtdLW ? delta(wtdSales, wtdLW) : null },
    topStores: [...stores]
      .sort((a, b) => (Number(b.sales) || 0) - (Number(a.sales) || 0))
      .slice(0, WIDGET_TOP_STORES)
      .map((s) => ({ pc: String(s.pc), name: s.name, sales: r2(s.sales), laborPct: s.laborPct ?? null })),
  };
}
