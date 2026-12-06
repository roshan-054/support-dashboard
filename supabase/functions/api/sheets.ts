// Connected sheets: any Google Sheet added by link, plus the Data issues checks.
import { can, chunk, db, fail, fetchAll, must, need, on, s, sheetId, type Body, type User } from './core.ts';
import { cleanEntry, derive, FIELDS, guessMapping, parseChoices, UNIQUE_RULES, type Mapping, type UniqueRule, type View } from '../_shared/linked.ts';
import { normOrderNo, parseDate, sheetDate, todayIST } from '../_shared/normalize.ts';
import { ISSUES, fmtCell, type IssueList } from '../_shared/issues.ts';
import { csv } from './csv.ts';

export type LinkedSheet = {
  id: number; name: string; url: string; spreadsheet_id: string; tab: string; header_row: number | null;
  headers: string[]; mapping: Mapping; view: View; active: boolean; row_count: number;
  last_sync_at: string | null; last_error: string | null; created_by: string | null; created_at: string;
};

async function listLinked(): Promise<LinkedSheet[]> {
  return (must(await db().from('linked_sheets').select('*').order('id')) ?? []) as LinkedSheet[];
}

async function getLinked(id: number): Promise<LinkedSheet> {
  const sh = Number.isFinite(id) ? must(await db().from('linked_sheets').select('*').eq('id', id).maybeSingle()) as LinkedSheet | null : null;
  return sh ?? fail('That sheet was removed from the dashboard.');
}

/** Re-cleans every row of a sheet after its column mapping or duplicate rule changed. */
async function recompute(sheet: LinkedSheet) {
  const sb = db();
  const rows = await fetchAll<{ id: number; linked_id: number; data: Record<string, unknown> }>((from, to) =>
    sb.from('linked_rows').select('id,linked_id,data').eq('linked_id', sheet.id).order('id').range(from, to));
  for (const part of chunk(rows, 500)) {
    must(await sb.from('linked_rows').upsert(part.map((r) => ({ ...r, ...derive(r.data, sheet.mapping, sheet.view.unique_by) })), { onConflict: 'id' }));
  }
  return rows.length;
}

type Filter = { from: string | null; to: string | null; q: string | null; status: string | null; category: string | null; repeats: boolean };
function readFilter(p: Record<string, unknown>): Filter {
  const get = (k: string) => String(p[k] ?? '').trim();
  const day = (x: string) => (/^\d{4}-\d{2}-\d{2}$/.test(x) ? x : null);
  return { from: day(get('from')), to: day(get('to')), q: get('q').slice(0, 100) || null, status: get('status') || null, category: get('category') || null, repeats: get('tab') === 'repeats' };
}

async function repeatKeys(id: number): Promise<{ dup_key: string; n: number }[]> {
  return (must(await db().rpc('linked_repeat_keys', { p_id: id })) ?? []) as { dup_key: string; n: number }[];
}

// deno-lint-ignore no-explicit-any
function applyFilter(q: any, id: number, f: Filter, keys: string[] | null) {
  q = q.eq('linked_id', id);
  if (f.from) q = q.gte('row_date', f.from);
  if (f.to) q = q.lte('row_date', f.to);
  if (f.q) q = q.like('search', `%${f.q.toLowerCase().replace(/[%_\\]/g, (c: string) => '\\' + c)}%`);
  if (f.status) q = f.status === 'Blank' ? q.is('status', null) : q.eq('status', f.status);
  if (f.category) q = f.category === 'Blank' ? q.is('category', null) : q.eq('category', f.category);
  if (keys) q = q.in('dup_key', keys.length ? keys : ['\u0000']);
  return q;
}

// ------------------------------------------------------------------ pages

export async function sheetsList(u: User) {
  need(u, 'sheets');
  const list = (await listLinked()).filter((l) => l.active || can(u, 'settings'));
  return { sheets: list, fields: FIELDS };
}

const PAGE = 100;

export async function sheetView(u: User, b: Body) {
  need(u, 'sheets');
  const sheet = await getLinked(Number(b.id));
  if (!sheet.active && !can(u, 'settings')) fail('This sheet is paused.');
  const p = (b.params as Record<string, unknown>) ?? {};
  const f = readFilter(p);
  const page = Math.max(1, Number(p.page) || 1);
  const keys = f.repeats ? (await repeatKeys(sheet.id)).slice(0, 300).map((r) => r.dup_key) : null;
  const [sum, rows] = await Promise.all([
    db().rpc('linked_summary', { p_id: sheet.id, p_from: f.from, p_to: f.to, p_q: f.q, p_status: f.status, p_category: f.category, p_group: sheet.view.group_by ?? null }),
    applyFilter(db().from('linked_rows').select('id,row_no,data,order_no,dup_key,sheet_dirty,created_by', { count: 'exact' }), sheet.id, f, keys)
      .order(f.repeats ? 'dup_key' : 'row_no', { ascending: f.repeats, nullsFirst: true })
      .order('row_no', { ascending: f.repeats, nullsFirst: true })
      .range((page - 1) * PAGE, page * PAGE - 1),
  ]);
  if (sum.error) throw new Error(sum.error.message);
  if (rows.error) throw new Error(rows.error.message);
  return { sheet, filter: f, page, pageSize: PAGE, summary: sum.data, rows: rows.data ?? [], count: rows.count ?? 0, fields: FIELDS };
}

