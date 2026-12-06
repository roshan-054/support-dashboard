// Runs the pasted loader (Code.gs) and the sync code it downloads (sync.js) against in-memory Google services.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const toBytes = (buf) => [...buf].map((b) => (b > 127 ? b - 256 : b));

class Sheet {
  constructor(name, data = []) { this.name = name; this.data = data.map((r) => [...r]); }
  getName() { return this.name; }
  getLastRow() { for (let i = this.data.length; i > 0; i--) if ((this.data[i - 1] ?? []).some((v) => v !== '' && v != null)) return i; return 0; }
  getLastColumn() { return this.data.reduce((m, r) => Math.max(m, (r ?? []).length), 0); }
  getMaxRows() { return Math.max(1000, this.data.length); }
  insertRowsAfter() {}
  getRange(r, c, nr = 1, nc = 1) {
    const sh = this;
    return {
      getValues: () => Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => sh.data[r - 1 + i]?.[c - 1 + j] ?? '')),
      getDisplayValues() { return this.getValues().map((x) => x.map(String)); },
      setValues: (v) => v.forEach((row, i) => row.forEach((x, j) => { (sh.data[r - 1 + i] ??= [])[c - 1 + j] = x; })),
    };
  }
  clear() { this.data = []; }
  hideSheet() {}
}
class Book {
  constructor(id, sheets) { this.id = id; this.sheets = sheets; }
  getId() { return this.id; }
  getSheets() { return this.sheets; }
  getSheetByName(n) { return this.sheets.find((s) => s.name === n) ?? null; }
  insertSheet(n) { const s = new Sheet(n); this.sheets.push(s); return s; }
}

