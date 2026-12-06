import test from 'node:test';
import assert from 'node:assert/strict';
import { Book, Sheet, load } from './gas-mock.mjs';

const ORDERS = 'ORD' + 'a'.repeat(30), CALLS = 'CAL' + 'b'.repeat(30), WH = 'WHS' + 'c'.repeat(30), EXTRA = 'EXT' + 'd'.repeat(30);
const today = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
const link = (id) => `https://docs.google.com/spreadsheets/d/${id}/edit#gid=0`;

function world() {
  const w = load();
  w.books.set(ORDERS, new Book(ORDERS, [new Sheet('Orders', [
    ['Name', 'Email', 'Financial Status', 'Created at', 'Total', 'Lineitem name', 'Lineitem quantity', 'Shipping Phone', 'Shipping Name', 'Payment Method', 'Cancelled at', 'Shipping City'],
    ['#1001', 'a@x.in', 'pending', `${today} 10:00:00 +0530`, 999, 'Kurta', 1, '+91 98765 43210', 'RAVI KUMAR', 'Cash on Delivery (COD)', '', 'Delhi'],
    ['#1001', '', '', '', '', 'Dupatta', 1, '', '', '', '', ''],
    ['#1002', 'b@x.in', 'paid', `${today} 11:00:00 +0530`, 1499, 'Saree', 1, '9876500000', 'Meena', 'Razorpay', '', 'Pune'],
    ['#1003', 'c@x.in', 'pending', `${today} 12:00:00 +0530`, 500, 'Shirt', 1, '9000000001', 'Asha', 'COD', `${today} 13:00:00 +0530`, 'Agra'],
  ])]));
  w.books.set(CALLS, new Book(CALLS, [new Sheet('Order_confirmation_call', [
    ['Support calls'],
    ['S.NO', 'Calling_Date', 'Order Id', 'Customer Name', 'Mobile No.', 'Email Id', 'Platform', 'Reason to call', 'Call Attempts', 'Customer Response', 'Call Done by', 'Action on Order', 'REMARKS', 'Ticked ID', 'Status'],
  ])]));
  w.books.set(WH, new Book(WH, [new Sheet('Website', [
    ['F', 'ORDER ID', 'CS_Order Action_Status', 'QTY', 'Processed_By', 'Order Process Status', 'Packed By', 'Logistic Partner', 'Remark', 'Shipping Charges', 'Processed Date'],
  ])]));
  w.books.set(EXTRA, new Book(EXTRA, [new Sheet('Returns', [
    ['Date', 'Order No', 'Phone', 'Reason'],
    ['05-Dec-26', '#1001', '9876543210', 'Size'],
  ])]));
  return w;
}

function signedIn() {
  const w = world();
  w.ctx.setup();
  assert.equal(w.post({ action: 'status' }).firstRun, true);
  assert.match(w.post({ action: 'login', email: 'deepak@example.com', password: 'short' }).error, /8 characters/);
  const r = w.post({ action: 'login', email: 'Deepak@Example.com', password: 'longpassword' });
  assert.ok(r.token, JSON.stringify(r));
  const call = (action, b = {}) => w.post({ action, token: r.token, ...b });
  return { ...w, call, token: r.token };
}

test('setup makes the data sheet and the sync trigger; first sign-in becomes admin', () => {
  const w = signedIn();
  assert.ok(w.props.get('DATA_SPREADSHEET_ID'));
  assert.ok(w.props.get('SESSION_SECRET'));
  assert.equal(w.triggers.length, 1);
  w.ctx.setup();
  w.call('settings');
  assert.equal(w.triggers.length, 1, 'setup can be run again safely');
  assert.match(w.post({ action: 'setup', email: 'x@y.in', password: 'longpassword' }).error, /already exists/);
  assert.match(w.post({ action: 'login', email: 'x@y.in', password: 'longpassword' }).error, /Wrong email/);
});

