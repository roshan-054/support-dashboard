// Small helpers over Google Apps Script services.

/** A problem the person can fix (shown as a message, not as a crash). */
export class UserError extends Error {}
export class AuthError extends Error {}
export const fail = (msg: string): never => { throw new UserError(msg); };

export type Body = Record<string, unknown>;
export const s = (b: Body, k: string) => String(b[k] ?? '').trim();
export const on = (b: Body, k: string) => b[k] === 'on' || b[k] === true;

export const props = () => PropertiesService.getScriptProperties();

/** The dashboard's own spreadsheet (users, settings, change history, connected sheets). Made by setup. */
export function dataBook(): GoogleAppsScript.Spreadsheet.Spreadsheet {
  const id = props().getProperty('DATA_SPREADSHEET_ID');
  if (!id) throw new Error('The dashboard is not set up yet. In the Apps Script editor, run setup once.');
  return SpreadsheetApp.openById(id);
}

export function tab(name: string, headers: string[]): GoogleAppsScript.Spreadsheet.Sheet {
  const ss = dataBook();
  let sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  return sh;
}

/** All rows of a dashboard tab as objects keyed by its header row, each with its sheet row number. */
export function readTab(sh: GoogleAppsScript.Spreadsheet.Sheet): Record<string, unknown>[] & { headers?: string[] } {
  const last = sh.getLastRow();
  const width = sh.getLastColumn();
  if (last < 1 || width < 1) return [];
  const v = sh.getRange(1, 1, last, width).getValues();
  const h = v[0].map((x) => String(x));
  const out = v.slice(1).map((r, i) => {
    const o: Record<string, unknown> = { _row: i + 2 };
    h.forEach((k, c) => { o[k] = r[c]; });
    return o;
  });
  return Object.assign(out, { headers: h });
}

export function writeRow(sh: GoogleAppsScript.Spreadsheet.Sheet, row: number | null, obj: Record<string, unknown>): number {
  const h = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String);
  const r = row ?? sh.getLastRow() + 1;
  const cur = row ? sh.getRange(r, 1, 1, h.length).getValues()[0] : new Array(h.length).fill('');
  h.forEach((k, c) => { if (k in obj) cur[c] = obj[k] as GoogleAppsScript.Spreadsheet.Range; });
  sh.getRange(r, 1, 1, h.length).setValues([cur]);
  return r;
}

// ------------------------------------------------------------------ settings (Settings tab: key | value as JSON)

const SETTINGS = ['key', 'value', 'updated_at', 'updated_by'];
export function getSetting<T>(key: string, fallback: T): T {
  const row = readTab(tab('Settings', SETTINGS)).find((r) => r.key === key);
  if (!row) return fallback;
  try { return { ...fallback, ...JSON.parse(String(row.value)) }; } catch { return fallback; }
}
export function setSetting(key: string, value: unknown, by = '') {
  const sh = tab('Settings', SETTINGS);
  const row = readTab(sh).find((r) => r.key === key);
  writeRow(sh, row ? (row._row as number) : null, { key, value: JSON.stringify(value), updated_at: new Date().toISOString(), updated_by: by });
}

// ------------------------------------------------------------------ Google Sheets by link

/** The spreadsheet ID from a Google Sheets link (or the ID itself). */
export function sheetId(url: string): string {
  const m = url.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]{20,})/);
  if (m) return m[1];
  return /^[a-zA-Z0-9_-]{20,}$/.test(url.trim()) ? url.trim() : '';
}

export function openTab(url: string, tabName: string, what: string): GoogleAppsScript.Spreadsheet.Sheet {
  const id = sheetId(url);
  if (!id) fail(`The ${what} link is not set. Paste it in Settings.`);
  let ss: GoogleAppsScript.Spreadsheet.Spreadsheet;
  try { ss = SpreadsheetApp.openById(id); } catch { return fail(`Can't open the ${what}. Share it with the Google account that runs the dashboard script.`); }
  const sh = ss.getSheetByName(tabName);
  return sh ?? fail(`Tab "${tabName}" not found in the ${what}. Check the tab name in Settings.`);
}

