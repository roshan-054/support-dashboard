/**
 * Google Sheets <-> Order Dashboard sync. (order-dashboard-sync)
 *
 * One-time setup (see README "Google Sheets sync"):
 *   1. Create a new Apps Script project at script.google.com (its own project, so updates never touch other scripts).
 *   2. Paste this file as Code.gs and appsscript.json from the repo (Project Settings > Show "appsscript.json").
 *   3. Fill in the two DASH_CONFIG values below (from dashboard Settings) and run setupDashboardSync once.
 * After that the script keeps itself up to date: every hour it installs the latest version published with
 * the dashboard, and admins can ask for an update at once from dashboard Settings. The two values are kept
 * in the script's own properties, so an update never wipes them.
 * The sheet links and tab names are set in the dashboard under Settings (admins only).
 *
 * What it does:
 *  - Every 5 minutes: sends new or changed rows from the master (Shopify) sheet, the call sheet and
 *    the warehouse sheet to the dashboard database. Only changed rows are sent.
 *  - Instantly: when someone edits the call sheet or warehouse sheet, those rows are sent right away.
 *  - Every minute: calls and warehouse updates made in the dashboard are written into the sheets.
 *  - Connected sheets (added by link in the dashboard under Sheets): every 5 minutes their changed rows are
 *    sent, and rows added in the dashboard are written into them every minute. The Google account that runs
 *    this script must be able to open each connected sheet (at least "Viewer"; "Editor" to add rows).
 *
 * No Google key or password is needed anywhere: the script runs as your Google account.
 */

var DASH_CONFIG = {
  DASHBOARD_URL: '',   // "Dashboard URL" from dashboard Settings, e.g. https://abcd.supabase.co/functions/v1
  SYNC_SECRET: '',     // "Sync key" from dashboard Settings
};

/** The two values, from the script properties (saved by setupDashboardSync) or from DASH_CONFIG above. */
function dashConfig_() {
  var props = PropertiesService.getScriptProperties();
  var url = String(DASH_CONFIG.DASHBOARD_URL || '').trim();
  var key = String(DASH_CONFIG.SYNC_SECRET || '').trim();
  if (url && url !== props.getProperty('DASHBOARD_URL')) props.setProperty('DASHBOARD_URL', url);
  if (key && key !== props.getProperty('SYNC_SECRET')) props.setProperty('SYNC_SECRET', key);
  return { url: props.getProperty('DASHBOARD_URL') || '', key: props.getProperty('SYNC_SECRET') || '' };
}

var SHEETS_ = null;   // { orders: {id, tab}, calls: {id, tab}, warehouse: {id, tab}, linked: [{id, sheet, tab, header_row}] } from the dashboard

/** Sheet links from the dashboard's Settings page. Cached for 5 minutes. */
function sheets_() {
  if (SHEETS_) return SHEETS_;
  var cache = CacheService.getScriptCache();
  var hit = cache.get('dashboard_sheets');
  if (hit) return (SHEETS_ = JSON.parse(hit));
  SHEETS_ = api_({ action: 'config' });
  cache.put('dashboard_sheets', JSON.stringify(SHEETS_), 300);
  return SHEETS_;
}
function enabled_(name) {
  var c = sheets_()[name];
  return name === 'orders' ? !!(c.tab) : !!(c.id && c.tab);
}

// A header cell that identifies the header row of each sheet, and the columns sent to the dashboard.
var SOURCES = {
  orders: {
    key: 'Name',
    columns: ['Name', 'Email', 'Financial Status', 'Fulfillment Status', 'Subtotal', 'Shipping', 'Total',
      'Discount Code', 'Discount Amount', 'Created at', 'Lineitem quantity', 'Lineitem name', 'Lineitem price',
      'Lineitem sku', 'Billing Name', 'Billing City', 'Billing Province Name', 'Billing Phone', 'Shipping Name',
      'Shipping City', 'Shipping Zip', 'Shipping Province', 'Shipping Province Name', 'Shipping Phone',
      'Cancelled at', 'Payment Method', 'Vendor', 'Id', 'Tags', 'Source', 'Phone'],
  },
  calls: {
    key: 'Order Id',
    columns: ['S.NO', 'Calling_Date', 'Order Id', 'Customer Name', 'Mobile No.', 'Email Id', 'Platform',
      'Reason to call', 'Call Attempts', 'Customer Response', 'Call Done by', 'Action on Order', 'REMARKS',
      'Ticked ID', 'Status'],
  },
  warehouse: {
    key: 'ORDER ID',
    columns: ['F', 'ORDER ID', 'CS_Order Action_Status', 'QTY', 'Processed_By', 'Order Process Status',
      'Packed By', 'Logistic Partner', 'Remark', 'Shipping Charges', 'Processed Date'],
  },
};

