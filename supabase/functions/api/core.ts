// Shared server pieces: database client, logins, permissions, settings.
// Runs as a Supabase Edge Function (Deno). SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase
// itself; SESSION_SECRET and DASHBOARD_PASSWORD are Supabase function secrets. None of them reach the browser.
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2.86.0';

/** A problem the person can fix (shown as a message, not as a crash). */
export class UserError extends Error {}
export const fail = (msg: string): never => { throw new UserError(msg); };

let client: SupabaseClient | null = null;
export function db(): SupabaseClient {
  if (!client) {
    const url = Deno.env.get('SUPABASE_URL');
    const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    if (!url || !key) throw new Error('SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY is missing in the function environment.');
    client = createClient(url, key, { auth: { persistSession: false } });
  }
  return client;
}

/** Throws on a Supabase error so failures are never silently shown as zeros. */
export function must<T>(res: { data: T; error: { message: string } | null }): T {
  if (res.error) throw new Error(res.error.message);
  return res.data;
}

/** Reads every row of a query, 1000 at a time (Supabase returns at most 1000 per request). */
export async function fetchAll<T>(page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    const res = await page(from, from + 999);
    if (res.error) throw new Error(res.error.message);
    const rows = res.data ?? [];
    out.push(...rows);
    if (rows.length < 1000) return out;
  }
}

export const chunk = <T,>(a: T[], n: number) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));

// ------------------------------------------------------------------ request bodies

export type Body = Record<string, unknown>;
/** Text field from the request, trimmed. */
export const s = (b: Body, k: string) => String(b[k] ?? '').trim();
/** Checkbox field ("on" or true). */
export const on = (b: Body, k: string) => b[k] === 'on' || b[k] === true;

// ------------------------------------------------------------------ passwords (PBKDF2, same format as before)

const enc = new TextEncoder();
const hex = (buf: ArrayBuffer | Uint8Array) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
const unhex = (h: string) => new Uint8Array((h.match(/../g) ?? []).map((x) => parseInt(x, 16)));
const ITER = 210000;

async function pbkdf2(pw: string, salt: string, iter: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', enc.encode(pw), 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(salt), iterations: iter }, key, 256));
}

export async function hashPassword(pw: string): Promise<string> {
  const salt = hex(crypto.getRandomValues(new Uint8Array(16)));
  return ['pbkdf2', String(ITER), salt, hex(await pbkdf2(pw, salt, ITER))].join(':');
}

export async function checkPassword(pw: string, stored: string): Promise<boolean> {
  const [kind, iter, salt, hash] = stored.split(':');
  if (kind !== 'pbkdf2' || !hash) return false;
  const got = await pbkdf2(pw, salt, Number(iter));
  const want = unhex(hash);
  if (got.length !== want.length) return false;
  let d = 0;
  for (let i = 0; i < got.length; i++) d |= got[i] ^ want[i];
  return d === 0;
}

/** Constant-time compare for the setup password and the sync key. */
export function safeEqual(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let k = 0; k < a.length; k++) diff |= a.charCodeAt(k) ^ b.charCodeAt(k);
  return diff === 0;
}

// ------------------------------------------------------------------ login tokens

async function hmac(data: string): Promise<string> {
  const secret = Deno.env.get('SESSION_SECRET') ?? '';
  if (secret.length < 16) throw new Error('SESSION_SECRET is missing (set it as a GitHub secret and redeploy).');
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, enc.encode(data)));
}

type Session = { id: number; v: number; exp: number };
const DAYS = 30;

export async function makeToken(u: { id: number; session_version: number }): Promise<string> {
  const payload = btoa(JSON.stringify({ id: u.id, v: u.session_version, exp: Date.now() + DAYS * 86400000 } satisfies Session));
  return `${payload}.${await hmac(payload)}`;
}