test('login, bad token, roles', () => {
  const w = signedIn();
  assert.match(w.post({ action: 'login', email: 'deepak@example.com', password: 'nope' }).error, /Wrong/);
  const ok = w.post({ action: 'login', email: 'DEEPAK@example.com', password: 'longpassword' });
  assert.equal(ok.user.role, 'admin');
  assert.equal(w.post({ action: 'me', token: w.token + 'x' }).signIn, true);
  assert.equal(w.post({ action: 'me' }).signIn, true);
  assert.match(w.call('addUser', { name: 'Bhoomi', email: 'bhoomi@example.com', password: 'longpassword', role: 'caller' }).message, /Added/);
  assert.match(w.call('addUser', { name: 'B2', email: 'bhoomi@example.com', password: 'longpassword', role: 'caller' }).error, /already has an account/);
  const b = w.post({ action: 'login', email: 'bhoomi@example.com', password: 'longpassword' });
  assert.match(w.post({ action: 'settings', token: b.token }).error, /access/);
  const s = w.call('settings');
  assert.equal(s.users.length, 2);
  assert.ok(!JSON.stringify(s).includes('hmac:'), 'no password hashes leave the server');
  // switching a user off signs them out
  w.call('updateUser', { id: 2, name: 'Bhoomi', role: 'caller' });
  assert.equal(w.post({ action: 'me', token: b.token }).signIn, true);
});

test('overview, call logging with duplicate checks, warehouse rules, search, export', () => {
  const w = signedIn();
  assert.match(w.call('overview').error, /master/);
  assert.match(w.call('saveSheets', { orders_url: 'nope', orders_tab: 'Orders' }).error, /not a Google Sheets link/);
  w.call('saveSheets', { orders_url: link(ORDERS), orders_tab: 'Orders', calls_url: link(CALLS), calls_tab: 'Order_confirmation_call', warehouse_url: link(WH), warehouse_tab: 'Website' });
  const o = w.call('overview');
  assert.equal(o.error, undefined, o.error);
  assert.equal(o.summary.kpis.total_orders, 3);
  assert.equal(o.summary.kpis.cod, 2);

  const q = w.call('calls');
  assert.ok(q.rows.some((r) => r.order_no === '#1001'));
  const first = w.call('logCall', { order_no: '1001', outcome: CALLS_OK(q), response_type: 'Confirmed', attempt: 1 });
  assert.match(first.message, /row 3/, JSON.stringify(first));
  const callRow = w.books.get(CALLS).sheets[0].data[2];
  assert.equal(callRow[2], '#1001');
  assert.equal(callRow[4], '9876543210');
  assert.equal(callRow[10], 'Deepak');
  assert.match(w.call('logCall', { order_no: '#1001', outcome: CALLS_OK(q), response_type: 'Confirmed', attempt: 1 }).error, /already logged/);
  assert.match(w.call('logCall', { order_no: '#1001', outcome: CALLS_OK(q), response_type: 'Confirmed' }).error, /already marked/);
  assert.match(w.call('logCall', { order_no: '#9999', outcome: CALLS_OK(q), response_type: 'Confirmed' }).error, /not in the order list/);

  assert.match(w.call('updateWarehouse', { order_no: '#1003', status: 'Packed' }).error, /cancelled/);
  assert.match(w.call('updateWarehouse', { order_no: '#1001', status: 'Packed', courier: 'Delhivery' }).message, /row 2/);
  assert.match(w.call('updateWarehouse', { order_no: '#1001', status: 'Packed' }).message, /row 2/, 'updates the same row, no duplicate');
  assert.equal(w.books.get(WH).sheets[0].getLastRow(), 2);

  const f = w.call('findOrder', { q: '98765 43210' });
  assert.equal(f.matches.length, 1);
  assert.equal(f.matches[0].customer_name, 'Ravi Kumar');
  assert.equal(f.log.length, 3);
  const file = w.call('exportOverview').file;
  assert.match(file.name, /\.csv$/);
  assert.ok(file.text.includes('#1001'));
});
const CALLS_OK = (q) => q.actions.find((a) => /^processed/i.test(a)) ?? q.actions[0];

