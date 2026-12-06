// Support Dashboard sheet sync: loader. Paste this file ONCE into its own Apps Script project
// (script.google.com > New project), then run setupDashboardSync. Copy it from dashboard
// Settings > Sheet sync: that copy has the two values below already filled in.
// It downloads the sync code (apps-script/sync.js) from the dashboard's GitHub repository and runs it,
// so fixes pushed to GitHub reach this script within about 10 minutes. No Apps Script API, no redeploying.
// Note: the downloaded code runs as your Google account, so only trusted people should have push access
// to the repository.

var DASH_CONFIG = {
  DASHBOARD_URL: '',   // "Dashboard URL" from dashboard Settings > Sheet sync
  SYNC_KEY: '',        // "Sync key" from dashboard Settings > Sheet sync (keep it private)
};

var SYNC_URL_ = 'https://raw.githubusercontent.com/roshan-054/support-dashboard/main/apps-script/sync.js';
var SYNC_CACHE_SECONDS_ = 600;
var SYNC_PIECE_ = 90000;        // CacheService holds up to 100 KB per entry
var SYNC_BACKUP_PIECE_ = 8000;  // Script properties hold up to 9 KB per value
var Sync_ = null;

function syncSha_(text) {
  var b = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, text, Utilities.Charset.UTF_8);
  return b.map(function (x) { return ('0' + (x & 255).toString(16)).slice(-2); }).join('').slice(0, 12);
}

function syncFromCache_() {
  var c = CacheService.getScriptCache();
  var n = Number(c.get('sync:n') || 0);
  if (!n) return null;
  var keys = [];
  for (var i = 0; i < n; i++) keys.push('sync:' + i);
  var got = c.getAll(keys);
  for (var j = 0; j < n; j++) if (!got['sync:' + j]) return null;
  return keys.map(function (k) { return got[k]; }).join('');
}

function syncToCache_(code) {
  var c = CacheService.getScriptCache();
  var parts = {};
  var n = 0;
  for (var i = 0; i < code.length; i += SYNC_PIECE_) parts['sync:' + (n++)] = code.slice(i, i + SYNC_PIECE_);
  try { c.putAll(parts, SYNC_CACHE_SECONDS_); c.put('sync:n', String(n), SYNC_CACHE_SECONDS_); } catch (e) { /* cache full */ }
}

function syncBackup_(code) {
  var p = PropertiesService.getScriptProperties();
  var old = Number(p.getProperty('SYNC_BACKUP_N') || 0);
  var vals = {};
  var n = 0;
  for (var i = 0; i < code.length; i += SYNC_BACKUP_PIECE_) vals['SYNC_BACKUP_' + (n++)] = code.slice(i, i + SYNC_BACKUP_PIECE_);
  vals.SYNC_BACKUP_N = String(n);
  p.setProperties(vals);
  for (var k = n; k < old; k++) p.deleteProperty('SYNC_BACKUP_' + k);
}

function syncFromBackup_() {
  var p = PropertiesService.getScriptProperties();
  var n = Number(p.getProperty('SYNC_BACKUP_N') || 0);
  if (!n) return null;
  var out = '';
  for (var i = 0; i < n; i++) out += p.getProperty('SYNC_BACKUP_' + i) || '';
  return out;
}

function syncDownload_() {
  var r = UrlFetchApp.fetch(SYNC_URL_ + '?t=' + Date.now(), { muteHttpExceptions: true, headers: { 'Cache-Control': 'no-cache' } });
  if (r.getResponseCode() !== 200) throw new Error('GitHub answered ' + r.getResponseCode() + ' for sync.js. Is the repository public?');
  var code = r.getContentText();
  if (code.indexOf('order-dashboard-sync') === -1 || code.indexOf('var DashboardSync') === -1) throw new Error('sync.js on GitHub does not look complete, so the last good copy is used.');
  return code;
}

/** The sync code: from memory, the cache, GitHub (every 10 minutes), or the last good copy if GitHub fails. */
function sync_(fresh) {
  if (Sync_ && !fresh) return Sync_;
  var p = PropertiesService.getScriptProperties();
  var code = fresh ? null : syncFromCache_();
  if (!code) {
    try {
      code = syncDownload_();
      var sha = syncSha_(code);
      if (sha !== p.getProperty('SYNC_SHA')) {
        try { syncBackup_(code); } catch (e) { /* backup is optional */ }
        p.setProperty('SYNC_SHA', sha);
      }
      p.setProperty('SYNC_LOADED_AT', new Date().toISOString());
    } catch (e) {
      Logger.log('Using the last good copy: ' + e);
      code = syncFromBackup_();
      if (!code) throw e;
    }
    syncToCache_(code);
  }
  var config = {
    url: DASH_CONFIG.DASHBOARD_URL,
    key: DASH_CONFIG.SYNC_KEY,
    version: p.getProperty('SYNC_SHA') || '',
    loadedAt: p.getProperty('SYNC_LOADED_AT') || '',
    reload: function () {
      var next = sync_(true);
      config.version = PropertiesService.getScriptProperties().getProperty('SYNC_SHA') || '';
      return next;
    },
  };
  Sync_ = (0, eval)(code + '\n;DashboardSync')(config);
  return Sync_;
}

// Functions you run from the editor, and the ones the triggers call.
function setupDashboardSync() { return sync_(true).setupDashboardSync(); }
function dashboardPushChanges(e) { return sync_().dashboardPushChanges(e); }
function dashboardPull(e) { return sync_().dashboardPull(e); }
function onCallSheetEdit(e) { return sync_().onCallSheetEdit(e); }
function onWarehouseSheetEdit(e) { return sync_().onWarehouseSheetEdit(e); }
function resetDashboardSync() { return sync_().resetDashboardSync(); }