var STATE_TAB = '_dashboard_sync';   // hidden tab in this spreadsheet that remembers what was already sent
var BATCH = 1500;

// ---------------------------------------------------------------------------- setup

function setupDashboardSync() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (['dashboardPushChanges', 'dashboardPull', 'onCallSheetEdit', 'onWarehouseSheetEdit'].indexOf(t.getHandlerFunction()) !== -1) {
      ScriptApp.deleteTrigger(t);
    }
  });
  ScriptApp.newTrigger('dashboardPushChanges').timeBased().everyMinutes(5).create();
  ScriptApp.newTrigger('dashboardPull').timeBased().everyMinutes(1).create();
  CacheService.getScriptCache().remove('dashboard_sheets');
  syncEditTriggers_();
  Logger.log('Triggers created. Running the first full sync now (this can take a few minutes the first time).');
  dashboardPushChanges();
  maybeSelfUpdate_(true);   // checks that self-update works and shows the version in dashboard Settings
}

/** Keeps the instant-edit triggers pointing at the sheets chosen in Settings. */
function syncEditTriggers_() {
  var sh = sheets_();
  var props = PropertiesService.getScriptProperties();
  var want = (sh.calls.id || '') + '|' + (sh.warehouse.id || '');
  if (props.getProperty('edit_trigger_sheets') === want) return;
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (['onCallSheetEdit', 'onWarehouseSheetEdit'].indexOf(t.getHandlerFunction()) !== -1) ScriptApp.deleteTrigger(t);
  });
  if (sh.calls.id) ScriptApp.newTrigger('onCallSheetEdit').forSpreadsheet(sh.calls.id).onEdit().create();
  if (sh.warehouse.id) ScriptApp.newTrigger('onWarehouseSheetEdit').forSpreadsheet(sh.warehouse.id).onEdit().create();
  props.setProperty('edit_trigger_sheets', want);
}

/** Forget what was sent and send every row again on the next run. */
function resetDashboardSync() {
  var ss = stateBook_();
  var st = ss.getSheetByName(STATE_TAB);
  if (st) st.clear();
  ss.getSheets().forEach(function (sh) { if (sh.getName().indexOf('_dashboard_sync_L') === 0) sh.clear(); });
  Logger.log('Reset done. Run dashboardPushChanges to send everything again.');
}

// ---------------------------------------------------------------------------- sheets

function openSource_(name) {
  var c = sheets_()[name];
  if (!c.id) throw new Error('The ' + name + ' sheet link is not set. Paste it in dashboard Settings.');
  var ss = SpreadsheetApp.openById(c.id);
  var sheet = ss.getSheetByName(c.tab);
  if (!sheet) throw new Error('Tab "' + c.tab + '" not found in the ' + name + ' sheet. Check the tab name in dashboard Settings.');
  return sheet;
}

/** Finds the header row (first 10 rows) and the column of each header. */
function headerMap_(sheet, keyHeader) {
  var top = sheet.getRange(1, 1, Math.min(10, sheet.getLastRow()), sheet.getLastColumn()).getValues();
  for (var r = 0; r < top.length; r++) {
    var cols = {};
    top[r].forEach(function (h, c) { h = String(h).trim(); if (h && !(h in cols)) cols[h] = c; });
    if (keyHeader in cols) return { row: r + 1, cols: cols };
  }
  throw new Error('Header "' + keyHeader + '" not found in ' + sheet.getName());
}

