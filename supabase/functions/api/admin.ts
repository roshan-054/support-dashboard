// Login, first-run setup, users and Settings.
import {
  can, checkPassword, db, DEFAULT_SHEETS, fail, getSetting, hashPassword, makeToken, must, need, on, PERMISSIONS, ROLES,
  s, setSetting, sheetId, SYNC_MINUTES, syncSetting, USER_COLS, type Body, type SheetsSetting, type SourceStatus, type User,
} from './core.ts';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const nameFrom = (email: string) => email.split('@')[0].replace(/[._-]+/g, ' ').replace(/\d+/g, '').trim().replace(/\b\w/g, (c) => c.toUpperCase()) || email;

// ------------------------------------------------------------------ app name, logo, favicon

type Brand = { name: string; logo: string; favicon: string };
const IMG = /^data:image\/(png|jpeg|webp|gif|x-icon|vnd\.microsoft\.icon);base64,[A-Za-z0-9+/=]+$/;
export async function branding(): Promise<Brand> {
  const b = await getSetting<Partial<Brand>>('branding', {});
  return { name: b.name || 'Order Dashboard', logo: b.logo || '', favicon: b.favicon || '' };
}
export async function saveBranding(u: User, b: Body) {
  need(u, 'settings');
  const cur = await branding();
  const next: Brand = { ...cur, name: s(b, 'name').slice(0, 40) || 'Order Dashboard' };
  for (const k of ['logo', 'favicon'] as const) {
    if (on(b, `clear_${k}`)) { next[k] = ''; continue; }
    const img = s(b, k);
    if (!img) continue;
    if (!IMG.test(img)) fail(`The ${k} must be a PNG, JPG, WEBP, GIF or ICO picture.`);
    if (img.length > 300000) fail(`The ${k} picture is too big. Use a smaller picture.`);
    next[k] = img;
  }
  await setSetting('branding', next, u.display_name);
  return { message: 'Saved. Everyone sees the new name and pictures the next time a page loads.', branding: next };
}

async function userCount(): Promise<number> {
  const { count, error } = await db().from('app_users').select('id', { count: 'exact', head: true });
  if (error) throw new Error(error.message);
  return count ?? 0;
}

/** Shown on the login page: first run (create the admin) or normal sign-in. */
export async function status() {
  return { firstRun: (await userCount()) === 0, branding: await branding() };
}

export function me(u: User) {
  return { user: u, perms: PERMISSIONS.map((p) => p[0]).filter((p) => can(u, p)) };
}

export async function login(b: Body) {
  const email = s(b, 'email').toLowerCase();
  if ((await userCount()) === 0) return setup(b);
  const u = must(await db().from('app_users').select('*').eq('username', email).maybeSingle()) as (User & { password_hash: string }) | null;
  if (!u || !u.active || !(await checkPassword(String(b.password ?? ''), u.password_hash))) fail('Wrong email or password, or the account is switched off.');
  await db().from('app_users').update({ last_login_at: new Date().toISOString() }).eq('id', u!.id);
  const { password_hash: _, ...user } = u!;
  return { token: await makeToken(u!), ...me(user) };
}

/** First run only (like VMS): the first email and password entered on an empty dashboard become the admin. */
export async function setup(b: Body) {
  if ((await userCount()) > 0) fail('The admin account already exists. Sign in instead.');
  const email = s(b, 'email').toLowerCase();
  const pw = String(b.password ?? '');
  if (!EMAIL.test(email) || pw.length < 8) fail('Enter your email and a password of at least 8 characters.');
  const u = must(await db().from('app_users').insert({
    username: email, display_name: s(b, 'name') || nameFrom(email), password_hash: await hashPassword(pw), role: 'admin',
    permissions: ROLES.admin.perms, last_login_at: new Date().toISOString(),
  }).select(USER_COLS).single()) as User;
  return { token: await makeToken(u), ...me(u) };
}

export async function settings(u: User) {
  need(u, 'settings');
  const [sheets, syncStatus, users, syncKey, script, sync, request] = await Promise.all([
    getSetting<SheetsSetting>('sheets', DEFAULT_SHEETS),
    getSetting<Record<string, SourceStatus>>('sync_status', {}),
    db().from('app_users').select(USER_COLS).order('id'),
    getSetting<{ key: string }>('sync_key', { key: '' }),
    getSetting<Record<string, unknown>>('script_status', {}),
    syncSetting(),
    getSetting<{ requested_at?: string }>('sync_request', {}),
  ]);
  const ref = (Deno.env.get('SUPABASE_URL') ?? '').replace(/\/+$/, '');
  return {
    sheets, syncStatus, users: must(users) as User[], syncKey: syncKey.key, dashboardUrl: `${ref}/functions/v1`, script,
    sync, syncMinutes: SYNC_MINUTES, syncRequestedAt: request.requested_at ?? '',
    roles: Object.fromEntries(Object.entries(ROLES).map(([k, r]) => [k, r.label])), permissions: PERMISSIONS,
  };
}

