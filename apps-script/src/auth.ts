// Logins, users and permissions. Users live in the "Users" tab of the dashboard's own spreadsheet.
import { AuthError, fail, props, readTab, s, on, tab, writeRow, type Body } from './gas.ts';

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
  manager: { label: 'Manager', perms: ['overview', 'calls_view', 'calls_edit', 'warehouse_view', 'warehouse_edit', 'orders', 'export', 'sheets', 'sheets_entry'] },
  caller: { label: 'Support / calling', perms: ['calls_view', 'calls_edit', 'orders', 'sheets', 'sheets_entry'] },
  warehouse: { label: 'Warehouse', perms: ['warehouse_view', 'warehouse_edit', 'orders'] },
  viewer: { label: 'View only', perms: ['overview', 'sheets'] },
};

export type User = {
  id: number; username: string; display_name: string; role: string; permissions: string[];
  active: boolean; session_version: number; last_login_at: string | null;
};
type Stored = User & { password_hash: string; _row: number };
const COLS = ['id', 'username', 'display_name', 'password_hash', 'role', 'permissions', 'active', 'session_version', 'last_login_at', 'created_at'];
const usersTab = () => tab('Users', COLS);

function toUser(r: Record<string, unknown>): Stored {
  return {
    id: Number(r.id), username: String(r.username), display_name: String(r.display_name), password_hash: String(r.password_hash),
    role: String(r.role), permissions: String(r.permissions ?? '').split(',').filter(Boolean),
    active: r.active === true || String(r.active).toUpperCase() === 'TRUE', session_version: Number(r.session_version) || 1,
    last_login_at: r.last_login_at ? String(r.last_login_at) : null, _row: Number(r._row),
  };
}
const publicUser = ({ password_hash: _p, _row: _r, ...u }: Stored): User => u;
export const allUsers = (): User[] => readTab(usersTab()).filter((r) => r.username).map((r) => publicUser(toUser(r)));
const stored = () => readTab(usersTab()).filter((r) => r.username).map(toUser);

export const can = (u: User | null, perm: string) => !!u && (u.role === 'admin' || u.permissions.includes(perm));
export function need(u: User, perm: string) { if (!can(u, perm)) fail("You don't have access to this. Ask your admin."); }
export const me = (u: User) => ({ user: u, perms: PERMISSIONS.map((p) => p[0]).filter((p) => can(u, p)) });

// ------------------------------------------------------------------ hashing and tokens

const hex = (bytes: number[]) => bytes.map((b) => ('0' + (b & 255).toString(16)).slice(-2)).join('');
function secret(): string {
  let k = props().getProperty('SESSION_SECRET');
  if (!k) { k = Utilities.getUuid() + Utilities.getUuid(); props().setProperty('SESSION_SECRET', k); }
  return k;
}
const ITER = 1000;
function hashWith(pw: string, salt: string, iter: number): string {
  let h = Utilities.computeHmacSha256Signature(salt + pw, salt);
  for (let i = 1; i < iter; i++) h = Utilities.computeHmacSha256Signature(Utilities.newBlob(h).getBytes(), Utilities.newBlob(salt).getBytes());
  return hex(h);
}
export function hashPassword(pw: string): string {
  const salt = Utilities.getUuid().replace(/-/g, '');
  return ['hmac', ITER, salt, hashWith(pw, salt, ITER)].join(':');
}
export function checkPassword(pw: string, storedHash: string): boolean {
  const [kind, iter, salt, h] = storedHash.split(':');
  return kind === 'hmac' && !!h && safeEqual(hashWith(pw, salt, Number(iter)), h);
}
export function safeEqual(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
const sign = (data: string) => hex(Utilities.computeHmacSha256Signature(data, secret()));

export function makeToken(u: User): string {
  const payload = Utilities.base64EncodeWebSafe(JSON.stringify({ id: u.id, v: u.session_version, exp: Date.now() + 30 * 86400000 }));
  return `${payload}.${sign(payload)}`;
}

/** The signed-in user from the token the page sends, or a reason to sign in again. */
export function userFrom(token: string): User {
  if (!token) throw new AuthError('Please sign in.');
  const i = token.lastIndexOf('.');
  const payload = token.slice(0, i);
  if (i < 1 || !safeEqual(token.slice(i + 1), sign(payload))) throw new AuthError('Your login has expired. Please sign in again.');
  let d: { id: number; v: number; exp: number };
  try { d = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(payload)).getDataAsString()); } catch { throw new AuthError('Please sign in again.'); }
  if (d.exp < Date.now()) throw new AuthError('Your login has expired. Please sign in again.');
  const u = allUsers().find((x) => x.id === d.id);
  if (!u) throw new AuthError('Your account was not found. Please sign in again.');
  if (!u.active) throw new AuthError('Your account is switched off. Ask your admin.');
  if (u.session_version !== d.v) throw new AuthError('You were signed out (password changed or signed out everywhere). Please sign in again.');
  return u;
}