function hash_(s) {
  var h = 0x811c9dc5;
  for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = (h * 0x01000193) >>> 0; }
  return ('0000000' + h.toString(16)).slice(-8);
}

/**
 * A small spreadsheet owned by this script that remembers which rows were already sent (one hash per row).
 * Created on the first run; its id is kept in the script properties.
 */
function stateBook_() {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('STATE_SPREADSHEET_ID');
  if (id) { try { return SpreadsheetApp.openById(id); } catch (e) { /* deleted: make a new one */ } }
  var ss = SpreadsheetApp.create('Order Dashboard sync state (do not edit)');
  props.setProperty('STATE_SPREADSHEET_ID', ss.getId());
  return ss;
}

function stateSheet_() {
  var ss = stateBook_();
  var st = ss.getSheetByName(STATE_TAB);
  if (!st) { st = ss.insertSheet(STATE_TAB); st.hideSheet(); }
  return st;
}
var STATE_COL = { orders: 1, calls: 2, warehouse: 3 };

/** Reads a sheet into row objects (only the columns the dashboard uses), each with its sheet row and hash. */
function readSheet_(name) {
  var src = SOURCES[name];
  var sheet = openSource_(name);
  var hm = headerMap_(sheet, src.key);
  var last = sheet.getLastRow();
  var rows = [];
  if (last > hm.row) {
    var values = sheet.getRange(hm.row + 1, 1, last - hm.row, sheet.getLastColumn()).getValues();
    values.forEach(function (v, i) {
      var obj = { _row: hm.row + 1 + i };
      var parts = [];
      src.columns.forEach(function (h) {
        if (!(h in hm.cols)) return;
        var x = v[hm.cols[h]];
        if (x instanceof Date) x = x.toISOString();
        obj[h] = x;
        parts.push(String(x));
      });
      obj._hash = hash_(parts.join('\u0001'));
      rows.push(obj);
    });
  }
  return { rows: rows, lastRow: last };
}

/** Hashes saved after the last successful send, indexed by sheet row. */
function oldHashes_(name) {
  var st = stateSheet_();
  return st.getRange(1, STATE_COL[name], st.getMaxRows(), 1).getValues().map(function (r) { return String(r[0]); });
}

function saveHashes_(name, pairs) {
  if (!pairs.length) return;
  var st = stateSheet_();
  var col = STATE_COL[name];
  var maxRow = pairs.reduce(function (m, p) { return Math.max(m, p[0]); }, 0);
  if (st.getMaxRows() < maxRow) st.insertRowsAfter(st.getMaxRows(), maxRow - st.getMaxRows());
  var cur = st.getRange(1, col, maxRow, 1).getValues();
  pairs.forEach(function (p) { cur[p[0] - 1][0] = p[1]; });
  st.getRange(1, col, maxRow, 1).setValues(cur);
}

// ---------------------------------------------------------------------------- API

function api_(payload) {
  var cfg = dashConfig_();
  if (!cfg.url || !cfg.key) throw new Error('Fill in DASHBOARD_URL and SYNC_SECRET at the top of the script (from dashboard Settings) and run setupDashboardSync.');
  var base = cfg.url.replace(/\/+$/, '').replace(/\/api$/, '');   // tolerate a trailing slash or /api
  var res = UrlFetchApp.fetch(base + '/api/sync', {
    method: 'post',
    contentType: 'application/json',
    headers: { 'x-sync-secret': cfg.key },
    payload: JSON.stringify(payload),
    muteHttpExceptions: true,
  });
  var code = res.getResponseCode();
  var body = res.getContentText();
  if (code !== 200) throw new Error('Dashboard sync failed (' + code + '): ' + body.slice(0, 300));
  return JSON.parse(body);
}

