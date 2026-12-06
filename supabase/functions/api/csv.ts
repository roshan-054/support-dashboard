// CSV downloads (open directly in Excel and Google Sheets). Returned as JSON; the browser saves it as a file.

export const csvCell = (v: unknown) => {
  if (v === null || v === undefined) return '';
  let s = typeof v === 'object' ? JSON.stringify(v) : String(v);
  if (/^[=+\-@]/.test(s)) s = "'" + s; // stop spreadsheet formula injection
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function csv(name: string, header: string[], rows: unknown[][]) {
  // The BOM makes Excel read Indian names and ₹ correctly.
  const text = '﻿' + [header.map(csvCell).join(','), ...rows.map((r) => r.map(csvCell).join(','))].join('\r\n');
  return { file: { name: name.replace(/[^\w.\-]+/g, '_'), type: 'text/csv;charset=utf-8', text } };
}
