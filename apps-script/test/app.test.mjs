import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const ctx = vm.createContext({ Intl, Date, Object, String, Number, JSON, Math, isFinite, isNaN, Array });
vm.runInContext(fs.readFileSync(new URL('../app.js', import.meta.url), 'utf8'), ctx);
const { toIsoDate, toNumber, buildRows, SOURCES, mapOrder, pendingMigrations, sheetIdFromLink, buildExtraRows, sourceSlug, orderKeyOf, buildCallRow, sheetDate, findCallRow } = ctx;
const TZ = 'Asia/Kolkata';
const today = new Date('2026-12-10T10:00:00Z');

/** Google's property stores: one shared by the script, one per Google account. */
function propsService(shared, own) {
  const on = (o) => ({ getProperty: (k) => o[k] ?? null, setProperty: (k, v) => { o[k] = v; }, deleteProperty: (k) => { delete o[k]; } });
  return { getScriptProperties: () => on(shared), getUserProperties: () => on(own) };
}

test('dates in the formats the sheets use', () => {
  const cases = {
    '9-Dec-2026': '2026-12-09', '27-Nov-2025': '2025-11-27', '2-Jan-26': '2026-01-02',
    '29 Sept 2026': '2026-09-29', '06-May-26': '2026-05-06', '05-10-26': '2026-10-05',
    '05/10/2026': '2026-10-05', '2026-12-09': '2026-12-09', '07-Apr': '2026-04-07',
    '25-Dec': '2025-12-25', 'Dec 3, 2026': '2026-12-03', '1st Dec 2026': '2026-12-01',
    '': null, 'kal': null, '31-Feb-2026': null, '12-13-2026': null,
  };
  for (const [input, want] of Object.entries(cases)) assert.equal(toIsoDate(input, TZ, today), want, input);
  assert.equal(toIsoDate(new Date('2026-12-08T18:30:00Z'), TZ, today), '2026-12-09');
  assert.equal(toIsoDate(46365, TZ, today), '2026-12-09');
});

test('numbers', () => {
  assert.equal(toNumber('53.75'), 53.75);
  assert.equal(toNumber('1,250'), 1250);
  assert.equal(toNumber(''), null);
  assert.equal(toNumber('NA'), null);
  assert.equal(toNumber(2), 2);
});

test('call sheet rows: header on row 2, untidy headers, no customer details', () => {
  const src = SOURCES[0];
  const values = [
    ['', '', '', 'D2C Orders confirmation call'],
    ['S.NO', 'Calling_Date', 'Order Id', 'Customer Name', 'Mobile No.', 'Email Id', 'Platform ', 'Reason to call',
      'Call Attempts', 'Customer Response', 'Call Done by', 'Action on Order', 'REMARKS', 'Ticked ID', 'Status'],
    ['1', '9-Dec-2026', '#OD-11409', 'Harish', '99841 34481', 'x@y.com', 'Website', 'COD Orders Confirmation',
      'Call Attempt 1', 'confirmed the order', 'Bhoomi', 'Processed', '', '', 'Done'],
    ['', '', '', '', '', '', '', '', '', '', '', '', '', '', ''],
    ['3', '', '', '', '', '', '', '', '', '', '', '', 'note only', '', ''],
  ];
  const rows = buildRows(values, src, TZ, today);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].row_num, 3);
  assert.equal(rows[0].calling_date, '2026-12-09');
  assert.equal(rows[0].order_raw, '#OD-11409');
  assert.equal(rows[0].action, 'Processed');
  assert.ok(!('customer_name' in rows[0]) && !JSON.stringify(rows).includes('99841'));
});

test('missing column stops the sync instead of sending wrong data', () => {
  assert.throws(() => buildRows([['Order_Date', 'ORDER ID']], SOURCES[1], TZ, today), /not found/);
});

