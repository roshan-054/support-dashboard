// Support Dashboard server: loader. Paste this file ONCE into the Apps Script project.
// It downloads the dashboard app (apps-script/app.js) from GitHub and runs it, so every change pushed to
// GitHub reaches this server within about 10 minutes by itself. No Apps Script API, no redeploying.
// No keys or sheet links are in this file; they live in Script properties and the dashboard's data sheet.
// SUPPORT_DASHBOARD_LOADER v1

var APP_URL_ = 'https://raw.githubusercontent.com/roshan-054/support-dashboard/main/apps-script/app.js';
var APP_CACHE_SECONDS_ = 600;
var APP_PIECE_ = 90000;  // CacheService holds up to 100 KB per entry
var APP_BACKUP_PIECE_ = 8000; // Script properties hold up to 9 KB per value
var App_ = null;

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
  var parts = {};
  var n = 0;
  for (var i = 0; i < code.length; i += APP_PIECE_) parts['app:' + (n++)] = code.slice(i, i + APP_PIECE_);
  try { c.putAll(parts, APP_CACHE_SECONDS_); c.put('app:n', String(n), APP_CACHE_SECONDS_); } catch (e) { /* cache full */ }
}

function appBackup_(code) {
  var p = PropertiesService.getScriptProperties();
  var old = Number(p.getProperty('APP_BACKUP_N') || 0);
  var vals = {};
  var n = 0;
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

function appDownload_() {
  var r = UrlFetchApp.fetch(APP_URL_ + '?t=' + Date.now(), { muteHttpExceptions: true, headers: { 'Cache-Control': 'no-cache' } });
  if (r.getResponseCode() !== 200) throw new Error('GitHub answered ' + r.getResponseCode() + ' for app.js. Is the repository public?');
  var code = r.getContentText();
  if (code.length < 20000 || code.indexOf('SUPPORT_DASHBOARD_BACKEND') === -1) throw new Error('app.js on GitHub does not look complete, so the last good copy is used.');
  return code;
}

/** The app: from memory, the cache, GitHub (every 10 minutes), or the last good copy if GitHub fails. */
function app_() {
  if (App_) return App_;
  var p = PropertiesService.getScriptProperties();
  var code = appFromCache_();
  if (!code) {
    try {
      code = appDownload_();
      var sha = appSha_(code);
      if (sha !== p.getProperty('APP_SHA')) {
        try { appBackup_(code); } catch (e) { /* backup is optional */ }
        p.setProperties({ APP_SHA: sha, APP_CHANGED_AT: new Date().toISOString() });
      }
      p.setProperties({ APP_LOADED_AT: new Date().toISOString(), APP_ERROR: '' });
    } catch (e) {
      p.setProperty('APP_ERROR', String(e && e.message ? e.message : e));
      code = appFromBackup_();
      if (!code) throw e;
    }
    appToCache_(code);
  }
  App_ = (0, eval)(code + '\n;App');
  return App_;
}

// Functions Google calls (and the ones you run from the editor).
function doPost(e) { return app_().doPost(e); }
function doGet(e) { return app_().doGet(e); }
function setup(e) { return app_().setup(e); }
function refreshData(e) { return app_().refreshDataTrigger(e); }
function autoUpdate(e) { return app_().autoUpdate(e); }
function updateBackend(e) { return app_().updateBackend(e); }
function authorize(e) { return app_().authorize(e); }
