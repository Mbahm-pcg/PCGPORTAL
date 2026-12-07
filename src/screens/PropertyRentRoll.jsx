// src/screens/PropertyRentRoll.jsx — Property Management: rent by month for a chosen 12 months.
// Money out (leases we pay) and money in (leases that pay us) are two separate tables with their own
// totals; they are never added together. The sums are in ../pm-rent-roll.mjs (pure, tested).
import { card, inp, thCell, tdCell, microLabel, sectionTitle } from '../theme.js';
import { pmCall } from '../pm-api.mjs';
import { todayIso } from '../pm-view.mjs';
import { rentRoll, rentRollRows, monthLabel, addMonths } from '../pm-rent-roll.mjs';
import { toCsv, csvFileName, downloadCsv } from '../pm-csv.mjs';
import { GREEN, AMBER, BLUE, dollars, money, ghost, ErrorLine, Tile } from './PropertyBits.jsx';

const { useEffect, useState, useMemo, useCallback } = React;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

function Section({ th, title, color, partyLabel, totalLabel, sec, months, onOpen, empty }) {
  const sticky = { position: 'sticky', left: 0, background: th.card, zIndex: 1 };
  const figure = (c) => {
    if (c.unknown) return <span title="No rent schedule and no monthly base rent entered" style={{ color: AMBER, fontWeight: 700 }}>?</span>;
    if (c.amount === null) return <span style={{ color: th.muted }}>—</span>;
    return c.estimate ? <span title="Estimate: taken from the lease's monthly base rent" style={{ color: AMBER, fontStyle: 'italic' }}>{dollars(c.amount)}*</span> : dollars(c.amount);
  };
  return (
    <div style={{ ...card(th), padding: '0.9rem 1rem', marginBottom: '1rem', borderTop: `3px solid ${color}` }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.6rem', flexWrap: 'wrap', alignItems: 'baseline', marginBottom: '0.5rem' }}>
        <div style={sectionTitle(th)}>{title}</div>
        <div style={{ fontSize: '0.8rem', color: th.muted }}>{sec.rows.length} lease{sec.rows.length === 1 ? '' : 's'} · 12-month total <b style={{ color: th.text }}>{money(sec.total)}</b></div>
      </div>
      {!sec.rows.length ? <div style={{ color: th.muted, padding: '0.6rem 0' }}>{empty}</div> : (
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead><tr>
              <th style={{ ...thCell(th), ...sticky }}>Lease</th><th style={thCell(th)}>{partyLabel}</th>
              {months.map(m => <th key={m} style={thCell(th, { textAlign: 'right' })}>{monthLabel(m)}</th>)}
              <th style={thCell(th, { textAlign: 'right' })}>Total</th>
            </tr></thead>
            <tbody>
              {sec.rows.map(r => (
                <tr key={r.lease_id} style={{ borderTop: `1px solid ${th.cardBorder}` }}>
                  <td style={{ ...tdCell(th, { fontWeight: 700, whiteSpace: 'nowrap' }), ...sticky }}>
                    <button onClick={() => onOpen(r.lease_id, { tab: 'Rent' })} title="Open this lease's rent schedule"
                      style={{ background: 'none', border: 'none', padding: 0, color: th.text, fontWeight: 700, cursor: 'pointer', fontSize: 'inherit', fontFamily: 'inherit', textAlign: 'left' }}>{r.name}</button>
                    {r.holdover && <div style={{ color: AMBER, fontSize: '0.68rem', fontWeight: 400 }}>Past its expiration date; shown as continuing</div>}
                  </td>
                  <td style={tdCell(th, { whiteSpace: 'nowrap', maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis' })}>{r.party || '—'}</td>
                  {r.cells.map((c, i) => <td key={i} style={tdCell(th, { textAlign: 'right', whiteSpace: 'nowrap' })}>{figure(c)}</td>)}
                  <td style={tdCell(th, { textAlign: 'right', whiteSpace: 'nowrap', fontWeight: 700 })}>{dollars(r.total)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr style={{ borderTop: `2px solid ${th.cardBorder}` }}>
                <td style={{ ...tdCell(th, { fontWeight: 800, whiteSpace: 'nowrap' }), ...sticky }}>{totalLabel}</td><td style={tdCell(th)} />
                {sec.totals.map((v, i) => <td key={i} style={tdCell(th, { textAlign: 'right', whiteSpace: 'nowrap', fontWeight: 800 })}>{dollars(v)}</td>)}
                <td style={tdCell(th, { textAlign: 'right', whiteSpace: 'nowrap', fontWeight: 800 })}>{dollars(sec.total)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </div>
  );
}

export function PropertyRentRoll({ th, leases, onOpen }) {
  const today = todayIso();
  const thisMonth = today.slice(0, 7);
  const [start, setStart] = useState(thisMonth);
  const [steps, setSteps] = useState(null);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    setError('');
    try { setSteps((await pmCall('rentSteps')).rent_steps || []); } catch (e) { setError(e.message); }
  }, []);
  useEffect(() => { load(); }, [load]);
  const roll = useMemo(() => (steps ? rentRoll(leases, steps, start, today) : null), [leases, steps, start, today]);

  const year = Number(start.slice(0, 4)), month = Number(start.slice(5, 7));
  const thisYear = Number(thisMonth.slice(0, 4));
  const years = Array.from({ length: 21 }, (_, i) => thisYear - 5 + i);
  const setYm = (y, m) => setStart(`${y}-${String(m).padStart(2, '0')}`);
  const quick = (label, value) => <button key={label} style={ghost(th, start === value ? { border: `1px solid ${BLUE}`, color: BLUE } : {})} onClick={() => setStart(value)}>{label}</button>;
  const pick = { width: 'auto', padding: '0.4rem 0.55rem', fontSize: '0.85rem' };

  if (!roll) return <div style={{ padding: '1rem', color: th.muted }}>{error ? <ErrorLine error={error} onRetry={load} th={th} /> : 'Loading the rent schedules…'}</div>;
  const anyEstimate = roll.out.estimate || roll.in.estimate, anyUnknown = roll.out.unknown || roll.in.unknown;
  const last = roll.months[roll.months.length - 1];
  return (
    <div>
      <div style={{ ...card(th), padding: '0.8rem 1rem', marginBottom: '1rem', display: 'flex', gap: '0.6rem', flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <label>
          <div style={microLabel(th, { marginBottom: 3 })}>12 months starting</div>
          <span style={{ display: 'flex', gap: '0.4rem' }}>
            <select aria-label="Starting month" value={month} onChange={e => setYm(year, Number(e.target.value))} style={inp(th, pick)}>{MONTHS.map((n, i) => <option key={n} value={i + 1}>{n}</option>)}</select>
            <select aria-label="Starting year" value={year} onChange={e => setYm(Number(e.target.value), month)} style={inp(th, pick)}>
              {(years.includes(year) ? years : [...years, year].sort()).map(y => <option key={y}>{y}</option>)}
            </select>
          </span>
        </label>
        <button style={ghost(th)} aria-label="One month earlier" onClick={() => setStart(addMonths(start, -1))}>← Earlier</button>
        <button style={ghost(th)} aria-label="One month later" onClick={() => setStart(addMonths(start, 1))}>Later →</button>
        {quick('From this month', thisMonth)}
        {quick(`Calendar ${thisYear}`, `${thisYear}-01`)}
        {quick(`Calendar ${thisYear + 1}`, `${thisYear + 1}-01`)}
        <span style={{ flex: 1 }} />
        <button style={ghost(th)} onClick={() => downloadCsv(csvFileName(`Rent roll ${monthLabel(start)} to ${monthLabel(last)}`, ''), toCsv(rentRollRows(roll)))}>Download spreadsheet (CSV)</button>
      </div>

      <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap', marginBottom: '1rem' }}>
        <Tile th={th} label="Money out: rent we pay" value={money(roll.out.total)} sub={`${monthLabel(start)} to ${monthLabel(last)} · ${roll.out.rows.length} leases`} color={BLUE} />
        <Tile th={th} label="Money in: rent paid to us" value={money(roll.in.total)} sub={`${monthLabel(start)} to ${monthLabel(last)} · ${roll.in.rows.length} leases`} color={GREEN} />
      </div>

      {(anyEstimate || anyUnknown) && (
        <div style={{ fontSize: '0.8rem', color: th.text, borderLeft: `3px solid ${AMBER}`, padding: '0.45rem 0.8rem', marginBottom: '1rem' }}>
          {anyEstimate && <div><b style={{ color: AMBER }}>* Estimate.</b> The lease has no rent schedule for that month, so its monthly base rent is used. Add the rent periods on the lease's Rent tab to make it exact.</div>}
          {anyUnknown && <div><b style={{ color: AMBER }}>? Not entered.</b> The lease has no rent schedule and no monthly base rent for that month. It counts as nothing in the totals.</div>}
        </div>
      )}

      <Section th={th} title="Money out: rent we pay" color={BLUE} partyLabel="Landlord" totalLabel="Total money out" sec={roll.out} months={roll.months} onOpen={onOpen} empty="No leases we pay have rent in these 12 months." />
      <Section th={th} title="Money in: rent paid to us" color={GREEN} partyLabel="Tenant" totalLabel="Total money in" sec={roll.in} months={roll.months} onOpen={onOpen} empty="No leases that pay us have rent in these 12 months." />

      <div style={{ fontSize: '0.75rem', color: th.muted, lineHeight: 1.5 }}>
        Base rent only, from each lease's rent schedule. A rent change or a lease starting or ending part-way through a month is shared out by days.
        Expired and terminated leases are left out. An active lease that is past its expiration date is shown as continuing month to month.
        Money out and money in are kept apart on purpose and are not netted.
      </div>
    </div>
  );
}
