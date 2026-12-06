// Connected sheets: any Google Sheet added by link. Read live, cleaned, checked for repeats; rows added
// from the dashboard are checked and appended straight into the sheet. Also the Data issues page.
import { cleanEntry, derive, FIELDS, guessMapping, parseChoices, UNIQUE_RULES, type Derived, type Mapping, type UniqueRule, type View } from '../../shared/linked.ts';
import { ISSUES, fmtCell } from '../../shared/issues.ts';
import { normOrderNo, parseDate, sheetDate, todayIST } from '../../shared/normalize.ts';
import { can, need, type User } from './auth.ts';
import { csv } from './csv.ts';
import { bumpCache, cached, fail, locked, on, readTab, s, sheetId, tab, writeRow, type Body } from './gas.ts';
import { dataIssues, loadModel } from './model.ts';

export type LinkedSheet = {
  id: number; name: string; url: string; spreadsheet_id: string; tab: string; header_row: number | null;
  headers: string[]; mapping: Mapping; view: View; active: boolean; row_count: number;
  last_sync_at: string | null; last_error: string | null; created_by: string | null; created_at: string;
};
const COLS = ['id', 'name', 'url', 'tab', 'header_row', 'mapping', 'view', 'active', 'created_by', 'created_at'];
const linkedTab = () => tab('Connected sheets', COLS);
const json = <T,>(v: unknown, d: T): T => { try { return v ? JSON.parse(String(v)) : d; } catch { return d; } };

function listRaw() {
  return readTab(linkedTab()).filter((r) => r.id !== '' && r.id != null).map((r) => ({
    _row: Number(r._row),
    sheet: {
      id: Number(r.id), name: String(r.name), url: String(r.url), spreadsheet_id: sheetId(String(r.url)), tab: String(r.tab),
      header_row: Number(r.header_row) || null, headers: [], mapping: json<Mapping>(r.mapping, {}), view: json<View>(r.view, {}),
      active: r.active === true || String(r.active).toUpperCase() === 'TRUE', row_count: 0, last_sync_at: null, last_error: null,
      created_by: String(r.created_by ?? ''), created_at: String(r.created_at ?? ''),
    } as LinkedSheet,
  }));
}
function getLinked(id: number) {
  return listRaw().find((x) => x.sheet.id === id) ?? fail('That sheet was removed from the dashboard.');
}

// ------------------------------------------------------------------ reading a connected sheet

type LRow = Derived & { row_no: number; data: Record<string, string> };

function columnLetter(n: number) { let s2 = ''; while (n > 0) { const m = (n - 1) % 26; s2 = String.fromCharCode(65 + m) + s2; n = Math.floor((n - 1) / 26); } return s2; }

/** Header row: the one set in setup, or the first of the top 10 rows with 2+ filled cells. */
function readLinked(sh: LinkedSheet): { headers: string[]; headerRow: number; rows: LRow[]; sheet: GoogleAppsScript.Spreadsheet.Sheet } {
  let ss: GoogleAppsScript.Spreadsheet.Spreadsheet;
  try { ss = SpreadsheetApp.openById(sh.spreadsheet_id); } catch { return fail(`Can't open "${sh.name}". Share it with the Google account that runs the dashboard script.`); }
  const sheet = ss.getSheetByName(sh.tab) ?? fail(`Tab "${sh.tab}" not found in "${sh.name}". Check the tab name in setup.`);
  const width = Math.max(1, sheet.getLastColumn());
  const last = sheet.getLastRow();
  const all = last ? sheet.getRange(1, 1, last, width).getDisplayValues() : [];
  let r = sh.header_row ? sh.header_row - 1 : all.slice(0, 10).findIndex((row) => row.filter((x) => String(x).trim()).length >= 2);
  if (r < 0) r = 0;
  const seen: Record<string, number> = {};
  const headers = (all[r] ?? []).map((h, c) => {
    let k = String(h).replace(/\s+/g, ' ').trim() || `Column ${columnLetter(c + 1)}`;
    if (seen[k]) { seen[k]++; k = `${k} (${seen[k]})`; } else seen[k] = 1;
    return k;
  });
  const rows: LRow[] = [];
  all.slice(r + 1).forEach((v, i) => {
    if (!v.some((x) => String(x).trim())) return;
    const data: Record<string, string> = {};
    headers.forEach((h, c) => { data[h] = v[c]; });
    rows.push({ row_no: r + 2 + i, data, ...derive(data, sh.mapping, sh.view.unique_by) });
  });
  return { headers, headerRow: r + 1, rows, sheet };
}