test('Shopify order -> row: COD vs Prepaid, India date, order key', () => {
  const base = { id: 'gid://shopify/Order/5551234', name: '#OD-11409', createdAt: '2026-12-08T19:00:00Z',
    updatedAt: '2026-12-09T05:00:00Z', tags: [], totalPriceSet: { shopMoney: { amount: '499.00' } } };
  const cod = mapOrder({ ...base, paymentGatewayNames: ['Cash on Delivery (COD)'] }, false);
  assert.equal(cod.payment_type, 'COD');
  assert.equal(cod.order_key, '11409');
  assert.equal(cod.order_date, '2026-12-09'); // 00:30 in India
  assert.equal(cod.shopify_id, 5551234);
  assert.equal(cod.total, 499);
  assert.ok(!('phone' in cod) && !('cs_status' in cod));
  assert.equal(mapOrder({ ...base, paymentGatewayNames: ['Razorpay Secure'] }, false).payment_type, 'Prepaid');
  assert.equal(mapOrder({ ...base, paymentGatewayNames: ['manual'], tags: ['COD'] }, false).payment_type, 'COD');
  assert.equal(mapOrder({ ...base, paymentGatewayNames: ['Gokwik COD'] }, false).payment_type, 'COD');
  assert.equal(mapOrder({ ...base, paymentGatewayNames: ['Cashfree Payments'] }, false).payment_type, 'Prepaid');
});

test('database updates run once, in order', () => {
  const index = ['20261210000000_init.sql', '20270101000000_more.sql'];
  assert.deepEqual([...pendingMigrations(index, [])], index);
  assert.deepEqual([...pendingMigrations(index, ['20261210000000_init'])], ['20270101000000_more.sql']);
  assert.deepEqual([...pendingMigrations(index, ['20261210000000_init', '20270101000000_more'])], []);
});

test('every migration file is listed in index.json', () => {
  const dir = new URL('../../supabase/migrations/', import.meta.url);
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
  const index = JSON.parse(fs.readFileSync(new URL('index.json', dir), 'utf8'));
  assert.deepEqual(index, files);
});

test('sheet links', () => {
  assert.equal(sheetIdFromLink('https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcdE/edit?gid=1#gid=1'),
    '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcdE');
  assert.equal(sheetIdFromLink('hello'), '');
});

test('loader and app agree', () => {
  const loader = fs.readFileSync(new URL('../Code.gs', import.meta.url), 'utf8');
  const app = fs.readFileSync(new URL('../app.js', import.meta.url), 'utf8');
  assert.ok(app.includes('order-dashboard-app') && app.includes('var DashboardApp'));
  for (const fn of ['setup', 'tick', 'doPost', 'connectLink']) assert.ok(new RegExp(fn + ':').test(app), fn);
  for (const k of ['SUPABASE_PROJECT_REF', 'SUPABASE_ACCESS_TOKEN']) assert.match(loader, new RegExp(k + ": ''"));
});

test('extra sheets: any header, order key, empty rows skipped, customer details left out', () => {
  const values = [
    ['Order ID', 'Customer Name', 'Mobile No.', 'Template', 'Status', ''],
    ['#OD-11409', 'Harish', '99841 34481', 'cod_confirm', 'Confirmed', 'x'],
    ['', '', '', '', '', ''],
    [' OD-11410 ', 'Asha', '9000000000', 'cod_confirm', 'No reply', ''],
  ];
  const out = buildExtraRows(values, 1, TZ, false);
  assert.deepEqual(Array.from(out.header), ['Order ID', 'Template', 'Status']);
  assert.equal(out.rows.length, 2);
  assert.equal(out.rows[0].row_num, 2);
  assert.equal(out.rows[0].order_key, '11409');
  assert.equal(out.rows[1].row_num, 4);
  assert.equal(out.rows[1].order_key, '11410');
  assert.deepEqual(JSON.parse(JSON.stringify(out.rows[0].data)), { 'Order ID': '#OD-11409', Template: 'cod_confirm', Status: 'Confirmed' });
  const withPersonal = buildExtraRows(values, 1, TZ, true);
  assert.equal(withPersonal.rows[0].data['Customer Name'], 'Harish');
  assert.equal(sourceSlug(' My AiSensy log! '), 'my_aisensy_log');
  assert.equal(orderKeyOf(11409), '11409');
});