function pushRows_(name, rows, lastRow) {
  if (!rows.length) return 0;
  var hashes = rows.map(function (r) { return [r._row, r._hash]; });
  rows = rows.map(function (r) { var o = {}; for (var k in r) if (k !== '_hash') o[k] = r[k]; return o; });
  var batches = [];
  if (name === 'orders') {
    // Keep each order's line-item rows together in one batch.
    var cur = [];
    rows.forEach(function (r, i) {
      var startsOrder = i === 0 || String(r['Name']) !== String(rows[i - 1]['Name']);
      if (startsOrder && cur.length >= BATCH) { batches.push(cur); cur = []; }
      cur.push(r);
    });
    if (cur.length) batches.push(cur);
  } else {
    for (var i = 0; i < rows.length; i += BATCH) batches.push(rows.slice(i, i + BATCH));
  }
  batches.forEach(function (b, i) {
    var body = { action: 'push', source: name, rows: b };
    if (name === 'calls' && i === batches.length - 1) body.full_row_count = lastRow;
    var out = api_(body);
    Logger.log(name + ' batch ' + (i + 1) + '/' + batches.length + ': ' + JSON.stringify(out));
  });
  saveHashes_(name, hashes);
  return rows.length;
}

// ---------------------------------------------------------------------------- triggers

/** Every 5 minutes: send changed rows from all three sheets. */
function dashboardPushChanges() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) return;
  try {
    syncEditTriggers_();
    ['orders', 'calls', 'warehouse'].forEach(function (name) {
      if (!enabled_(name)) return;
      var r = readSheet_(name);
      var old = oldHashes_(name);
      var changed = r.rows.filter(function (x) { return old[x._row - 1] !== x._hash; });
      if (name === 'orders' && changed.length) {
        // A changed line item means the whole order is re-sent, so its products stay complete.
        var names = {};
        changed.forEach(function (x) { names[String(x['Name'])] = true; });
        changed = r.rows.filter(function (x) { return names[String(x['Name'])]; });
      }
      var n = pushRows_(name, changed, r.lastRow);
      if (n) Logger.log('Sent ' + n + ' ' + name + ' rows');
    });
    pushLinkedSheets_();
  } finally {
    lock.releaseLock();
  }
  maybeSelfUpdate_(false);
}

function pushEdited_(name, e) {
  if (!e || !e.range) return;
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return;   // the 5-minute run will pick it up
  try {
    var first = e.range.getRow(), lastEdited = e.range.getLastRow();
    var res = readSheet_(name);
    var rows = res.rows.filter(function (x) { return x._row >= first && x._row <= lastEdited; });
    pushRows_(name, rows, res.lastRow);
  } catch (err) {
    Logger.log('Instant sync skipped: ' + err);
  } finally {
    lock.releaseLock();
  }
}
function onCallSheetEdit(e) { pushEdited_('calls', e); }
function onWarehouseSheetEdit(e) { pushEdited_('warehouse', e); }

/** Every minute: write dashboard changes into the call and warehouse sheets. */
function dashboardPull() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) return;
  var data = null;
  try {
    data = api_({ action: 'pull' });
    var ack = { action: 'ack', calls: [], warehouse: [], linked: [] };
    if (data.calls.length && enabled_('calls')) ack.calls = writeBack_('calls', data.calls);
    if (data.warehouse.length && enabled_('warehouse')) ack.warehouse = writeBack_('warehouse', data.warehouse);
    if (data.linked && data.linked.length) ack.linked = writeBackLinked_(data.linked);
    if (ack.calls.length || ack.warehouse.length || ack.linked.length) {
      api_(ack);
      Logger.log('Wrote ' + ack.calls.length + ' calls, ' + ack.warehouse.length + ' warehouse updates and ' + ack.linked.length + ' connected-sheet rows to the sheets');
    }
  } finally {
    lock.releaseLock();
  }
  if (data && data.update_script) maybeSelfUpdate_(true);
}

