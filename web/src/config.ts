// Where the dashboard finds its data. Nothing here is secret, and nothing is stored in the code:
// the admin's team link (…/#connect=…) carries the Supabase address, the Supabase publishable key
// (made to be public: the database only answers signed-in staff) and the Apps Script web app link.
export type Connection = { supabaseUrl: string; publishableKey: string; webAppUrl: string };

const KEY = 'dashboard.connection';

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
  return null;
}

export function saveConnection(c: Connection) {
  localStorage.setItem(KEY, JSON.stringify(c));
}

export function forgetConnection() {
  localStorage.removeItem(KEY);
}