test('Shopify order -> row: shipping city, state and pincode only when asked', () => {
  const base = { id: 'gid://shopify/Order/1', name: '#OD-12000', createdAt: '2026-12-08T10:00:00Z', updatedAt: '2026-12-08T10:00:00Z',
    tags: [], paymentGatewayNames: ['COD'], shippingAddress: { city: 'Jaipur', province: 'Rajasthan', zip: '302 001' } };
  const r = mapOrder(base, false, true);
  assert.equal(r.city, 'Jaipur');
  assert.equal(r.state, 'Rajasthan');
  assert.equal(r.pincode, '302001');
  assert.ok(!('phone' in r));
  assert.ok(!('pincode' in mapOrder(base, false, false)));
});

test('Shopify order -> row: line-item SKUs only when asked', () => {
  const base = { id: 'gid://shopify/Order/2', name: '#OD-12001', createdAt: '2026-12-08T10:00:00Z', updatedAt: '2026-12-08T10:00:00Z',
    tags: [], paymentGatewayNames: ['COD'], lineItems: { nodes: [{ sku: ' SU-SHAN-01 ' }, { sku: null }, { sku: 'SH-KAGOKA-01' }] } };
  assert.deepEqual(mapOrder(base, false, false, true).skus, ['SU-SHAN-01', 'SH-KAGOKA-01']);
  assert.ok(!('skus' in mapOrder(base, false, false, false)));
});

test('dashboard call -> call sheet row, by header name', () => {
  const header = ['S.NO', 'Calling_Date', 'Order Id', 'Customer Name', 'Mobile No.', 'Email Id', 'Platform', 'Reason to call',
    'Call Attempts', 'Customer Response', 'Call Done by', 'Action on Order', 'REMARKS', 'Ticked ID', 'Status', 'Helper'];
  const row = buildCallRow(header, { calling_date: '2026-12-12', order_key: '11872', order_name: '#OD-11872', customer_name: 'Hari Om',
    phone: '81151 00943', platform: 'Website', reason: 'COD Orders Confirmation', call_attempt: 'Call Attempt 1',
    customer_response: 'confirmed the order', call_done_by: 'Bhoomi', action: 'Processed', status: 'Done' }, 8351);
  assert.equal(row.length, 15); // stops at Status, leaves "Helper" alone
  assert.equal(JSON.stringify(row.slice(0, 5)), JSON.stringify([8351, '12-Dec-2026', '#OD-11872', 'Hari Om', '81151 00943']));
  assert.equal(row[11], 'Processed');
  assert.equal(row[14], 'Done');
  assert.equal(sheetDate('2026-01-05'), '5-Jan-2026');
});

test('street address only when asked for the address line', () => {
  const base = { name: '#OD-1', id: 'gid://shopify/Order/1', createdAt: '2026-12-10T05:00:00Z', tags: [], paymentGatewayNames: ['COD'],
    shippingAddress: { address1: 'Flat 4, Rose Apts', address2: ' ', city: 'Pune', province: 'Maharashtra', zip: '411 001' } };
  assert.equal(mapOrder(base, false, 'line', false).address, 'Flat 4, Rose Apts');
  assert.equal(mapOrder(base, false, 'line', false).pincode, '411001');
  assert.ok(!('address' in mapOrder(base, false, true, false)));
});

