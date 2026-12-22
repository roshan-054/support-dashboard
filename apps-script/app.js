// order-dashboard-app
// Support dashboard: everything that runs in Google Apps Script. Downloaded and run by apps-script/Code.gs
// (the loader pasted once into Apps Script), so changes pushed to GitHub reach the script by themselves.
//
//  - On a schedule (every 10 minutes unless changed in Settings > Data sync): database updates (supabase/migrations), sheet sync, Shopify order sync.
//  - Web app (doPost): admin actions from the dashboard Settings page: Shopify token, sheet links,
//    users, sync now, apply database updates, run SQL. Every call is checked against the signed-in
//    person's Supabase login and their role in the staff table.
//
// Secrets stay in this Apps Script project (Script properties): the Supabase access token and secret key,
// and the Shopify token. None of them is in GitHub or in the website.

var SOURCES = [
  {
    table: 'cs_calls', sheetProp: 'CALLS_SHEET_ID', tab: 'Order_confirmation_call', headerRow: 2,
    columns: {
      calling_date: 'Calling_Date', order_raw: 'Order Id', platform: 'Platform', reason: 'Reason to call',
      call_attempt: 'Call Attempts', customer_response: 'Customer Response', call_done_by: 'Call Done by',
      action: 'Action on Order', remarks: 'REMARKS', ticket_id: 'Ticked ID', status: 'Status'
    },
    dates: ['calling_date'], numbers: [], required: ['order_raw', 'calling_date']
  },
  {
    table: 'wh_orders', sheetProp: 'WAREHOUSE_SHEET_ID', tab: 'Website', headerRow: 1,
    columns: {
      order_date: 'Order_Date', order_raw: 'ORDER ID', cs_action_status: 'CS_Order Action_Status', qty: 'QTY',
      processed_by: 'Processed_By', process_status: 'Order Process Status', packed_by: 'Packed By',
      logistic_partner: 'Logistic Partner', remark: 'Remark', shipping_charges: 'Shipping Charges',
      processed_date: 'Processed Date'
    },
    dates: ['order_date', 'processed_date'], numbers: ['qty', 'shipping_charges'], required: ['order_raw']
  },
  {
    table: 'rto_calls', sheetProp: 'CALLS_SHEET_ID', tab: 'RTO Calls', headerRow: 2,
    columns: {
      rto_date: 'Date', platform: 'Platform', calling_date: 'Calling Date', order_raw: 'Order id', reason: 'Reason',
      rto_status: 'RTO Status', previous_calling_status: 'Previous Calling Status',
      current_status: 'Current Status', cod_prepaid: 'COD/ Prepaid'
    },
    dates: ['rto_date', 'calling_date'], numbers: [], required: ['order_raw']
  }
];

var TIME_ZONE = 'Asia/Kolkata';
var CHUNK = 1000;
var SHOPIFY_API_VERSION = '2026-10';
var SHOPIFY_FIRST_SYNC_FROM = '2026-01-01T00:00:00+05:30';
var COD_PATTERN = /cash\s*on\s*delivery|\bcod\b/i;

// ---------------------------------------------------------------------------------------------
// Pure helpers (tested in apps-script/test, no Google services)
// ---------------------------------------------------------------------------------------------

