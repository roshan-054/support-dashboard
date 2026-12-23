import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { Connection } from './config';

export type Role = 'admin' | 'cs' | 'warehouse' | 'viewer';
export type Staff = { user_id: string; email: string; name: string | null; role: Role; active: boolean };

let client: SupabaseClient | null = null;
let conn: Connection | null = null;

export function connect(c: Connection) {
  conn = c;
  client = createClient(c.supabaseUrl, c.publishableKey, {
    auth: { persistSession: true, autoRefreshToken: true, storageKey: 'dashboard.auth' },
  });
  return client;
}

export function db(): SupabaseClient {
  if (!client) throw new Error('Not connected');
  return client;
}

export function connection(): Connection {
  if (!conn) throw new Error('Not connected');
  return conn;
}

export function setWebAppUrl(url: string) {
  if (conn) conn = { ...conn, webAppUrl: url };
}

export type DashboardData = {
  range: { from: string; to: string };
  kpis: Record<
    | 'orders' | 'processed' | 'not_processed' | 'prepaid' | 'pop' | 'pnp' | 'cod' | 'cod_processed' | 'codnp'
    | 'under_review' | 'cs_processed' | 'cs_cancel' | 'called_orders' | 'calls_on_date',
    number
  > & { cod_cancelled?: number; cancelled?: number; cod_np_split?: number[]; net_cod?: number; net_prepaid?: number };
  prepaid_daily: { date: string; total: number; processed: number }[];
  cod_daily: { date: string; cs_action: string | null; total: number; processed: number }[];
  prepaid_not_processed: OrderLine[];
  cod_not_processed: OrderLine[];
  orders_daily: { date: string; total: number; cod: number; prepaid: number }[];
  calls_daily: { date: string; calls: number; orders: number; repeat_calls?: number }[];
  call_status: { date: string; reason: string; action: string; calls: number }[];
  under_review: OrderLine[];
  logistics: { partner: string; processed: number; rto: number }[];
  sync: Record<string, { at: string; rows: number | null; message: string | null }>;
  /** From dashboard_extra(); missing until Apps Script has applied the database update. */
  extra?: DashboardExtra | null;
  /** From returns_report(); null until Apps Script has applied the database update. */
  returns?: ReturnsReport | null;
};

export type ReturnLine = {
  row_num: number; source: string; return_date: string | null; order_date: string | null; order_id: string | null; order_key: string | null;
  partner: string; payment_type: string | null; processed_date: string | null; tracking_id: string | null; sku: string | null;
  product: string | null; qty: number | null; status: string | null; return_status: string | null; damage: string | null;
  return_type: string | null; remark: string | null; platform: string | null;
};
export type ReturnsReport = {
  source: boolean;
  last_return_date: string | null;
  kpis: { returns: number; matched: number; cod: number; prepaid: number; damaged: number; wrong: number; lost: number; avg_days: number | null };
  partners: { partner: string; processed: number; returned: number; returns_in_range: number }[];
  daily: { date: string; returns: number; cod: number; prepaid: number; received: number; wrong: number; damaged: number; lost: number }[];
  products: { product: string; sku: string | null; returns: number; units: number }[];
  list: ReturnLine[];
};

export type OrderCallsDay = {
  date: string; orders: number; cod: number; aisensy: number; need_call: number; called: number; remaining: number;
  // added by the 20261210060000 database update
  prepaid?: number; cod_called?: number; cod_not_called?: number; cod_aisensy?: number; cod_confirmed?: number; cod_cancelled?: number;
  cod_review?: number; cod_other?: number; prepaid_called?: number;
};
export type DashboardExtra = { aisensy_source: boolean; calls_by_order_date: OrderCallsDay[] };

export type DrillOrder = OrderLine & {
  payment_type: string; cs_remark: string | null; wh_processed: boolean; wh_status: string | null;
  logistic_partner: string | null; processed_date: string | null; aisensy: boolean; calls: number;
};
export type DrillCall = {
  row_num: number; calling_date: string; order_key: string | null; order_name: string | null; order_date: string | null;
  payment_type: string | null; reason: string; action: string; call_attempt: string | null; call_done_by: string | null;
  customer_response: string | null; cs_remark: string | null; wh_remark: string | null;
};
export type DrillData = { orders: DrillOrder[]; calls: DrillCall[] };

let drillCache: { key: string; at: number; data: Promise<DrillData> } | null = null;

