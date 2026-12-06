// Automatic sync: every few minutes (Settings > Automatic sync) all the data is copied from your Google
// Sheets into the dashboard's own data sheet (its database): orders, calls, warehouse and every connected
// sheet, cleaned, each in its own "(live copy)" tab. Pages read from this copy, so they open fast.
import { bumpCache, dataBook, fail, getSetting, on, props, s, setSetting, type Body } from './gas.ts';
import { need, type User } from './auth.ts';
import { refreshSnapshot, type Model } from './model.ts';
import { copyConnectedSheets } from './sheets.ts';

export const SYNC_MINUTES = [1, 5, 10, 15, 30];
export type SyncSetting = { on: boolean; minutes: number };
export const syncSetting = () => getSetting<SyncSetting>('sync', { on: true, minutes: 5 });
type SourceStatus = { at: string; rows: number; error: string };
export type SyncStatus = Record<string, SourceStatus>;
export const syncStatus = () => getSetting<SyncStatus>('syncStatus', {});

/** Writes a whole table into a tab of the data sheet, replacing what was there. */
export function writeTable(name: string, headers: string[], rows: unknown[][]) {
  const book = dataBook();
  const sh = book.getSheetByName(name) ?? book.insertSheet(name);
  sh.clearContents();
  if (!headers.length) return;
  sh.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
  sh.setFrozenRows(1);
  if (rows.length) sh.getRange(2, 1, rows.length, headers.length).setValues(rows.map((r) => headers.map((_, i) => (r[i] ?? '') as string)));
}

function writeCallsAndWarehouse(m: Model) {
  writeTable('Calls (live copy)', ['Order', 'Call date', 'Attempt', 'Agent', 'Result', 'Customer response', 'Customer', 'Phone', 'Reason', 'Remarks', 'Sheet row'],
    m.calls.map((c) => [c.order_no, c.call_date, c.attempt, c.agent, c.action, c.customer_response, c.customer_name, c.phone, c.reason, c.remarks, c.sheet_row]));
  writeTable('Warehouse (live copy)', ['Order', 'Status', 'Pack date', 'Processed by', 'Packed by', 'Courier', 'Hold reason', 'Remark', 'Shipping charge', 'Sheet row'],
    m.warehouse.map((w) => [w.order_no, w.status, w.pack_date, w.processed_by, w.packed_by, w.courier, w.issue_reason, w.remark, w.shipping_charge, w.sheet_row]));
}

/** Copies everything now. Each source is done on its own, so one broken link doesn't stop the rest. */
export function syncAll(): SyncStatus {
  props().setProperty('SYNC_STARTED_AT', new Date().toISOString());
  const st: SyncStatus = {};
  const now = () => new Date().toISOString();
  try {
    const m = refreshSnapshot();
    st['Orders'] = { at: now(), rows: m.status.length, error: '' };
    try {
      writeCallsAndWarehouse(m);
      st['Calls'] = { at: now(), rows: m.calls.length, error: '' };
      st['Warehouse'] = { at: now(), rows: m.warehouse.length, error: '' };
    } catch (e) { st['Calls'] = st['Warehouse'] = { at: now(), rows: 0, error: (e as Error).message }; }
  } catch (e) {
    st['Orders'] = { at: now(), rows: 0, error: (e as Error).message };
  }
  for (const [name, r] of Object.entries(copyConnectedSheets(writeTable))) st[name] = { at: now(), ...r };
  setSetting('syncStatus', st, 'automatic sync');
  props().setProperty('SYNC_FINISHED_AT', new Date().toISOString());
  bumpCache();
  return st;
}

/** Makes the time trigger match the setting (on/off and how often). */
export function applySyncTrigger(force = false) {
  const set = syncSetting();
  const mine = ScriptApp.getProjectTriggers().filter((t) => t.getHandlerFunction() === 'refreshData');
  if (!force && (set.on ? mine.length === 1 : mine.length === 0)) return;
  mine.forEach((t) => ScriptApp.deleteTrigger(t));
  if (set.on) ScriptApp.newTrigger('refreshData').timeBased().everyMinutes(SYNC_MINUTES.includes(set.minutes) ? set.minutes : 5).create();
}

export function saveSync(u: User, b: Body) {
  need(u, 'settings');
  const minutes = Number(s(b, 'minutes'));
  if (!SYNC_MINUTES.includes(minutes)) fail('Pick how often to sync.');
  setSetting('sync', { on: on(b, 'on'), minutes }, u.display_name);
  applySyncTrigger(true);
  return { message: on(b, 'on') ? `Automatic sync on: every ${minutes} minute${minutes > 1 ? 's' : ''}.` : 'Automatic sync off. Use Sync now to copy the data by hand.' };
}

export function syncNow(u: User) {
  need(u, 'overview');
  if (syncRunning().running) fail('A sync is running right now. The numbers update when it finishes, usually within 2 minutes.');
  let st: SyncStatus;
  try { st = syncAll(); } catch (e) { syncFailed(e); throw e; }
  const bad = Object.entries(st).filter(([, v]) => v.error);
  return { message: bad.length ? `Synced, with problems in: ${bad.map(([k]) => k).join(', ')}. See Settings.` : 'All data synced from your sheets.' };
}

/** Is a sync running right now (started in the last 10 minutes and not finished)? */
export function syncRunning() {
  const a = props().getProperty('SYNC_STARTED_AT') ?? '';
  const f = props().getProperty('SYNC_FINISHED_AT') ?? '';
  return { startedAt: a, finishedAt: f, running: !!a && a > f && Date.now() - Date.parse(a) < 10 * 60000 };
}

/** Records a sync that crashed or timed out, so Settings can show it. */
export function syncFailed(e: unknown) {
  const st = syncStatus();
  st['Sync'] = { at: new Date().toISOString(), rows: 0, error: (e as Error)?.message ?? String(e) };
  setSetting('syncStatus', st, 'automatic sync');
  props().setProperty('SYNC_FINISHED_AT', new Date().toISOString());
}
