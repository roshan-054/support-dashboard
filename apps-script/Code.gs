// Support Dashboard: Apps Script loader. Paste this file ONCE into a new Apps Script project
// (script.google.com > New project), fill in CONFIG below, and follow SETUP.md.
//
// It downloads the real code (apps-script/app.js) from the dashboard's GitHub repository and runs it, so
// updates pushed to GitHub reach this script within about 10 minutes. You never paste code again.
// Keep this Apps Script project private: CONFIG holds your Supabase access token.
// The downloaded code runs as your Google account, so give push access to the repository only to people you trust.

var CONFIG = {
  SUPABASE_PROJECT_REF: '',    // the 20-letter id in your Supabase project link (supabase.com/dashboard/project/<this>)
  SUPABASE_ACCESS_TOKEN: '',   // supabase.com/dashboard/account/tokens > Generate new token (starts with sbp_)
  ADMIN_EMAIL: '',             // your email: setup creates your dashboard login
  CALLS_SHEET: '',             // link of the customer support sheet (Order_confirmation_call tab)
  WAREHOUSE_SHEET: '',         // link of the warehouse sheet (Website tab)
};

var REPO_RAW_ = 'https://raw.githubusercontent.com/roshan-054/support-dashboard/main/';
var DASHBOARD_URL_ = 'https://roshan-054.github.io/support-dashboard/';
var APP_CACHE_SECONDS_ = 600;
var APP_PIECE_ = 90000;        // CacheService holds up to 100 KB per entry
var APP_BACKUP_PIECE_ = 8000;  // Script properties hold up to 9 KB per value
var App_ = null;

// ---- Functions you run from the editor ------------------------------------------------------
function setup() { return app_(true).setup(); }              // first time, and after changing CONFIG
function syncNow() { return app_(true).tick(); }             // sync everything right now
function showDashboardLink() { console.log(app_().connectLink()); }

// ---- Called by Google -------------------------------------------------------------------------
function tick() { return app_().tick(); }                    // every 10 minutes
function doPost(e) { return app_().doPost(e); }              // dashboard Settings page
function doGet() { return ContentService.createTextOutput('Support dashboard sync is running.'); }

// ---- Loader -----------------------------------------------------------------------------------
function fetchRepoFile_(path) {
  var r = UrlFetchApp.fetch(REPO_RAW_ + path + '?t=' + Date.now(), { muteHttpExceptions: true, headers: { 'Cache-Control': 'no-cache' } });
  if (r.getResponseCode() !== 200) throw new Error('GitHub answered ' + r.getResponseCode() + ' for ' + path);
  return r.getContentText();
}

function appSha_(text) {
  var b = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, text, Utilities.Charset.UTF_8);
  return b.map(function (x) { return ('0' + (x & 255).toString(16)).slice(-2); }).join('').slice(0, 12);
}

function appFromCache_() {
  var c = CacheService.getScriptCache();
  var n = Number(c.get('app:n') || 0);
  if (!n) return null;
  var keys = [];
  for (var i = 0; i < n; i++) keys.push('app:' + i);
  var got = c.getAll(keys);
  for (var j = 0; j < n; j++) if (!got['app:' + j]) return null;
  return keys.map(function (k) { return got[k]; }).join('');
}

function appToCache_(code) {
  var c = CacheService.getScriptCache();
  var parts = {}, n = 0;
  for (var i = 0; i < code.length; i += APP_PIECE_) parts['app:' + (n++)] = code.slice(i, i + APP_PIECE_);
  try { c.putAll(parts, APP_CACHE_SECONDS_); c.put('app:n', String(n), APP_CACHE_SECONDS_); } catch (e) { /* cache full */ }
}

function appBackup_(code) {
  var p = PropertiesService.getScriptProperties();
  var old = Number(p.getProperty('APP_BACKUP_N') || 0);
  var vals = {}, n = 0;
  for (var i = 0; i < code.length; i += APP_BACKUP_PIECE_) vals['APP_BACKUP_' + (n++)] = code.slice(i, i + APP_BACKUP_PIECE_);
  vals.APP_BACKUP_N = String(n);
  p.setProperties(vals);
  for (var k = n; k < old; k++) p.deleteProperty('APP_BACKUP_' + k);
}

function appFromBackup_() {
  var p = PropertiesService.getScriptProperties();
  var n = Number(p.getProperty('APP_BACKUP_N') || 0);
  if (!n) return null;
  var out = '';
  for (var i = 0; i < n; i++) out += p.getProperty('APP_BACKUP_' + i) || '';
  return out;
}

/** The app code: from memory, the cache, GitHub (every 10 minutes), or the last good copy if GitHub fails. */
function app_(fresh) {
  if (App_ && !fresh) return App_;
  var p = PropertiesService.getScriptProperties();
  var code = fresh ? null : appFromCache_();
  if (!code) {
    try {
      code = fetchRepoFile_('apps-script/app.js');
      if (code.indexOf('order-dashboard-app') === -1 || code.indexOf('var DashboardApp') === -1) {
        throw new Error('app.js on GitHub does not look complete');
      }
      var sha = appSha_(code);
      if (sha !== p.getProperty('APP_SHA')) {
        try { appBackup_(code); } catch (e) { /* backup is optional */ }
        p.setProperty('APP_SHA', sha);
      }
      p.setProperty('APP_LOADED_AT', new Date().toISOString());
    } catch (e) {
      console.warn('Using the last good copy: ' + e);
      code = appFromBackup_();
      if (!code) throw e;
    }
    appToCache_(code);
  }
  App_ = (0, eval)(code + '\n;DashboardApp')({
    projectRef: CONFIG.SUPABASE_PROJECT_REF,
    accessToken: CONFIG.SUPABASE_ACCESS_TOKEN,
    adminEmail: CONFIG.ADMIN_EMAIL,
    callsSheet: CONFIG.CALLS_SHEET,
    warehouseSheet: CONFIG.WAREHOUSE_SHEET,
    dashboardUrl: DASHBOARD_URL_,
    fetchRepoFile: fetchRepoFile_,
    version: p.getProperty('APP_SHA') || '',
    loadedAt: p.getProperty('APP_LOADED_AT') || ''
  });
  return App_;
}

// Never runs. Lists the Google services app.js uses, so Google asks for these permissions once.
function permissions_() {
  SpreadsheetApp.openById('');
  ScriptApp.newTrigger('tick');
  UrlFetchApp.fetch('');
  LockService.getScriptLock();
}