// The last order rows each range returned, so a page can show them at once (also after a reload) while fresh ones load.
const DRILL_KEEP = 'dashboard.drill.last';
const lastDrill = new Map<string, DrillData>();
try {
  const saved = JSON.parse(localStorage.getItem(DRILL_KEEP) ?? 'null') as { key: string; data: DrillData } | null;
  if (saved?.key && saved.data) lastDrill.set(saved.key, saved.data);
} catch { /* nothing saved */ }
/** Drop the request in flight, so the next load asks the database again. */
export function forgetDrill() { drillCache = null; deskCache = null; }
/** When the order rows held for a range were asked for (0 = not held). */
export function drillAt(from: string, to: string): number { return drillCache?.key === `${from}|${to}` ? drillCache.at : 0; }
export function peekDrill(from: string, to: string): DrillData | null {
  return lastDrill.get(`${from}|${to}`) ?? null;
}
function keepDrill(key: string, d: DrillData) {
  lastDrill.set(key, d);
  // writing ~1 MB to storage blocks the page: do it when the browser is idle, and only for the latest copy
  const save = () => { if (lastDrill.get(key) !== d) return; try { localStorage.setItem(DRILL_KEEP, JSON.stringify({ key, data: d })); } catch { /* too big for storage: memory only */ } };
  const idle = (window as { requestIdleCallback?: (f: () => void, o?: { timeout: number }) => void }).requestIdleCallback;
  if (idle) idle(save, { timeout: 5000 }); else setTimeout(save, 1500);
}
/** The order and call rows for a range, shared by every page until the dashboard reloads. */
export function loadDrillCached(from: string, to: string): Promise<DrillData> {
  const key = `${from}|${to}`;
  if (!drillCache || drillCache.key !== key) {
    const data = loadDrill(from, to);
    drillCache = { key, at: Date.now(), data };
    data.catch(() => { if (drillCache?.data === data) drillCache = null; });
  }
  return drillCache.data;
}

/** The rows behind the counts, loaded on the first click. */
export async function loadDrill(from: string, to: string): Promise<DrillData> {
  const { data, error } = await db().rpc('drill', { p_from: from, p_to: to });
  if (error) throw new Error(/drill/.test(error.message) ? 'The database update for this is still being applied (within about 10 minutes). Try again shortly.' : error.message);
  const d = data as DrillData;
  // Orders confirmed on AiSensy (WhatsApp) need no call: show that as their confirmation status.
  // Prepaid orders are paid already and need no call unless CS logged one.
  for (const o of d.orders ?? []) {
    if (!o.cs_action) o.cs_action = defaultConfirmation(o);
    // The sheet's attempt label can repeat (two rows both "Call Attempt 3"): number by the calls made instead.
    if (o.calls > 0) o.call_attempt = attemptLabel(Math.max(o.calls, attemptNo(o.call_attempt)));
  }
  keepDrill(`${from}|${to}`, d);
  return d;
}

/** The number in a sheet attempt label ("Call Attempt 3" -> 3), 0 when there is none. */
export function attemptNo(label: string | null | undefined): number {
  return Number((label ?? '').match(/\d+/)?.[0] ?? 0);
}
export const attemptLabel = (n: number) => `Call Attempt ${n}`;
/**
 * Number an order's calls in date order, so no attempt shows twice. The latest call gets the larger of
 * the call count and its own sheet label (an overwritten sheet row may say "Attempt 3" with one row left),
 * and each earlier call is one less.
 */
export function numberAttempts<T extends { attempt: string | null }>(oldestFirst: T[]): T[] {
  if (!oldestFirst.length) return oldestFirst;
  const last = Math.max(oldestFirst.length, attemptNo(oldestFirst[oldestFirst.length - 1].attempt));
  return oldestFirst.map((c, i) => ({ ...c, attempt: attemptLabel(last - (oldestFirst.length - 1 - i)) }));
}

export const AISENSY_CONFIRMED = 'AiSensy confirmed';
export const PREPAID_CONFIRMED = 'Prepaid confirmed';
/** Confirmation status of an order nobody called: AiSensy confirmed, Prepaid confirmed, or null (Not attempted). */
export function defaultConfirmation(o: { payment_type?: string | null; aisensy?: boolean | null }): string | null {
  if (o.aisensy) return AISENSY_CONFIRMED;
  if (o.payment_type && o.payment_type !== 'COD') return PREPAID_CONFIRMED;
  return null;
}

export type OrderLine = {
  order_date: string;
  order_key: string;
  order_name: string;
  payment_type?: string;
  cs_action: string | null;
  call_attempt: string | null;
  call_done_by: string | null;
  calling_date: string | null;
  customer_response?: string | null;
  wh_remark?: string | null;
};

/** The three report requests. Each page loads only the ones it shows. */
export type Part = 'main' | 'extra' | 'returns';
type Held = { at: number; done: boolean; data: unknown; promise: Promise<unknown> };
// Reports already loaded in this visit, so moving between pages does not ask the database again.
const held = new Map<string, Held>();
const partKey = (part: Part, from: string, to: string) => `${part}|${from}|${to}`;

/** Forget every loaded report and order list (new data arrived, or Refresh was pressed). */
export function forgetReports() { held.clear(); drillCache = null; deskCache = null; }

