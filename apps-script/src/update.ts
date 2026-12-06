// Self-update, the same way as VMS: pulls apps-script/Code.gs and apps-script/appsscript.json from the
// main branch on GitHub, writes them into this Apps Script project with the Apps Script API, saves a new
// version and moves the existing web-app deployment to it, so the /exec link never changes.
// The source address is fixed here; nothing the browser sends can change which code is installed.
// Runs every hour by itself (trigger made by setup) and from Settings > "Update backend now".
import { props } from './gas.ts';

const SRC = {
  CODE_URL: 'https://raw.githubusercontent.com/roshan-054/support-dashboard/main/apps-script/Code.gs',
  MANIFEST_URL: 'https://raw.githubusercontent.com/roshan-054/support-dashboard/main/apps-script/appsscript.json',
  API: 'https://script.googleapis.com/v1/projects/',
};
const P = { SHA: 'BACKEND_SHA', AT: 'BACKEND_UPDATED_AT', BY: 'BACKEND_UPDATED_BY', VERSION: 'BACKEND_VERSION', DEPLOYMENT: 'BACKEND_DEPLOYMENT', CHECKED: 'BACKEND_CHECKED_AT', ERROR: 'BACKEND_ERROR' };

type ApiResult = { ok: boolean; status: number; data?: any; error?: string; help?: string };
type File = { name: string; type: string; source: string };

export function sourceSha(text: string): string {
  const norm = String(text || '').replace(/\r\n/g, '\n').replace(/[ \t]+$/gm, '').replace(/\s+$/, '');
  const bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, norm, Utilities.Charset.UTF_8);
  return bytes.map((b) => ('0' + (b & 255).toString(16)).slice(-2)).join('').slice(0, 12);
}

function help(status: number, m: string): string {
  if (/has not been used|is disabled|SERVICE_DISABLED|not enabled the Apps Script API|User has not enabled/i.test(m)) {
    return 'Fix: open the console.developers.google.com link in this message and click Enable, and check that "Google Apps Script API" is On at script.google.com/home/usersettings. Wait 2 minutes, then press Update backend now.';
  }
  if (status === 401 || status === 403 || /insufficient|scope|permission/i.test(m)) {
    return 'The script does not have permission yet. In the Apps Script editor run "authorize" once and allow access.';
  }
  return '';
}

function scriptApi(method: GoogleAppsScript.URL_Fetch.HttpMethod, path: string, body?: unknown): ApiResult {
  let token = '';
  try { token = ScriptApp.getOAuthToken(); } catch (e) { return { ok: false, status: 0, error: 'No access token: ' + (e as Error).message }; }
  const opts: GoogleAppsScript.URL_Fetch.URLFetchRequestOptions = { method, muteHttpExceptions: true, headers: { Authorization: 'Bearer ' + token } };
  if (body !== undefined) { opts.contentType = 'application/json'; opts.payload = JSON.stringify(body); }
  let resp: GoogleAppsScript.URL_Fetch.HTTPResponse;
  try { resp = UrlFetchApp.fetch(SRC.API + path, opts); } catch (e) { return { ok: false, status: 0, error: (e as Error).message }; }
  const status = resp.getResponseCode();
  let data: any = null;
  try { data = JSON.parse(resp.getContentText() || '{}'); } catch { /* not JSON */ }
  if (status >= 200 && status < 300) return { ok: true, status, data: data ?? {} };
  const msg = data?.error?.message ?? 'HTTP ' + status;
  return { ok: false, status, error: msg, help: help(status, msg) };
}

function fetchLatest() {
  const get = (url: string) => {
    const r = UrlFetchApp.fetch(url + '?t=' + Date.now(), { muteHttpExceptions: true, headers: { 'Cache-Control': 'no-cache' } });
    if (r.getResponseCode() !== 200) throw new Error(`Could not download ${url.split('/').pop()} from GitHub (HTTP ${r.getResponseCode()}). Is the repository public?`);
    return r.getContentText();
  };
  const code = get(SRC.CODE_URL);
  const manifestText = get(SRC.MANIFEST_URL);
  if (code.length < 20000 || !code.includes('function doPost(') || !code.includes('function updateBackend(') || !code.includes('SUPPORT_DASHBOARD_BACKEND')) {
    throw new Error('The Code.gs on GitHub does not look like a complete dashboard backend, so nothing was changed.');
  }
  let manifest: Record<string, any>;
  try { manifest = JSON.parse(manifestText); } catch { throw new Error('appsscript.json on GitHub is not valid JSON, so nothing was changed.'); }
  return { code, manifest, sha: sourceSha(code) };
}

function findFiles(files: File[]) {
  let code: File | null = null, manifest: File | null = null;
  for (const f of files ?? []) {
    if (f.type === 'JSON' && f.name === 'appsscript') manifest = f;
    else if (f.type === 'SERVER_JS' && String(f.source).includes('function doPost(') && (!code || f.name === 'Code')) code = f;
  }
  return { code, manifest };
}

function pickDeployment(deployments: any[]) {
  const web = (deployments ?? []).filter((d) => d.deploymentConfig?.versionNumber && (d.entryPoints ?? []).some((e: any) => e.entryPointType === 'WEB_APP'));
  const saved = props().getProperty(P.DEPLOYMENT);
  const match = web.filter((d) => d.deploymentId === saved);
  if (match.length === 1) return match[0];
  if (web.length === 1) return web[0];
  throw new Error(web.length ? `Found ${web.length} web app deployments, so nothing was switched. Keep only one (Deploy > Manage deployments > Archive the others).` : 'No web app deployment found. Do Deploy > New deployment > Web app first.');
}

export type UpdateResult = { ok: boolean; upToDate?: boolean; message: string; help?: string };