function setup({ url = 'https://abc.supabase.co/functions/v1', key = 'k'.repeat(32), sync = { on: true, minutes: 5 } } = {}) {
  const calls = [];
  const books = new Map([
    ['ORDERS', new Book('ORDERS', [new Sheet('shopify_order_report', [['Name', 'Total'], ['#1001', 500], ['#1002', 700]])])],
    ['CALLS', new Book('CALLS', [new Sheet('Order_confirmation_call', [['title'], ['S.NO', 'Order Id', 'Status'], [1, '#1001', 'Done']])])],
  ]);
  const props = new Map();
  const cache = new Map();
  const triggers = [];
  const config = { sync, full_sync_requested_at: '', orders: { id: 'ORDERS', tab: 'shopify_order_report' }, calls: { id: 'CALLS', tab: 'Order_confirmation_call' }, warehouse: { id: '', tab: 'Website' }, linked: [] };
  const trig = (fn) => ({ fn, getHandlerFunction: () => fn });
  const ctx = {
    Logger: { log: () => {} },
    SpreadsheetApp: {
      openById: (id) => { const b = books.get(id); if (!b) throw new Error('not found'); return b; },
      create: () => { const b = new Book('STATE', []); books.set('STATE', b); return b; },
    },
    PropertiesService: { getScriptProperties: () => ({
      getProperty: (k) => props.get(k) ?? null, setProperty: (k, v) => props.set(k, String(v)),
      setProperties: (o) => Object.entries(o).forEach(([k, v]) => props.set(k, String(v))), deleteProperty: (k) => props.delete(k),
      getProperties: () => Object.fromEntries(props),
    }) },
    CacheService: { getScriptCache: () => ({
      get: (k) => cache.get(k) ?? null, put: (k, v) => cache.set(k, v), remove: (k) => cache.delete(k),
      getAll: (ks) => Object.fromEntries(ks.filter((k) => cache.has(k)).map((k) => [k, cache.get(k)])),
      putAll: (o) => Object.entries(o).forEach(([k, v]) => cache.set(k, v)),
    }) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
    ScriptApp: {
      getProjectTriggers: () => triggers, deleteTrigger: (t) => triggers.splice(triggers.indexOf(t), 1),
      newTrigger: (fn) => ({
        timeBased: () => ({ everyMinutes: (m) => ({ create: () => triggers.push({ ...trig(fn), every: m }) }) }),
        forSpreadsheet: (id) => ({ onEdit: () => ({ create: () => triggers.push({ ...trig(fn), sheet: id }) }) }),
      }),
    },
    Utilities: {
      computeDigest: (_a, v) => toBytes(createHash('sha256').update(v, 'utf8').digest()),
      DigestAlgorithm: { SHA_256: 1 }, Charset: { UTF_8: 1 },
    },
    UrlFetchApp: { fetch: (u, opts) => {
      if (u.startsWith('https://raw.githubusercontent.com/roshan-054/support-dashboard/main/apps-script/sync.js')) {
        return { getResponseCode: () => 200, getContentText: () => read('sync.js') };
      }
      assert.equal(u, 'https://abc.supabase.co/functions/v1/api/sync');
      assert.equal(opts.headers['x-sync-secret'], key);
      const body = JSON.parse(opts.payload);
      calls.push(body);
      const out = body.action === 'config' ? config : body.action === 'pull' ? { calls: [], warehouse: [], linked: [], update_script: false } : { ok: true };
      return { getResponseCode: () => 200, getContentText: () => JSON.stringify(out) };
    } },
  };
  vm.createContext(ctx);
  const code = read('Code.gs').replace("DASHBOARD_URL: ''", `DASHBOARD_URL: '${url}'`).replace("SYNC_KEY: ''", `SYNC_KEY: '${key}'`);
  vm.runInContext(code, ctx);
  return { ctx, calls, triggers, config, books, props };
}

test('setupDashboardSync installs triggers, reports its version and sends every row', () => {
  const t = setup();
  t.ctx.setupDashboardSync();
  const fns = t.triggers.map((x) => `${x.fn}:${x.every ?? x.sheet}`).sort();
  assert.deepEqual(fns, ['dashboardPull:1', 'dashboardPushChanges:5', 'onCallSheetEdit:CALLS']);
  const status = t.calls.find((c) => c.action === 'script_status');
  assert.match(status.version, /^[0-9a-f]{12}$/);
  const pushes = t.calls.filter((c) => c.action === 'push');
  assert.deepEqual(pushes.map((p) => [p.source, p.rows.length]), [['orders', 2], ['calls', 1]]);
  assert.equal(pushes[1].rows[0]['Order Id'], '#1001');
});

test('second run sends only changed rows', () => {
  const t = setup();
  t.ctx.setupDashboardSync();
  t.calls.length = 0;
  t.books.get('ORDERS').sheets[0].data[2][1] = 750;
  t.ctx.dashboardPushChanges();
  const pushes = t.calls.filter((c) => c.action === 'push');
  assert.deepEqual(pushes.map((p) => [p.source, p.rows.map((r) => r.Name)]), [['orders', ['#1002']]]);
});

test('a broken sheet is reported and the others still sync', () => {
  const t = setup();
  t.config.orders.tab = 'missing tab';
  t.ctx.setupDashboardSync();
  const err = t.calls.find((c) => c.action === 'source_error');
  assert.equal(err.source, 'orders');
  assert.match(err.error, /missing tab/);
  assert.ok(t.calls.some((c) => c.action === 'push' && c.source === 'calls'));
});

test('sync interval follows Settings, and off removes the trigger', () => {
  const t = setup({ sync: { on: true, minutes: 10 } });
  t.ctx.setupDashboardSync();
  assert.equal(t.triggers.find((x) => x.fn === 'dashboardPushChanges').every, 10);
  t.config.sync = { on: false, minutes: 10 };
  t.ctx.CacheService.getScriptCache().remove('dashboard_sheets');
  // a new run (fresh memory) reads the new setting
  const fresh = vm.runInContext('Sync_ = null; dashboardPull()', t.ctx);
  void fresh;
  assert.equal(t.triggers.some((x) => x.fn === 'dashboardPushChanges'), false);
});

test('Sync now from the dashboard re-sends everything once', () => {
  const t = setup();
  t.ctx.setupDashboardSync();
  t.calls.length = 0;
  t.config.full_sync_requested_at = '2026-12-06T12:00:00Z';
  t.ctx.CacheService.getScriptCache().remove('dashboard_sheets');
  vm.runInContext('Sync_ = null; dashboardPull()', t.ctx);
  assert.deepEqual(t.calls.filter((c) => c.action === 'push').map((p) => p.rows.length), [2, 1]);
  assert.ok(t.calls.some((c) => c.action === 'full_sync_done' && c.requested_at === '2026-12-06T12:00:00Z'));
  t.calls.length = 0;
  vm.runInContext('Sync_ = null; dashboardPull()', t.ctx);
  assert.equal(t.calls.filter((c) => c.action === 'push').length, 0);
});

test('without the two values it says where to get them', () => {
  const t = setup({ url: '', key: '' });
  assert.throws(() => t.ctx.setupDashboardSync(), /Copy the sync script again/);
});