// ------------------------------------------------------------------ actions

export const status = () => ({ firstRun: stored().length === 0 });

export function login(b: Body) {
  const u = stored().find((x) => x.username === s(b, 'username').toLowerCase());
  if (!u || !u.active || !checkPassword(String(b.password ?? ''), u.password_hash)) fail('Wrong username or password, or the account is switched off.');
  writeRow(usersTab(), u!._row, { last_login_at: new Date().toISOString() });
  const pub = publicUser(u!);
  return { token: makeToken(pub), ...me(pub) };
}

/** First run only: whoever opens the dashboard first creates the admin account. */
export function setupAdmin(b: Body) {
  if (stored().length) fail('The admin account already exists. Sign in instead.');
  // The one-time setup code is printed in the Apps Script editor by setup, so only the script owner can claim admin.
  const code = props().getProperty('SETUP_CODE');
  if (!code || !safeEqual(s(b, 'code').toUpperCase(), code)) fail('Wrong setup code. Run setup in the Apps Script editor and copy the code from the log.');
  const name = s(b, 'name');
  const username = s(b, 'username').toLowerCase();
  const pw = String(b.password ?? '');
  if (!name || !/^[a-z0-9._-]{3,30}$/.test(username) || pw.length < 8) fail('Fill in your name, a username of 3 to 30 letters or numbers, and a password of at least 8 characters.');
  const u: User = { id: 1, username, display_name: name, role: 'admin', permissions: ROLES.admin.perms, active: true, session_version: 1, last_login_at: new Date().toISOString() };
  writeRow(usersTab(), null, { ...u, permissions: u.permissions.join(','), password_hash: hashPassword(pw), created_at: new Date().toISOString() });
  props().deleteProperty('SETUP_CODE');
  return { token: makeToken(u), ...me(u) };
}

function permsFrom(b: Body, role: string): string[] {
  if (role === 'admin') return ROLES.admin.perms;
  const picked = PERMISSIONS.map((p) => p[0]).filter((p) => on(b, `perm_${p}`) && p !== 'settings');
  return picked.length ? picked : ROLES[role]?.perms ?? [];
}

export function addUser(u: User, b: Body) {
  need(u, 'settings');
  const name = s(b, 'name');
  const username = s(b, 'username').toLowerCase();
  const pw = String(b.password ?? '');
  const role = ROLES[s(b, 'role')] ? s(b, 'role') : 'viewer';
  if (!name || !/^[a-z0-9._-]{3,30}$/.test(username)) fail('Give a name and a username of 3 to 30 letters or numbers.');
  if (pw.length < 8) fail('The password needs at least 8 characters.');
  const list = stored();
  if (list.some((x) => x.username === username)) fail(`The username "${username}" is taken.`);
  const id = list.reduce((m, x) => Math.max(m, x.id), 0) + 1;
  writeRow(usersTab(), null, { id, username, display_name: name, password_hash: hashPassword(pw), role, permissions: ROLES[role].perms.join(','), active: true, session_version: 1, created_at: new Date().toISOString() });
  return { message: `Added ${name}. Share the username and password with them.` };
}

export function updateUser(u: User, b: Body) {
  need(u, 'settings');
  const id = Number(s(b, 'id'));
  const role = ROLES[s(b, 'role')] ? s(b, 'role') : 'viewer';
  const active = on(b, 'active');
  if (id === u.id && (role !== 'admin' || !active)) fail("You can't remove your own admin access. Ask another admin.");
  const cur = stored().find((x) => x.id === id) ?? fail('User not found.');
  const patch: Record<string, unknown> = {
    display_name: s(b, 'name') || cur.display_name, role,
    permissions: (role !== cur.role ? ROLES[role].perms : permsFrom(b, role)).join(','), active,
  };
  const pw = String(b.password ?? '');
  if (pw) {
    if (pw.length < 8) fail('The new password needs at least 8 characters.');
    patch.password_hash = hashPassword(pw);
  }
  if (pw || !active || on(b, 'logout')) patch.session_version = cur.session_version + 1;
  writeRow(usersTab(), cur._row, patch);
  return { message: 'User updated.' };
}
