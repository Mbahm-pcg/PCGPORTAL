// @ts-check
// src/pm-csv.mjs — Property Management: spreadsheet (CSV) files made in the browser. Pure; tested in
// pm-csv.test.mjs. Dates go out as MM/DD/YYYY, money as a plain number so a spreadsheet can add it up.
import { columnValue, columnLabel, LEASE_COLUMNS } from './pm-view.mjs';

/**
 * One cell. A number is written as it is. Text that a spreadsheet would run as a formula (it starts
 * with = + - or @, or with a tab or line break) gets a single quote in front, which makes it plain
 * text; then anything with a comma, quote or line break is wrapped in quotes.
 */
export function csvCell(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '';
  let s = String(v);
  if (/^[=+\-@\t\r\n]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Rows of cells → the text of a CSV file (Windows line ends, which every spreadsheet reads). */
export function toCsv(rows) {
  return (rows || []).map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

const usDate = (isoDay) => (isoDay ? `${isoDay.slice(5, 7)}/${isoDay.slice(8, 10)}/${isoDay.slice(0, 4)}` : '');
const KIND = Object.fromEntries(LEASE_COLUMNS.map(c => [c.key, c.kind]));

/** The lease list as CSV rows: a header row, then one row per lease, with only the columns asked for. */
export function leaseRows(leases, columnKeys, today) {
  const keys = (columnKeys || []).filter(k => KIND[k]);
  const body = (leases || []).map(l => keys.map(k => {
    const v = columnValue(l, k, today);
    return KIND[k] === 'date' ? usDate(v) : v;
  }));
  return [keys.map(columnLabel), ...body];
}
export const leasesCsv = (leases, columnKeys, today) => toCsv(leaseRows(leases, columnKeys, today));

/** 'Leases 2026-12-06.csv': a file name with nothing a computer would object to. */
export function csvFileName(base, today) {
  const safe = String(base || 'export').replace(/[^A-Za-z0-9 _-]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) || 'export';
  return `${safe}${today ? ` ${today}` : ''}.csv`;
}

/** Hand a CSV to the browser as a download. The mark at the start makes Excel read accents correctly. */
export function downloadCsv(fileName, csvText) {
  const blob = new Blob(['﻿', csvText], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = fileName; a.style.display = 'none';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