test('undone call -> its row in the call sheet', () => {
  const header = ['S.NO', 'Calling_Date', 'Order Id', 'Call Done by', 'Action on Order'];
  const values = [
    [1, '12-Dec-2026', '#OD-11985', 'Bhoomi', 'Processed'],
    [2, '12-Dec-2026', '#OD-11986', 'Prince', 'Cancelled'],
    [3, '12-Dec-2026', '#OD-11985', 'Bhoomi', 'Processed'],
  ];
  const e = { order_key: '11985', order_name: '#OD-11985', calling_date: '2026-12-12', call_done_by: 'Bhoomi', action: 'Processed', sheet_row: 3 };
  assert.equal(findCallRow(header, values, e), 3); // saved row still matches
  assert.equal(findCallRow(header, values, { ...e, sheet_row: 4 }), 5); // row moved: last matching row
  assert.equal(findCallRow(header, values, { ...e, action: 'Hold' }), null);
  assert.equal(findCallRow(header, [[1, '12-Dec-2026', 'OD-11986', 'Prince', 'Cancelled']], { order_key: '11986', order_name: '#OD-11986', calling_date: '2026-12-12', call_done_by: 'Prince', action: 'Cancelled', sheet_row: 3 }), 3);
});

test('customer email only when Shopify sent it', () => {
  const base = { name: '#OD-2', id: 'gid://shopify/Order/2', createdAt: '2026-12-10T05:00:00Z', tags: [], paymentGatewayNames: ['COD'], shippingAddress: {}, customer: {} };
  assert.equal(mapOrder({ ...base, email: ' Hari@Example.com ' }, true, false, false).email, 'hari@example.com');
  assert.ok(!('email' in mapOrder(base, true, false, false)));
});

test('dashboard complaint -> complaints tab cells, by header name', () => {
  ctx.Utilities = { formatDate: (d) => d.toISOString().slice(0, 16) };
  const cells = ctx.complaintCells({ id: 7, created_at: '2026-12-12T10:00:00Z', order_key: '11970', order_name: '#OD-11970', order_date: '2026-12-10',
    customer_name: 'S.M. Suresh', phone: '79864 00489', items: [{ sku: 'JN-1', title: 'Janeu', qty: 2 }], city: 'Pune', pincode: '411001',
    product: 'Janeu', issue: 'Length', category: 'Quality issue', status: 'open', wh_processed: true, processed_date: '2026-12-11',
    logistic_partner: 'Delhivery', payment_type: 'COD', total: 777 }, 'Asia/Kolkata');
  assert.equal(cells['Complaint ID'], 'C-7');
  assert.equal(cells['Products'], 'Janeu x 2');
  assert.equal(cells['Issue'], 'Length');
  assert.equal(cells['Status'], 'Not resolved');
  assert.equal(cells['Warehouse Status'], 'Processed · 11-Dec-2026 · Delhivery');
  assert.equal(cells['Resolved Date'], '');
  assert.equal(cells['Proof Links'], '');
  const withProof = ctx.complaintCells({ id: 8, created_at: '2026-12-12T10:00:00Z', status: 'open',
    proof: [{ url: 'https://drive.google.com/file/d/abc/view', kind: 'video' }, { url: 'https://i.example.com/a.jpg', kind: 'image' }] }, 'Asia/Kolkata');
  assert.equal(withProof['Proof Links'], 'Video: https://drive.google.com/file/d/abc/view\nImage: https://i.example.com/a.jpg');
  assert.ok(ctx.COMPLAINT_HEADERS.every((h) => h === 'S.NO' || h in cells));
});