/** Updates existing rows in place, appends new ones. Returns acks with the sheet row of each item. */
function writeBack_(name, items) {
  var sheet = openSource_(name);
  var hm = headerMap_(sheet, SOURCES[name].key);
  var width = sheet.getLastColumn();
  var acks = [];
  var nextSno = null;
  if (name === 'calls' && 'S.NO' in hm.cols && sheet.getLastRow() > hm.row) {
    var snos = sheet.getRange(hm.row + 1, hm.cols['S.NO'] + 1, sheet.getLastRow() - hm.row, 1).getValues();
    nextSno = snos.reduce(function (m, v) { var n = Number(v[0]); return isFinite(n) && n > m ? n : m; }, 0) + 1;
  }
  items.forEach(function (it) {
    var row = it.sheet_row;
    if (row) {
      var range = sheet.getRange(row, 1, 1, width);
      var vals = range.getValues()[0];
      Object.keys(it.values).forEach(function (h) { if (h in hm.cols) vals[hm.cols[h]] = it.values[h]; });
      range.setValues([vals]);
    } else {
      var vals2 = new Array(width).fill('');
      Object.keys(it.values).forEach(function (h) { if (h in hm.cols) vals2[hm.cols[h]] = it.values[h]; });
      if (nextSno !== null) vals2[hm.cols['S.NO']] = nextSno++;
      row = sheet.getLastRow() + 1;
      sheet.getRange(row, 1, 1, width).setValues([vals2]);
    }
    acks.push(name === 'calls'
      ? { id: it.id, sheet_row: row, updated_at: it.updated_at }
      : { order_no: it.order_no, sheet_row: row, updated_at: it.updated_at });
  });
  return acks;
}

// ---------------------------------------------------------------------------- connected sheets

/** Connected sheet settings from the dashboard, by id. */
function linkedConfig_(id) {
  var list = sheets_().linked || [];
  for (var i = 0; i < list.length; i++) if (String(list[i].id) === String(id)) return list[i];
  return null;
}

function openLinked_(c) {
  var sheet = SpreadsheetApp.openById(c.sheet).getSheetByName(c.tab);
  if (!sheet) throw new Error('Tab "' + c.tab + '" not found. Check the tab name in the dashboard.');
  return sheet;
}

/** Header row: the one set in the dashboard, or the first of the top 10 rows with 2+ filled cells. */
function linkedHeaders_(sheet, c) {
  var width = Math.max(1, sheet.getLastColumn());
  var top = sheet.getRange(1, 1, Math.max(1, Math.min(10, sheet.getLastRow())), width).getDisplayValues();
  var r = c.header_row ? c.header_row - 1 : -1;
  if (r < 0) {
    for (var i = 0; i < top.length; i++) {
      if (top[i].filter(function (x) { return String(x).trim() !== ''; }).length >= 2) { r = i; break; }
    }
    if (r < 0) r = 0;
  }
  var row = r < top.length ? top[r] : sheet.getRange(r + 1, 1, 1, width).getDisplayValues()[0];
  var seen = {};
  var headers = row.map(function (h, col) {
    h = String(h).replace(/\s+/g, ' ').trim() || ('Column ' + columnLetter_(col + 1));
    if (seen[h]) { seen[h]++; h = h + ' (' + seen[h] + ')'; } else seen[h] = 1;
    return h;
  });
  return { row: r + 1, headers: headers };
}

function columnLetter_(n) {
  var s = '';
  while (n > 0) { var m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); }
  return s;
}

function linkedStateSheet_(id) {
  var ss = stateBook_();
  var name = '_dashboard_sync_L' + id;
  var st = ss.getSheetByName(name);
  if (!st) { st = ss.insertSheet(name); st.hideSheet(); }
  return st;
}

/** Sends the changed rows of every connected sheet. A sheet that fails does not stop the others. */
function pushLinkedSheets_() {
  (sheets_().linked || []).forEach(function (c) {
    try {
      var n = pushLinked_(c);
      if (n) Logger.log('Connected sheet ' + c.id + ': sent ' + n + ' rows');
    } catch (err) {
      Logger.log('Connected sheet ' + c.id + ' skipped: ' + err);
      try { api_({ action: 'linked_error', linked_id: c.id, error: String(err.message || err) }); } catch (e2) { /* ignore */ }
    }
  });
}