type Filter = { from: string | null; to: string | null; q: string | null; status: string | null; category: string | null; repeats: boolean };
function readFilter(p: Record<string, unknown>): Filter {
  const get = (k: string) => String(p[k] ?? '').trim();
  const day = (x: string) => (/^\d{4}-\d{2}-\d{2}$/.test(x) ? x : null);
  return { from: day(get('from')), to: day(get('to')), q: get('q').slice(0, 100).toLowerCase() || null, status: get('status') || null, category: get('category') || null, repeats: get('tab') === 'repeats' };
}
function repeatKeys(rows: LRow[]) {
  const n = new Map<string, number>();
  for (const r of rows) if (r.dup_key) n.set(r.dup_key, (n.get(r.dup_key) ?? 0) + 1);
  return new Set([...n].filter(([, c]) => c > 1).map(([k]) => k));
}
function applyFilter(rows: LRow[], f: Filter, rep: Set<string> | null) {
  return rows.filter((r) =>
    (!f.from || (r.row_date && r.row_date >= f.from)) && (!f.to || (r.row_date && r.row_date <= f.to))
    && (!f.q || JSON.stringify(r.data).toLowerCase().includes(f.q))
    && (!f.status || (r.status ?? 'Blank') === f.status) && (!f.category || (r.category ?? 'Blank') === f.category)
    && (!rep || (r.dup_key && rep.has(r.dup_key))));
}

function summarize(f: LRow[], all: LRow[], group?: string) {
  const rep = repeatKeys(f);
  const tally = (key: (r: LRow) => string) => {
    const m = new Map<string, { k: string; n: number; amount: number }>();
    for (const r of f) { const k = key(r); const x = m.get(k) ?? { k, n: 0, amount: 0 }; x.n++; x.amount += r.amount ?? 0; m.set(k, x); }
    return [...m.values()].sort((a, b) => b.n - a.n).slice(0, 20);
  };
  const daily = new Map<string, { day: string; n: number; amount: number }>();
  for (const r of f) if (r.row_date) { const x = daily.get(r.row_date) ?? { day: r.row_date, n: 0, amount: 0 }; x.n++; x.amount += r.amount ?? 0; daily.set(r.row_date, x); }
  void all;
  return {
    total: f.length, orders: new Set(f.map((r) => r.order_no).filter(Boolean)).size, people: new Set(f.map((r) => r.phone).filter(Boolean)).size,
    amount: f.reduce((a, r) => a + (r.amount ?? 0), 0), dup_keys: rep.size, dup_rows: f.filter((r) => r.dup_key && rep.has(r.dup_key)).length,
    no_order: f.filter((r) => !r.order_no).length,
    by_status: tally((r) => r.status ?? 'Blank'), by_category: tally((r) => r.category ?? 'Blank'),
    by_group: group ? tally((r) => { const v = String(r.data[group] ?? '').trim(); return v ? v.charAt(0).toUpperCase() + v.slice(1).toLowerCase() : 'Blank'; }) : [],
    daily: [...daily.values()].sort((a, b) => a.day.localeCompare(b.day)),
  };
}

// ------------------------------------------------------------------ pages