/** Finds the header row (first 10 rows) containing `key`, and the column of each header. */
export function headerMap(sheet: GoogleAppsScript.Spreadsheet.Sheet, key: string): { row: number; cols: Record<string, number>; headers: string[] } {
  const width = Math.max(1, sheet.getLastColumn());
  const top = sheet.getRange(1, 1, Math.max(1, Math.min(10, sheet.getLastRow())), width).getValues();
  for (let r = 0; r < top.length; r++) {
    const cols: Record<string, number> = {};
    top[r].forEach((h, c) => { const k = String(h).trim(); if (k && !(k in cols)) cols[k] = c; });
    if (key in cols) return { row: r + 1, cols, headers: top[r].map((h) => String(h).trim()) };
  }
  return fail(`Header "${key}" not found in ${sheet.getName()}.`);
}

/** Sheet rows as objects keyed by header (only `columns` if given). Dates become ISO strings. */
export function readRows(sheet: GoogleAppsScript.Spreadsheet.Sheet, key: string, columns?: string[]) {
  const hm = headerMap(sheet, key);
  const last = sheet.getLastRow();
  const rows: Record<string, unknown>[] = [];
  const use = (columns ?? Object.keys(hm.cols)).filter((h) => h in hm.cols);
  if (last > hm.row && use.length) {
    // Read only the block of columns that holds the wanted headers (big sheets have many unused columns).
    const idx = use.map((h) => hm.cols[h]);
    const lo = Math.min(...idx), hi = Math.max(...idx);
    const values = sheet.getRange(hm.row + 1, lo + 1, last - hm.row, hi - lo + 1).getValues();
    values.forEach((v, i) => {
      const o: Record<string, unknown> = { _row: hm.row + 1 + i };
      for (const h of use) { let x = v[hm.cols[h] - lo]; if (x instanceof Date) x = x.toISOString(); o[h] = x; }
      rows.push(o);
    });
  }
  return { rows, hm, lastRow: last };
}

/** Runs fn while holding the script lock, so two people can't write the same thing at once. */
export function locked<T>(fn: () => T): T {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) fail('The dashboard is busy saving something else. Try again in a few seconds.');
  try { return fn(); } finally { lock.releaseLock(); }
}

/** Short-lived cache for heavy reads; cleared whenever something is saved. */
export function cached<T>(key: string, seconds: number, fn: () => T): T {
  const c = CacheService.getScriptCache();
  const gen = c.get('gen') ?? '0';
  const k = `${gen}:${key}`.slice(0, 240);
  const hit = c.get(k);
  if (hit) return JSON.parse(hit) as T;
  const v = fn();
  const text = JSON.stringify(v);
  if (text.length < 95000) c.put(k, text, seconds);
  return v;
}
/** Like cached, for results too big for one cache entry: stored in 90 KB pieces. Skipped quietly if it doesn't fit. */
export function cachedBig<T>(key: string, seconds: number, fn: () => T): T {
  const c = CacheService.getScriptCache();
  const gen = c.get('gen') ?? '0';
  const base = `${gen}:big:${key}`;
  const n = Number(c.get(base) ?? 0);
  if (n) {
    const keys = Array.from({ length: n }, (_, i) => `${base}:${i}`);
    const got = c.getAll(keys);
    if (keys.every((k) => k in got)) {
      try { return JSON.parse(keys.map((k) => got[k]).join('')) as T; } catch { /* rebuild */ }
    }
  }
  const v = fn();
  try {
    const text = JSON.stringify(v);
    const size = 90000;
    if (text.length < 8_000_000) {
      const parts: Record<string, string> = {};
      let i = 0;
      for (; i * size < text.length; i++) parts[`${base}:${i}`] = text.slice(i * size, (i + 1) * size);
      c.putAll(parts, seconds);
      c.put(base, String(i), seconds);
    }
  } catch { /* cache full: fine, just slower */ }
  return v;
}

export function bumpCache() {
  const c = CacheService.getScriptCache();
  c.put('gen', String(Date.now()), 21600);
}