test('Google limit used up by other scripts of the account: our own budget shrinks for a week', () => {
  const store = {};
  let blocked = false, now = Date.UTC(2026, 11, 22, 12);
  class FakeDate extends Date { constructor(...a) { super(...(a.length ? a : [now])); } static now() { return now; } }
  const c = vm.createContext({
    Intl, Date: FakeDate, Object, String, Number, JSON, Math, isFinite, isNaN, Array,
    PropertiesService: propsService(store, store),
    UrlFetchApp: { fetch: () => { if (blocked) throw new Error('Service invoked too many times for one day: urlfetch.'); return {}; } },
  });
  vm.runInContext(fs.readFileSync(new URL('../app.js', import.meta.url), 'utf8'), c);
  const app = c.DashboardApp({ projectRef: 'x' });
  store.FETCH_USE = JSON.stringify({ [Math.floor(now / 3600000)]: 9000 });
  assert.equal(app.fetchBudget(), 18000);
  blocked = true;
  assert.throws(() => app.fetchUrl('https://x'), /too many times/);
  assert.equal(app.fetchBudget(), 7651); // 85% of 9,001
  assert.equal(app.budgetLevel(), 2);
  now += 3600000; // retries while blocked do not shrink it again
  assert.throws(() => app.fetchUrl('https://x'));
  assert.equal(app.fetchBudget(), 7651);
  now += 7 * 86400000;
  assert.equal(app.fetchBudget(), 18000);
});

test('Shopify sync handed to Supabase: used only while it is really running there', () => {
  const store = { SHOPIFY_STORE: 'shop.myshopify.com', SHOPIFY_ACCESS_TOKEN: 'tok', SUPABASE_SECRET_KEY: 'sb_secret_x', SUPABASE_PUBLISHABLE_KEY: 'p',
    ADDRESS_COLUMNS: '1', ADDRESS_LINE: '1', ITEM_COLUMNS: '1', SHIP_COLUMNS: '1', COUPON_COLUMN: '1', ORDER_EMAIL: '0' };
  let now = Date.UTC(2026, 11, 22, 12), db = null, calls = [];
  class FakeDate extends Date { constructor(...a) { super(...(a.length ? a : [now])); } static now() { return now; } }
  const reply = (code, body) => ({ getResponseCode: () => code, getContentText: () => JSON.stringify(body) });
  const c = vm.createContext({
    Intl, Date: FakeDate, Object, String, Number, JSON, Math, isFinite, isNaN, Array, console: { warn() {}, error() {} },
    PropertiesService: propsService(store, store),
    Utilities: { base64Encode: (x) => x, computeDigest: (a, t) => 'h' + t.length + t.slice(-60), DigestAlgorithm: { MD5: 1 } },
    UrlFetchApp: { fetch: (url, o) => {
      calls.push(url.split('/').pop());
      if (!db) return reply(404, { message: 'no function' });
      if (/configure$/.test(url)) { const p = JSON.parse(o.payload).p; db = { ...db, sig: p.sig, token: p.token, last_ok_at: null }; }
      return reply(200, { ready: db.ready, sig: db.sig, last_ok_at: db.last_ok_at });
    } },
  });
  vm.runInContext(fs.readFileSync(new URL('../app.js', import.meta.url), 'utf8'), c);
  const app = c.DashboardApp({ projectRef: 'x' });
  assert.equal(app.shopifyInDb(), false); // database update not applied yet
  db = { ready: false };
  assert.equal(app.shopifyInDb(), false); // the project can't run timers: nothing handed over
  assert.equal(db.token, undefined);
  db = { ready: true };
  assert.equal(app.shopifyInDb(), false); // handed over, but not seen working yet
  assert.equal(db.token, 'tok');
  db.last_ok_at = new Date(now).toISOString();
  assert.equal(app.shopifyInDb(), true);
  calls = [];
  now += 10 * 60000;
  assert.equal(app.shopifyInDb(), true);
  assert.deepEqual(calls, []); // no web request between the half-hour checks
  now += 30 * 60000; // it stopped: Apps Script takes over again
  assert.equal(app.shopifyInDb(), false);
  db.last_ok_at = new Date(now).toISOString();
  assert.equal(app.shopifyInDb(), true);
  store.SHOPIFY_ACCESS_TOKEN = 'new';
  assert.equal(app.shopifyInDb(), false); // a new token is handed over at once
  assert.equal(db.token, 'new');
});