export async function sheetSetup(u: User, b: Body) {
  need(u, 'settings');
  const sheet = await getLinked(Number(b.id));
  const firstSetup = !Object.keys(sheet.mapping).length;
  return { sheet, firstSetup, mapping: firstSetup ? guessMapping(sheet.headers) : sheet.mapping, fields: FIELDS, uniqueRules: UNIQUE_RULES };
}

/** Adds a sheet by its link. The sync reads it within 5 minutes; the columns can then be mapped. */
export async function sheetAdd(u: User, b: Body) {
  need(u, 'settings');
  const url = s(b, 'url');
  const tab = s(b, 'tab');
  const id = sheetId(url);
  if (!id) fail("That doesn't look like a Google Sheets link. Copy it from the browser address bar.");
  if (!tab) fail('Type the tab name (shown at the bottom of the sheet).');
  const dup = must(await db().from('linked_sheets').select('id,name').eq('spreadsheet_id', id).eq('tab', tab).maybeSingle()) as { id: number; name: string } | null;
  if (dup) fail(`This tab is already connected as "${dup.name}".`);
  const row = must(await db().from('linked_sheets').insert({
    name: s(b, 'name') || tab, url, spreadsheet_id: id, tab, created_by: u.display_name, view: { unique_by: 'none', entry: false } satisfies View,
  }).select('id').single()) as { id: number };
  return { id: row.id, message: 'Sheet added. Its rows arrive with the next sync (within 5 minutes); then map the columns here. The Google account running the sync script must be able to open the sheet.' };
}

/** Saves the column mapping and how the sheet is shown. Re-cleans every row if the mapping changed. */
export async function sheetSave(u: User, b: Body) {
  need(u, 'settings');
  const sheet = await getLinked(Number(b.id));
  const headers = sheet.headers;
  const col = (v: string) => (headers.includes(v) ? v : undefined);
  const mapping: Mapping = {};
  for (const [f] of FIELDS) { const v = col(s(b, `map_${f}`)); if (v) mapping[f] = v; }
  const unique = (UNIQUE_RULES.find(([k]) => k === s(b, 'unique_by'))?.[0] ?? 'none') as UniqueRule;
  if ((unique === 'order_no' || unique === 'order_phone') && !mapping.order_no) fail('To stop duplicate order IDs, first pick which column holds the order ID.');
  if ((unique === 'phone' || unique === 'order_phone') && !mapping.phone) fail('To stop duplicate phone numbers, first pick which column holds the phone.');
  const choices: Record<string, string[]> = {};
  for (const h of headers) { const c = parseChoices(s(b, `choices_${h}`)); if (c.length) choices[h] = c; }
  const view: View = {
    columns: headers.filter((h) => on(b, `show_${h}`)),
    group_by: col(s(b, 'group_by')),
    unique_by: unique,
    entry: on(b, 'entry'),
    entry_columns: headers.filter((h) => on(b, `entry_${h}`)),
    required: headers.filter((h) => on(b, `req_${h}`)),
    choices,
  };
  const headerRow = Number(s(b, 'header_row'));
  const url = s(b, 'url');
  const patch: Record<string, unknown> = {
    name: s(b, 'name') || sheet.name, tab: s(b, 'tab') || sheet.tab, header_row: headerRow > 0 ? headerRow : null,
    mapping, view, active: on(b, 'active'),
  };
  if (url && url !== sheet.url) {
    if (!sheetId(url)) fail("That doesn't look like a Google Sheets link.");
    patch.url = url;
    patch.spreadsheet_id = sheetId(url);
  }
  must(await db().from('linked_sheets').update(patch).eq('id', sheet.id));
  let note = '';
  if (JSON.stringify(mapping) !== JSON.stringify(sheet.mapping) || unique !== sheet.view.unique_by) {
    note = ` ${(await recompute({ ...sheet, mapping, view })).toLocaleString('en-IN')} rows re-cleaned with the new mapping.`;
  }
  if (patch.spreadsheet_id || patch.tab !== sheet.tab || patch.header_row !== sheet.header_row) {
    must(await db().from('linked_rows').delete().eq('linked_id', sheet.id).eq('sheet_dirty', false));
    await db().from('app_settings').upsert({ key: `relink_${sheet.id}`, value: { at: new Date().toISOString() } });
    note += ' The link, tab or header row changed, so the sheet is read again from the top on the next sync.';
  }
  return { message: 'Saved.' + note };
}