test('connected sheets: add by link, map columns, add rows without duplicates, download', () => {
  const w = signedIn();
  w.call('saveSheets', { orders_url: link(ORDERS), orders_tab: 'Orders', calls_url: link(CALLS), calls_tab: 'Order_confirmation_call', warehouse_url: link(WH), warehouse_tab: 'Website' });
  assert.match(w.call('sheetAdd', { url: 'hello', tab: 'x' }).error, /Google Sheets link/);
  assert.match(w.call('sheetAdd', { url: link(EXTRA), tab: 'Nope' }).error, /Returns/);
  const a = w.call('sheetAdd', { url: link(EXTRA), tab: 'Returns', name: 'Returns' });
  assert.equal(a.id, 1);
  assert.match(w.call('sheetAdd', { url: link(EXTRA), tab: 'Returns' }).error, /already connected/);
  const setup = w.call('sheetSetup', { id: 1 });
  assert.equal(setup.error, undefined, setup.error);
  const save = w.call('sheetSave', { id: 1, map_order_no: 'Order No', map_phone: 'Phone', map_date: 'Date', unique_by: 'order_no', entry: 'on', active: 'on', show_Date: 'on', 'show_Order No': 'on', show_Reason: 'on' });
  assert.equal(save.error, undefined, save.error);
  const v = w.call('sheet', { id: 1 });
  assert.equal(v.error, undefined, v.error);
  assert.match(w.call('sheetAddRow', { id: 1, 'f_Order No': '1001', f_Phone: '+91 98765 43210', f_Reason: 'Size' }).error, /already|repeat|duplicate/i);
  const add = w.call('sheetAddRow', { id: 1, 'f_Order No': '1002', f_Phone: '98765 00000', f_Date: today, f_Reason: 'Colour' });
  assert.equal(add.error, undefined, add.error);
  const last = w.books.get(EXTRA).sheets[0].data[2];
  assert.equal(last[1], '#1002');
  assert.equal(last[2], '9876500000');
  assert.match(last[0], /^\d{2}-[A-Z][a-z]{2}-\d{2}$/);
  assert.ok(w.call('sheetExport', { id: 1 }).file.text.includes('#1002'));
  w.ctx.refreshData();
  const copy = w.books.get(w.props.get('DATA_SPREADSHEET_ID')).getSheetByName('Returns (live copy)');
  assert.equal(copy.data[0][0], 'Order (clean)');
  assert.equal(copy.data[2][0], '#1002');
  assert.equal(w.call('settings').syncStatus.Returns.rows, 2);
  const iss = w.call('issues');
  assert.equal(iss.error, undefined, iss.error);
});

test('doGet health check and unknown action', () => {
  const w = world();
  assert.equal(JSON.parse(w.ctx.doGet().text).ok, true);
  assert.match(w.post({ action: 'dropTables' }).error, /Unknown/);
});