export function sheetsList(u: User) {
  need(u, 'sheets');
  const list = listRaw().map((x) => x.sheet).filter((l) => l.active || can(u, 'settings'));
  for (const l of list) {
    try {
      const info = cached(`linkinfo:${l.id}`, 300, () => { const r = readLinked(l); return { n: r.rows.length, at: new Date().toISOString() }; });
      l.row_count = info.n; l.last_sync_at = info.at;
    } catch (e) { l.last_error = (e as Error).message; }
  }
  return { sheets: list, fields: FIELDS };
}

const PAGE = 100;

export function sheetView(u: User, b: Body) {
  need(u, 'sheets');
  const { sheet } = getLinked(Number(b.id));
  if (!sheet.active && !can(u, 'settings')) fail('This sheet is paused.');
  const p = (b.params as Record<string, unknown>) ?? {};
  const f = readFilter(p);
  const page = Math.max(1, Number(p.page) || 1);
  const r = readLinked(sheet);
  sheet.headers = r.headers; sheet.row_count = r.rows.length; sheet.last_sync_at = new Date().toISOString();
  const base = applyFilter(r.rows, { ...f, repeats: false }, null);
  const rep = f.repeats ? repeatKeys(r.rows) : null;
  let rows = rep ? applyFilter(r.rows, f, rep) : base;
  rows = f.repeats ? rows.sort((a, c) => (a.dup_key ?? '').localeCompare(c.dup_key ?? '') || a.row_no - c.row_no) : rows.slice().sort((a, c) => c.row_no - a.row_no);
  return {
    sheet, page, pageSize: PAGE, summary: summarize(base, r.rows, sheet.view.group_by), count: rows.length, fields: FIELDS,
    rows: rows.slice((page - 1) * PAGE, page * PAGE).map((x) => ({ id: x.row_no, row_no: x.row_no, data: x.data, order_no: x.order_no, dup_key: x.dup_key, sheet_dirty: false, created_by: null })),
  };
}

export function sheetSetup(u: User, b: Body) {
  need(u, 'settings');
  const { sheet } = getLinked(Number(b.id));
  try { const r = readLinked(sheet); sheet.headers = r.headers; sheet.row_count = r.rows.length; sheet.last_sync_at = new Date().toISOString(); }
  catch (e) { sheet.last_error = (e as Error).message; }
  const firstSetup = !Object.keys(sheet.mapping).length;
  return { sheet, firstSetup, mapping: firstSetup ? guessMapping(sheet.headers) : sheet.mapping, fields: FIELDS, uniqueRules: UNIQUE_RULES };
}

export function sheetAdd(u: User, b: Body) {
  need(u, 'settings');
  const url = s(b, 'url');
  const tabName = s(b, 'tab');
  const id = sheetId(url);
  if (!id) fail("That doesn't look like a Google Sheets link. Copy it from the browser address bar.");
  if (!tabName) fail('Type the tab name (shown at the bottom of the sheet).');
  const list = listRaw();
  const dup = list.find((x) => x.sheet.spreadsheet_id === id && x.sheet.tab === tabName);
  if (dup) fail(`This tab is already connected as "${dup.sheet.name}".`);
  let ss: GoogleAppsScript.Spreadsheet.Spreadsheet;
  try { ss = SpreadsheetApp.openById(id); } catch { return fail("Can't open that sheet. Share it with the Google account that runs the dashboard script, then try again."); }
  if (!ss.getSheetByName(tabName)) fail(`Tab "${tabName}" not found in that sheet. Tabs there: ${ss.getSheets().map((x) => x.getName()).join(', ')}.`);
  const newId = list.reduce((m, x) => Math.max(m, x.sheet.id), 0) + 1;
  writeRow(linkedTab(), null, { id: newId, name: s(b, 'name') || tabName, url, tab: tabName, header_row: '', mapping: '{}', view: JSON.stringify({ unique_by: 'none', entry: false }), active: true, created_by: u.display_name, created_at: new Date().toISOString() });
  return { id: newId, message: 'Sheet connected. Check the column guesses below and save.' };
}