export async function sheetDelete(u: User, b: Body) {
  need(u, 'settings');
  if (s(b, 'confirm').toLowerCase() !== 'remove') fail('Type "remove" to confirm.');
  must(await db().from('linked_sheets').delete().eq('id', Number(b.id)));
  return { message: 'Sheet removed from the dashboard. Nothing was changed in Google Sheets.' };
}

/**
 * Adds a row: saved in the database first, then written into the sheet by the sync within a minute.
 * Mapped columns are cleaned, drop-downs and required fields enforced, and the duplicate rule checked.
 */
export async function sheetAddRow(u: User, b: Body) {
  need(u, 'sheets_entry');
  const sheet = await getLinked(Number(b.id));
  if (!sheet.view.entry) fail('Adding rows is switched off for this sheet.');
  const cols = sheet.view.entry_columns?.length ? sheet.view.entry_columns : sheet.headers;
  const m = sheet.mapping;
  const data: Record<string, string> = {};
  for (const h of sheet.headers) data[h] = '';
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
    const hit = must(await db().from('linked_rows').select('row_no,created_by').eq('linked_id', sheet.id).eq('dup_key', d.dup_key).limit(1)) as { row_no: number | null; created_by: string | null }[];
    if (hit.length) fail(`Not added: ${d.order_no ?? d.phone} is already in this sheet (${hit[0].row_no ? `row ${hit[0].row_no}` : `an entry by ${hit[0].created_by ?? 'someone'} on its way to the sheet`}).`);
  }
  must(await db().from('linked_rows').insert({ linked_id: sheet.id, data, ...d, sheet_dirty: true, created_by: u.display_name }));
  if (d.order_no) must(await db().from('activity_log').insert({ order_no: d.order_no, stage: `sheet: ${sheet.name}`.slice(0, 60), new_value: d.status ?? 'added', changed_by: u.display_name }));
  return { message: 'Added. It will appear in the Google Sheet within a minute.' };
}

type Row = { row_no: number | null; data: Record<string, unknown>; order_no: string | null; phone: string | null; person: string | null; row_date: string | null; amount: number | null; status: string | null; category: string | null; dup_key: string | null };

export async function sheetExport(u: User, b: Body) {
  need(u, 'sheets'); need(u, 'export');
  const sheet = await getLinked(Number(b.id));
  const f = readFilter((b.params as Record<string, unknown>) ?? {});
  const repeated = (await repeatKeys(sheet.id)).map((r) => r.dup_key);
  const isRepeat = new Set(repeated);
  const keys = f.repeats ? repeated.slice(0, 300) : null;
  const rows = await fetchAll<Row>((from, to) =>
    applyFilter(db().from('linked_rows').select('row_no,data,order_no,phone,person,row_date,amount,status,category,dup_key'), sheet.id, f, keys)
      .order('row_no', { ascending: true, nullsFirst: false }).range(from, to));
  const m = sheet.mapping;
  const extra: [keyof Row, string, boolean][] = [
    ['order_no', 'Clean order ID', !!m.order_no], ['phone', 'Clean phone', !!m.phone], ['person', 'Clean name', !!m.person],
    ['row_date', 'Clean date', !!m.date], ['amount', 'Clean amount', !!m.amount], ['status', 'Clean status', !!m.status], ['category', 'Clean category', !!m.category],
  ];
  const use = extra.filter((e) => e[2]);
  return csv(`${sheet.name}_${todayIST()}${f.repeats ? '_repeats' : ''}.csv`,
    ['Sheet row', ...sheet.headers, ...use.map((e) => e[1]), 'Repeat?'],
    rows.map((r) => [r.row_no ?? 'pending', ...sheet.headers.map((h) => r.data[h] ?? ''), ...use.map(([k]) => r[k]), r.dup_key && isRepeat.has(r.dup_key) ? 'Yes' : '']));
}

// ------------------------------------------------------------------ data issues

export async function issues(u: User) {
  need(u, 'sheets');
  const [data, linked] = await Promise.all([db().rpc('data_issues'), listLinked()]);
  if (data.error) throw new Error(data.error.message);
  return {
    issues: ISSUES, data: data.data as Record<string, IssueList>,
    repeats: linked.filter((l) => l.active && l.view.unique_by && l.view.unique_by !== 'none').map((l) => ({ id: l.id, name: l.name, rule: l.view.unique_by })),
  };
}

export async function issuesExport(u: User, b: Body) {
  need(u, 'sheets'); need(u, 'export');
  const issue = ISSUES.find((i) => i.key === s(b, 'list')) ?? fail('Unknown list.');
  const list = (must(await db().rpc('data_issues', { p_limit: 100000 })) as Record<string, IssueList>)[issue.key];
  return csv(`${issue.key}_${todayIST()}.csv`, issue.cols.map(([, l]) => l), list.rows.map((r) => issue.cols.map(([k]) => fmtCell(k, r[k]))));
}