function loadPart(part: Part, from: string, to: string): Promise<unknown> {
  const key = partKey(part, from, to);
  const have = held.get(key);
  if (have && !(have.done && !have.at)) return have.promise; // at 0: it failed, so ask again
  const args = { p_from: from, p_to: to };
  const entry: Held = { at: Date.now(), done: false, data: null, promise: Promise.resolve() };
  entry.promise = (async () => {
    const { data, error } = await db().rpc(part === 'main' ? 'dashboard' : part === 'extra' ? 'dashboard_extra' : 'returns_report', args);
    if (error && part === 'main') throw new Error(error.message === 'not allowed' ? 'Your login is not on the staff list. Ask an admin.' : error.message);
    // extra and returns stay empty when they fail; ask again next time
    entry.data = error ? null : data;
    entry.done = true;
    if (error) entry.at = 0;
  })();
  held.set(key, entry);
  entry.promise.catch(() => { if (held.get(key) === entry) held.delete(key); });
  return entry.promise;
}

/** The report for a range when every part in `parts` is already loaded, with the time of its oldest part. */
export function heldDashboard(from: string, to: string, parts: Part[]): { data: DashboardData; at: number } | null {
  const got = parts.map((p) => held.get(partKey(p, from, to)));
  if (!got.length || got.some((e) => !e?.done)) return null;
  const val = (p: Part) => held.get(partKey(p, from, to))?.data ?? null;
  return {
    data: { ...(val('main') as DashboardData), extra: val('extra') as DashboardExtra | null, returns: val('returns') as ReturnsReport | null },
    at: Math.min(...got.map((e) => e!.at)),
  };
}

/** Load the parts of the report that are not held yet. */
export async function loadDashboard(from: string, to: string, parts: Part[]): Promise<DashboardData | null> {
  await Promise.all(parts.map((p) => loadPart(p, from, to)));
  return heldDashboard(from, to, parts)?.data ?? null;
}

/** When each source last synced. */
export async function loadSync(): Promise<DashboardData['sync'] | null> {
  const { data, error } = await db().from('sync_state').select('source,synced_at,rows,message');
  if (error) return null;
  return Object.fromEntries(((data ?? []) as { source: string; synced_at: string; rows: number | null; message: string | null }[])
    .map((r) => [r.source, { at: r.synced_at, rows: r.rows, message: r.message }]));
}

/** One order's customer on Make calls. h = [orders, returns, cancelled, delivered, in transit] of that customer. */
export type DeskCustomer = {
  order_key: string; customer_name: string | null; phone: string | null; total: number | null; tags: string[] | null;
  phone10: string | null; h: [number, number, number, number, number] | null;
};
let deskCache: { key: string; data: Promise<DeskCustomer[] | null> } | null = null;
/** Customers of every order in a range, in one request. Null when the database update has not run yet. */
export function loadDeskCustomers(from: string, to: string): Promise<DeskCustomer[] | null> {
  const key = `${from}|${to}`;
  if (deskCache?.key === key) return deskCache.data;
  const data = (async () => {
    const r = await db().rpc('calldesk_customers', { p_from: from, p_to: to });
    return r.error ? null : (r.data as DeskCustomer[]);
  })();
  deskCache = { key, data };
  const again = () => { if (deskCache?.data === data) deskCache = null; }; // failed: ask again next time
  data.then((list) => { if (!list) again(); }, again);
  return data;
}

type ActionAnswer<T> = { home?: boolean; ok?: boolean; data?: T; error?: string };

/** Settings, users and order actions. The database does them; until an admin has added the Google key there, it answers
 *  "home: false" and the older Apps Script is asked instead. */
export async function admin<T = unknown>(action: string, params: Record<string, unknown> = {}, timeoutMs = 300000): Promise<T> {
  const { data, error } = await db().rpc('app_action', { p_action: action, p: params });
  if (error && !/app_action/.test(error.message)) throw new Error(error.message);
  const answer = (data ?? { home: false }) as ActionAnswer<T>;
  if (answer.home !== false) {
    if (!answer.ok) throw new Error(answer.error || 'Something went wrong');
    return answer.data as T;
  }
  if (action === 'saveGoogle') throw new Error('Do step 1 first: Supabase does not have the setup yet.');
  return appsScript<T>(action, params, timeoutMs);
}

/** The same actions in the Apps Script web app, for as long as it still runs the sync. */
async function appsScript<T>(action: string, params: Record<string, unknown>, timeoutMs: number): Promise<T> {
  const url = connection().webAppUrl;
  if (!url) throw new Error('The Apps Script web app link is not set (see SETUP.md, step 5).');
  const { data } = await db().auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new Error('Please sign in again');
  let res: Response;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action, token, ...params }),
      signal: ctl.signal,
    });
  } catch {
    if (ctl.signal.aborted) throw new Error('Apps Script took too long to answer. Try again in a minute.');
    throw new Error(
      'Could not reach the Apps Script web app. Check that the link in Settings ends with /exec and that the deployment has "Who has access: Anyone".',
    );
  }
  finally {
    clearTimeout(timer);
  }
  if (!res.ok) throw new Error(`Apps Script answered ${res.status}`);
  const out = await res.json();
  if (!out.ok) throw new Error(out.error || 'Something went wrong');
  return out.data as T;
}