/** Installs the latest Code.gs from GitHub if it differs from what runs now. */
export function updateBackend(by: string, force = false): UpdateResult {
  // Its own flag, not the script lock: the data sync holds that lock for a minute or two at a time.
  const cache = CacheService.getScriptCache();
  if (cache.get('updating')) return { ok: false, message: 'An update started less than 5 minutes ago is still running. Try again in a few minutes.' };
  cache.put('updating', '1', 300);
  const done = (r: UpdateResult) => {
    props().setProperties({ [P.CHECKED]: new Date().toISOString(), [P.ERROR]: r.ok ? '' : [r.message, r.help].filter(Boolean).join(' ') });
    return r;
  };
  try {
    const scriptId = ScriptApp.getScriptId();
    let latest: ReturnType<typeof fetchLatest>;
    try { latest = fetchLatest(); } catch (e) { return done({ ok: false, message: (e as Error).message }); }
    const content = scriptApi('get', scriptId + '/content');
    if (!content.ok) return done({ ok: false, message: content.error!, help: content.help });
    const files: File[] = content.data.files ?? [];
    const cur = findFiles(files);
    if (!cur.code) return done({ ok: false, message: 'Could not find the dashboard Code.gs file in this Apps Script project.' });
    if (sourceSha(cur.code.source) === latest.sha && !force) {
      props().setProperty(P.SHA, latest.sha);
      return done({ ok: true, upToDate: true, message: 'The backend already runs the latest version.' });
    }

    // Keep this project's own time zone and web-app settings; take the rest of the manifest from GitHub.
    let curManifest: Record<string, any> = {};
    try { curManifest = JSON.parse(cur.manifest?.source || '{}'); } catch { /* keep empty */ }
    const next = latest.manifest;
    if (curManifest.timeZone) next.timeZone = curManifest.timeZone;
    if (curManifest.webapp) next.webapp = curManifest.webapp;
    const missing = (next.oauthScopes ?? []).filter((x: string) => !(curManifest.oauthScopes ?? []).includes(x));
    if (missing.length) {
      return done({ ok: false, message: `The new version needs extra Google permissions (${missing.map((x: string) => x.split('/').pop()).join(', ')}).`,
        help: 'Do this update by hand once: paste the new appsscript.json and Code.gs in the editor, run authorize, and deploy a new version (SETUP.md, "Updating by hand").' });
    }

    const deps = scriptApi('get', scriptId + '/deployments?pageSize=50');
    if (!deps.ok) return done({ ok: false, message: deps.error!, help: deps.help });
    let dep: any;
    try { dep = pickDeployment(deps.data.deployments); } catch (e) { return done({ ok: false, message: (e as Error).message }); }

    const updated = files.map((f) => f === cur.code ? { name: f.name, type: f.type, source: latest.code }
      : f === cur.manifest ? { name: f.name, type: f.type, source: JSON.stringify(next, null, 2) }
      : { name: f.name, type: f.type, source: f.source });
    const put = scriptApi('put', scriptId + '/content', { files: updated });
    if (!put.ok) return done({ ok: false, message: put.error!, help: put.help });

    const stamp = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'dd-MMM-yy HH:mm');
    const description = `Dashboard update ${stamp} (${latest.sha}) by ${by}`;
    const ver = scriptApi('post', scriptId + '/versions', { description });
    if (!ver.ok || !ver.data.versionNumber) {
      scriptApi('put', scriptId + '/content', { files: files.map((f) => ({ name: f.name, type: f.type, source: f.source })) });
      return done({ ok: false, message: ver.error ?? 'No version number returned.', help: ver.help });
    }
    const upd = scriptApi('put', scriptId + '/deployments/' + encodeURIComponent(dep.deploymentId), {
      deploymentConfig: { scriptId, versionNumber: ver.data.versionNumber, manifestFileName: dep.deploymentConfig?.manifestFileName ?? 'appsscript', description },
    });
    if (!upd.ok) return done({ ok: false, message: upd.error!, help: upd.help });

    props().setProperties({
      [P.SHA]: latest.sha, [P.AT]: new Date().toISOString(), [P.BY]: by,
      [P.VERSION]: String(ver.data.versionNumber), [P.DEPLOYMENT]: dep.deploymentId,
    });
    return done({ ok: true, message: `Backend updated to version ${ver.data.versionNumber}. New requests use it within about a minute.` });
  } finally {
    cache.remove('updating');
  }
}

export function backendStatus() {
  const p = props();
  return {
    sha: p.getProperty(P.SHA) ?? '', version: p.getProperty(P.VERSION) ?? '', updatedAt: p.getProperty(P.AT) ?? '',
    updatedBy: p.getProperty(P.BY) ?? '', checkedAt: p.getProperty(P.CHECKED) ?? '', error: p.getProperty(P.ERROR) ?? '',
    autoUpdate: ScriptApp.getProjectTriggers().some((t) => t.getHandlerFunction() === 'autoUpdate'),
    dataRefresh: ScriptApp.getProjectTriggers().some((t) => t.getHandlerFunction() === 'refreshData'),
  };
}

/** Editor check that the Apps Script API is on and allowed. */
export function authorize(): string {
  const r = scriptApi('get', ScriptApp.getScriptId() + '/content');
  const msg = r.ok ? 'Self-update is ready.' : `${r.error} ${r.help ?? ''}`;
  Logger.log(msg);
  return msg;
}

/** Hourly self-update trigger. Made by setup (and checked from Settings). */
export function ensureTriggers() {
  if (!ScriptApp.getProjectTriggers().some((t) => t.getHandlerFunction() === 'autoUpdate')) ScriptApp.newTrigger('autoUpdate').timeBased().everyHours(1).create();
}
