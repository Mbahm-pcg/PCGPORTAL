import test from 'node:test';
import assert from 'node:assert/strict';
import { widgetScopeFor, buildWidgetSummary } from './widget-summary.mjs';

const today = {
  busDt: '2026-11-30', asOf: '2026-11-30T15:00:00Z', todayDataAsOf: '2026-11-30T15:30:00Z', laborThresholdPct: 23,
  stores: [
    { pc: '1', name: 'Alpha', district: 1, sales: 3000, laborDollars: 600, laborPct: 20, wtdSales: 9000, wtdLastWeekSameDays: 8000, sameTime: { today: 2800, lastWeek: 2500, throughHour: 10 } },
    { pc: '2', name: 'Bravo', district: 1, sales: 2000, laborDollars: 500, laborPct: 25, wtdSales: 6000, wtdLastWeekSameDays: 6500, sameTime: { today: 1900, lastWeek: 2000, throughHour: 10 } },
    { pc: '3', name: 'Charlie', district: 2, sales: 4000, laborDollars: 800, laborPct: 20, wtdSales: 12000, wtdLastWeekSameDays: null, sameTime: null },
  ],
};

test('scope: who gets which widget', () => {
  assert.deepEqual(widgetScopeFor({ role: 'executive' }), { kind: 'all' });
  assert.deepEqual(widgetScopeFor({ role: 'it' }), { kind: 'all' });
  assert.deepEqual(widgetScopeFor({ role: 'office_staff' }), { kind: 'all' });
  assert.deepEqual(widgetScopeFor({ role: 'dm', districts: [3] }), { kind: 'district', districts: ['3'] });
  assert.deepEqual(widgetScopeFor({ role: 'director', districts: [1, 4] }), { kind: 'district', districts: ['1', '4'] });
  assert.deepEqual(widgetScopeFor({ role: 'manager', storePC: 339616 }), { kind: 'store', storePC: '339616' });
  assert.equal(widgetScopeFor({ role: 'manager', storePC: null }), null);
  assert.equal(widgetScopeFor({ role: 'dm', districts: [] }), null);
  for (const role of ['construction', 'maintenance', 'vendor', 'kiosk_pulse', 'kiosk_upload', undefined]) {
    assert.equal(widgetScopeFor({ role }), null, `${role} must not get a widget`);
  }
});

test('network totals', () => {
  const w = buildWidgetSummary(today, { kind: 'all' });
  assert.equal(w.scope.label, 'PCG Network');
  assert.equal(w.sales, 9000);
  assert.equal(w.laborPct, 21.1);           // 1900 / 9000
  assert.equal(w.storesReporting, 3);
  assert.equal(w.vsLastWeek.pct, 4.4);      // 4700 vs 4500, only stores with same-time data
  assert.equal(w.vsLastWeek.throughHour, 10);
  assert.equal(w.wtd.sales, 27000);
  assert.equal(w.asOf, '2026-11-30T15:30:00Z');
  assert.deepEqual(w.topStores.map((s) => s.name), ['Charlie', 'Alpha', 'Bravo']);
});

test('a DM only sees their own district', () => {
  const w = buildWidgetSummary(today, { kind: 'district', districts: ['1'] });
  assert.equal(w.scope.label, 'District 1');
  assert.equal(w.sales, 5000);
  assert.equal(w.storesReporting, 2);
  assert.ok(w.topStores.every((s) => s.pc !== '3'), 'district 2 store leaked into a district 1 widget');
  assert.equal(w.wtd.pct, 3.4);             // 15000 vs 14500
});

test('a manager only sees their own store', () => {
  const w = buildWidgetSummary(today, { kind: 'store', storePC: '2' });
  assert.equal(w.scope.label, 'Bravo');
  assert.equal(w.sales, 2000);
  assert.deepEqual(w.topStores.map((s) => s.pc), ['2']);
  assert.equal(w.vsLastWeek.pct, -5);
});

test('no same-time or last-week data → nulls, not zeros', () => {
  const w = buildWidgetSummary(today, { kind: 'store', storePC: '3' });
  assert.equal(w.vsLastWeek, null);
  assert.equal(w.wtd.pct, null);
});

test('errors pass through; no scope → no widget', () => {
  assert.deepEqual(buildWidgetSummary({ error: 'No labor data yet' }, { kind: 'all' }), { error: 'No labor data yet' });
  assert.deepEqual(buildWidgetSummary(today, null), { error: 'no-widget' });
});