export async function saveSync(u: User, b: Body) {
  need(u, 'settings');
  const minutes = Number(s(b, 'minutes'));
  if (!SYNC_MINUTES.includes(minutes)) fail('Pick how often to sync.');
  await setSetting('sync', { on: on(b, 'on'), minutes }, u.display_name);
  return { message: on(b, 'on') ? `Automatic sync on: every ${minutes} minute${minutes > 1 ? 's' : ''}. The sync script switches over within a minute.` : 'Automatic sync off. Use Sync now to copy the data by hand.' };
}

/** "Sync now": the sync script sends every sheet again on its next run (within a minute). */
export async function syncNow(u: User) {
  need(u, 'overview');
  await setSetting('sync_request', { requested_at: new Date().toISOString(), by: u.display_name }, u.display_name);
  return { message: 'Sync requested. The sync script sends all sheets within about a minute; numbers update after that.' };
}

/** Creates (or replaces) the key Apps Script uses to talk to the dashboard. */
export async function createSyncKey(u: User) {
  need(u, 'settings');
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  const key = Array.from(crypto.getRandomValues(new Uint8Array(32)), (x) => chars[x % chars.length]).join('');
  await setSetting('sync_key', { key }, u.display_name);
  return { message: 'New sync key created. Copy the sync script again (Settings > Sheet sync) and paste it into Apps Script. The old key stops working now.' };
}

export async function saveSheets(u: User, b: Body) {
  need(u, 'settings');
  const value: SheetsSetting = JSON.parse(JSON.stringify(DEFAULT_SHEETS));
  for (const k of ['orders', 'calls', 'warehouse'] as const) {
    const url = s(b, `${k}_url`);
    if (url && !sheetId(url)) fail(`That ${k} link doesn't look like a Google Sheets link.`);
    value[k] = { url, tab: s(b, `${k}_tab`) || DEFAULT_SHEETS[k].tab };
  }
  await setSetting('sheets', value, u.display_name);
  await setSetting('sync_request', { requested_at: new Date().toISOString(), by: u.display_name }, u.display_name);
  return { message: 'Sheet links saved. The sync script reads them and copies everything into the database within about a minute.' };
}

/** Asks the Apps Script to update itself from the latest published version on its next run (within a minute). */
export async function requestScriptUpdate(u: User) {
  need(u, 'settings');
  await setSetting('script_update', { requested_at: new Date().toISOString(), by: u.display_name }, u.display_name);
  return { message: 'Update requested. The sync script loads the latest version from GitHub within a minute; refresh Settings to see it.' };
}

function permsFrom(b: Body, role: string): string[] {
  if (role === 'admin') return ROLES.admin.perms;
  const picked = PERMISSIONS.map((p) => p[0]).filter((p) => on(b, `perm_${p}`) && p !== 'settings');
  return picked.length ? picked : ROLES[role]?.perms ?? [];
}

export async function addUser(u: User, b: Body) {
  need(u, 'settings');
  const name = s(b, 'name');
  const username = s(b, 'email').toLowerCase();
  const pw = String(b.password ?? '');
  const role = ROLES[s(b, 'role')] ? s(b, 'role') : 'manager';
  if (!name || !EMAIL.test(username)) fail('Give a name and an email address.');
  if (pw.length < 8) fail('The password needs at least 8 characters.');
  const { error } = await db().from('app_users').insert({ username, display_name: name, password_hash: await hashPassword(pw), role, permissions: ROLES[role].perms });
  if (error) fail(error.message.includes('duplicate') ? `${username} already has an account.` : error.message);
  return { message: `Added ${name}. Share the email and password with them.` };
}

export async function updateUser(u: User, b: Body) {
  need(u, 'settings');
  const id = Number(s(b, 'id'));
  const role = ROLES[s(b, 'role')] ? s(b, 'role') : 'viewer';
  const active = on(b, 'active');
  if (id === u.id && (role !== 'admin' || !active)) fail("You can't remove your own admin access. Ask another admin.");
  const cur = must(await db().from('app_users').select('session_version,role').eq('id', id).single()) as { session_version: number; role: string };
  const patch: Record<string, unknown> = {
    display_name: s(b, 'name') || undefined, role,
    permissions: role !== cur.role ? ROLES[role].perms : permsFrom(b, role),
    active,
  };
  const pw = String(b.password ?? '');
  if (pw) {
    if (pw.length < 8) fail('The new password needs at least 8 characters.');
    patch.password_hash = await hashPassword(pw);
  }
  if (pw || !active || on(b, 'logout')) patch.session_version = cur.session_version + 1;
  must(await db().from('app_users').update(patch).eq('id', id));
  return { message: 'User updated.' };
}