export function sheetSave(u: User, b: Body) {
  need(u, 'settings');
  const { sheet, _row } = getLinked(Number(b.id));
  const headers = readLinked(sheet).headers;
  const col = (v: string) => (headers.includes(v) ? v : undefined);
  const mapping: Mapping = {};
  for (const [f] of FIELDS) { const v = col(s(b, `map_${f}`)); if (v) mapping[f] = v; }
  const unique = (UNIQUE_RULES.find(([k]) => k === s(b, 'unique_by'))?.[0] ?? 'none') as UniqueRule;
  if ((unique === 'order_no' || unique === 'order_phone') && !mapping.order_no) fail('To stop duplicate order IDs, first pick which column holds the order ID.');
  if ((unique === 'phone' || unique === 'order_phone') && !mapping.phone) fail('To stop duplicate phone numbers, first pick which column holds the phone.');
  const choices: Record<string, string[]> = {};
  for (const h of headers) { const c = parseChoices(s(b, `choices_${h}`)); if (c.length) choices[h] = c; }
  const view: View = {
    columns: headers.filter((h) => on(b, `show_${h}`)), group_by: col(s(b, 'group_by')), unique_by: unique, entry: on(b, 'entry'),
    entry_columns: headers.filter((h) => on(b, `entry_${h}`)), required: headers.filter((h) => on(b, `req_${h}`)), choices,
  };
  const url = s(b, 'url');
  if (url && !sheetId(url)) fail("That doesn't look like a Google Sheets link.");
  writeRow(linkedTab(), _row, {
    name: s(b, 'name') || sheet.name, url: url || sheet.url, tab: s(b, 'tab') || sheet.tab,
    header_row: Number(s(b, 'header_row')) > 0 ? Number(s(b, 'header_row')) : '',
    mapping: JSON.stringify(mapping), view: JSON.stringify(view), active: on(b, 'active'),
  });
  bumpCache();
  return { message: 'Saved.' };
}

export function sheetDelete(u: User, b: Body) {
  need(u, 'settings');
  if (s(b, 'confirm').toLowerCase() !== 'remove') fail('Type "remove" to confirm.');
  const { _row } = getLinked(Number(b.id));
  linkedTab().deleteRow(_row);
  bumpCache();
  return { message: 'Sheet removed from the dashboard. Nothing was changed in the Google Sheet.' };
}

/** Adds a row straight into the connected sheet after cleaning and checking it. */
export function sheetAddRow(u: User, b: Body) {
  need(u, 'sheets_entry');
  const { sheet } = getLinked(Number(b.id));
  if (!sheet.view.entry) fail('Adding rows is switched off for this sheet.');
  return locked(() => {
    const r = readLinked(sheet);
    const cols = (sheet.view.entry_columns?.length ? sheet.view.entry_columns : r.headers).filter((h) => r.headers.includes(h));
    const m = sheet.mapping;
    const data: Record<string, string> = {};
    for (const h of r.headers) data[h] = '';
    for (const h of cols) {
      let v = cleanEntry(h, s(b, `f_${h}`), m);
      if (h === m.date && /^\d{4}-\d{2}-\d{2}$/.test(v)) v = sheetDate(v);
      const ch = sheet.view.choices?.[h];
      if (v && ch?.length && !ch.includes(v)) fail(`"${v}" is not one of the choices for ${h}.`);
      data[h] = v;
    }
    for (const h of sheet.view.required ?? []) if (cols.includes(h) && !data[h]) fail(`Fill in ${h}.`);
    if (m.order_no && data[m.order_no] && !normOrderNo(data[m.order_no])) fail(`${m.order_no} doesn't look like an order ID.`);
    if (m.date && data[m.date] && !parseDate(data[m.date])) fail(`${m.date} isn't a date the dashboard can read.`);
    const d = derive(data, m, sheet.view.unique_by);
    if (d.dup_key) {
      const hit = r.rows.find((x) => x.dup_key === d.dup_key);
      if (hit) fail(`Not added: ${d.order_no ?? d.phone} is already in this sheet (row ${hit.row_no}).`);
    }
    const row = Math.max(r.sheet.getLastRow(), r.headerRow) + 1;
    r.sheet.getRange(row, 1, 1, r.headers.length).setValues([r.headers.map((h) => data[h])]);
    bumpCache();
    return { message: `Added to "${sheet.name}" (row ${row}).` };
  });
}