async function readToken(token: string): Promise<Session | null> {
  const i = token.lastIndexOf('.');
  if (i < 1) return null;
  const payload = token.slice(0, i);
  if (!safeEqual(token.slice(i + 1), await hmac(payload))) return null;
  try {
    const d = JSON.parse(atob(payload)) as Session;
    return typeof d.id === 'number' && d.exp > Date.now() ? d : null;
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------ users and permissions

export const PERMISSIONS: [string, string][] = [
  ['overview', 'See the overview and numbers'],
  ['calls_view', 'See the call queue'],
  ['calls_edit', 'Log calls'],
  ['warehouse_view', 'See the warehouse queue'],
  ['warehouse_edit', 'Update warehouse status'],
  ['orders', 'Search orders (customer details)'],
  ['export', 'Download reports'],
  ['sheets', 'See connected sheets and data issues'],
  ['sheets_entry', 'Add rows to connected sheets'],
  ['settings', 'Settings: sheet links, users and permissions'],
];

export const ROLES: Record<string, { label: string; perms: string[] }> = {
  admin: { label: 'Admin', perms: PERMISSIONS.map((p) => p[0]) },
  manager: { label: 'Team member (all pages, no Settings)', perms: ['overview', 'calls_view', 'calls_edit', 'warehouse_view', 'warehouse_edit', 'orders', 'export', 'sheets', 'sheets_entry'] },
  caller: { label: 'Support / calling', perms: ['calls_view', 'calls_edit', 'orders', 'sheets', 'sheets_entry'] },
  warehouse: { label: 'Warehouse', perms: ['warehouse_view', 'warehouse_edit', 'orders'] },
  viewer: { label: 'View only', perms: ['overview', 'sheets'] },
};

export type User = {
  id: number; username: string; display_name: string; role: string; permissions: string[];
  active: boolean; session_version: number; last_login_at: string | null;
};
export const USER_COLS = 'id,username,display_name,role,permissions,active,session_version,last_login_at';

export const can = (u: User | null, perm: string) => !!u && (u.role === 'admin' || u.permissions.includes(perm));

/** The signed-in user from the Authorization header, or a reason to sign in again. */
export async function userFrom(req: Request): Promise<User> {
  const token = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
  if (!token) throw new AuthError('Please sign in.');
  const sess = await readToken(token);
  if (!sess) throw new AuthError('Your login has expired. Please sign in again.');
  const u = must(await db().from('app_users').select(USER_COLS).eq('id', sess.id).maybeSingle()) as User | null;
  if (!u) throw new AuthError('Your account was not found. Please sign in again.');
  if (!u.active) throw new AuthError('Your account is switched off. Ask your admin.');
  if (u.session_version !== sess.v) throw new AuthError('You were signed out (password changed or signed out everywhere). Please sign in again.');
  return u;
}
export class AuthError extends Error {}

export function need(u: User, perm: string) {
  if (!can(u, perm)) throw new UserError("You don't have access to this. Ask your admin.");
}

// ------------------------------------------------------------------ settings

export type SheetLink = { url: string; tab: string };
export type SheetsSetting = { orders: SheetLink; calls: SheetLink; warehouse: SheetLink };
export const DEFAULT_SHEETS: SheetsSetting = {
  orders: { url: '', tab: '' },
  calls: { url: '', tab: 'Order_confirmation_call' },
  warehouse: { url: '', tab: 'Website' },
};

/** The spreadsheet ID from a Google Sheets link (or the ID itself). */
export function sheetId(url: string): string {
  const m = url.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]{20,})/);
  if (m) return m[1];
  return /^[a-zA-Z0-9_-]{20,}$/.test(url.trim()) ? url.trim() : '';
}

export async function getSetting<T>(key: string, fallback: T): Promise<T> {
  const row = must(await db().from('app_settings').select('value').eq('key', key).maybeSingle()) as { value: T } | null;
  return row ? { ...fallback, ...row.value } : fallback;
}

export async function setSetting(key: string, value: unknown, by: string | null = null) {
  must(await db().from('app_settings').upsert({ key, value, updated_at: new Date().toISOString(), updated_by: by }));
}

export type SourceStatus = { at: string; rows: number; error: string };
/** Records when each sheet was last copied into the database (and any problem), shown in Settings. Never fails the sync. */
export async function noteSync(source: string, rows: number, error = '') {
  try {
    const cur = await getSetting<Record<string, SourceStatus>>('sync_status', {});
    cur[source] = { at: new Date().toISOString(), rows, error };
    await setSetting('sync_status', cur, 'sync');
  } catch {
    /* status is informational only */
  }
}

/** When data last came in from the sheets (for "data synced X ago"). */
export async function lastSyncAt(): Promise<string> {
  const st = await getSetting<Record<string, SourceStatus>>('sync_status', {});
  return Object.values(st).map((v) => v.at).filter(Boolean).sort().pop() ?? '';
}

export const SYNC_MINUTES = [1, 5, 10, 15, 30];
export type SyncSetting = { on: boolean; minutes: number };
export const syncSetting = () => getSetting<SyncSetting>('sync', { on: true, minutes: 5 });