function normHeader(h) {
  return String(h == null ? '' : h).toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** "https://docs.google.com/spreadsheets/d/<id>/edit#gid=0" or a bare id -> id */
function sheetIdFromLink(s) {
  s = String(s || '').trim();
  var m = s.match(/\/d\/([a-zA-Z0-9_-]{20,})/);
  if (m) return m[1];
  return /^[a-zA-Z0-9_-]{20,}$/.test(s) ? s : '';
}

/** "My AiSensy log" -> "my_aisensy_log" (the name an extra sheet is stored under). */
function sourceSlug(name) {
  return String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
}

/** "#OD-11409", "OD-11409", 11409 -> "11409" (same rule as SQL order_key()). */
function orderKeyOf(v) {
  var s = String(v == null ? '' : v).trim().toUpperCase();
  if (!s) return null;
  var m = s.match(/(\d+)\s*$/);
  return m ? m[1] : s;
}

/** An extra sheet tab -> rows of {row_num, data, order_key}. Columns are kept as they are named in the sheet. */
var PERSONAL_COLUMN = /(customer|client|buyer)?\s*(name|mobile|phone|contact|e-?mail|address|pin\s*code|pincode)/i;

function buildExtraRows(values, headerRow, tz, includePersonal) {
  var header = (values[headerRow - 1] || []).map(function (h) {
    h = String(h == null ? '' : h).replace(/\s+/g, ' ').trim();
    // customer details stay in the sheet unless asked for
    return !includePersonal && PERSONAL_COLUMN.test(h) && !/order|product|sku|item|courier|logistic/i.test(h) ? '' : h;
  });
  var orderCol = -1;
  header.forEach(function (h, i) { if (orderCol < 0 && /^order\s*(id|no|number|#)?$/i.test(h)) orderCol = i; });
  var rows = [];
  for (var r = headerRow; r < values.length; r++) {
    var data = {}, any = false;
    header.forEach(function (h, i) {
      if (!h) return;
      var t = toText(values[r][i], tz);
      if (t !== null) { data[h] = t; any = true; }
    });
    if (!any) continue;
    rows.push({ row_num: r + 1, data: data, order_key: orderCol >= 0 ? orderKeyOf(values[r][orderCol]) : null });
  }
  return { header: header.filter(Boolean), rows: rows };
}

/** Sheet values (2D array, as from getValues) -> rows for Supabase, keyed by sheet row number. */
function buildRows(values, src, tz, today) {
  var header = values[src.headerRow - 1] || [];
  var index = {};
  header.forEach(function (h, i) {
    var k = normHeader(h);
    if (k && index[k] === undefined) index[k] = i;
  });
  var colIdx = {};
  Object.keys(src.columns).forEach(function (field) {
    var i = index[normHeader(src.columns[field])];
    if (i === undefined) throw new Error('Column "' + src.columns[field] + '" not found in ' + src.tab);
    colIdx[field] = i;
  });

  var out = [];
  for (var r = src.headerRow; r < values.length; r++) {
    var line = values[r];
    var row = { row_num: r + 1 };
    var filled = 0;
    Object.keys(colIdx).forEach(function (field) {
      var v = line[colIdx[field]];
      if (src.dates.indexOf(field) >= 0) v = toIsoDate(v, tz, today);
      else if (src.numbers.indexOf(field) >= 0) v = toNumber(v);
      else v = toText(v, tz);
      row[field] = v;
      if (v !== null) filled++;
    });
    if (!filled) continue;
    var ok = src.required.some(function (f) { return row[f] !== null; });
    if (ok) out.push(row);
  }
  return out;
}

function toText(v, tz) {
  if (v === null || v === undefined) return null;
  if (Object.prototype.toString.call(v) === '[object Date]') return isNaN(v) ? null : formatDate(v, tz);
  var s = String(v).replace(/\s+/g, ' ').trim();
  return s === '' ? null : s;
}

function toNumber(v) {
  if (typeof v === 'number') return isFinite(v) ? v : null;
  var s = String(v == null ? '' : v).replace(/[,₹\s]/g, '');
  if (!/^-?\d+(\.\d+)?$/.test(s)) return null;
  return Number(s);
}

var MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };

function monthNo(word) { return MONTHS[word.slice(0, 4)] || MONTHS[word.slice(0, 3)] || 0; }
function pad2(n) { return (n < 10 ? '0' : '') + n; }

/**
 * Sheet date -> "YYYY-MM-DD" or null. Handles real date cells and typed text such as
 * 9-Dec-2026, 2-Jan-26, 29 Sept 2026, 05-10-26 / 05/10/2026 (day first), 2026-12-09, and 07-Apr (no year:
 * this year, or last year if that would be in the future).
 */
function toIsoDate(v, tz, today) {
  if (v === null || v === undefined || v === '') return null;
  if (Object.prototype.toString.call(v) === '[object Date]') return isNaN(v) ? null : formatDate(v, tz);
  if (typeof v === 'number') {
    if (v > 20000 && v < 80000) return formatDate(new Date(Math.round((v - 25569) * 86400000)), 'UTC');
    return null;
  }
  var s = String(v).trim().toLowerCase().replace(/(\d)(st|nd|rd|th)\b/g, '$1');
  var m, d, mo, y;
  if ((m = s.match(/^(\d{4})[-\/.](\d{1,2})[-\/.](\d{1,2})/))) { y = +m[1]; mo = +m[2]; d = +m[3]; }
  else if ((m = s.match(/^(\d{1,2})[-\/. ]+([a-z]{3,9})\.?(?:[-\/., ]+(\d{2,4}))?$/))) {
    d = +m[1]; mo = monthNo(m[2]); y = m[3] ? +m[3] : null;
  }
  else if ((m = s.match(/^([a-z]{3,9})\.?[-\/ ]+(\d{1,2}),?[-\/ ]+(\d{2,4})$/))) { mo = monthNo(m[1]); d = +m[2]; y = +m[3]; }
  else if ((m = s.match(/^(\d{1,2})[-\/.](\d{1,2})[-\/.](\d{2,4})$/))) { d = +m[1]; mo = +m[2]; y = +m[3]; }
  else return null;

  if (!mo || !d) return null;
  var todayIso = formatDate(today || new Date(), tz);
  var thisYear = +todayIso.slice(0, 4);
  if (y === null) {
    y = thisYear;
    if (y + '-' + pad2(mo) + '-' + pad2(d) > todayIso) y--;
  } else if (y < 100) {
    y += 2000;
  }
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || y < 2000 || y > thisYear + 1) return null;
  var check = new Date(Date.UTC(y, mo - 1, d));
  if (check.getUTCMonth() !== mo - 1) return null; // e.g. 31-Feb
  return y + '-' + pad2(mo) + '-' + pad2(d);
}

function formatDate(date, tz) {
  if (typeof Utilities !== 'undefined') return Utilities.formatDate(date, tz, 'yyyy-MM-dd');
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}

/** "2026-12-12" -> "12-Dec-2026", the way the call sheet writes dates. */
function sheetDate(iso) {
  var m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return iso || '';
  var mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(m[2]) - 1];
  return Number(m[3]) + '-' + mon + '-' + m[1];
}

/** A tab by name, ignoring spaces at either end ("Complaint Sheet " = "Complaint Sheet"). */
function tabByName(ss, name) {
  var want = String(name || '').trim().toLowerCase();
  return ss.getSheetByName(name) || ss.getSheets().filter(function (t) { return t.getName().trim().toLowerCase() === want; })[0] || null;
}

/** Columns of the "Complaint Sheet " tab (row 2), written in this order when the tab has no headers yet. */
var COMPLAINT_HEADERS = ['S.NO', 'Complaint Date', 'Complaint ID', 'Order Id', 'Order Date', 'Customer Name', 'Mobile No.', 'Email Id',
  'Address', 'Products', 'Product', 'Issue', 'Complaint Type', 'Details', 'Payment', 'Warehouse Status', 'Status', 'Resolution',
  'Resolved Date', 'Added By', 'Resolved By', 'Proof Links'];

/** A dashboard complaint -> the cells of its sheet row, by header name. */
function complaintCells(c, tz, master) {
  var when = function (iso) { return iso ? Utilities.formatDate(new Date(iso), tz || 'Asia/Kolkata', 'd-MMM-yyyy HH:mm') : ''; };
  // short product names from the Master_UE sheet (SKU -> name), else the Shopify title
  var short = function (i) { return (master && master[String(i.sku || '').trim().toUpperCase()]) || i.title || i.sku || 'Item'; };
  var items = (c.items || []).map(function (i) { return short(i) + ' x ' + (i.qty || 1); }).join(', ');
  var wh = c.wh_processed ? ['Processed', sheetDate(c.processed_date), c.logistic_partner || ''].filter(Boolean).join(' · ') : (c.wh_status || 'Not processed');
  return {
    'Complaint Date': when(c.created_at),
    'Complaint ID': 'C-' + c.id,
    'Order Id': c.order_name || c.order_key,
    'Order Date': sheetDate(c.order_date),
    'Customer Name': c.customer_name || '',
    'Mobile No.': c.phone || '',
    'Email Id': c.email || '',
    'Address': [c.address, c.city, c.state, c.pincode].filter(Boolean).join(', '),
    'Products': items || (c.skus || []).map(function (k) { return short({ sku: k }); }).join(', '),
    'Product': c.product || '',
    'Issue': c.issue || '',
    'Complaint Type': c.category || '',
    'Details': c.details || '',
    'Payment': [c.payment_type, c.total != null ? 'Rs ' + Math.round(c.total) : ''].filter(Boolean).join(' · '),
    'Warehouse Status': wh,
    'Status': c.status === 'resolved' ? 'Resolved' : 'Not resolved',
    'Resolution': c.resolution || '',
    'Resolved Date': c.status === 'resolved' ? when(c.resolved_at) : '',
    'Added By': c.created_by_name || '',
    'Resolved By': c.status === 'resolved' ? (c.resolved_by_name || '') : '',
    // one link per line: "Video: https://…"
    'Proof Links': (c.proof || []).filter(function (p) { return p && p.url; })
      .map(function (p) { return (p.kind === 'image' ? 'Image: ' : 'Video: ') + p.url; }).join('\n')
  };
}

/** A dashboard call entry -> one row of the Order_confirmation_call tab, placed by the header names (row 2). */
function buildCallRow(header, e, sno) {
  var byHeader = {
    'S.NO': sno == null ? '' : sno,
    'Calling_Date': sheetDate(e.calling_date),
    'Order Id': e.order_name || e.order_key,
    'Customer Name': e.customer_name || '',
    'Mobile No.': e.phone || '',
    'Email Id': e.email || '',
    'Platform': e.platform || '',
    'Reason to call': e.reason || '',
    'Call Attempts': e.call_attempt || '',
    'Customer Response': e.customer_response || '',
    'Call Done by': e.call_done_by || '',
    'Action on Order': e.action || '',
    'REMARKS': e.remarks || '',
    'Ticked ID': e.ticket_id || '',
    'Status': e.status || ''
  };
  var last = -1;
  header.forEach(function (h, i) { if (Object.prototype.hasOwnProperty.call(byHeader, String(h).trim())) last = i; });
  var row = [];
  for (var i = 0; i <= last; i++) {
    var h = String(header[i]).trim();
    row.push(Object.prototype.hasOwnProperty.call(byHeader, h) ? byHeader[h] : null);
  }
  return row;
}

/** The sheet row (1-based) of an undone dashboard call: its saved row if that still holds the same order, else the
 *  last row with the same order ID, calling date and caller. values = the tab's rows from row 3 down. */
function findCallRow(header, values, e) {
  var col = function (n) { return header.indexOf(n); };
  var idCol = col('Order Id'), byCol = col('Call Done by'), dateCol = col('Calling_Date'), actCol = col('Action on Order');
  if (idCol < 0) return null;
  var want = String(e.order_name || e.order_key || '').trim().toUpperCase();
  var digits = String(e.order_key || '').trim();
  var sameOrder = function (v) {
    var t = String(v == null ? '' : v).trim().toUpperCase();
    if (!t) return false;
    if (t === want) return true;
    var m = t.match(/(\d+)\s*$/);
    return !!(m && digits && m[1] === digits);
  };
  var sameDate = function (v) {
    if (dateCol < 0 || !e.calling_date) return true;
    if (Object.prototype.toString.call(v) === '[object Date]') {
      return v.getFullYear() + '-' + ('0' + (v.getMonth() + 1)).slice(-2) + '-' + ('0' + v.getDate()).slice(-2) === e.calling_date;
    }
    return String(v).trim() === sheetDate(e.calling_date) || String(v).trim() === e.calling_date;
  };
  var matches = function (r) {
    return sameOrder(r[idCol]) &&
      (byCol < 0 || String(r[byCol] || '').trim() === String(e.call_done_by || '').trim()) &&
      (actCol < 0 || String(r[actCol] || '').trim() === String(e.action || '').trim()) &&
      sameDate(r[dateCol]);
  };
  var saved = Number(e.sheet_row);
  if (saved >= 3 && values[saved - 3] && matches(values[saved - 3])) return saved;
  for (var i = values.length - 1; i >= 0; i--) if (matches(values[i])) return i + 3;
  return null;
}

/** The courier status of an order from its Shopify shipments: Delivered if any shipment was delivered, else the
 *  latest shipment's status. Cancelled shipments are ignored. */
function shipStatus(list) {
  var live = (list || []).filter(function (f) { return f && f.displayStatus !== 'CANCELED' && f.status !== 'CANCELLED'; });
  var done = live.filter(function (f) { return f.deliveredAt || f.displayStatus === 'DELIVERED'; })[0];
  if (done) return { status: 'DELIVERED', delivered_at: done.deliveredAt || null };
  live.sort(function (a, b) { return String(b.createdAt || '').localeCompare(String(a.createdAt || '')); });
  return { status: live[0] ? live[0].displayStatus || null : null, delivered_at: null };
}

/** Shopify GraphQL order -> orders row. Only Shopify-owned columns, so Phase 2 workflow columns are kept. */
function mapOrder(n, includeCustomer, includeAddress, includeItems) {
  if (!n || !n.name) return null;
  var digits = String(n.name).match(/(\d+)\s*$/);
  var gateways = n.paymentGatewayNames || [];
  var tags = n.tags || [];
  var cod = gateways.some(function (g) { return COD_PATTERN.test(g); }) ||
    tags.some(function (t) { return /^cod$/i.test(String(t).trim()); });
  var row = {
    order_key: digits ? digits[1] : String(n.name).trim().toUpperCase(),
    order_name: n.name,
    shopify_id: Number(String(n.id).split('/').pop()) || null,
    created_at: n.createdAt,
    order_date: formatDate(new Date(n.createdAt), TIME_ZONE),
    payment_type: cod ? 'COD' : 'Prepaid',
    payment_gateways: gateways,
    financial_status: n.displayFinancialStatus || null,
    fulfillment_status: n.displayFulfillmentStatus || null,
    cancelled_at: n.cancelledAt || null,
    total: n.totalPriceSet && n.totalPriceSet.shopMoney ? Number(n.totalPriceSet.shopMoney.amount) : null,
    tags: tags,
    shopify_updated_at: n.updatedAt,
    synced_at: new Date().toISOString()
  };
  if (n.discountCodes !== undefined) {
    row.discount_codes = (n.discountCodes || []).map(function (c) { return String(c || '').trim().toUpperCase(); }).filter(Boolean);
  }
  if (n.fulfillments !== undefined) {
    var sh = shipStatus(n.fulfillments);
    row.ship_status = sh.status;
    row.delivered_at = sh.delivered_at;
  }
  if (includeItems) {
    var items = (n.lineItems && n.lineItems.nodes) || [];
    row.skus = items.map(function (x) { return x && x.sku ? String(x.sku).trim() : ''; }).filter(Boolean);
  }
  if (includeAddress) {
    var s = n.shippingAddress || {};
    row.city = s.city || null;
    row.state = s.province || null;
    row.pincode = s.zip ? String(s.zip).replace(/\s+/g, '') : null;
    if (includeAddress === 'line') row.address = [s.address1, s.address2].filter(function (x) { return x && String(x).trim(); }).join(', ') || null;
  }
  if (includeCustomer) {
    var a = n.shippingAddress || {};
    var c = n.customer || {};
    row.customer_name = a.name || c.displayName || null;
    if (n.email !== undefined) row.email = n.email ? String(n.email).trim().toLowerCase() : null;
    row.phone = a.phone || c.phone || null;
    row.city = a.city || null;
    row.state = a.province || null;
  }
  return row;
}

/** Migration files listed in index.json that have not run yet, in order. */
function pendingMigrations(index, applied) {
  var done = {};
  (applied || []).forEach(function (v) { done[v] = true; });
  return (index || []).slice().sort().filter(function (f) { return !done[f.replace(/\.sql$/, '')]; });
}

function mask(s) {
  s = String(s || '');
  return s ? (s.length > 8 ? s.slice(0, 4) + '…' + s.slice(-4) : '••••') : '';
}

// ---------------------------------------------------------------------------------------------
// The app (needs Google services). config comes from the loader.
// ---------------------------------------------------------------------------------------------

var DashboardApp = function (config) {
  var props = PropertiesService.getScriptProperties();
  // Google's limits are per Google account, and more than one account may run this script: each keeps its own count.
  var mine = PropertiesService.getUserProperties();
  var ref = String(config.projectRef || '').trim();
  var supabaseUrl = 'https://' + ref + '.supabase.co';

  function need(v, what) {
    if (!v) throw new Error(what + ' is not set. See SETUP.md.');
    return v;
  }

  // ---- Daily web-request budget -------------------------------------------------------------
  // Google allows Apps Script a fixed number of web requests a day (UrlFetch: 20,000 on a free account). Every
  // request is counted here (hourly buckets, last 24 h), and the timer slows down or skips optional work as the
  // count grows, so the limit is never reached and the sync never stops. A hit limit pauses the timer briefly.
  var fetchCount = 0;
  function fetchUrl(url, options) {
    fetchCount++;
    try {
      return UrlFetchApp.fetch(url, options);
    } catch (e) {
      if (/too many times|Bandwidth quota|quota/i.test(String(e && e.message))) { mine.setProperty('QUOTA_HIT_AT', String(Date.now())); learnBudget(); }
      throw e;
    }
  }
  function usageBuckets() {
    try { return JSON.parse(mine.getProperty('FETCH_USE') || '{}'); } catch (e) { return {}; }
  }
  function usage24() {
    var b = usageBuckets(), h = Math.floor(Date.now() / 3600000), n = fetchCount;
    Object.keys(b).forEach(function (k) { if (h - Number(k) < 24) n += Number(b[k]) || 0; });
    return n;
  }
  function saveUsage() {
    if (!fetchCount) return;
    var b = usageBuckets(), h = Math.floor(Date.now() / 3600000), keep = {};
    Object.keys(b).forEach(function (k) { if (h - Number(k) < 24) keep[k] = b[k]; });
    keep[h] = (Number(keep[h]) || 0) + fetchCount;
    fetchCount = 0;
    try { mine.setProperty('FETCH_USE', JSON.stringify(keep)); } catch (e) { /* ignore */ }
  }
  // Google counts the limit per Google account, so other scripts of the same account use it too. When it is hit while
  // our own count is lower, only about that many requests are ours: stay under 85% of it for the next 7 days.
  function learnBudget() {
    var old = learnedBudget();
    if (old && Date.now() - old.at < 24 * 3600000) return; // one lesson a day: retries while blocked say nothing new
    mine.setProperty('FETCH_LEARNED', JSON.stringify({ at: Date.now(), n: Math.max(5000, Math.round(usage24() * 0.85)) }));
  }
  function learnedBudget() {
    try { return JSON.parse(mine.getProperty('FETCH_LEARNED') || 'null'); } catch (e) { return null; }
  }
  function fetchBudget() {
    var max = Number(props.getProperty('FETCH_BUDGET') || 18000), l = learnedBudget(); // under the 20,000 limit
    return l && Date.now() - l.at < 7 * 86400000 ? Math.min(max, l.n) : max;
  }
  /** 0 = normal, 1 = over half the daily budget used (slower), 2 = over 80% (essentials only). */
  function budgetLevel() {
    var u = usage24() / fetchBudget();
    return u >= 0.8 ? 2 : u >= 0.5 ? 1 : 0;
  }
  function every(level, normal, slow, essential) { return [normal, slow, essential][level]; }

  function http(url, options) {
    options = options || {};
    options.muteHttpExceptions = true;
    var res = fetchUrl(url, options);
    var code = res.getResponseCode();
    var text = res.getContentText();
    var json = null;
    try { json = text ? JSON.parse(text) : null; } catch (e) { /* not JSON */ }
    return { code: code, text: text, json: json };
  }

  // Supabase Management API (personal access token): database updates, SQL runs, reading the API keys
  function mgmt(method, path, body) {
    var r = http('https://api.supabase.com' + path, {
      method: method,
      headers: { Authorization: 'Bearer ' + need(config.accessToken, 'SUPABASE_ACCESS_TOKEN in Code.gs') },
      contentType: 'application/json',
      payload: body ? JSON.stringify(body) : undefined
    });
    if (r.code >= 300) throw new Error('Supabase Management API ' + r.code + ': ' + r.text.slice(0, 500));
    return r.json;
  }

  function runSql(sql) {
    return mgmt('post', '/v1/projects/' + ref + '/database/query', { query: sql });
  }

  function keys() {
    var secret = props.getProperty('SUPABASE_SECRET_KEY');
    var pub = props.getProperty('SUPABASE_PUBLISHABLE_KEY');
    if (secret && pub) return { secret: secret, publishable: pub };
    var list = mgmt('get', '/v1/projects/' + need(ref, 'SUPABASE_PROJECT_REF in Code.gs') + '/api-keys?reveal=true') || [];
    function pick(type, legacyName) {
      var k = list.filter(function (x) { return x.type === type && x.api_key; })[0] ||
        list.filter(function (x) { return x.name === legacyName && x.api_key; })[0];
      return k ? k.api_key : null;
    }
    secret = need(pick('secret', 'service_role'), 'A Supabase secret key');
    pub = need(pick('publishable', 'anon'), 'A Supabase publishable key');
    props.setProperties({ SUPABASE_SECRET_KEY: secret, SUPABASE_PUBLISHABLE_KEY: pub });
    return { secret: secret, publishable: pub };
  }

  function keyHeaders(extra) {
    var k = keys().secret;
    var h = { apikey: k };
    if (k.indexOf('eyJ') === 0) h.Authorization = 'Bearer ' + k; // older service_role key
    Object.keys(extra || {}).forEach(function (x) { h[x] = extra[x]; });
    return h;
  }

  // Supabase REST (tables), as the sync: bypasses row level security
  function rest(method, path, body, prefer) {
    var r = http(supabaseUrl + '/rest/v1/' + path, {
      method: method,
      headers: keyHeaders({ Prefer: prefer || 'return=minimal' }),
      contentType: 'application/json',
      payload: body ? JSON.stringify(body) : undefined
    });
    if (r.code >= 300) throw new Error('Supabase ' + r.code + ': ' + r.text.slice(0, 500));
    return r.json;
  }

  function authAdmin(method, path, body) {
    var r = http(supabaseUrl + '/auth/v1/admin/' + path, {
      method: method, headers: keyHeaders(), contentType: 'application/json',
      payload: body ? JSON.stringify(body) : undefined
    });
    if (r.code >= 300) throw new Error((r.json && (r.json.msg || r.json.message || r.json.error_description)) || ('Supabase Auth ' + r.code));
    return r.json;
  }

  function setState(source, fields) {
    var row = { source: source, synced_at: new Date().toISOString() };
    Object.keys(fields).forEach(function (k) { row[k] = fields[k]; });
    rest('post', 'sync_state?on_conflict=source', [row], 'resolution=merge-duplicates,return=minimal');
  }

  function log(email, action, detail, ok) {
    try {
      rest('post', 'admin_log', [{ email: email, action: action, detail: String(detail || '').slice(0, 4000), ok: ok }]);
    } catch (e) { console.error('admin_log: ' + e); }
  }

  // ---- Database updates ----------------------------------------------------------------------

  function appliedMigrations() {
    var rows = runSql("select coalesce(json_agg(version), '[]'::json) as v from public.schema_migrations") ;
    return rows && rows[0] ? rows[0].v : [];
  }

  function migrationStatus() {
    var index = JSON.parse(config.fetchRepoFile('supabase/migrations/index.json'));
    var applied;
    try { applied = appliedMigrations(); } catch (e) { applied = []; } // first run: table not made yet
    return { index: index, applied: applied, pending: pendingMigrations(index, applied) };
  }

  function applyMigrations() {
    var st = migrationStatus();
    var done = [];
    st.pending.forEach(function (file) {
      var sql = config.fetchRepoFile('supabase/migrations/' + file);
      var version = file.replace(/\.sql$/, '');
      runSql('begin;\n' + sql + '\n;insert into public.schema_migrations (version) values (\'' +
        version.replace(/'/g, "''") + '\');\ncommit;\nnotify pgrst, \'reload schema\';');
      done.push(version);
    });
    if (done.length) Utilities.sleep(3000); // let the REST API pick up new tables
    return { applied: done, total: st.index.length };
  }

  // ---- Sheet sync ----------------------------------------------------------------------------

  /** All values of a tab. If Google refuses the whole range ("This operation is not supported for this document",
   *  e.g. because a cell holds an inserted file chip), read column by column and leave the refused columns blank. */
  function readTab(sheet) {
    try {
      return sheet.getDataRange().getValues();
    } catch (e) {
      if (!/not supported/i.test(e.message)) throw e;
      var rows = sheet.getLastRow(), cols = sheet.getLastColumn();
      var out = [];
      for (var r = 0; r < rows; r++) out.push(new Array(cols).fill(''));
      var skipped = 0;
      for (var c = 1; c <= cols; c++) {
        var col;
        try { col = sheet.getRange(1, c, rows, 1).getValues(); } catch (x) { skipped++; continue; }
        for (var i = 0; i < rows; i++) out[i][c - 1] = col[i][0];
      }
      if (skipped === cols) throw e;
      console.warn(sheet.getName() + ': ' + skipped + ' column(s) could not be read and were left blank');
      return out;
    }
  }

  /**
   * Reads a whole tab through the Sheets REST API instead of SpreadsheetApp. Used when SpreadsheetApp refuses the
   * document ("This operation is not supported for this document"), e.g. because a Drive file chip sits in a cell.
   * Dates come back as serial numbers, which toIsoDate understands.
   */
  function readTabApi(sheetId, tab) {
    var range = encodeURIComponent("'" + String(tab).replace(/'/g, "''") + "'");
    var url = 'https://sheets.googleapis.com/v4/spreadsheets/' + sheetId + '/values/' + range +
      '?valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=SERIAL_NUMBER&majorDimension=ROWS';
    var res = fetchUrl(url, { muteHttpExceptions: true, headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() } });
    if (res.getResponseCode() !== 200) {
      var msg = res.getContentText();
      try { msg = JSON.parse(msg).error.message; } catch (e) { /* keep text */ }
      throw new Error('Sheets API ' + res.getResponseCode() + ': ' + String(msg).slice(0, 200));
    }
    var rows = JSON.parse(res.getContentText()).values || [];
    var width = rows.reduce(function (w, r) { return Math.max(w, r.length); }, 0);
    return rows.map(function (r) { while (r.length < width) r.push(''); return r; });
  }

  /** The real tab name (tabs may carry stray spaces), found via the API when SpreadsheetApp can't open the file. */
  function tabNameApi(sheetId, tab) {
    var res = fetchUrl('https://sheets.googleapis.com/v4/spreadsheets/' + sheetId + '?fields=sheets.properties.title',
      { muteHttpExceptions: true, headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() } });
    if (res.getResponseCode() !== 200) return tab;
    var want = String(tab).trim().toLowerCase();
    var hit = (JSON.parse(res.getContentText()).sheets || []).map(function (x) { return x.properties.title; })
      .filter(function (t) { return String(t).trim().toLowerCase() === want; })[0];
    return hit || tab;
  }

  function md5(text) {
    return Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, text));
  }

  function syncSource(src) {
    var sheetId = props.getProperty(src.sheetProp);
    if (!sheetId) return 'skipped (sheet link not set)';
    var ss, values, tz = TIME_ZONE;
    // Google sometimes fails a read for a moment ("This operation is not supported for this document"): try once more,
    // then read the tab through the Sheets API, which isn't affected.
    for (var attempt = 0; ; attempt++) {
      try {
        ss = SpreadsheetApp.openById(sheetId);
        var sheet = tabByName(ss, src.tab);
        if (!sheet) throw new Error('Tab "' + src.tab + '" not found');
        values = readTab(sheet);
        tz = ss.getSpreadsheetTimeZone() || TIME_ZONE;
        break;
      } catch (e) {
        if (/not found/.test(e.message)) throw e;
        if (attempt >= 1) {
          try { values = readTabApi(sheetId, tabNameApi(sheetId, src.tab)); }
          catch (x) { throw new Error(e.message + ' (API read also failed: ' + x.message + ')'); }
          console.warn(src.tab + ': read through the Sheets API after: ' + e.message);
          break;
        }
        Utilities.sleep(3000);
      }
    }
    var rows = buildRows(values, src, tz, new Date());
    if (!rows.length) throw new Error('No rows found in ' + src.tab + ', nothing synced (Supabase keeps the old copy)');

    var hash = Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, JSON.stringify(rows)));
    if (props.getProperty('HASH_' + src.table) === hash) {
      // an earlier error stays on show until the next good read: clear it
      // OK_ marks that "ok" was written by this code: an error saved by older code (no ERR_ flag) is cleared too
      if (props.getProperty('ERR_' + src.table) || props.getProperty('OK_' + src.table) !== '1') {
        setState('sheet:' + src.table, { rows: rows.length, message: 'ok' });
        props.deleteProperty('ERR_' + src.table);
        props.setProperty('OK_' + src.table, '1');
      }
      return 'no changes';
    }

    var syncId = String(Date.now());
    // Only the parts of the sheet that changed are sent (an edit used to resend all ~10 blocks of 1000 rows, which
    // used up Google's daily web-request quota). Needs delete-by-row-number (PRUNE_OK); before that, send all.
    var pruneOk = props.getProperty('PRUNE_OK') === '1';
    var oldParts = {};
    try { oldParts = JSON.parse(props.getProperty('PARTS_' + src.table) || '{}'); } catch (e) { oldParts = {}; }
    var parts = {};
    for (var i = 0; i < rows.length; i += CHUNK) {
      var part = rows.slice(i, i + CHUNK);
      var ph = md5(JSON.stringify(part));
      parts[i / CHUNK] = ph;
      if (pruneOk && oldParts[i / CHUNK] === ph) continue;
      var chunk = part.map(function (r) { r.sync_id = syncId; return r; });
      rest('post', src.table + '?on_conflict=row_num', chunk, 'resolution=merge-duplicates,return=minimal');
    }
    // rows deleted or emptied in the sheet: only when the set of rows changed
    var keysHash = md5(JSON.stringify(rows.map(function (r) { return r.row_num; })));
    if (!pruneOk || props.getProperty('KEYS_' + src.table) !== keysHash) {
      if (!pruneRows(src.table, rows, null)) {
        rest('delete', src.table + '?sync_id=neq.' + syncId);
        rest('delete', src.table + '?sync_id=is.null');
      }
    }
    props.setProperty('PARTS_' + src.table, JSON.stringify(parts));
    props.setProperty('KEYS_' + src.table, keysHash);
    setState('sheet:' + src.table, { rows: rows.length, message: 'ok' });
    props.setProperty('HASH_' + src.table, hash);
    props.deleteProperty('ERR_' + src.table);
    props.setProperty('OK_' + src.table, '1');
    return rows.length + ' rows';
  }

  /** Rows each sheet has now against rows Supabase holds, per source. Kept for Settings > Database. */
  function compareSheets() {
    var counts = runSql("select 'cs_calls' as k, count(*)::int as n from public.cs_calls union all " +
      "select 'wh_orders', count(*)::int from public.wh_orders union all select 'rto_calls', count(*)::int from public.rto_calls union all " +
      "select 'extra:' || source, count(*)::int from public.sheet_rows group by source") || [];
    var inDb = {};
    counts.forEach(function (c) { inDb[c.k] = Number(c.n); });
    var list = [];
    SOURCES.forEach(function (src) {
      var item = { key: 'sheet:' + src.table, label: src.tab, sheet: null, db: inDb[src.table] || 0 };
      try {
        var sheetId = props.getProperty(src.sheetProp);
        if (!sheetId) { item.error = 'sheet link not set'; }
        else {
          var vals = null, ss = null;
          try {
            ss = SpreadsheetApp.openById(sheetId);
            var sh = tabByName(ss, src.tab);
            if (!sh) item.error = 'tab not found';
            else vals = readTab(sh);
          } catch (x) {
            if (!/not supported/i.test(x.message)) throw x;
            vals = readTabApi(sheetId, tabNameApi(sheetId, src.tab));
          }
          if (vals) item.sheet = buildRows(vals, src, (ss && ss.getSpreadsheetTimeZone()) || TIME_ZONE, new Date()).length;
        }
      } catch (e) { item.error = e.message; }
      list.push(item);
    });
    extraSources().forEach(function (src) {
      var item = { key: 'extra:' + src.name, label: src.label + ' (' + src.tab + ')', sheet: null, db: inDb['extra:' + src.name] || 0 };
      try { item.sheet = readExtra(src).rows.length; } catch (e) { item.error = e.message; }
      list.push(item);
    });
    var out = { at: new Date().toISOString(), sources: list };
    props.setProperty('LAST_COMPARE', JSON.stringify(out));
    return out;
  }

  // ---- Extra sheets (Settings > Google Sheets > Add a sheet) -------------------------------

  function extraSources() {
    try { return JSON.parse(props.getProperty('EXTRA_SOURCES') || '[]'); } catch (e) { return []; }
  }

  function readExtra(src) {
    var ss = SpreadsheetApp.openById(src.sheetId);
    var sheet = tabByName(ss, src.tab);
    if (!sheet) throw new Error('Tab "' + src.tab + '" not found in that sheet');
    return buildExtraRows(readTab(sheet), src.headerRow || 1, ss.getSpreadsheetTimeZone() || TIME_ZONE, !!src.includePersonal);
  }

  /** Deletes rows gone from the sheet by row number (the database skips rewriting unchanged rows, so their
   *  sync_id stays old). False when the database doesn't have sync_prune yet: then delete by sync_id as before. */
  function pruneRows(table, rows, source) {
    try {
      rest('post', 'rpc/sync_prune', { p_table: table, p_rows: rows.map(function (r) { return r.row_num; }), p_source: source });
      props.setProperty('PRUNE_OK', '1');
      return true;
    } catch (e) {
      if (/sync_prune|PGRST202|404/.test(e.message)) return false;
      throw e;
    }
  }

  /** One-time clean-up after the full-sheet rewrites (every edit rewrote thousands of rows, leaving the tables
   *  full of dead row copies that every report had to read through). VACUUM can't run inside a transaction, so
   *  each table is its own statement. */
  var MAINT_VERSION = '1';
  function maintainDb() {
    if (props.getProperty('MAINT_DONE') === MAINT_VERSION) return 'not needed';
    props.setProperty('MAINT_DONE', MAINT_VERSION); // once only, even if this run is cut short
    var done = [];
    ['cs_calls', 'wh_orders', 'rto_calls', 'sheet_rows', 'orders', 'call_attempts', 'returns', 'sync_state'].forEach(function (t) {
      try { runSql('vacuum (full, analyze) public.' + t); done.push(t); }
      catch (e) { done.push(t + ' (' + String(e.message).slice(0, 80) + ')'); }
    });
    var msg = 'cleaned: ' + done.join(', ');
    try { setState('maintenance', { message: msg }); } catch (e) { /* ignore */ }
    return msg;
  }

  function syncExtra(src) {
    var built = readExtra(src);
    var hash = Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, JSON.stringify(built.rows)));
    if (props.getProperty('HASH_extra_' + src.name) === hash) {
      if (props.getProperty('ERR_extra_' + src.name)) { setState('extra:' + src.name, { rows: built.rows.length, message: 'ok' }); props.deleteProperty('ERR_extra_' + src.name); }
      return 'no changes';
    }
    var syncId = String(Date.now());
    for (var i = 0; i < built.rows.length; i += CHUNK) {
      var chunk = built.rows.slice(i, i + CHUNK).map(function (r) {
        return { source: src.name, row_num: r.row_num, data: r.data, order_key: r.order_key, sync_id: syncId };
      });
      rest('post', 'sheet_rows?on_conflict=source,row_num', chunk, 'resolution=merge-duplicates,return=minimal');
    }
    if (!pruneRows('sheet_rows', built.rows, src.name)) {
      rest('delete', 'sheet_rows?source=eq.' + encodeURIComponent(src.name) + '&sync_id=neq.' + syncId);
    }
    setState('extra:' + src.name, { rows: built.rows.length, message: 'ok' });
    props.setProperty('HASH_extra_' + src.name, hash);
    return built.rows.length + ' rows';
  }

  var EXTRA_EVERY_MS = 10 * 60000;
  function syncSheets(force) {
    var out = {};
    var extraDue = force || Date.now() - Number(props.getProperty('EXTRA_SYNC_AT') || 0) >= every(budgetLevel(), EXTRA_EVERY_MS, 30 * 60000, 60 * 60000);
    if (extraDue) props.setProperty('EXTRA_SYNC_AT', String(Date.now()));
    (extraDue ? extraSources() : []).forEach(function (src) {
      try {
        out['extra:' + src.name] = syncExtra(src);
      } catch (e) {
        out['extra:' + src.name] = 'Error: ' + e.message;
        try { setState('extra:' + src.name, { message: 'Error: ' + String(e.message).slice(0, 300) }); props.setProperty('ERR_extra_' + src.name, '1'); } catch (x) {}
      }
    });
    SOURCES.forEach(function (src) {
      try {
        out[src.table] = syncSource(src);
      } catch (e) {
        out[src.table] = 'Error: ' + e.message;
        console.error(src.table + ': ' + e.message);
        try { setState('sheet:' + src.table, { message: 'Error: ' + String(e.message).slice(0, 300) }); props.setProperty('ERR_' + src.table, '1'); props.deleteProperty('OK_' + src.table); } catch (x) {}
      }
    });
    return out;
  }

  // ---- Shopify sync --------------------------------------------------------------------------

  function shopifyStore() {
    return String(props.getProperty('SHOPIFY_STORE') || '').replace(/^https?:\/\//, '').replace(/\/.*$/, '').trim();
  }

  function shopifyToken() {
    var token = props.getProperty('SHOPIFY_ACCESS_TOKEN');
    if (token) return token;
    var cache = CacheService.getScriptCache();
    var cached = cache.get('shopify_token');
    if (cached) return cached;
    var r = http('https://' + shopifyStore() + '/admin/oauth/access_token', {
      method: 'post',
      payload: {
        grant_type: 'client_credentials',
        client_id: need(props.getProperty('SHOPIFY_CLIENT_ID'), 'Shopify client ID'),
        client_secret: need(props.getProperty('SHOPIFY_CLIENT_SECRET'), 'Shopify client secret')
      }
    });
    if (r.code >= 300 || !r.json || !r.json.access_token) throw new Error('Shopify login failed (' + r.code + '): ' + r.text.slice(0, 300));
    cache.put('shopify_token', r.json.access_token, 6 * 3600);
    return r.json.access_token;
  }

  function shopifyQuery(token, query, variables) {
    for (var attempt = 0; attempt < 6; attempt++) {
      var r = http('https://' + shopifyStore() + '/admin/api/' + SHOPIFY_API_VERSION + '/graphql.json', {
        method: 'post', contentType: 'application/json',
        headers: { 'X-Shopify-Access-Token': token },
        payload: JSON.stringify({ query: query, variables: variables })
      });
      var throttled = r.code === 429 || (r.json && r.json.errors && JSON.stringify(r.json.errors).indexOf('THROTTLED') >= 0);
      if (throttled) { Utilities.sleep(2000); continue; }
      if (r.code >= 300) throw new Error('Shopify ' + r.code + ': ' + r.text.slice(0, 300));
      if (r.json.errors) throw new Error('Shopify: ' + JSON.stringify(r.json.errors).slice(0, 400));
      return r.json;
    }
    throw new Error('Shopify kept saying "too many requests"');
  }

  function syncShopify(maxMillis) {
    if (!shopifyStore() || !(props.getProperty('SHOPIFY_ACCESS_TOKEN') || props.getProperty('SHOPIFY_CLIENT_ID'))) {
      return 'skipped (Shopify not set up)';
    }
    var started = Date.now();
    var includeCustomer = props.getProperty('SHOPIFY_INCLUDE_CUSTOMER') === '1';
    var includeAddress = addressReady();
    var includeItems = itemsReady();
    var fields = orderFields(includeCustomer, includeAddress, includeItems);
    var query = 'query($q: String!, $after: String) { orders(first: ' + (includeItems || shipReady() ? 50 : 250) + ', after: $after, query: $q, sortKey: UPDATED_AT) {' +
      ' pageInfo { hasNextPage endCursor } nodes { ' + fields + ' } } }';

    try {
      var state = rest('get', 'sync_state?source=eq.shopify:orders&select=cursor', null, 'return=representation') || [];
      var since = (state[0] && state[0].cursor) || SHOPIFY_FIRST_SYNC_FROM;
      var token = shopifyToken();
      var after = null, total = 0, newest = since, more = true;
      while (more && Date.now() - started < (maxMillis || 240000)) {
        var json;
        try {
          json = shopifyQuery(token, query, { q: "updated_at:>='" + since + "'", after: after });
        } catch (e) {
          if (!includeAddress || !/shippingAddress|access|approved/i.test(e.message)) throw e;
          // this Shopify app may not read addresses: carry on without them
          props.setProperty('SHOPIFY_NO_ADDRESS', '1');
          includeAddress = false;
          query = query.replace(fields, orderFields(includeCustomer, false, includeItems));
          fields = orderFields(includeCustomer, false, includeItems);
          json = shopifyQuery(token, query, { q: "updated_at:>='" + since + "'", after: after });
        }
        var page = json.data.orders;
        var rows = page.nodes.map(function (n) { return mapOrder(n, includeCustomer, includeAddress, includeItems); }).filter(Boolean);
        if (rows.length) rest('post', 'orders?on_conflict=order_key', rows, 'resolution=merge-duplicates,return=minimal');
        page.nodes.forEach(function (n) { if (n.updatedAt > newest) newest = n.updatedAt; });
        total += rows.length;
        // save progress after every page, so a long first sync continues where it stopped. The newest order is
        // fetched again every run (updated_at >= since): only a newer one counts as new data, so open pages
        // don't all reload every minute for nothing.
        if (page.pageInfo.hasNextPage || newest > since) {
          setState('shopify:orders', { cursor: newest, rows: total, message: page.pageInfo.hasNextPage ? 'in progress' : 'ok' });
        }
        more = page.pageInfo.hasNextPage;
        after = page.pageInfo.endCursor;
        var t = json.extensions && json.extensions.cost && json.extensions.cost.throttleStatus;
        if (more && t && t.currentlyAvailable < 600) Utilities.sleep(Math.ceil((600 - t.currentlyAvailable) / t.restoreRate) * 1000);
      }
      return total + ' orders' + (more ? ' (more next run)' : '');
    } catch (e) {
      try { setState('shopify:orders', { message: 'Error: ' + String(e.message).slice(0, 300) }); } catch (x) {}
      throw e;
    }
  }

  /** The Shopify sync runs inside Supabase (its own timer, no Google web requests). Apps Script hands over the store,
   *  fields and token whenever they change, checks every 30 minutes that it still runs, and syncs itself when not. */
  function shopifyInDb() {
    if (!shopifyStore() || !(props.getProperty('SHOPIFY_ACCESS_TOKEN') || props.getProperty('SHOPIFY_CLIENT_ID'))) return false;
    var customer = props.getProperty('SHOPIFY_INCLUDE_CUSTOMER') === '1', address = addressReady(), items = itemsReady();
    var cfg = {
      store: shopifyStore(), api_version: SHOPIFY_API_VERSION, fields: orderFields(customer, address, items),
      flags: { customer: customer, address: !!address, line: address === 'line', items: items, ship: shipReady() }
    };
    var token = props.getProperty('SHOPIFY_ACCESS_TOKEN');
    if (token) cfg.token = token;
    else { cfg.client_id = props.getProperty('SHOPIFY_CLIENT_ID'); cfg.client_secret = props.getProperty('SHOPIFY_CLIENT_SECRET'); }
    var sig = md5(JSON.stringify(cfg));
    if (props.getProperty('SHOPIFY_DB_SIG') === sig && Date.now() - Number(props.getProperty('SHOPIFY_DB_AT') || 0) < 30 * 60000) return true;
    try {
      var st = rest('post', 'rpc/shopify_sync_status', {}, 'return=representation') || {};
      if (st.ready && st.sig !== sig) {
        cfg.sig = sig;
        st = rest('post', 'rpc/shopify_sync_configure', { p: cfg }, 'return=representation') || {};
      }
      if (st.ready && st.sig === sig && st.last_ok_at && Date.now() - new Date(st.last_ok_at).getTime() < 15 * 60000) {
        props.setProperty('SHOPIFY_DB_SIG', sig);
        props.setProperty('SHOPIFY_DB_AT', String(Date.now()));
        return true;
      }
    } catch (e) { console.warn('Shopify sync in Supabase: ' + e.message); } // database update not applied yet
    props.deleteProperty('SHOPIFY_DB_SIG');
    return false;
  }

  function orderFields(includeCustomer, includeAddress, includeItems) {
    var addr = [];
    if (includeCustomer) addr.push('name phone');
    if (includeCustomer || includeAddress) addr.push('city province');
    if (includeAddress) addr.push('zip');
    if (includeAddress === 'line') addr.push('address1 address2');
    return 'id name createdAt updatedAt cancelledAt displayFinancialStatus displayFulfillmentStatus ' +
      'paymentGatewayNames tags totalPriceSet { shopMoney { amount } }' +
      (addr.length ? ' shippingAddress { ' + addr.join(' ') + ' }' : '') +
      (includeCustomer ? ' customer { displayName phone }' : '') +
      (includeCustomer && emailReady() ? ' email' : '') +
      (includeItems ? ' lineItems(first: 10) { nodes { sku } }' : '') +
      (couponsReady() ? ' discountCodes' : '') +
      (shipReady() ? ' ' + SHIP_FIELDS : '');
  }

  var SHIP_FIELDS = 'fulfillments(first: 5) { status displayStatus createdAt deliveredAt }';

  /** Courier status is stored once the database has the ship_status column. */
  function shipReady() {
    if (props.getProperty('SHIP_COLUMNS') === '1') return true;
    try {
      rest('get', 'orders?select=ship_status,delivered_at&limit=1', null, 'return=representation');
      props.setProperty('SHIP_COLUMNS', '1');
      return true;
    } catch (e) {
      return false;
    }
  }

  /** Shipped orders the courier hasn't delivered yet (last 45 days): ask Shopify for their shipment status every
   *  30 minutes, 50 orders per request, so Customer history shows Delivered / In transit from the courier. */
  function fillShipStatus(maxMillis) {
    if (!shipReady()) return 'database not ready';
    if (Date.now() - Number(props.getProperty('SHIP_FILL_AT') || 0) < 30 * 60000) return 'checked recently';
    var started = Date.now();
    var from = formatDate(new Date(Date.now() - 45 * 86400000), TIME_ZONE);
    var todo = [];
    for (var off = 0; ; off += 1000) {
      var part = rest('get', 'orders?select=order_name&cancelled_at=is.null&delivered_at=is.null&order_date=gte.' + from +
        '&fulfillment_status=in.(FULFILLED,PARTIALLY_FULFILLED)&order=order_date&limit=1000&offset=' + off, null, 'return=representation') || [];
      part.forEach(function (o) { if (o.order_name) todo.push(o.order_name); });
      if (part.length < 1000) break;
    }
    var query = 'query($q: String!) { orders(first: 50, query: $q) { nodes { name ' + SHIP_FIELDS + ' } } }';
    var token = shopifyToken(), saved = 0, seen = 0, j = 0;
    for (; j < todo.length && Date.now() - started < maxMillis; j += 50) {
      var q = todo.slice(j, j + 50).map(function (n) { return 'name:"' + String(n).replace(/"/g, '') + '"'; }).join(' OR ');
      var nodes = shopifyQuery(token, query, { q: q }).data.orders.nodes;
      var list = nodes.map(function (n) {
        var d = String(n.name || '').match(/(\d+)\s*$/), sh = shipStatus(n.fulfillments);
        return d ? { k: d[1], s: sh.status, d: sh.delivered_at } : null;
      }).filter(Boolean);
      seen += list.length;
      if (list.length) saved += Number(rest('post', 'rpc/set_ship_status', { p: list }, 'return=representation')) || 0;
    }
    if (j >= todo.length) props.setProperty('SHIP_FILL_AT', String(Date.now()));
    return saved + ' updated of ' + seen + ' shipped orders' + (j < todo.length ? ' (more next run)' : '');
  }

  /** Coupon codes are stored once the database has the discount_codes column. */
  function couponsReady() {
    if (props.getProperty('COUPON_COLUMN') === '1') return true;
    try {
      rest('get', 'orders?select=discount_codes&limit=1', null, 'return=representation');
      props.setProperty('COUPON_COLUMN', '1');
      return true;
    } catch (e) {
      return false;
    }
  }

  /** One pass over every order since the first sync, saving the coupon codes of orders that used one. */
  function backfillCoupons(maxMillis) {
    if (!couponsReady() || props.getProperty('COUPONS_BACKFILL_DONE') === '1') return 'not needed';
    var started = Date.now();
    var since = props.getProperty('COUPONS_CURSOR') || SHOPIFY_FIRST_SYNC_FROM;
    var query = 'query($q: String!, $after: String) { orders(first: 250, after: $after, query: $q, sortKey: CREATED_AT) {' +
      ' pageInfo { hasNextPage endCursor } nodes { name createdAt discountCodes } } }';
    var token = shopifyToken(), after = null, more = true, total = 0, found = 0;
    while (more && Date.now() - started < maxMillis) {
      var json = shopifyQuery(token, query, { q: "created_at:>='" + since + "'", after: after });
      var page = json.data.orders, list = [];
      page.nodes.forEach(function (n) {
        var codes = (n.discountCodes || []).filter(function (c) { return c && String(c).trim(); });
        var d = String(n.name || '').match(/(\d+)\s*$/);
        if (codes.length && d) list.push({ k: d[1], c: codes });
      });
      if (list.length) rest('post', 'rpc/set_discount_codes', { p: list });
      found += list.length;
      total += page.nodes.length;
      more = page.pageInfo.hasNextPage;
      after = page.pageInfo.endCursor;
      var last = page.nodes.length ? page.nodes[page.nodes.length - 1].createdAt : null;
      if (last) props.setProperty('COUPONS_CURSOR', last);
      setState('shopify:coupons', { rows: found, message: more ? 'in progress' : 'done' });
      var t = json.extensions && json.extensions.cost && json.extensions.cost.throttleStatus;
      if (more && t && t.currentlyAvailable < 600) Utilities.sleep(Math.ceil((600 - t.currentlyAvailable) / t.restoreRate) * 1000);
    }
    if (!more) props.setProperty('COUPONS_BACKFILL_DONE', '1');
    return found + ' coupon orders of ' + total + (more ? ' (more next run)' : ' (done)');
  }

  /** Line-item SKUs are stored once the database has the skus column (product names come from Master_UE). */
  function itemsReady() {
    if (props.getProperty('ITEM_COLUMNS') === '1') return true;
    try {
      rest('get', 'orders?select=skus&limit=1', null, 'return=representation');
      props.setProperty('ITEM_COLUMNS', '1');
      return true;
    } catch (e) {
      return false;
    }
  }

  /** Shipping city, state and pincode are stored once the database has the pincode column. */
  function addressReady() {
    if (props.getProperty('SHOPIFY_NO_ADDRESS') === '1') return false;
    if (props.getProperty('ADDRESS_COLUMNS') !== '1') {
      try {
        rest('get', 'orders?select=pincode&limit=1', null, 'return=representation');
        props.setProperty('ADDRESS_COLUMNS', '1');
      } catch (e) {
        return false;
      }
    }
    return addressLineReady() ? 'line' : true;
  }

  /** Customer email (to find orders on Make calls) once the database has the column and Shopify allows it.
   *  Checked once with a one-order query, so a refusal never stops the order sync. */
  var emailOk = null;
  function emailReady() {
    if (emailOk !== null) return emailOk;
    var ok = props.getProperty('ORDER_EMAIL');
    if (ok === '1' || ok === '0') return (emailOk = ok === '1');
    try {
      rest('get', 'orders?select=email&limit=1', null, 'return=representation');
    } catch (e) {
      return (emailOk = false); // column not there yet: ask again next run
    }
    try {
      shopifyQuery(shopifyToken(), '{ orders(first: 1) { nodes { email } } }', {});
      props.setProperty('ORDER_EMAIL', '1');
      return (emailOk = true);
    } catch (e) {
      if (/access|approved|denied|email/i.test(e.message)) props.setProperty('ORDER_EMAIL', '0');
      return (emailOk = false);
    }
  }

  /** The street address (for the order panel on Make calls) once the database has the address column and the
   *  Shopify app may read it. Checked once with a one-order query, so a refusal never stops the order sync. */
  function addressLineReady() {
    var ok = props.getProperty('ADDRESS_LINE');
    if (ok === '1') return true;
    if (ok === '0') return false;
    try {
      rest('get', 'orders?select=address&limit=1', null, 'return=representation');
    } catch (e) {
      return false; // column not there yet: ask again next run
    }
    try {
      shopifyQuery(shopifyToken(), '{ orders(first: 1) { nodes { shippingAddress { address1 address2 } } } }', {});
      props.setProperty('ADDRESS_LINE', '1');
      return true;
    } catch (e) {
      if (/access|approved|denied|address/i.test(e.message)) { props.setProperty('ADDRESS_LINE', '0'); return false; }
      return false;
    }
  }

  /** Returned orders first: fetch their address and SKUs from Shopify by order name, 50 at a time (fast, so the
   *  Returns page fills within a run or two). Orders still missing an address are retried every 30 minutes. */
  function fillReturnOrders(maxMillis) {
    var withAddr = addressReady(), withItems = itemsReady();
    if (!withAddr && !withItems) return props.getProperty('SHOPIFY_NO_ADDRESS') === '1' ? 'Shopify app cannot read shipping addresses' : 'database not ready';
    if (Date.now() - Number(props.getProperty('RETURNS_FILL_AT') || 0) < 30 * 60000) return 'checked recently';
    var started = Date.now();
    var keys = {};
    for (var off = 0; ; off += 1000) {
      var part = rest('get', 'returns?select=order_key&order_key=not.is.null&order=order_key&limit=1000&offset=' + off, null, 'return=representation') || [];
      part.forEach(function (r) { keys[r.order_key] = true; });
      if (part.length < 1000) break;
    }
    var list = Object.keys(keys), todo = [];
    var missing = withAddr ? 'pincode=is.null' : 'skus=is.null';
    for (var i = 0; i < list.length; i += 150) {
      var got = rest('get', 'orders?select=order_name&' + missing + '&order_key=in.(' + list.slice(i, i + 150).map(encodeURIComponent).join(',') + ')', null, 'return=representation') || [];
      got.forEach(function (o) { todo.push(o.order_name); });
    }
    var includeCustomer = props.getProperty('SHOPIFY_INCLUDE_CUSTOMER') === '1';
    var query = 'query($q: String!) { orders(first: 50, query: $q) { nodes { ' + orderFields(includeCustomer, withAddr, withItems) + ' } } }';
    var token = shopifyToken(), done = 0;
    for (var j = 0; j < todo.length && Date.now() - started < maxMillis; j += 50) {
      var q = todo.slice(j, j + 50).map(function (n) { return 'name:"' + String(n).replace(/"/g, '') + '"'; }).join(' OR ');
      var json;
      try {
        json = shopifyQuery(token, query, { q: q });
      } catch (e) {
        if (withAddr && /shippingAddress|access|approved/i.test(e.message)) {
          props.setProperty('SHOPIFY_NO_ADDRESS', '1');
          setState('shopify:returns', { message: 'Error: the Shopify app is not allowed to read shipping addresses' });
          return 'Shopify app cannot read shipping addresses';
        }
        throw e;
      }
      var rows = json.data.orders.nodes.map(function (n) { return mapOrder(n, includeCustomer, withAddr, withItems); }).filter(Boolean);
      if (rows.length) rest('post', 'orders?on_conflict=order_key', rows, 'resolution=merge-duplicates,return=minimal');
      done += rows.length;
    }
    // checked every 30 minutes even when some orders can't be found in Shopify (retrying them every minute used up
    // the daily web-request quota: about 20 requests a run)
    props.setProperty('RETURNS_FILL_AT', String(Date.now()));
    var notFound = todo.length - done;
    var retMsg = !todo.length ? 'ok' : notFound > 0 ? (done ? done + ' updated · ' : '') + notFound + ' not found in Shopify' : done + ' returned orders updated';
    if (done || props.getProperty('RETURNS_MSG') !== retMsg) { // nothing new: no write (each write wakes every open page)
      setState('shopify:returns', { rows: done, message: retMsg });
      props.setProperty('RETURNS_MSG', retMsg);
    }
    return done + ' of ' + todo.length + ' returned orders';
  }

  /** One pass over the last 120 days of orders (by created date) so older orders get their city, state, pincode and SKUs. */
  function backfillAddresses(maxMillis) {
    var withAddr = addressReady(), withItems = itemsReady();
    // v3 runs once more over the last 60 days when the street address becomes available
    var withEmail = props.getProperty('SHOPIFY_INCLUDE_CUSTOMER') === '1' && emailReady();
    var doneKey = withEmail ? 'BACKFILL_V4_DONE' : withAddr === 'line' ? 'BACKFILL_V3_DONE' : 'BACKFILL_V2_DONE';
    var stateKey = withEmail ? 'shopify:backfill4' : withAddr === 'line' ? 'shopify:backfill3' : 'shopify:backfill';
    if ((!withAddr && !withItems) || props.getProperty(doneKey) === '1') {
      // the street-address run was replaced by the 60-day customer run: clear its old "in progress" label once
      if (doneKey === 'BACKFILL_V4_DONE' && props.getProperty('BF3_LABEL_FIXED') !== '1') {
        try { setState('shopify:backfill3', { message: 'done (covered by the customer email run)' }); props.setProperty('BF3_LABEL_FIXED', '1'); } catch (e) { /* next run */ }
      }
      return 'not needed';
    }
    var started = Date.now();
    var includeCustomer = props.getProperty('SHOPIFY_INCLUDE_CUSTOMER') === '1';
    var query = 'query($q: String!, $after: String) { orders(first: ' + (withItems ? 50 : 250) + ', after: $after, query: $q, sortKey: CREATED_AT) {' +
      ' pageInfo { hasNextPage endCursor } nodes { ' + orderFields(includeCustomer, withAddr, withItems) + ' } } }';
    var state = rest('get', 'sync_state?source=eq.' + stateKey + '&select=cursor', null, 'return=representation') || [];
    var since = (state[0] && state[0].cursor) || new Date(Date.now() - (withEmail || withAddr === 'line' ? 60 : 120) * 86400000).toISOString();
    var token = shopifyToken();
    var after = null, total = 0, newest = since, more = true;
    while (more && Date.now() - started < maxMillis) {
      var json = shopifyQuery(token, query, { q: "created_at:>='" + since + "'", after: after });
      var page = json.data.orders;
      var rows = page.nodes.map(function (n) { return mapOrder(n, includeCustomer, withAddr, withItems); }).filter(Boolean);
      if (rows.length) rest('post', 'orders?on_conflict=order_key', rows, 'resolution=merge-duplicates,return=minimal');
      page.nodes.forEach(function (n) { if (n.createdAt > newest) newest = n.createdAt; });
      total += rows.length;
      more = page.pageInfo.hasNextPage;
      after = page.pageInfo.endCursor;
      setState(stateKey, { cursor: newest, rows: total, message: more ? 'in progress' : 'done' });
    }
    if (!more) {
      props.setProperty(doneKey, '1');
      props.setProperty('BACKFILL_V2_DONE', '1');
      if (withAddr === 'line') props.setProperty('BACKFILL_V3_DONE', '1');
    }
    return total + ' orders' + (more ? ' (more next run)' : ' (done)');
  }

  /** Only one run at a time writes dashboard calls into the sheet (the timer and the dashboard's own request). */
  // (The script lock is held for a whole timer run, so this uses its own claim: write a ticket, wait, check it is still ours.)
  function withCallsLock(fn) {
    for (var i = 0; i < 20; i++) {
      var busy = String(props.getProperty('CALLS_BUSY') || '');
      var at = Number(busy.split(':')[0] || 0);
      if (!at || Date.now() - at > 120000) {
        var ticket = Date.now() + ':' + Math.random().toString(36).slice(2);
        props.setProperty('CALLS_BUSY', ticket);
        Utilities.sleep(400);
        if (props.getProperty('CALLS_BUSY') === ticket) {
          try { return fn(); } finally { if (props.getProperty('CALLS_BUSY') === ticket) props.deleteProperty('CALLS_BUSY'); }
        }
      }
      Utilities.sleep(1000);
    }
    return null;
  }

  /** Dashboard calls -> the sheet now: new calls added, undone calls removed. */
  function syncCallsNow(forceRemarks) {
    var out = withCallsLock(function () {
      var r = {};
      try { r.added = pushCallEntries(); } catch (e) { r.added = 'Error: ' + e.message; }
      try { r.removed = removeUndoneCalls(); } catch (e) { r.removed = 'Error: ' + e.message; }
      try { r.complaints = pushComplaints(); } catch (e) { r.complaints = 'Error: ' + e.message; }
      // remark edits: right away when the dashboard asks, otherwise a catch-up every 5 minutes
      if (forceRemarks || Date.now() - Number(props.getProperty('REMARKS_PUSH_AT') || 0) > 5 * 60000) {
        try { r.remarks = pushRemarkEdits(); } catch (e) { r.remarks = 'Error: ' + e.message; }
        props.setProperty('REMARKS_PUSH_AT', String(Date.now()));
      }
      return r;
    });
    return out || { busy: true };
  }

  /** Remarks edited in the dashboard -> the REMARKS cell of that call's row in the call sheet. The row is checked
   *  to still be the same order first; if rows moved, the order's last row is used. */
  function pushRemarkEdits() {
    var sheetId = props.getProperty('CALLS_SHEET_ID');
    if (!sheetId) return 'skipped (call sheet not set)';
    var list;
    try { list = rest('get', 'remark_edits?select=*&applied_at=is.null&error=is.null&order=id&limit=100', null, 'return=representation') || []; } catch (e) { return 'not ready'; }
    if (!list.length) return 'none';
    var sheet = SpreadsheetApp.openById(sheetId).getSheetByName('Order_confirmation_call');
    if (!sheet) throw new Error('Tab "Order_confirmation_call" not found');
    var width = sheet.getLastColumn(), lastRow = sheet.getLastRow();
    var header = sheet.getRange(2, 1, 1, width).getValues()[0].map(function (h) { return String(h).trim(); });
    var idCol = header.indexOf('Order Id'), remCol = -1;
    header.forEach(function (h, i) { if (remCol < 0 && /^remarks?$/i.test(h)) remCol = i; });
    if (idCol < 0 || remCol < 0) throw new Error('No "Order Id" or "REMARKS" column in row 2 of Order_confirmation_call');
    var ids = lastRow > 2 ? sheet.getRange(3, idCol + 1, lastRow - 2, 1).getValues() : [];
    var done = 0;
    list.forEach(function (x) {
      var row = null;
      var at = Number(x.sheet_row || 0);
      if (at >= 3 && at <= lastRow && orderKeyOf(ids[at - 3][0]) === x.order_key) row = at;
      if (!row) for (var i = ids.length - 1; i >= 0; i--) { if (orderKeyOf(ids[i][0]) === x.order_key) { row = i + 3; break; } }
      if (!row) { rest('patch', 'remark_edits?id=eq.' + x.id, { error: 'Order not found in the call sheet' }); return; }
      sheet.getRange(row, remCol + 1).setValue(x.remark || '');
      rest('patch', 'remark_edits?id=eq.' + x.id, { applied_at: new Date().toISOString(), sheet_row: row });
      done++;
    });
    SpreadsheetApp.flush();
    return done + ' remark(s) updated in the sheet';
  }

  /** Calls logged in the dashboard -> new rows at the end of the call sheet (the sheet stays the team's record). */
  function pushCallEntries() {
    var sheetId = props.getProperty('CALLS_SHEET_ID');
    if (!sheetId) return 'skipped (call sheet not set)';
    var pending;
    try {
      pending = rest('get', 'call_entries?select=*&sheet_row=is.null&sheet_error=is.null&undone_at=is.null&order=id&limit=200', null, 'return=representation') || [];
    } catch (e) {
      try { // before the undo columns exist
        pending = rest('get', 'call_entries?select=*&sheet_row=is.null&sheet_error=is.null&order=id&limit=200', null, 'return=representation') || [];
      } catch (x) {
        return 'not ready';
      }
    }
    if (!pending.length) return 'none';
    var sheet = SpreadsheetApp.openById(sheetId).getSheetByName('Order_confirmation_call');
    if (!sheet) throw new Error('Tab "Order_confirmation_call" not found');
    var width = sheet.getLastColumn();
    var header = sheet.getRange(2, 1, 1, width).getValues()[0].map(function (h) { return String(h).trim(); });
    var orderCol = header.indexOf('Order Id'), snoCol = header.indexOf('S.NO');
    if (orderCol < 0) throw new Error('No "Order Id" column in row 2 of Order_confirmation_call');
    // the last row that has an order ID (other columns may hold formulas further down)
    var lastRow = sheet.getLastRow(), lastUsed = 2, lastSno = 0;
    if (lastRow > 2) {
      var ids = sheet.getRange(3, orderCol + 1, lastRow - 2, 1).getValues();
      for (var i = ids.length - 1; i >= 0; i--) { if (String(ids[i][0]).trim() !== '') { lastUsed = i + 3; break; } }
      if (snoCol >= 0) {
        var snos = sheet.getRange(3, snoCol + 1, lastUsed - 2, 1).getValues();
        for (var j = snos.length - 1; j >= 0; j--) { var n = Number(snos[j][0]); if (snos[j][0] !== '' && !isNaN(n)) { lastSno = n + (snos.length - 1 - j); break; } }
      }
    }
    var done = 0;
    pending.forEach(function (e) {
      var row = buildCallRow(header, e, lastSno ? lastSno + done + 1 : null);
      var at = lastUsed + done + 1;
      // write only the cells we fill, so formulas in other columns stay
      row.forEach(function (v, k) { if (v !== null) sheet.getRange(at, k + 1).setValue(v); });
      rest('patch', 'call_entries?id=eq.' + e.id, { sheet_row: at, sheet_at: new Date().toISOString() });
      done++;
    });
    SpreadsheetApp.flush();
    return done + ' call(s) added to the sheet';
  }

  /** Complaints added or changed in the dashboard -> the "Complaint Sheet " tab of the call sheet (one row each, found
   *  again by its Complaint ID, so the team can sort the tab). Only the dashboard's own columns are written. */
  /** Where complaints go: the More sheets source whose name or tab says "complaint" (so the path can be changed in
   *  Settings), else the complaints tab of the call sheet with headers in row 2. */
  function complaintsTarget() {
    var src = extraSources().filter(function (x) { return /complaint/i.test(String(x.name || '') + ' ' + String(x.tab || '')); })[0];
    if (src && src.sheetId) return { sheetId: src.sheetId, tab: src.tab, headerRow: Number(src.headerRow) || 1 };
    var callsId = props.getProperty('CALLS_SHEET_ID');
    return callsId ? { sheetId: callsId, tab: null, headerRow: 2 } : null;
  }

  function complaintsSheet(t) {
    var book = SpreadsheetApp.openById(t.sheetId);
    var sheet = t.tab ? tabByName(book, t.tab) : book.getSheets().filter(function (x) { return /^complaint/i.test(x.getName().trim()); })[0];
    if (!sheet) throw new Error(t.tab ? 'Tab "' + t.tab + '" not found' : 'No complaints tab in the call sheet');
    return { book: book, sheet: sheet };
  }

  /** SKU -> short product name from the Master_UE More-sheets source (same rule as the dashboard). */
  function masterNames() {
    var rows;
    try { rows = rest('get', 'sheet_rows?select=data&source=ilike.*master*&limit=5000', null, 'return=representation') || []; } catch (e) { return {}; }
    if (!rows.length) return {};
    var keys = Object.keys(rows[0].data || {});
    var skuKey = keys.filter(function (k) { return /^\s*(product\s*)?sku\s*(code|id)?\s*$/i.test(k); })[0] || keys.filter(function (k) { return /sku/i.test(k); })[0];
    var nameKey = keys.filter(function (k) { return /product\s*name|item\s*name|^\s*name\s*$|title/i.test(k); })[0] || keys.filter(function (k) { return /product/i.test(k) && k !== skuKey; })[0];
    var out = {};
    if (!skuKey || !nameKey) return out;
    rows.forEach(function (r) {
      var sku = String((r.data || {})[skuKey] || '').trim().toUpperCase(), name = String((r.data || {})[nameKey] || '').trim();
      if (sku && name && !out[sku]) out[sku] = name;
    });
    return out;
  }

  /** The header row of the complaints tab, with any of our columns that are missing added at the end. A row that
   *  has none of our columns (empty, or just a title) gets our headers from column A. */
  function complaintHeaders(sheet, hr) {
    var width = Math.max(sheet.getLastColumn(), 1);
    var header = sheet.getRange(hr, 1, 1, width).getValues()[0].map(function (h) { return String(h).trim(); });
    if (!COMPLAINT_HEADERS.some(function (h) { return header.indexOf(h) >= 0; })) header = [];
    while (header.length && header[header.length - 1] === '') header.pop();
    var missing = COMPLAINT_HEADERS.filter(function (h) { return header.indexOf(h) < 0; });
    if (missing.length) {
      var startCol = header.length + 1;
      if (sheet.getMaxColumns() < header.length + missing.length) sheet.insertColumnsAfter(sheet.getMaxColumns(), header.length + missing.length - sheet.getMaxColumns());
      sheet.getRange(hr, startCol, 1, missing.length).setValues([missing]).setFontWeight('bold');
      header = header.concat(missing);
    }
    // a second copy of the headers right below (left from an earlier header row setting) is removed
    if (sheet.getLastRow() > hr) {
      var below = sheet.getRange(hr + 1, 1, 1, header.length).getValues()[0].map(function (h) { return String(h).trim(); });
      if (COMPLAINT_HEADERS.filter(function (h) { return below.indexOf(h) >= 0; }).length >= 5) sheet.deleteRow(hr + 1);
    }
    return header;
  }

  function pushComplaints() {
    var target = complaintsTarget();
    if (!target) return 'skipped (call sheet not set)';
    // headers go in as soon as the tab is chosen, even before the first complaint
    var where = target.sheetId + '|' + (target.tab || '') + '|' + target.headerRow;
    if (props.getProperty('COMPLAINTS_TAB_READY') !== where) {
      var first = complaintsSheet(target);
      complaintHeaders(first.sheet, target.headerRow);
      props.setProperty('COMPLAINTS_TAB_READY', where);
      // a new place: write every complaint there again
      try { rest('patch', 'complaints?sheet_dirty=is.false', { sheet_dirty: true, sheet_row: null }); } catch (e) { /* table not there yet */ }
    }
    // rows deleted or lost in the sheet by hand (e.g. while tidying the tab): write them again. Checked every 5 min.
    var now = Date.now();
    if (now - Number(props.getProperty('COMPLAINTS_CHECK_AT') || 0) > 5 * 60000) {
      props.setProperty('COMPLAINTS_CHECK_AT', String(now));
      try {
        var all = rest('get', 'complaints?select=id&deleted_at=is.null&sheet_dirty=is.false&limit=5000', null, 'return=representation') || [];
        if (all.length) {
          var chk = complaintsSheet(target).sheet, hdr = complaintHeaders(chk, target.headerRow), ic = hdr.indexOf('Complaint ID');
          var lastRow = chk.getLastRow(), have = {};
          if (ic >= 0 && lastRow > target.headerRow) {
            chk.getRange(target.headerRow + 1, ic + 1, lastRow - target.headerRow, 1).getValues()
              .forEach(function (r) { have[String(r[0]).trim()] = true; });
          }
          var lost = all.filter(function (c) { return !have['C-' + c.id]; }).map(function (c) { return c.id; });
          if (lost.length) rest('patch', 'complaints?id=in.(' + lost.join(',') + ')', { sheet_dirty: true, sheet_row: null });
        }
      } catch (e) { console.warn('complaints check: ' + e.message); }
    }
    var pending;
    try {
      pending = rest('get', 'complaints?select=*&sheet_dirty=is.true&order=id&limit=200', null, 'return=representation') || [];
    } catch (e) {
      return 'not ready';
    }
    if (!pending.length) return 'none';
    var opened = complaintsSheet(target), sheet = opened.sheet, hr = target.headerRow;
    var tz = opened.book.getSpreadsheetTimeZone() || 'Asia/Kolkata';
    var header = complaintHeaders(sheet, hr);
    var master = masterNames();
    var idCol = header.indexOf('Complaint ID'), snoCol = header.indexOf('S.NO'), first = hr + 1;
    var readIds = function () {
      var last = sheet.getLastRow();
      return last >= first ? sheet.getRange(first, idCol + 1, last - hr, 1).getValues().map(function (r) { return String(r[0]).trim(); }) : [];
    };
    var done = function (c, at) {
      rest('patch', 'complaints?id=eq.' + c.id + '&updated_at=eq.' + encodeURIComponent(c.updated_at),
        { sheet_dirty: false, sheet_row: at, sheet_at: new Date().toISOString(), sheet_error: null });
    };
    var failed = function (c, e) {
      rest('patch', 'complaints?id=eq.' + c.id, { sheet_error: String(e.message || e).slice(0, 300), sheet_at: new Date().toISOString() });
    };
    // removed in the dashboard: delete their rows (bottom first)
    var ids = readIds(), removed = 0;
    var gone = pending.filter(function (c) { return c.deleted_at; });
    gone.map(function (c) { return { c: c, at: ids.indexOf('C-' + c.id) >= 0 ? ids.indexOf('C-' + c.id) + first : 0 }; })
      .sort(function (a, b) { return b.at - a.at; })
      .forEach(function (x) {
        try { if (x.at) { sheet.deleteRow(x.at); removed++; } done(x.c, null); } catch (e) { failed(x.c, e); }
      });
    // added or changed: write their rows
    if (removed) ids = readIds();
    var lastUsed = hr;
    for (var i = ids.length - 1; i >= 0; i--) { if (ids[i] !== '') { lastUsed = i + first; break; } }
    var added = 0, updated = 0;
    pending.filter(function (c) { return !c.deleted_at; }).forEach(function (c) {
      try {
        var key = 'C-' + c.id;
        var at = ids.indexOf(key) >= 0 ? ids.indexOf(key) + first : 0;
        var cells = complaintCells(c, tz, master);
        if (!at) { at = ++lastUsed; ids[at - first] = key; added++; } else { updated++; }
        header.forEach(function (h, k) {
          if (Object.prototype.hasOwnProperty.call(cells, h)) sheet.getRange(at, k + 1).setValue(cells[h]);
        });
        done(c, at);
      } catch (e) {
        failed(c, e);
      }
    });
    // S.NO: 1, 2, 3… down the rows that hold a complaint, shown as plain numbers
    if (snoCol >= 0 && ids.length) {
      var n = 0;
      var snos = ids.map(function (x) { return [x ? ++n : '']; });
      sheet.getRange(first, snoCol + 1, snos.length, 1).setNumberFormat('0').setValues(snos);
    }
    SpreadsheetApp.flush();
    return added + ' added, ' + updated + ' updated, ' + removed + ' removed in the complaints tab';
  }

  /** Calls undone in the dashboard -> their rows are deleted from the call sheet (bottom row first). An undone call
   *  that never reached the sheet just gets marked. */
  function removeUndoneCalls() {
    var sheetId = props.getProperty('CALLS_SHEET_ID');
    if (!sheetId) return 'skipped (call sheet not set)';
    var list;
    try {
      list = rest('get', 'call_entries?select=*&undone_at=not.is.null&sheet_removed_at=is.null&order=id&limit=100', null, 'return=representation') || [];
    } catch (e) {
      return 'not ready';
    }
    if (!list.length) return 'none';
    var stamp = function (e, err) { rest('patch', 'call_entries?id=eq.' + e.id, { sheet_removed_at: new Date().toISOString(), sheet_error: err || null }); };
    var onSheet = list.filter(function (e) { return e.sheet_row; });
    list.filter(function (e) { return !e.sheet_row; }).forEach(function (e) { stamp(e); });
    if (!onSheet.length) return list.length + ' undone (not in the sheet yet)';
    var sheet = SpreadsheetApp.openById(sheetId).getSheetByName('Order_confirmation_call');
    if (!sheet) throw new Error('Tab "Order_confirmation_call" not found');
    var width = sheet.getLastColumn(), lastRow = sheet.getLastRow();
    var header = sheet.getRange(2, 1, 1, width).getValues()[0].map(function (h) { return String(h).trim(); });
    var values = lastRow > 2 ? sheet.getRange(3, 1, lastRow - 2, width).getValues() : [];
    var found = onSheet.map(function (e) { return { e: e, row: findCallRow(header, values, e) }; });
    found.sort(function (a, b) { return (b.row || 0) - (a.row || 0); });
    var removed = 0, used = {};
    found.forEach(function (x) {
      if (!x.row || used[x.row]) { stamp(x.e, 'Undo: row not found in the call sheet'); return; }
      used[x.row] = true;
      sheet.deleteRow(x.row);
      stamp(x.e);
      removed++;
    });
    SpreadsheetApp.flush();
    return removed + ' undone call(s) removed from the sheet';
  }

  /** New code on GitHub -> used from the next run (about a minute) instead of waiting for the loader's 10-minute cache.
   *  Uses the loader's own helpers (Code.gs is loaded in the same global scope) when they are there. */
  function refreshCode(gapMs) {
    var now = Date.now();
    if (now - Number(props.getProperty('CODE_CHECK_AT') || 0) < (gapMs || 290000)) return 'checked recently';
    props.setProperty('CODE_CHECK_AT', String(now));
    var base = typeof REPO_RAW_ === 'string' ? REPO_RAW_ : 'https://raw.githubusercontent.com/roshan-054/support-dashboard/main/';
    var r = fetchUrl(base + 'apps-script/app.js?t=' + now, { muteHttpExceptions: true, headers: { 'Cache-Control': 'no-cache' } });
    if (r.getResponseCode() !== 200) return 'GitHub answered ' + r.getResponseCode();
    var code = r.getContentText();
    if (code.indexOf('order-dashboard-app') === -1 || code.indexOf('var DashboardApp') === -1) return 'incomplete file';
    var sha = typeof appSha_ === 'function' ? appSha_(code) : String(code.length);
    if (sha === props.getProperty('APP_SHA')) return 'up to date';
    if (typeof appToCache_ === 'function') appToCache_(code);
    else CacheService.getScriptCache().remove('app:n');
    if (typeof appBackup_ === 'function') { try { appBackup_(code); } catch (e) { /* backup is optional */ } }
    props.setProperty('APP_SHA', sha);
    props.setProperty('APP_LOADED_AT', new Date().toISOString());
    return 'new code loaded';
  }

  // ---- Scheduled run -------------------------------------------------------------------------

  // Runs on the timer (catch-up) and, within seconds, whenever someone edits a synced sheet
  // (the sheets get an "on change" trigger that calls tick). Edits that arrive while a sync is
  // running are queued and picked up by the same run.
  var TRIGGERS_VERSION = '3';
  function triggersMark() { return [TRIGGERS_VERSION, props.getProperty('TRIGGERS_REV') || '', syncEvery()].join(':'); }

  // Google's daily web-request limit is per Google account. A second account with access to this script and the sheets
  // can run syncNow once: it gets its own timer, and from then on one account syncs while the other stands by. The one
  // standing by takes over when the other hits its limit or stops, so nothing ever syncs twice.
  function myRunnerId() {
    var id = mine.getProperty('RUNNER_ID');
    if (!id) { id = Utilities.getUuid(); mine.setProperty('RUNNER_ID', id); }
    return id;
  }
  function syncLead() {
    try { return JSON.parse(props.getProperty('SYNC_LEAD') || 'null'); } catch (e) { return null; }
  }
  function otherAccountSyncs() {
    var lead = syncLead();
    return !!lead && lead.id !== myRunnerId() && Date.now() - lead.at < Math.max(15, 2 * syncEvery() + 5) * 60000;
  }
  /** Before an account gets its timer: can it open both main sheets? */
  function checkSheetAccess() {
    [['CALLS_SHEET_ID', 'call sheet'], ['WAREHOUSE_SHEET_ID', 'warehouse sheet']].forEach(function (x) {
      var id = props.getProperty(x[0]);
      if (!id) return;
      try { SpreadsheetApp.openById(id).getName(); } catch (e) {
        throw new Error('This Google account cannot open the ' + x[1] + '. Share the sheet with it as Editor, then run syncNow again. (' + e.message + ')');
      }
    });
  }

  function tick() {
    if (mine.getProperty('TRIGGERS_MARK') !== triggersMark()) {
      checkSheetAccess();
      installTriggers();
      console.log('This Google account now has its own sync timer.');
    }
    if (otherAccountSyncs()) {
      console.log('Standing by: another Google account is running the sync.');
      return 'standing by (another Google account runs the sync)';
    }
    var lock = LockService.getScriptLock();
    if (!lock.tryLock(1000)) { props.setProperty('SYNC_PENDING', '1'); return 'queued (a sync is running)'; }
    var out = {}, started = Date.now(), hitBefore = mine.getProperty('QUOTA_HIT_AT');
    try {
      if (otherAccountSyncs()) return 'standing by (another Google account runs the sync)'; // it started while we waited
      // a limit hit before this code was loaded
      var hit = Number(mine.getProperty('QUOTA_HIT_AT') || 0);
      if (!learnedBudget() && Date.now() - hit < 24 * 3600000) learnBudget();
      // Google's daily limit was hit: wait 30 minutes before trying again (each try would fail and waste the run)
      if (Date.now() - Number(mine.getProperty('QUOTA_HIT_AT') || 0) < 30 * 60000) {
        dropLead();
        props.setProperty('LAST_RUN', JSON.stringify({ at: new Date().toISOString(), result: { paused: 'Google daily web-request limit reached; trying again within 30 minutes' } }));
        return 'paused (daily limit)';
      }
      var lead = syncLead(), me = myRunnerId();
      if (!lead || lead.id !== me) { // just took over: don't wait for the other account's gaps
        ['LAST_MIGRATION_CHECK', 'LAST_SHOPIFY_RUN', 'CALLS_PUSH_AT', 'SHEETS_AT', 'EXTRA_SYNC_AT', 'HEARTBEAT_AT', 'SETTINGS_AT'].forEach(function (k) { props.deleteProperty(k); });
      }
      props.setProperty('SYNC_LEAD', JSON.stringify({ id: me, at: started }));
      var level = budgetLevel();
      out.budget = usage24() + ' of ' + fetchBudget() + ' web requests in 24 h' + (level ? (level === 2 ? ' (essentials only)' : ' (slowed down)') : '');
      var now = Date.now();
      // database updates: at most every 5 minutes
      if (now - Number(props.getProperty('LAST_MIGRATION_CHECK') || 0) > every(level, 5, 15, 30) * 60000) {
        try { out.database = applyMigrations(); } catch (e) { out.database = 'Error: ' + e.message; console.error(e); }
        props.setProperty('LAST_MIGRATION_CHECK', String(now));
      }
      try { out.code = refreshCode(every(level, 5, 15, 30) * 60000 - 10000); } catch (e) { out.code = 'Error: ' + e.message; }
      // after the database update that stops full rewrites (sync_prune exists), clean the tables once
      if (props.getProperty('MAINT_DONE') !== MAINT_VERSION && props.getProperty('PRUNE_OK') === '1') {
        try { out.maintenance = maintainDb(); } catch (e) { out.maintenance = 'Error: ' + e.message; }
      }
      // dashboard calls/complaints -> sheet: catch-up every 10 minutes (each check is a few web requests; the
      // dashboard asks for its own calls right away when they are logged)
      if (Date.now() - Number(props.getProperty('CALLS_PUSH_AT') || 0) > every(level, 10, 10, 15) * 60000 - 10000) {
        out.calls = syncCallsNow();
        props.setProperty('CALLS_PUSH_AT', String(Date.now()));
      }
      // sheet edits: every run normally; at most every 5 minutes when the budget is nearly used
      if (level < 2 || Date.now() - Number(props.getProperty('SHEETS_AT') || 0) > 5 * 60000 - 10000) {
        do {
          props.deleteProperty('SYNC_PENDING');
          out.sheets = syncSheets();
        } while (props.getProperty('SYNC_PENDING') && Date.now() - started < 200000);
        props.setProperty('SHEETS_AT', String(Date.now()));
      }
      // Shopify: every 5 minutes, like VMS. Every minute was over half of all our web requests.
      if (Date.now() - Number(props.getProperty('LAST_SHOPIFY_RUN') || 0) > every(level, 5, 5, 15) * 60000 - 10000) {
        var inDb = shopifyInDb();
        if (inDb) out.shopify = 'runs in Supabase';
        else try { out.shopify = syncShopify(Math.max(30000, 280000 - (Date.now() - started))); } catch (e) { out.shopify = 'Error: ' + e.message; console.error(e); }
        // the fill-ins and one-time back-fills are optional: only while under half the daily budget
        var left = level ? 0 : 300000 - (Date.now() - started);
        if (left > 60000) {
          try { out.returnOrders = fillReturnOrders(left - 45000); } catch (e) { out.returnOrders = 'Error: ' + e.message; console.error(e); }
          left = level ? 0 : 300000 - (Date.now() - started);
        }
        if (left > 60000) {
          try { out.shipping = inDb ? 'runs in Supabase' : fillShipStatus(left - 45000); } catch (e) { out.shipping = 'Error: ' + e.message; console.error(e); }
          left = level ? 0 : 300000 - (Date.now() - started);
        }
        if (left > 60000) {
          try { out.addresses = backfillAddresses(left - 45000); } catch (e) { out.addresses = 'Error: ' + e.message; console.error(e); }
        }
        left = level ? 0 : 300000 - (Date.now() - started);
        if (left > 60000) {
          try { out.coupons = backfillCoupons(left - 45000); } catch (e) { out.coupons = 'Error: ' + e.message; console.error(e); }
        }
        props.setProperty('LAST_SHOPIFY_RUN', String(Date.now()));
      }
      props.setProperty('LAST_RUN', JSON.stringify({ at: new Date().toISOString(), result: out }));
      // heartbeat every 2 minutes, settings copy every 5 minutes: both cost web requests on every run
      if (Date.now() - Number(props.getProperty('HEARTBEAT_AT') || 0) > every(level, 2, 5, 10) * 60000 - 5000) {
        try { setState('heartbeat', { message: 'ok' }); props.setProperty('HEARTBEAT_AT', String(Date.now())); } catch (e) { /* table may be missing on the very first run */ }
      }
      if (Date.now() - Number(props.getProperty('SETTINGS_AT') || 0) > every(level, 5, 10, 20) * 60000 - 10000) {
        publishSettings();
        props.setProperty('SETTINGS_AT', String(Date.now()));
      }
      try { publishLinkToSheet(); } catch (e) { console.error('Dashboard link tab: ' + e.message); }
      try { allowResetLinks(); } catch (e) { console.error('Password reset links: ' + e.message); }
      if (mine.getProperty('QUOTA_HIT_AT') === hitBefore) console.log('This Google account is running the sync. ' + JSON.stringify(out));
      else console.warn('Google\'s daily limit is reached for this Google account. ' + JSON.stringify(out));
      return out;
    } finally {
      if (mine.getProperty('QUOTA_HIT_AT') !== hitBefore) dropLead(); // limit reached in this run: let the other account sync
      saveUsage();
      lock.releaseLock();
    }
  }
  function dropLead() {
    var lead = syncLead();
    if (lead && lead.id === myRunnerId()) props.deleteProperty('SYNC_LEAD');
  }

  /** Copy the non-secret settings into Supabase, so the dashboard reads them from the database. */
  function publishSettings(withDatabase) {
    try {
      var s = status(!withDatabase);
      if (!withDatabase) {
        var old = rest('get', 'app_settings?id=eq.1&select=data', null, 'return=representation') || [];
        s.database = (old[0] && old[0].data && old[0].data.database) || null;
      }
      rest('post', 'app_settings?on_conflict=id', [{ id: 1, data: s, updated_at: new Date().toISOString() }], 'resolution=merge-duplicates,return=minimal');
    } catch (e) {
      console.error('publishSettings: ' + e.message);
    }
  }

  // Apps Script time triggers only allow these steps: every 1/5/10/15/30 minutes or 1/2/4/6/8/12 hours.
  var SYNC_STEPS = [1, 5, 10, 15, 30, 60, 120, 240, 360, 480, 720];

  function syncEvery() {
    var m = Number(props.getProperty('SYNC_EVERY_MIN'));
    return SYNC_STEPS.indexOf(m) >= 0 ? m : 10;
  }

  function installTriggers(minutes) {
    var m = minutes || syncEvery();
    if (SYNC_STEPS.indexOf(m) < 0) throw new Error('Pick one of: ' + SYNC_STEPS.join(', ') + ' minutes');
    ScriptApp.getProjectTriggers().forEach(function (t) {
      if (t.getHandlerFunction() === 'tick') ScriptApp.deleteTrigger(t);
    });
    var b = ScriptApp.newTrigger('tick').timeBased();
    (m < 60 ? b.everyMinutes(m) : b.everyHours(m / 60)).create();
    props.setProperty('SYNC_EVERY_MIN', String(m));
    // near real time: every synced sheet calls tick when someone changes it
    var ids = {};
    // Only the two main sheets: an extra sheet written by another app all day (the VMS log) fired a run on every
    // write and used up the daily UrlFetch quota. Extra sheets sync on the timer.
    ['CALLS_SHEET_ID', 'WAREHOUSE_SHEET_ID'].forEach(function (k) { var id = props.getProperty(k); if (id) ids[id] = true; });
    var live = [];
    Object.keys(ids).forEach(function (id) {
      try {
        ScriptApp.newTrigger('tick').forSpreadsheet(id).onChange().create();
        live.push(id);
      } catch (e) {
        console.error('Live sync trigger for ' + id + ': ' + e.message);
      }
    });
    props.setProperty('LIVE_SHEETS', JSON.stringify(live));
    mine.setProperty('TRIGGERS_MARK', triggersMark());
    return m;
  }

  // The /exec link of the web app. ScriptApp.getService().getUrl() can give the /dev test link, which only
  // works inside the editor, so a /dev link is never used; the dashboard saves the real one (setWebAppUrl).
  function webAppUrl() {
    var saved = props.getProperty('WEB_APP_URL');
    if (saved) return saved;
    var url = '';
    try { url = ScriptApp.getService().getUrl() || ''; } catch (e) { /* not deployed */ }
    return /\/exec$/.test(url) ? url : '';
  }

  function connectLink() {
    var webApp = webAppUrl();
    var data = JSON.stringify({ u: supabaseUrl, k: keys().publishable, a: webApp });
    var enc = Utilities.base64EncodeWebSafe(data, Utilities.Charset.UTF_8).replace(/=+$/, '');
    return String(config.dashboardUrl).replace(/\/?$/, '/') + '#connect=' + enc;
  }

  // Writes the team link (public values only) to a hidden "Dashboard link" tab of the calls sheet, once,
  // so it can be built into the dashboard and nobody has to paste a link.
  function publishLinkToSheet() {
    var id = props.getProperty('CALLS_SHEET_ID');
    if (!id) return;
    var link = connectLink();
    if (props.getProperty('LINK_TAB') === link) return;
    var ss = SpreadsheetApp.openById(id);
    var sh = ss.getSheetByName('Dashboard link') || ss.insertSheet('Dashboard link');
    sh.getRange(1, 1, 2, 1).setValues([['Dashboard team link (public values only; safe to keep)'], [link]]);
    if (!sh.isSheetHidden()) sh.hideSheet();
    props.setProperty('LINK_TAB', link);
  }

  // "Forgot password" emails must link back to the dashboard: Supabase only redirects to allowed addresses.
  // Also puts a code in the reset email, so people can type it on the sign-in page instead of relying on the link.
  var AUTH_CFG_VERSION = '2';
  function allowResetLinks() {
    if (!config.dashboardUrl || !config.accessToken) return;
    var url = String(config.dashboardUrl).replace(/\/?$/, '/');
    if (props.getProperty('AUTH_URLS') === url + '|' + AUTH_CFG_VERSION) return;
    var cur = mgmt('get', '/v1/projects/' + ref + '/config/auth') || {};
    var list = String(cur.uri_allow_list || '').split(',').map(function (x) { return x.trim(); }).filter(Boolean);
    [url, url + '**'].forEach(function (u) { if (list.indexOf(u) < 0) list.push(u); });
    var patch = {
      uri_allow_list: list.join(','),
      mailer_otp_exp: 3600,
      mailer_subjects_recovery: 'Your password reset code',
      mailer_templates_recovery_content:
        '<h2>Reset your password</h2>' +
        '<p>Your code is:</p><p style="font-size:28px;font-weight:700;letter-spacing:4px">{{ .Token }}</p>' +
        '<p>Type it on the dashboard sign-in page, under "Forgot password?". It works for 1 hour.</p>' +
        '<p>Or <a href="{{ .ConfirmationURL }}">open this link</a> to set a new password.</p>' +
        '<p>If you didn\'t ask for this, ignore this email.</p>'
    };
    if (!cur.site_url || /localhost/.test(cur.site_url)) patch.site_url = url;
    mgmt('patch', '/v1/projects/' + ref + '/config/auth', patch);
    props.setProperty('AUTH_URLS', url + '|' + AUTH_CFG_VERSION);
  }

  function randomPassword() {
    var abc = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    var out = '';
    for (var i = 0; i < 14; i++) out += abc.charAt(Math.floor(Math.random() * abc.length));
    return out;
  }

  function findUser(email) {
    var rows = runSql("select id from auth.users where lower(email) = lower('" + String(email).replace(/'/g, "''") + "')");
    return rows && rows[0] ? rows[0].id : null;
  }

  function addUser(email, role, name, password) {
    email = String(email || '').trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('Enter a valid email');
    if (['admin', 'cs', 'warehouse', 'viewer'].indexOf(role) < 0) throw new Error('Unknown role');
    var pw = password || randomPassword();
    if (pw.length < 8) throw new Error('Password must be at least 8 characters');
    var id = findUser(email);
    if (id) authAdmin('put', 'users/' + id, { password: pw, email_confirm: true });
    else id = authAdmin('post', 'users', { email: email, password: pw, email_confirm: true }).id;
    rest('post', 'staff?on_conflict=user_id', [{ user_id: id, email: email, role: role, name: name || null, active: true }],
      'resolution=merge-duplicates,return=minimal');
    return { email: email, password: pw };
  }

  /** Run once from the editor (loader: setup). */
  function setup() {
    need(ref, 'SUPABASE_PROJECT_REF in Code.gs');
    need(config.accessToken, 'SUPABASE_ACCESS_TOKEN in Code.gs');
    if (config.callsSheet) props.setProperty('CALLS_SHEET_ID', sheetIdFromLink(config.callsSheet));
    if (config.warehouseSheet) props.setProperty('WAREHOUSE_SHEET_ID', sheetIdFromLink(config.warehouseSheet));
    keys();
    console.log('1/4 Database: ' + JSON.stringify(applyMigrations()));
    if (config.adminEmail) {
      var existing = findUser(config.adminEmail);
      if (existing) {
        rest('post', 'staff?on_conflict=user_id', [{ user_id: existing, email: String(config.adminEmail).toLowerCase(), role: 'admin', active: true }],
          'resolution=merge-duplicates,return=minimal');
        // Running setup is also the way back in for a locked-out admin: it prints a fresh password.
        var fresh = randomPassword();
        authAdmin('put', 'users/' + existing, { password: fresh, email_confirm: true });
        console.log('2/4 Admin ' + config.adminEmail + ': NEW PASSWORD ' + fresh + '   (sign in with it, then change it with the key button next to Sign out)');
      } else {
        var u = addUser(config.adminEmail, 'admin', null, null);
        console.log('2/4 Admin login created. Email: ' + u.email + '   Password: ' + u.password + '   (change it in Settings > Users)');
      }
    }
    var every = installTriggers();
    console.log('3/4 Automatic sync every ' + every + ' minutes: on.');
    console.log('4/4 First sync: ' + JSON.stringify(tick()));
    console.log('Open your dashboard with this link (share it with your team, it holds no secrets):\n' + connectLink());
    if (!webAppUrl()) {
      console.log('Then: in Apps Script open Deploy > Manage deployments, copy the Web app URL (it ends with /exec) and paste it in the dashboard under Settings > Apps Script web app URL.');
    }
  }

  // ---- Web app (dashboard Settings) ----------------------------------------------------------

  function currentStaff(accessToken) {
    if (!accessToken) throw new Error('Please sign in again');
    var r = http(supabaseUrl + '/auth/v1/user', { headers: { apikey: keys().publishable, Authorization: 'Bearer ' + accessToken } });
    if (r.code !== 200 || !r.json || !r.json.id) throw new Error('Please sign in again');
    var staff = rest('get', 'staff?user_id=eq.' + encodeURIComponent(r.json.id) + '&active=is.true&select=user_id,email,role', null, 'return=representation') || [];
    if (!staff.length) throw new Error('Your login is not on the staff list');
    return staff[0];
  }

  function status(lite) {
    var lastRun = props.getProperty('LAST_RUN');
    var mig = null;
    if (!lite) { try { mig = migrationStatus(); } catch (e) { mig = { error: e.message }; } }
    return {
      sheets: {
        calls: props.getProperty('CALLS_SHEET_ID') || '',
        warehouse: props.getProperty('WAREHOUSE_SHEET_ID') || '',
        extra: extraSources()
      },
      shopify: {
        store: shopifyStore(),
        mode: props.getProperty('SHOPIFY_ACCESS_TOKEN') ? 'token' : (props.getProperty('SHOPIFY_CLIENT_ID') ? 'client' : ''),
        token: mask(props.getProperty('SHOPIFY_ACCESS_TOKEN')),
        clientId: mask(props.getProperty('SHOPIFY_CLIENT_ID')),
        includeCustomer: props.getProperty('SHOPIFY_INCLUDE_CUSTOMER') === '1'
      },
      database: mig,
      schedule: { everyMinutes: syncEvery(), options: SYNC_STEPS, live: JSON.parse(props.getProperty('LIVE_SHEETS') || '[]').length, active: ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === 'tick'; }) },
      lastRun: lastRun ? JSON.parse(lastRun) : null,
      queue: { pending: !!props.getProperty('SYNC_PENDING') },
      compare: JSON.parse(props.getProperty('LAST_COMPARE') || 'null'),
      script: { version: config.version || '', loadedAt: config.loadedAt || '' },
      budget: { used: usage24(), limit: fetchBudget(), level: budgetLevel(), pausedAt: mine.getProperty('QUOTA_HIT_AT') || '' }
    };
  }

  var ACTIONS = {
    status: function (p) { return status(!!p.lite); },

    setWebAppUrl: function (p) {
      var url = String(p.url || '').trim();
      if (!/^https:\/\/script\.google\.com\/(a\/[^\/]+\/)?macros\/s\/[\w-]+\/exec$/.test(url)) throw new Error('The web app link must end with /exec');
      props.setProperty('WEB_APP_URL', url);
      return { link: connectLink() };
    },

    saveSheets: function (p) {
      props.setProperty('TRIGGERS_REV', String(Date.now())); // re-create the live sync triggers on the next run
      ['calls', 'warehouse'].forEach(function (k) {
        if (p[k] === undefined) return;
        var id = sheetIdFromLink(p[k]);
        if (!id) throw new Error('That does not look like a Google Sheet link: ' + p[k]);
        SpreadsheetApp.openById(id); // fails early if this Google account cannot open it
        props.setProperty(k === 'calls' ? 'CALLS_SHEET_ID' : 'WAREHOUSE_SHEET_ID', id);
        props.deleteProperty('HASH_' + (k === 'calls' ? 'cs_calls' : 'wh_orders'));
      });
      return status();
    },

    saveShopify: function (p) {
      if (p.store !== undefined) props.setProperty('SHOPIFY_STORE', String(p.store).trim());
      if (p.token) {
        props.setProperty('SHOPIFY_ACCESS_TOKEN', String(p.token).trim());
        props.deleteProperty('SHOPIFY_CLIENT_ID'); props.deleteProperty('SHOPIFY_CLIENT_SECRET');
      }
      if (p.clientId && p.clientSecret) {
        props.setProperties({ SHOPIFY_CLIENT_ID: String(p.clientId).trim(), SHOPIFY_CLIENT_SECRET: String(p.clientSecret).trim() });
        props.deleteProperty('SHOPIFY_ACCESS_TOKEN');
      }
      if (p.includeCustomer !== undefined) props.setProperty('SHOPIFY_INCLUDE_CUSTOMER', p.includeCustomer ? '1' : '0');
      CacheService.getScriptCache().remove('shopify_token');
      // check it works right away
      shopifyQuery(shopifyToken(), '{ shop { name } }', {});
      shopifyInDb(); // hand the new settings to the sync in Supabase
      return status();
    },

    listTabs: function (p) {
      var id = sheetIdFromLink(p.link);
      if (!id) throw new Error('That does not look like a Google Sheet link');
      var ss = SpreadsheetApp.openById(id);
      return { title: ss.getName(), tabs: ss.getSheets().map(function (sh) { return sh.getName(); }) };
    },

    addSource: function (p) {
      props.setProperty('TRIGGERS_REV', String(Date.now())); // re-create the live sync triggers on the next run
      var name = sourceSlug(p.name);
      if (!name) throw new Error('Give the sheet a short name, e.g. aisensy');
      var id = sheetIdFromLink(p.link);
      if (!id) throw new Error('That does not look like a Google Sheet link');
      var src = { name: name, label: String(p.name).trim(), sheetId: id, tab: String(p.tab || '').trim(), headerRow: Math.max(1, Number(p.headerRow) || 1), includePersonal: !!p.includePersonal };
      if (!src.tab) throw new Error('Pick the tab to sync');
      try { applyMigrations(); } catch (e) { /* the table may already exist */ }
      var built = readExtra(src); // fails early if the sheet or tab cannot be opened
      if (!built.header.length) throw new Error('Row ' + src.headerRow + ' of "' + src.tab + '" has no column names');
      src.columns = built.header.slice(0, 60);
      var list = extraSources().filter(function (x) { return x.name !== name; });
      list.push(src);
      props.setProperty('EXTRA_SOURCES', JSON.stringify(list));
      props.deleteProperty('HASH_extra_' + name);
      var result = syncExtra(src);
      return { result: result, status: status(true) };
    },

    removeSource: function (p) {
      props.setProperty('TRIGGERS_REV', String(Date.now())); // re-create the live sync triggers on the next run
      var name = sourceSlug(p.name);
      props.setProperty('EXTRA_SOURCES', JSON.stringify(extraSources().filter(function (x) { return x.name !== name; })));
      props.deleteProperty('HASH_extra_' + name);
      rest('delete', 'sheet_rows?source=eq.' + encodeURIComponent(name));
      rest('delete', 'sync_state?source=eq.' + encodeURIComponent('extra:' + name));
      return status(true);
    },

    resetShopifySync: function () {
      rest('delete', 'sync_state?source=eq.shopify:orders');
      return status();
    },

    syncNow: function () { return { result: tick() }; },

    setSyncEvery: function (p) {
      installTriggers(Number(p.minutes));
      return status();
    },

    resyncSheets: function () {
      SOURCES.forEach(function (s) { props.deleteProperty('HASH_' + s.table); });
      extraSources().forEach(function (x) { props.deleteProperty('HASH_extra_' + x.name); });
      var result = syncSheets(true);
      return { result: result, compare: compareSheets() };
    },

    compare: function () { return compareSheets(); },

    applyUpdates: function () { return applyMigrations(); },

    runSql: function (p) {
      var sql = String(p.sql || '').trim();
      if (!sql) throw new Error('Type some SQL first');
      var rows = runSql(sql);
      return { rows: Array.isArray(rows) ? rows.slice(0, 500) : rows, count: Array.isArray(rows) ? rows.length : null };
    },

    addUser: function (p) { return addUser(p.email, p.role, p.name, p.password); },

    updateUser: function (p) {
      var patch = {};
      if (p.role !== undefined) {
        if (['admin', 'cs', 'warehouse', 'viewer'].indexOf(p.role) < 0) throw new Error('Unknown role');
        patch.role = p.role;
      }
      if (p.active !== undefined) patch.active = !!p.active;
      if (p.name !== undefined) patch.name = p.name || null;
      rest('patch', 'staff?user_id=eq.' + encodeURIComponent(p.userId), patch);
      return { ok: true };
    },

    resetPassword: function (p) {
      var pw = p.password || randomPassword();
      if (pw.length < 8) throw new Error('Password must be at least 8 characters');
      authAdmin('put', 'users/' + encodeURIComponent(p.userId), { password: pw });
      return { password: pw };
    }
  };

  // Actions any active staff member may run (no secrets returned, nothing logged).
  var STAFF_ACTIONS = {
    syncCalls: function () { return syncCallsNow(); },
    syncRemarks: function () { return syncCallsNow(true); },
    syncComplaints: function () { return syncCallsNow(); },

    /** One order straight from Shopify: street address, email, name and phone, saved to the database. */
    orderDetails: function (p) {
      var key = String(p.orderKey || '').replace(/[^\w-]/g, '');
      if (!key) throw new Error('Order missing');
      var have = rest('get', 'orders?order_key=eq.' + encodeURIComponent(key) + '&select=order_name', null, 'return=representation') || [];
      var name = (have[0] && have[0].order_name) || key;
      var token = shopifyToken();
      var q = 'name:"' + String(name).replace(/"/g, '') + '"';
      var base = 'id name createdAt updatedAt cancelledAt displayFinancialStatus displayFulfillmentStatus paymentGatewayNames tags totalPriceSet { shopMoney { amount } } lineItems(first: 30) { nodes { sku title quantity } }';
      var json, blocked = [];
      try {
        json = shopifyQuery(token, '{ orders(first: 1, query: ' + JSON.stringify(q) + ') { nodes { ' + base + ' email shippingAddress { name phone address1 address2 city province zip } customer { displayName phone } } } }', {});
      } catch (e) {
        if (!/access|approved|denied|protected|email|address/i.test(e.message)) throw e;
        blocked.push(String(e.message).slice(0, 200));
        try {
          json = shopifyQuery(token, '{ orders(first: 1, query: ' + JSON.stringify(q) + ') { nodes { ' + base + ' shippingAddress { name phone address1 address2 city province zip } customer { displayName phone } } } }', {});
          blocked = ['email'];
        } catch (e2) {
          json = shopifyQuery(token, '{ orders(first: 1, query: ' + JSON.stringify(q) + ') { nodes { ' + base + ' shippingAddress { city province zip } } } }', {});
          blocked = ['email', 'address'];
        }
      }
      var n = json.data.orders.nodes[0];
      if (!n) throw new Error('Shopify has no order ' + name);
      var s = n.shippingAddress || {}, c = n.customer || {};
      var row = { order_key: key };
      var address = [s.address1, s.address2].filter(function (x) { return x && String(x).trim(); }).join(', ') || null;
      var out = { address: address, email: n.email ? String(n.email).trim().toLowerCase() : null, city: s.city || null, state: s.province || null,
        pincode: s.zip ? String(s.zip).replace(/\s+/g, '') : null, customer_name: s.name || c.displayName || null, phone: s.phone || c.phone || null, blocked: blocked };
      out.items = ((n.lineItems && n.lineItems.nodes) || []).map(function (x) {
        return { sku: x.sku ? String(x.sku).trim() : null, title: x.title || null, qty: Number(x.quantity) || 1 };
      });
      ['address', 'email', 'city', 'state', 'pincode', 'customer_name', 'phone'].forEach(function (k) { if (out[k]) row[k] = out[k]; });
      if (out.items.length) {
        // products with quantity; the items column arrives with the complaints database update
        try { rest('patch', 'orders?order_key=eq.' + encodeURIComponent(key), { items: out.items }); } catch (e) {}
      }
      try { rest('patch', 'orders?order_key=eq.' + encodeURIComponent(key), row); } catch (e) {
        // the address or email column may not exist yet: save what fits
        delete row.address; delete row.email;
        try { rest('patch', 'orders?order_key=eq.' + encodeURIComponent(key), row); } catch (x) {}
      }
      return out;
    },

    /** One order's shipments from Shopify: courier, AWB, tracking link and the latest courier status,
     *  plus the payment entries (so a COD order shown as PAID says when and how it was marked paid). */
    orderTracking: function (p) {
      var key = String(p.orderKey || '').replace(/[^\w-]/g, '');
      if (!key) throw new Error('Order missing');
      var have = rest('get', 'orders?order_key=eq.' + encodeURIComponent(key) + '&select=order_name', null, 'return=representation') || [];
      var name = (have[0] && have[0].order_name) || key;
      var token = shopifyToken();
      var q = JSON.stringify('name:"' + String(name).replace(/"/g, '') + '"');
      var ship = 'fulfillments(first: 10) { name status displayStatus createdAt updatedAt inTransitAt deliveredAt estimatedDeliveryAt' +
        ' trackingInfo(first: 5) { company number url }';
      var events = ' events(first: 1, sortKey: HAPPENED_AT, reverse: true) { nodes { status happenedAt message city province } }';
      var pay = ' transactions(first: 10) { kind status gateway processedAt createdAt amountSet { shopMoney { amount } } }';
      var head = '{ orders(first: 1, query: ' + q + ') { nodes { name displayFinancialStatus displayFulfillmentStatus paymentGatewayNames ';
      var json, n;
      try {
        json = shopifyQuery(token, head + ship + events + ' }' + pay + ' } } }', {});
      } catch (e) {
        // courier events or payment entries may not be readable with this app's access: keep the shipment basics
        json = shopifyQuery(token, head + ship + ' } } } }', {});
      }
      n = json.data.orders.nodes[0];
      if (!n) throw new Error('Shopify has no order ' + name);
      var shipments = (n.fulfillments || []).map(function (f) {
        var ev = f.events && f.events.nodes && f.events.nodes[0];
        return {
          name: f.name || null, status: f.status || null, display_status: f.displayStatus || null,
          created_at: f.createdAt || null, updated_at: f.updatedAt || null, in_transit_at: f.inTransitAt || null,
          delivered_at: f.deliveredAt || null, estimated_at: f.estimatedDeliveryAt || null,
          tracking: (f.trackingInfo || []).map(function (t) { return { company: t.company || null, number: t.number || null, url: t.url || null }; }),
          last_event: ev ? { status: ev.status || null, at: ev.happenedAt || null, message: ev.message || null,
            place: [ev.city, ev.province].filter(function (x) { return x; }).join(', ') || null } : null
        };
      });
      var payments = (n.transactions || []).map(function (t) {
        return { kind: t.kind || null, status: t.status || null, gateway: t.gateway || null, at: t.processedAt || t.createdAt || null,
          amount: t.amountSet && t.amountSet.shopMoney ? Number(t.amountSet.shopMoney.amount) : null };
      });
      var fresh = { financial_status: n.displayFinancialStatus || null, fulfillment_status: n.displayFulfillmentStatus || null };
      var sh = shipStatus(n.fulfillments);
      if (shipReady()) { fresh.ship_status = sh.status; fresh.delivered_at = sh.delivered_at; }
      try { rest('patch', 'orders?order_key=eq.' + encodeURIComponent(key), fresh); } catch (e) {}
      return { financial_status: fresh.financial_status, fulfillment_status: fresh.fulfillment_status,
        gateways: n.paymentGatewayNames || [], shipments: shipments, payments: payments, events: !!n.transactions };
    }
  };

  function handle(body) {
    if (STAFF_ACTIONS[body.action]) {
      currentStaff(body.token);
      return STAFF_ACTIONS[body.action](body);
    }
    var me = currentStaff(body.token);
    if (me.role !== 'admin') throw new Error('Only admins can do this');
    var fn = ACTIONS[body.action];
    if (!fn) throw new Error('Unknown action');
    var detail = body.action === 'runSql' ? body.sql : (body.action === 'saveShopify' ? 'store ' + (body.store || '') : JSON.stringify({ email: body.email, role: body.role, userId: body.userId, minutes: body.minutes }));
    try {
      var result = fn(body);
      if (body.action !== 'status') {
        log(me.email, body.action, detail, true);
        publishSettings(body.action === 'applyUpdates' || body.action === 'runSql');
      } else {
        publishSettings(!body.lite);
      }
      return result;
    } catch (e) {
      log(me.email, body.action, detail + '\n' + e.message, false);
      throw e;
    }
  }

  function doPost(e) {
    var out;
    try {
      var body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
      out = { ok: true, data: handle(body) };
    } catch (err) {
      out = { ok: false, error: String(err && err.message || err) };
    }
    try { refreshCode(every(budgetLevel(), 5, 15, 30) * 60000 - 10000); } catch (x) { /* the next run tries again */ }
    saveUsage();
    return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
  }

  return {
    fetchUrl: fetchUrl,
    fetchBudget: fetchBudget,
    budgetLevel: budgetLevel,
    shopifyInDb: shopifyInDb,
    setup: setup,
    tick: tick,
    doPost: doPost,
    syncSheets: syncSheets,
    syncShopify: syncShopify,
    applyMigrations: applyMigrations,
    connectLink: connectLink
  };
};