export function sheetExport(u: User, b: Body) {
  need(u, 'sheets'); need(u, 'export');
  const { sheet } = getLinked(Number(b.id));
  const f = readFilter((b.params as Record<string, unknown>) ?? {});
  const r = readLinked(sheet);
  const rep = repeatKeys(r.rows);
  const rows = applyFilter(r.rows, f, f.repeats ? rep : null).sort((a, c) => a.row_no - c.row_no);
  const m = sheet.mapping;
  const extra: [keyof LRow, string, boolean][] = [
    ['order_no', 'Clean order ID', !!m.order_no], ['phone', 'Clean phone', !!m.phone], ['person', 'Clean name', !!m.person],
    ['row_date', 'Clean date', !!m.date], ['amount', 'Clean amount', !!m.amount], ['status', 'Clean status', !!m.status], ['category', 'Clean category', !!m.category],
  ];
  const use = extra.filter((e) => e[2]);
  return csv(`${sheet.name}_${todayIST()}${f.repeats ? '_repeats' : ''}.csv`, ['Sheet row', ...r.headers, ...use.map((e) => e[1]), 'Repeat?'],
    rows.map((x) => [x.row_no, ...r.headers.map((h) => x.data[h] ?? ''), ...use.map(([k]) => x[k]), x.dup_key && rep.has(x.dup_key) ? 'Yes' : '']));
}

// ------------------------------------------------------------------ data issues

export function issues(u: User) {
  need(u, 'sheets');
  const data = cached('issues', 120, () => dataIssues(loadModel(), 200));
  const repeats = listRaw().map((x) => x.sheet).filter((l) => l.active && l.view.unique_by && l.view.unique_by !== 'none').map((l) => ({ id: l.id, name: l.name, rule: l.view.unique_by }));
  return { issues: ISSUES, data, repeats };
}

export function issuesExport(u: User, b: Body) {
  need(u, 'sheets'); need(u, 'export');
  const issue = ISSUES.find((i) => i.key === s(b, 'list')) ?? fail('Unknown list.');
  const list = (dataIssues(loadModel(), 100000) as Record<string, { rows: Record<string, unknown>[] }>)[issue.key];
  return csv(`${issue.key}_${todayIST()}.csv`, issue.cols.map(([, l]) => l), list.rows.map((x) => issue.cols.map(([k]) => fmtCell(k, x[k]))));
}

/** For the automatic sync: a cleaned copy of every active connected sheet, one tab each. */
export function copyConnectedSheets(write: (name: string, headers: string[], rows: unknown[][]) => void): Record<string, { rows: number; error: string }> {
  const out: Record<string, { rows: number; error: string }> = {};
  for (const { sheet } of listRaw()) {
    if (!sheet.active) continue;
    const label = sheet.name || sheet.tab;
    try {
      const r = readLinked(sheet);
      const extra = ['Order (clean)', 'Phone (clean)', 'Date (clean)', 'Sheet row'];
      write(`${label.replace(/[\[\]*?\/\\:]/g, ' ').slice(0, 80)} (live copy)`, [...extra, ...r.headers],
        r.rows.map((x) => [x.order_no ?? '', x.phone ?? '', x.row_date ?? '', x.row_no, ...r.headers.map((h) => x.data[h])]));
      out[label] = { rows: r.rows.length, error: '' };
    } catch (e) { out[label] = { rows: 0, error: (e as Error).message }; }
  }
  return out;
}