function pushLinked_(c) {
  var sheet = openLinked_(c);
  var h = linkedHeaders_(sheet, c);
  var last = sheet.getLastRow();
  var sig = hash_(h.headers.join('\u0001'));
  var st = linkedStateSheet_(c.id);
  // The link, tab or header row changed in the dashboard: forget what was sent and read the sheet again.
  var props = PropertiesService.getScriptProperties();
  if ((c.epoch || '') !== (props.getProperty('linked_epoch_' + c.id) || '')) {
    st.clear();
    props.setProperty('linked_epoch_' + c.id, c.epoch || '');
  }
  var old = st.getRange(1, 1, st.getMaxRows(), 1).getValues().map(function (r) { return String(r[0]); });
  var rows = [], hashes = [];
  if (last > h.row) {
    var values = sheet.getRange(h.row + 1, 1, last - h.row, h.headers.length).getDisplayValues();
    values.forEach(function (v, i) {
      var rowNo = h.row + 1 + i;
      var hh = hash_(sig + '\u0002' + v.join('\u0001'));
      if (old[rowNo - 1] === hh) return;
      var filled = v.some(function (x) { return String(x).trim() !== ''; });
      var obj = null;
      if (filled) { obj = {}; h.headers.forEach(function (name, col) { obj[name] = v[col]; }); }
      rows.push({ _row: rowNo, values: obj });
      hashes.push([rowNo, hh]);
    });
  }
  // Always report the size so rows deleted at the end of the sheet are removed in the dashboard.
  if (!rows.length) {
    api_({ action: 'push_linked', linked_id: c.id, header_row: h.row, headers: h.headers, rows: [], full_row_count: last });
    return 0;
  }
  for (var i = 0; i < rows.length; i += 1000) {
    var body = { action: 'push_linked', linked_id: c.id, header_row: h.row, headers: h.headers, rows: rows.slice(i, i + 1000) };
    if (i + 1000 >= rows.length) body.full_row_count = last;
    api_(body);
  }
  // Save hashes only after every batch went through.
  var maxRow = hashes.reduce(function (m, p) { return Math.max(m, p[0]); }, 0);
  if (st.getMaxRows() < maxRow) st.insertRowsAfter(st.getMaxRows(), maxRow - st.getMaxRows());
  var cur = st.getRange(1, 1, maxRow, 1).getValues();
  hashes.forEach(function (p) { cur[p[0] - 1][0] = p[1]; });
  st.getRange(1, 1, maxRow, 1).setValues(cur);
  return rows.length;
}

/** Appends rows added in the dashboard to their connected sheets. Returns acks with the sheet row of each. */
function writeBackLinked_(items) {
  var acks = [];
  var byId = {};
  items.forEach(function (it) { (byId[it.linked_id] = byId[it.linked_id] || []).push(it); });
  Object.keys(byId).forEach(function (id) {
    var c = linkedConfig_(id);
    if (!c) return;
    try {
      var sheet = openLinked_(c);
      var h = linkedHeaders_(sheet, c);
      byId[id].forEach(function (it) {
        var vals = h.headers.map(function (name) { return name in it.values ? it.values[name] : ''; });
        var row = it.sheet_row;
        if (row) {
          var range = sheet.getRange(row, 1, 1, h.headers.length);
          var cur = range.getValues()[0];
          h.headers.forEach(function (name, col) { if (name in it.values) cur[col] = it.values[name]; });
          range.setValues([cur]);
        } else {
          row = Math.max(sheet.getLastRow(), h.row) + 1;
          sheet.getRange(row, 1, 1, h.headers.length).setValues([vals]);
        }
        acks.push({ id: it.id, sheet_row: row, updated_at: it.updated_at });
      });
    } catch (err) {
      Logger.log('Could not write to connected sheet ' + id + ': ' + err);
      try { api_({ action: 'linked_error', linked_id: Number(id), error: 'Could not add rows: ' + String(err.message || err) }); } catch (e2) { /* ignore */ }
    }
  });
  return acks;
}