test('big order sheets: model is cached in pieces and cleared on save', () => {
  const w = signedIn();
  const sh = w.books.get(ORDERS).sheets[0];
  for (let i = 0; i < 3000; i++) sh.data.push([`#OD-${5000 + i}`, `c${i}@x.in`, 'pending', `${today} 09:00:00 +0530`, 500, 'Item', 1, `98${String(10000000 + i)}`, 'Some Name', 'COD', '', 'Delhi']);
  w.call('saveSheets', { orders_url: link(ORDERS), orders_tab: 'Orders', calls_url: link(CALLS), calls_tab: 'Order_confirmation_call', warehouse_url: link(WH), warehouse_tab: 'Website' });
  let reads = 0;
  const orig = sh.getRange.bind(sh);
  sh.getRange = (...a) => { reads++; return orig(...a); };
  assert.equal(w.call('overview').summary.kpis.total_orders, 3003);
  const first = reads;
  assert.ok([...w.cache.keys()].some((k) => k.includes(':big:model:1')), 'stored in several pieces');
  assert.equal(w.call('calls', { params: { range: 'today' } }).count > 3000, true);
  assert.equal(reads, first, 'second page reused the cached sheets');
  w.call('logCall', { order_no: '#OD-5000', outcome: 'Under Review', response_type: 'Other', response: 'busy', attempt: 1 });
  const q = w.call('calls', { params: { range: 'today', tab: 'Under Review' } });
  assert.deepEqual(q.rows.map((r) => r.order_no), ['#OD-5000'], 'the new call shows at once');
  assert.equal(reads, first, '...without reading the master sheet again');
  w.cache.clear();
  assert.equal(w.call('calls', { params: { range: 'today', tab: 'Under Review' } }).count, 1, 'read back from the copy in the data sheet');
  assert.equal(reads, first);
  const data = w.books.get(w.props.get('DATA_SPREADSHEET_ID'));
  assert.ok(data.getSheetByName('_snapshot').hidden);
  assert.equal(data.getSheetByName('Orders (live copy)').getLastRow(), 3004);
  // a new Shopify order appears after the 10-minute refresh (or Refresh now)
  sh.data.push(['#OD-9999', 'n@x.in', 'paid', `${today} 15:00:00 +0530`, 100, 'Item', 1, '9811111111', 'New Person', 'Razorpay', '', 'Delhi']);
  assert.equal(w.call('overview').summary.kpis.total_orders, 3003);
  w.ctx.refreshData();
  assert.equal(w.call('overview').summary.kpis.total_orders, 3004);
  assert.ok(w.call('overview').dataAt);
  assert.match(w.call('syncNow').message, /synced/i);
  assert.deepEqual(w.triggers.map((x) => x.getHandlerFunction()).sort(), ['refreshData']);
  assert.equal(w.triggers.find((x) => x.getHandlerFunction() === 'refreshData').every, 5, 'every 5 minutes by default');
  assert.match(w.call('saveSync', { on: 'on', minutes: '1' }).message, /every 1 minute/);
  assert.equal(w.triggers.filter((x) => x.getHandlerFunction() === 'refreshData').length, 1);
  assert.equal(w.triggers.find((x) => x.getHandlerFunction() === 'refreshData').every, 1);
  w.call('saveSync', { minutes: '5' });
  assert.equal(w.triggers.filter((x) => x.getHandlerFunction() === 'refreshData').length, 0, 'switched off');
  for (const t of ['Calls (live copy)', 'Warehouse (live copy)', 'Orders (live copy)']) assert.ok(data.getSheetByName(t), t);
  const st = w.call('settings').syncStatus;
  assert.equal(st.Orders.rows, 3004);
  assert.equal(st.Orders.error, '');
});

test('app name, logo and favicon', () => {
  const w = signedIn();
  assert.equal(w.post({ action: 'branding' }).name, 'Order Dashboard');
  const png = 'data:image/png;base64,iVBORw0KGgo=';
  assert.match(w.call('saveBranding', { name: 'Paraayan Ops', logo: png }).message, /Saved/);
  const b = w.post({ action: 'status' }).branding;
  assert.equal(b.name, 'Paraayan Ops');
  assert.equal(b.logo, png);
  assert.match(w.call('saveBranding', { name: 'X', favicon: 'data:text/html;base64,PHNjcmlwdD4=' }).error, /PNG/);
  w.call('saveBranding', { name: 'Paraayan Ops', clear_logo: 'on' });
  assert.equal(w.post({ action: 'branding' }).logo, '');
});

test('loader: downloads the app once, caches it, keeps a backup, updates on request', () => {
  const w = signedIn();
  assert.equal(w.fetches(), 1);
  assert.ok(w.props.get('APP_SHA'));
  assert.ok(Number(w.props.get('APP_BACKUP_N')) > 5);
  const st = w.call('settings').backend;
  assert.equal(st.sha, w.props.get('APP_SHA'));
  assert.match(w.call('updateBackend').message, /next page/);
  assert.equal(w.cache.get('app:n'), undefined);
});