test('two Google accounts: one syncs, the other stands by and takes over at the limit', () => {
  const shared = { CALLS_SHEET_ID: 'c', WAREHOUSE_SHEET_ID: 'w', SUPABASE_SECRET_KEY: 'sb_secret_x', SUPABASE_PUBLISHABLE_KEY: 'p', SYNC_EVERY_MIN: '1', LAST_MIGRATION_CHECK: '9' };
  let now = Date.UTC(2026, 11, 22, 18), ids = 0;
  class FakeDate extends Date { constructor(...a) { super(...(a.length ? a : [now])); } static now() { return now; } }
  function account() {
    const a = { own: {}, blocked: false, canOpen: true, fetches: 0, timers: 0 };
    const made = { timeBased: () => made, everyMinutes: () => made, everyHours: () => made, forSpreadsheet: () => made, onChange: () => made, create: () => { a.timers++; } };
    const c = vm.createContext({
      Intl, Date: FakeDate, Object, String, Number, JSON, Math, isFinite, isNaN, Array, console: { log() {}, warn() {}, error() {} },
      PropertiesService: propsService(shared, a.own),
      CacheService: { getScriptCache: () => ({ get: () => null, put() {}, remove() {} }) },
      LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
      ScriptApp: { getProjectTriggers: () => [], deleteTrigger() {}, newTrigger: () => made, getService: () => ({ getUrl: () => '' }) },
      SpreadsheetApp: { openById: () => { if (!a.canOpen) throw new Error('no permission'); return { getName: () => 'x', getSheetByName: () => null, getSheets: () => [] }; } },
      Utilities: { getUuid: () => 'id' + (++ids), sleep() {}, base64EncodeWebSafe: () => 'x', Charset: {} },
      UrlFetchApp: { fetch: () => {
        a.fetches++;
        if (a.blocked) throw new Error('Service invoked too many times for one day: urlfetch.');
        return { getResponseCode: () => 200, getContentText: () => '[]' };
      } },
    });
    vm.runInContext(fs.readFileSync(new URL('../app.js', import.meta.url), 'utf8'), c);
    a.tick = () => { a.fetches = 0; return c.DashboardApp({ projectRef: 'x', accessToken: 't', fetchRepoFile: () => '[]' }).tick(); };
    return a;
  }
  const lead = () => shared.SYNC_LEAD && JSON.parse(shared.SYNC_LEAD).id;
  const first = account(), second = account();
  first.blocked = true;
  first.tick();
  assert.equal(lead(), undefined); // at the limit: it gives the sync up
  second.canOpen = false;
  assert.throws(() => second.tick(), /cannot open the call sheet/);
  assert.equal(second.timers, 0);
  second.canOpen = true;
  assert.equal(typeof second.tick(), 'object'); // the first account's pause does not hold the second one back
  assert.equal(second.timers, 3); // its own timer, and one per main sheet
  assert.equal(lead(), second.own.RUNNER_ID);
  assert.ok(Number(shared.LAST_MIGRATION_CHECK) === now); // database updates right away
  // the first account's limit lifts: it keeps standing by and makes no web request
  first.blocked = false;
  for (let i = 0; i < 60; i++) {
    now += 60000;
    second.tick();
    assert.match(first.tick(), /standing by/);
    assert.equal(first.fetches, 0);
  }
  assert.equal(second.timers, 3);
  // the second one reaches its limit: the first takes over on its next run
  second.blocked = true;
  now += 6 * 60000;
  second.tick();
  now += 60000;
  assert.equal(typeof first.tick(), 'object');
  assert.equal(lead(), first.own.RUNNER_ID);
  assert.match(second.tick(), /standing by/);
  // the first one's timer stops altogether: the second takes over after 15 minutes
  second.blocked = false;
  now += 31 * 60000;
  assert.equal(typeof second.tick(), 'object');
});
