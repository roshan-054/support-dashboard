// Updates without the Apps Script API: the Code.gs you paste is a small loader that downloads the app
// (apps-script/app.js) from GitHub, keeps it in the cache for 10 minutes and a backup copy in Script
// properties, and runs it. So a push to GitHub reaches the server within about 10 minutes, by itself.
// The loader writes APP_SHA / APP_LOADED_AT / APP_ERROR; this file only reads them and clears the cache.
import { props } from './gas.ts';

export function backendStatus() {
  const p = props();
  return {
    sha: p.getProperty('APP_SHA') ?? '', version: p.getProperty('APP_SHA') ?? '', updatedAt: p.getProperty('APP_CHANGED_AT') ?? '',
    updatedBy: '', checkedAt: p.getProperty('APP_LOADED_AT') ?? '', error: p.getProperty('APP_ERROR') ?? '',
    autoUpdate: !!p.getProperty('APP_SHA'), loader: !!p.getProperty('APP_SHA'),
  };
}

/** "Update backend now": forget the cached copy, so the next request downloads the latest app. */
export function updateBackend(): { ok: boolean; message: string; help?: string } {
  if (!props().getProperty('APP_SHA')) {
    return { ok: false, message: 'This server still has the old Code.gs, which cannot update itself.', help: 'Paste the new Code.gs once (Settings shows the steps); after that updates are automatic.' };
  }
  CacheService.getScriptCache().put('app:n', '0', 1);
  CacheService.getScriptCache().remove('app:n');
  return { ok: true, message: 'Done. The next page you open loads the latest version from GitHub.' };
}

export function ensureTriggers() { /* no update trigger needed any more */ }
export function authorize(): string { return 'Nothing to authorize: updates come from GitHub through the loader.'; }