// ---------------------------------------------------------------------------- self-update (like VMS)
// Downloads the latest DashboardSync.gs published with the dashboard (GitHub Pages) and writes it into this
// Apps Script project with the Apps Script API. Runs at most once an hour on its own, and at once when an admin
// clicks "Update sync script now" in dashboard Settings. Only this file is replaced; other files stay.
// Needs, once: "Google Apps Script API" turned on at https://script.google.com/home/usersettings and the
// appsscript.json from the repo (it adds the script.projects permission).

var SELF_UPDATE_MARK = 'order-dashboard-sync';   // the downloaded file must contain this to be installed

function sourceSha_(text) {
  var norm = String(text || '').replace(/\r\n/g, '\n').replace(/[ \t]+$/gm, '').replace(/\s+$/, '');
  // The two settings lines differ between copies, so they are left out of the comparison.
  norm = norm.replace(/^\s*(DASHBOARD_URL|SYNC_SECRET):.*$/gm, '');
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, norm, Utilities.Charset.UTF_8);
  return bytes.map(function (b) { return ('0' + (b & 255).toString(16)).slice(-2); }).join('').slice(0, 12);
}

function scriptApi_(method, path, body) {
  var opts = { method: method, muteHttpExceptions: true, headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() } };
  if (body !== undefined) { opts.contentType = 'application/json'; opts.payload = JSON.stringify(body); }
  var r = UrlFetchApp.fetch('https://script.googleapis.com/v1/projects/' + path, opts);
  var data = {};
  try { data = JSON.parse(r.getContentText() || '{}'); } catch (e) { /* not JSON */ }
  if (r.getResponseCode() >= 300) {
    var msg = (data.error && data.error.message) || ('HTTP ' + r.getResponseCode());
    if (/not been used|disabled|not enabled/i.test(msg)) msg = 'Turn on "Google Apps Script API" at script.google.com/home/usersettings, then try again. (' + msg + ')';
    else if (r.getResponseCode() === 403 || /scope|permission/i.test(msg)) msg = 'The script needs permission to update itself: use the appsscript.json from the repo and run setupDashboardSync once. (' + msg + ')';
    throw new Error(msg);
  }
  return data;
}

/** Run from the editor to update right now. */
function updateDashboardSync() { maybeSelfUpdate_(true); }

function maybeSelfUpdate_(force) {
  var cache = CacheService.getScriptCache();
  if (!force && cache.get('self_update_checked')) return;
  cache.put('self_update_checked', '1', 3600);
  var report = { action: 'script_status', handled_request: !!force };
  try {
    var url = sheets_().script_url;
    if (!url) throw new Error('The dashboard did not say where the latest script is published.');
    var res = UrlFetchApp.fetch(url + '?t=' + Date.now(), { muteHttpExceptions: true });
    if (res.getResponseCode() !== 200) throw new Error('Could not download the latest script (HTTP ' + res.getResponseCode() + ').');
    var code = res.getContentText();
    if (code.indexOf(SELF_UPDATE_MARK) === -1 || code.indexOf('function dashboardPushChanges') === -1) throw new Error('The published script does not look complete, so nothing was changed.');
    var latest = sourceSha_(code);
    var content = scriptApi_('GET', ScriptApp.getScriptId() + '/content');
    var files = content.files || [];
    var mine = null;
    files.forEach(function (f) { if (f.type === 'SERVER_JS' && String(f.source).indexOf('function dashboardPushChanges') !== -1) mine = f; });
    if (!mine) throw new Error('Could not find this script file in the project.');
    report.version = sourceSha_(mine.source);
    if (report.version === latest) {
      report.message = 'Up to date.';
    } else {
      var updated = files.map(function (f) { return { name: f.name, type: f.type, source: f === mine ? code : f.source }; });
      scriptApi_('PUT', ScriptApp.getScriptId() + '/content', { files: updated });
      report.updated = true;
      report.previous = report.version;
      report.version = latest;
      report.message = 'Updated from ' + report.previous + ' to ' + latest + '.';
      CacheService.getScriptCache().remove('dashboard_sheets');
    }
  } catch (err) {
    report.error = String(err && err.message ? err.message : err);
  }
  Logger.log('Self-update: ' + JSON.stringify(report));
  try { api_(report); } catch (e) { /* the status is informational */ }
}
