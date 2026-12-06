// The dashboard's whole server side, as one Supabase Edge Function.
//   POST <function url>/api       {action, ...}  from the dashboard (GitHub Pages), signed in with a login token
//   POST <function url>/api/sync  {action, ...}  from the Apps Script, with the sync key
// Keys never leave Supabase: the browser only ever holds the person's own login token.
import { AuthError, UserError, userFrom, type Body, type User } from './core.ts';
import * as admin from './admin.ts';
import * as ops from './ops.ts';
import * as sheets from './sheets.ts';
import { syncHandler } from './sync.ts';

const CORS = {
  'Access-Control-Allow-Origin': '*',   // safe: no cookies are used, every request carries its own token
  'Access-Control-Allow-Headers': 'authorization, content-type, x-sync-secret',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

type Handler = (u: User, b: Body) => unknown;
const ACTIONS: Record<string, Handler> = {
  me: (u) => admin.me(u),
  settings: (u) => admin.settings(u),
  saveSheets: admin.saveSheets,
  createSyncKey: (u) => admin.createSyncKey(u),
  saveBranding: admin.saveBranding,
  saveSync: admin.saveSync,
  syncNow: (u) => admin.syncNow(u),
  refreshData: (u) => admin.syncNow(u),
  updateBackend: (u) => admin.requestScriptUpdate(u),
  requestScriptUpdate: (u) => admin.requestScriptUpdate(u),
  addUser: admin.addUser,
  updateUser: admin.updateUser,
  overview: ops.overview,
  exportOverview: ops.exportOverview,
  calls: ops.callQueue,
  logCall: ops.logCall,
  warehouse: ops.warehouseQueue,
  updateWarehouse: ops.updateWarehouse,
  findOrder: ops.findOrder,
  sheets: (u) => sheets.sheetsList(u),
  sheet: sheets.sheetView,
  sheetSetup: sheets.sheetSetup,
  sheetAdd: sheets.sheetAdd,
  sheetSave: sheets.sheetSave,
  sheetDelete: sheets.sheetDelete,
  sheetAddRow: sheets.sheetAddRow,
  sheetExport: sheets.sheetExport,
  issues: (u) => sheets.issues(u),
  issuesExport: sheets.issuesExport,
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });
  if (req.method !== 'POST') return json(405, { error: 'Use POST' });
  try {
    if (new URL(req.url).pathname.replace(/\/+$/, '').endsWith('/sync')) {
      const r = await syncHandler(req);
      return json(r.status, r.body);
    }
    const b = (await req.json()) as Body;
    const action = String(b.action ?? '');
    if (action === 'status') return json(200, await admin.status());
    if (action === 'login') return json(200, await admin.login(b));
    if (action === 'setup') return json(200, await admin.setup(b));
    if (action === 'branding') return json(200, await admin.branding());
    const handler = ACTIONS[action];
    if (!handler) return json(400, { error: 'Unknown action' });
    const u = await userFrom(req);
    return json(200, await handler(u, b));
  } catch (e) {
    if (e instanceof AuthError) return json(401, { error: e.message, signIn: true });
    if (e instanceof UserError) return json(400, { error: e.message });
    console.error(e);
    return json(500, { error: `Something went wrong: ${(e as Error).message}` });
  }
});
