// Entry points. The dashboard page (GitHub Pages) POSTs {action, token, ...} as text/plain JSON to this
// web app's /exec link. No keys live in the page: only the signed-in person's own login token.
import { addUser, allUsers, login, me, need, PERMISSIONS, ROLES, setupAdmin, status, updateUser, userFrom, type User } from './auth.ts';
import { AuthError, bumpCache, dataBook, fail, props, s, setSetting, sheetId, UserError, type Body } from './gas.ts';
import { dataAt, DEFAULT_SHEETS, sheetsSetting, type SheetsSetting } from './model.ts';
import { branding, saveBranding } from './brand.ts';
import { applySyncTrigger, saveSync, SYNC_MINUTES, syncAll, syncFailed, syncNow, syncRunning, syncSetting, syncStatus } from './sync.ts';
import { callQueue, exportOverview, findOrder, logCall, overview, updateWarehouse, warehouseQueue } from './ops.ts';
import { issues, issuesExport, sheetAdd, sheetAddRow, sheetDelete, sheetExport, sheetSave, sheetSetup, sheetsList, sheetView } from './sheets.ts';
import { authorize as authorizeUpdater, backendStatus, ensureTriggers, updateBackend as runUpdate } from './update.ts';

export const SUPPORT_DASHBOARD_BACKEND = '1';

function settings(u: User) {
  need(u, 'settings');
  ensureTriggers();
  applySyncTrigger();
  return {
    dataAt: dataAt(), syncRun: syncRunning(), sync: syncSetting(), syncMinutes: SYNC_MINUTES, syncStatus: syncStatus(), sheets: sheetsSetting(), users: allUsers(),
    roles: Object.fromEntries(Object.entries(ROLES).map(([k, r]) => [k, r.label])), permissions: PERMISSIONS,
    backend: backendStatus(), dataSheetUrl: dataBook().getUrl(),
  };
}

function saveSheets(u: User, b: Body) {
  need(u, 'settings');
  const next = {} as SheetsSetting;
  for (const k of Object.keys(DEFAULT_SHEETS) as (keyof SheetsSetting)[]) {
    const url = s(b, `${k}_url`);
    if (url && !sheetId(url)) fail(`The ${k} link is not a Google Sheets link.`);
    next[k] = { url, tab: s(b, `${k}_tab`) || DEFAULT_SHEETS[k].tab };
  }
  setSetting('sheets', next, u.display_name);
  // Copy everything now, once, so pages open from the copy straight away.
  const st = syncAll();
  const bad = Object.entries(st).filter(([, v]) => v.error);
  return { message: bad.length ? `Sheet links saved, but: ${bad.map(([k, v]) => `${k}: ${v.error}`).join(' ')}` : `Sheet links saved and synced: ${(st.Orders?.rows ?? 0).toLocaleString('en-IN')} orders.` };
}

function updateNow(u: User) {
  need(u, 'settings');
  const r = runUpdate(u.display_name);
  if (!r.ok) fail([r.message, r.help].filter(Boolean).join(' '));
  return { message: r.message };
}

type Handler = (u: User, b: Body) => unknown;
const ACTIONS: Record<string, Handler> = {
  me: (u) => me(u),
  settings, saveSheets, saveBranding, addUser, updateUser, updateBackend: updateNow,
  overview, exportOverview, refreshData: syncNow, syncNow, saveSync, calls: callQueue, logCall, warehouse: warehouseQueue, updateWarehouse, findOrder,
  sheets: sheetsList, sheet: sheetView, sheetSetup, sheetAdd, sheetSave, sheetDelete, sheetAddRow, sheetExport,
  issues, issuesExport,
};
const PUBLIC: Record<string, (b: Body) => unknown> = { status: () => ({ ...status(), branding: branding() }), branding: () => branding(), login, setup: setupAdmin };

const out = (o: unknown) => ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);

export function handle(b: Body): Record<string, unknown> {
  try {
    const action = s(b, 'action');
    if (PUBLIC[action]) return PUBLIC[action](b) as Record<string, unknown>;
    const fn = ACTIONS[action];
    if (!fn) return { error: `Unknown action "${action}". Reload the page.` };
    return (fn(userFrom(s(b, 'token')), b) ?? {}) as Record<string, unknown>;
  } catch (e) {
    if (e instanceof AuthError) return { error: e.message, signIn: true };
    if (e instanceof UserError) return { error: e.message };
    console.error(e);
    return { error: 'Something went wrong on the server: ' + ((e as Error)?.message ?? String(e)) };
  }
}

export function doPost(e: GoogleAppsScript.Events.DoPost) {
  let b: Body = {};
  try { b = JSON.parse(e?.postData?.contents || '{}'); } catch { return out({ error: 'Bad request.' }); }
  return out(handle(b));
}

export function doGet() {
  return out({ ok: true, app: 'support-dashboard', ready: !!props().getProperty('DATA_SPREADSHEET_ID') });
}

/** Run once from the Apps Script editor. Safe to run again (it keeps everything that exists). */
export function setup() {
  const p = props();
  let id = p.getProperty('DATA_SPREADSHEET_ID');
  if (!id) {
    id = SpreadsheetApp.create('Support Dashboard data (do not edit by hand)').getId();
    p.setProperty('DATA_SPREADSHEET_ID', id);
  }
  if (!p.getProperty('SESSION_SECRET')) p.setProperty('SESSION_SECRET', Utilities.getUuid() + Utilities.getUuid());
  const book = dataBook();
  const first = book.getSheets()[0];
  if (first && first.getName() === 'Sheet1' && first.getLastRow() === 0) first.setName('About');
  ensureTriggers();
  applySyncTrigger();
  const lines = [`Data spreadsheet: ${book.getUrl()}`, 'Automatic updates from GitHub: every hour.', `Automatic sync of all data into the dashboard sheet: ${syncSetting().on ? `every ${syncSetting().minutes} minutes` : 'off'} (change it in Settings).`];
  lines.push(status().firstRun ? 'Now open the dashboard: the first email and password you sign in with becomes the admin.' : 'The admin account already exists.');
  lines.forEach((l) => Logger.log(l));
  return lines.join('\n');
}

export function authorize() { return authorizeUpdater(); }
export function autoUpdate() { runUpdate('automatic hourly update'); }
export function updateBackend() { const r = runUpdate('editor'); Logger.log(r.message + (r.help ? ' ' + r.help : '')); return r.message; }
/** Sync trigger (every few minutes, set in Settings): copy all the data into the dashboard sheet. */
export function refreshDataTrigger() {
  if (!props().getProperty('DATA_SPREADSHEET_ID') || !sheetsSetting().orders.url) return;
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(60000)) return;
  try { syncAll(); } catch (e) { syncFailed(e); } finally { lock.releaseLock(); }
}
