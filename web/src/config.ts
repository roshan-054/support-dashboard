// Where the dashboard finds its data. Nothing here is secret, and nothing is stored in the code:
// the admin's team link (…/#connect=…) carries the Supabase address, the Supabase publishable key
// (made to be public: the database only answers signed-in staff) and the Apps Script web app link.
export type Connection = { supabaseUrl: string; publishableKey: string; webAppUrl: string };

const KEY = 'dashboard.connection';

// Built-in team link code (the part after #connect=), so any browser opens the dashboard without a link.
// Only public values: the Supabase address, its publishable key and the Apps Script web app link.
// Every report still needs a staff login.
const BUILT_IN = 'eyJ1IjoiaHR0cHM6Ly9oemVucWdmbmh1Y2FycmNmbW9mYy5zdXBhYmFzZS5jbyIsImsiOiJzYl9wdWJsaXNoYWJsZV9WekJtUWhSUm9qOXNqcGpEM2Z0cHB3X3lVam56ODMxIiwiYSI6Imh0dHBzOi8vc2NyaXB0Lmdvb2dsZS5jb20vbWFjcm9zL3MvQUtmeWNienBTcTRnS3BTZW51YjJwTVFsOVVCYzJ2dVRleFNFa0pBZmg5a25xd1FXOTFBb1hhalppaHpXd2pDUUc3M3A0SGxDSncvZXhlYyJ9';

function decode(s: string): Connection | null {
  try {
    const json = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
    const bytes = Uint8Array.from(json, (c) => c.charCodeAt(0));
    const o = JSON.parse(new TextDecoder().decode(bytes));
    if (typeof o.u !== 'string' || !/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(o.u) || typeof o.k !== 'string') return null;
    const a = typeof o.a === 'string' && isWebAppUrl(o.a) ? o.a : '';
    return { supabaseUrl: o.u, publishableKey: o.k, webAppUrl: a };
  } catch {
    return null;
  }
}

/** The published web app link (…/exec). The …/dev test link only works inside the Apps Script editor. */
export function isWebAppUrl(url: string): boolean {
  return /^https:\/\/script\.google\.com\/(a\/[^/]+\/)?macros\/s\/[\w-]+\/exec$/.test(url.trim());
}

export function encodeConnection(c: Connection): string {
  const json = JSON.stringify({ u: c.supabaseUrl, k: c.publishableKey, a: c.webAppUrl });
  const bin = String.fromCharCode(...new TextEncoder().encode(json));
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function teamLink(c: Connection): string {
  return `${location.origin}${location.pathname}#connect=${encodeConnection(c)}`;
}

/** Reads #connect=… once (then removes it from the address bar), otherwise what this browser saved. */
export function loadConnection(): Connection | null {
  const m = location.hash.match(/connect=([A-Za-z0-9_-]+)/);
  if (m) {
    const c = decode(m[1]);
    history.replaceState(null, '', location.pathname + location.search);
    if (c) {
      localStorage.setItem(KEY, JSON.stringify(c));
      return c;
    }
  }
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (saved && saved.supabaseUrl && saved.publishableKey) {
      return { ...saved, webAppUrl: isWebAppUrl(saved.webAppUrl || '') ? saved.webAppUrl : '' };
    }
  } catch { /* ignore */ }
  return BUILT_IN ? decode(BUILT_IN) : null;
}

/** Saves a pasted team link (or just its #connect= code). Returns false if it isn't one. */
export function connectFromLink(text: string): boolean {
  const m = text.trim().match(/(?:connect=)?([A-Za-z0-9_-]{20,})\s*$/);
  const c = m ? decode(m[1]) : null;
  if (!c) return false;
  localStorage.setItem(KEY, JSON.stringify(c));
  return true;
}

export function saveConnection(c: Connection) {
  localStorage.setItem(KEY, JSON.stringify(c));
}

export function forgetConnection() {
  localStorage.removeItem(KEY);
}
