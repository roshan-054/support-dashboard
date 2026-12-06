// Login, first-run setup, users and Settings.
import {
  can, checkPassword, db, DEFAULT_SHEETS, fail, getSetting, hashPassword, makeToken, must, need, on, PERMISSIONS, ROLES,
  s, safeEqual, setSetting, sheetId, USER_COLS, type Body, type SheetsSetting, type User,
} from './core.ts';

async function userCount(): Promise<number> {
  const { count, error } = await db().from('app_users').select('id', { count: 'exact', head: true });
  if (error) throw new Error(error.message);
  return count ?? 0;
}

/** Shown on the login page: first run (create the admin) or normal sign-in. */
export async function status() {
  return { firstRun: (await userCount()) === 0 };
}

export function me(u: User) {
  return { user: u, perms: PERMISSIONS.map((p) => p[0]).filter((p) => can(u, p)) };
}

export async function login(b: Body) {
  const username = s(b, 'username').toLowerCase();
  const u = must(await db().from('app_users').select('*').eq('username', username).maybeSingle()) as (User & { password_hash: string }) | null;
  if (!u || !u.active || !(await checkPassword(String(b.password ?? ''), u.password_hash))) fail('Wrong username or password, or the account is switched off.');
  await db().from('app_users').update({ last_login_at: new Date().toISOString() }).eq('id', u!.id);
  const { password_hash: _, ...user } = u!;
  return { token: await makeToken(u!), ...me(user) };
}

/** First run only: the person who knows DASHBOARD_PASSWORD (a Supabase secret) creates the first admin. */
export async function setup(b: Body) {
  if ((await userCount()) > 0) fail('The admin account already exists. Sign in instead.');
  const expected = Deno.env.get('DASHBOARD_PASSWORD') ?? '';
  if (!expected) fail('DASHBOARD_PASSWORD is not set. Add it as a GitHub secret and run the deploy again.');
  if (!safeEqual(s(b, 'setup'), expected)) fail('The setup password is wrong. It is the DASHBOARD_PASSWORD secret.');
  const name = s(b, 'name');
  const username = s(b, 'username').toLowerCase();
  const pw = String(b.password ?? '');
  if (!name || !/^[a-z0-9._-]{3,30}$/.test(username) || pw.length < 8) fail('Fill in your name, a username of 3 to 30 letters or numbers, and a password of at least 8 characters.');
  const u = must(await db().from('app_users').insert({
    username, display_name: name, password_hash: await hashPassword(pw), role: 'admin', permissions: ROLES.admin.perms,
    last_login_at: new Date().toISOString(),
  }).select(USER_COLS).single()) as User;
  return { token: await makeToken(u), ...me(u) };
}

export async function settings(u: User) {
  need(u, 'settings');
  const [sheets, syncStatus, users, syncKey, script] = await Promise.all([
    getSetting<SheetsSetting>('sheets', DEFAULT_SHEETS),
    getSetting<Record<string, { at: string; detail: string }>>('sync_status', {}),
    db().from('app_users').select(USER_COLS).order('id'),
    getSetting<{ key: string }>('sync_key', { key: '' }),
    getSetting<Record<string, unknown>>('script_status', {}),
  ]);
  const ref = (Deno.env.get('SUPABASE_URL') ?? '').replace(/\/+$/, '');
  return {
    sheets, syncStatus, users: must(users) as User[], syncKey: syncKey.key,
    dashboardUrl: `${ref}/functions/v1`, script,
    roles: Object.fromEntries(Object.entries(ROLES).map(([k, r]) => [k, r.label])), permissions: PERMISSIONS,
  };
}

/** Creates (or replaces) the key Apps Script uses to talk to the dashboard. */
export async function createSyncKey(u: User) {
  need(u, 'settings');
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  const key = Array.from(crypto.getRandomValues(new Uint8Array(32)), (x) => chars[x % chars.length]).join('');
  await setSetting('sync_key', { key }, u.display_name);
  return { message: 'New sync key created. Run setSyncKey in Apps Script with it. The old key stops working now.' };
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
  return { message: 'Sheet links saved. The sync picks them up within 5 minutes.' };
}

/** Asks the Apps Script to update itself from the latest published version on its next run (within a minute). */
export async function requestScriptUpdate(u: User) {
  need(u, 'settings');
  await setSetting('script_update', { requested_at: new Date().toISOString(), by: u.display_name }, u.display_name);
  return { message: 'Update requested. The sync script installs the latest version within a minute; refresh Settings to see it.' };
}

function permsFrom(b: Body, role: string): string[] {
  if (role === 'admin') return ROLES.admin.perms;
  const picked = PERMISSIONS.map((p) => p[0]).filter((p) => on(b, `perm_${p}`) && p !== 'settings');
  return picked.length ? picked : ROLES[role]?.perms ?? [];
}

export async function addUser(u: User, b: Body) {
  need(u, 'settings');
  const name = s(b, 'name');
  const username = s(b, 'username').toLowerCase();
  const pw = String(b.password ?? '');
  const role = ROLES[s(b, 'role')] ? s(b, 'role') : 'viewer';
  if (!name || !/^[a-z0-9._-]{3,30}$/.test(username)) fail('Give a name and a username of 3 to 30 letters or numbers.');
  if (pw.length < 8) fail('The password needs at least 8 characters.');
  const { error } = await db().from('app_users').insert({ username, display_name: name, password_hash: await hashPassword(pw), role, permissions: ROLES[role].perms });
  if (error) fail(error.message.includes('duplicate') ? `The username "${username}" is taken.` : error.message);
  return { message: `Added ${name}. Share the username and password with them.` };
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
