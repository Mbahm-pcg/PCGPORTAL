// src/screens/PropertyOccupancy.jsx — Property Management: occupancy cost per store (rent as a
// percent of sales). Rent comes from the leases; sales from the uploaded weekly report
// (`pcg_sales_v1`, the same figures as the Executive page's Week tab), matched on the store number.
// The sums are in ../pm-occupancy.mjs (pure, tested).
import { card, inp, thCell, tdCell, microLabel } from '../theme.js';
import { cloudLoad } from '../../app.jsx';
import { fmtDate, todayIso } from '../pm-view.mjs';
import { occupancyByStore, occupancyRows } from '../pm-occupancy.mjs';
import { toCsv, csvFileName, downloadCsv } from '../pm-csv.mjs';
import { AMBER, money, dollars, ghost, linkButton } from './PropertyBits.jsx';

const { useEffect, useState, useMemo } = React;

export function PropertyOccupancy({ th, leases, onOpen }) {
  const [weeksData, setWeeksData] = useState(undefined); // undefined = loading, null = none on file / not loaded
  const [weeks, setWeeks] = useState(4);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let on = true;
    setWeeksData(undefined);
    cloudLoad('pcg_sales_v1').then(d => { if (on) setWeeksData(Array.isArray(d) && d.length ? d : null); }).catch(() => { if (on) setWeeksData(null); });
    return () => { on = false; };
  }, [attempt]);
  const result = useMemo(() => occupancyByStore(leases, weeksData || [], { weeks }), [leases, weeksData, weeks]);

  if (weeksData === undefined) return <div style={{ padding: '1rem', color: th.muted }}>Loading store sales…</div>;
  const used = result.weekEnds;
  const withPct = result.rows.filter(r => r.pct !== null);
  return (
    <div>
      <div style={{ ...card(th), padding: '0.8rem 1rem', marginBottom: '1rem', display: 'flex', gap: '0.8rem', flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <label>
          <div style={microLabel(th, { marginBottom: 3 })}>Sales averaged over</div>
          <select value={weeks} onChange={e => setWeeks(Number(e.target.value))} style={inp(th, { width: 'auto', padding: '0.4rem 0.55rem', fontSize: '0.85rem' })}>
            <option value={4}>The last 4 weekly reports</option><option value={8}>The last 8 weekly reports</option>
            <option value={13}>The last 13 weekly reports</option><option value={26}>The last 26 weekly reports</option>
          </select>
        </label>
        <div style={{ fontSize: '0.8rem', color: th.muted, flex: '1 1 260px' }}>
          {used.length ? `Using ${used.length} weekly report${used.length === 1 ? '' : 's'}, weeks ending ${fmtDate(used[used.length - 1])} to ${fmtDate(used[0])}.` : ''}
        </div>
        <button style={ghost(th)} disabled={!result.rows.length} onClick={() => downloadCsv(csvFileName('Occupancy cost by store', todayIso()), toCsv(occupancyRows(result)))}>Download spreadsheet (CSV)</button>
      </div>

      {!weeksData && (
        <div role="status" style={{ borderLeft: `3px solid ${AMBER}`, padding: '0.5rem 0.8rem', marginBottom: '1rem', fontSize: '0.85rem', color: th.text }}>
          No weekly sales reports could be read, so only the rent is shown. Weekly reports are uploaded under Analytics › Upload Weekly Report.{' '}
          <button style={linkButton(th)} onClick={() => setAttempt(n => n + 1)}>Try again</button>
        </div>
      )}

      <div style={{ ...card(th), padding: '0.9rem 1rem', marginBottom: '0.75rem' }}>
        {!result.rows.length ? <div style={{ color: th.muted }}>No active lease we pay has a store number yet, so there is nothing to match to store sales.</div> : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead><tr>
                <th style={thCell(th)}>Store number</th><th style={thCell(th)}>Lease</th>
                <th style={thCell(th, { textAlign: 'right' })}>Monthly base rent</th><th style={thCell(th, { textAlign: 'right' })}>Average weekly sales</th>
                <th style={thCell(th, { textAlign: 'right' })}>Estimated monthly sales</th><th style={thCell(th, { textAlign: 'right' })}>Rent as % of sales</th>
              </tr></thead>
              <tbody>
                {result.rows.map(r => (
                  <tr key={r.pc} style={{ borderTop: `1px solid ${th.cardBorder}` }}>
                    <td style={tdCell(th, { fontWeight: 700 })}>{r.pc}</td>
                    <td style={tdCell(th)}>{r.leases.map(l => <div key={l.id}><button style={linkButton(th, { color: th.text, fontSize: 'inherit' })} onClick={() => onOpen(l.id)}>{l.name}</button></div>)}</td>
                    <td style={tdCell(th, { textAlign: 'right', whiteSpace: 'nowrap' })}>{r.rent === null ? <span style={{ color: AMBER }}>Not entered</span> : money(r.rent)}</td>
                    <td style={tdCell(th, { textAlign: 'right', whiteSpace: 'nowrap' })}>{r.avgWeeklySales === null ? <span style={{ color: th.muted }}>No sales on file</span> : dollars(r.avgWeeklySales)}</td>
                    <td style={tdCell(th, { textAlign: 'right', whiteSpace: 'nowrap' })}>{dollars(r.monthlySales)}</td>
                    <td style={tdCell(th, { textAlign: 'right', whiteSpace: 'nowrap', fontWeight: 800 })}>{r.pct === null ? '—' : `${r.pct.toFixed(1)}%`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div style={{ fontSize: '0.75rem', color: th.muted, lineHeight: 1.5 }}>
        {withPct.length} of {result.rows.length} store{result.rows.length === 1 ? '' : 's'} matched to sales.
        {result.withoutStoreNumber > 0 && ` ${result.withoutStoreNumber} active lease${result.withoutStoreNumber === 1 ? ' we pay has' : 's we pay have'} no store number and cannot be matched.`}
        {' '}Rent is the monthly base rent only: taxes, insurance and shared-area charges are not in the portal yet, so the full occupancy cost is higher.
        A month of sales is the average week from the weekly reports, times 52, divided by 12. Rent paid to us at the same address is not taken off.
      </div>
    </div>
  );
}
