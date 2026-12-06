// Reads the master, call and warehouse sheets and works out each order's state.
// Same rules as before: only COD orders are called; the latest COD call decides the call stage.
import { mapCalls, mapOrders, mapWarehouse, titleCase, type CallRec, type ItemRec, type OrderRec, type WarehouseRec } from '../../shared/normalize.ts';
import { cachedBig, dataBook, getSetting, openTab, props, readRows } from './gas.ts';

export type SheetLink = { url: string; tab: string };
export type SheetsSetting = { orders: SheetLink; calls: SheetLink; warehouse: SheetLink };
export const DEFAULT_SHEETS: SheetsSetting = {
  orders: { url: '', tab: '' },
  calls: { url: '', tab: 'Order_confirmation_call' },
  warehouse: { url: '', tab: 'Website' },
};
export const sheetsSetting = () => getSetting<SheetsSetting>('sheets', DEFAULT_SHEETS);

export const ORDER_COLS = ['Name', 'Email', 'Financial Status', 'Fulfillment Status', 'Subtotal', 'Shipping', 'Total',
  'Discount Code', 'Discount Amount', 'Created at', 'Lineitem quantity', 'Lineitem name', 'Lineitem price',
  'Lineitem sku', 'Billing Name', 'Billing City', 'Billing Province Name', 'Billing Phone', 'Shipping Name',
  'Shipping City', 'Shipping Zip', 'Shipping Province', 'Shipping Province Name', 'Shipping Phone',
  'Cancelled at', 'Payment Method', 'Vendor', 'Id', 'Tags', 'Source', 'Phone'];
export const CALL_COLS = ['S.NO', 'Calling_Date', 'Order Id', 'Customer Name', 'Mobile No.', 'Email Id', 'Platform',
  'Reason to call', 'Call Attempts', 'Customer Response', 'Call Done by', 'Action on Order', 'REMARKS', 'Ticked ID', 'Status'];
export const WH_COLS = ['F', 'ORDER ID', 'CS_Order Action_Status', 'QTY', 'Processed_By', 'Order Process Status',
  'Packed By', 'Logistic Partner', 'Remark', 'Shipping Charges', 'Processed Date'];

export type OrderStatus = OrderRec & {
  order_date: string; last_call_date: string | null; last_call_agent: string | null; last_call_action: string | null;
  last_call_attempt: number | null; last_call_response: string | null; call_count: number;
  warehouse_status: string | null; pack_date: string | null; processed_by: string | null; packed_by: string | null;
  courier: string | null; issue_reason: string | null; warehouse_remark: string | null; call_stage: string; stage: string;
};
export type Model = { orders: OrderRec[]; items: ItemRec[]; calls: CallRec[]; warehouse: WarehouseRec[]; status: OrderStatus[] };

export const istDate = (iso: string) => new Date(new Date(iso).getTime() + 330 * 60000).toISOString().slice(0, 10);

/** Works out every order's call and warehouse stage (what the old order_status view did). */
export function buildStatus(orders: OrderRec[], calls: CallRec[], warehouse: WarehouseRec[]): OrderStatus[] {
  const byOrder = new Map<string, CallRec[]>();
  for (const c of calls) { const l = byOrder.get(c.order_no); if (l) l.push(c); else byOrder.set(c.order_no, [c]); }
  const wh = new Map(warehouse.map((w) => [w.order_no, w]));
  return orders.map((o) => {
    const list = byOrder.get(o.order_no) ?? [];
    const cod = list.filter((c) => !c.reason || /cod/i.test(c.reason))
      .sort((a, b) => (b.call_date ?? '').localeCompare(a.call_date ?? '') || b.sheet_row - a.sheet_row);
    const lc = cod[0];
    const w = wh.get(o.order_no);
    const act = lc?.action ?? '';
    const callStage = o.payment_type !== 'COD' ? 'Not needed (prepaid)'
      : /^processed/i.test(act) ? 'Confirmed'
      : /^cancel/i.test(act) ? 'Cancelled'
      : /^under review/i.test(act) ? 'Under Review'
      : act ? 'Other: ' + act
      : w?.status === 'Packed' ? 'Confirmed'
      : 'Not called yet';
    const stage = o.cancelled_at || /^cancel/i.test(act) || w?.status === 'Cancelled' ? 'Cancelled'
      : w?.status === 'Packed' ? 'Packed'
      : w?.status === 'On Hold' ? 'On Hold'
      : o.payment_type === 'COD' && !/^processed/i.test(act) ? (/^under review/i.test(act) ? 'Under Review' : 'Not called yet')
      : 'Ready to pack';
    return {
      ...o, order_date: istDate(o.created_at),
      last_call_date: lc?.call_date ?? null, last_call_agent: lc?.agent ?? null, last_call_action: lc?.action ?? null,
      last_call_attempt: lc?.attempt ?? null, last_call_response: lc?.customer_response ?? null, call_count: list.length,
      warehouse_status: w?.status ?? null, pack_date: w?.pack_date ?? null, processed_by: w?.processed_by ?? null,
      packed_by: w?.packed_by ?? null, courier: w?.courier ?? null, issue_reason: w?.issue_reason ?? null, warehouse_remark: w?.remark ?? null,
      call_stage: callStage, stage,
    };
  });
}

/** Reads all three sheets (about 2 seconds for ~8,000 orders). */
// ------------------------------------------------------------------ the data copy in the dashboard's own sheet
// Reading the big master sheet (about 10,000 rows) takes many seconds, so a time trigger reads it every
// 10 minutes and keeps a ready-made copy in the dashboard's data sheet: a hidden "_snapshot" tab the pages
// read in about a second, plus a readable "Orders (live copy)" tab. Calls and warehouse updates made in the
// dashboard are added to the copy at once, so pages never show stale entries of our own.

const SNAP_TAB = '_snapshot';
const ORDERS_TAB = 'Orders (live copy)';
const CHUNK = 45000; // a cell holds up to 50,000 characters

export const dataAt = () => props().getProperty('SNAPSHOT_AT') ?? '';

/**
 * Everything the pages need: from the memory cache, else the copy in the data sheet. Pages never wait for the
 * big sheets to be read; only the very first time (no copy yet) are they read here.
 */
export function loadModel(): Model {
  return cachedBig('model', 600, () => readSnapshot() ?? refreshSnapshot());
}

// Stored compactly: each list as column names + rows of values (about half the size of plain JSON),
// and orders aren't stored separately because every order status row already holds the order.
type Packed = { k: string[]; v: unknown[][] };
function pack<T extends object>(list: T[]): Packed {
  const k = list.length ? Object.keys(list[0]) : [];
  return { k, v: list.map((o) => k.map((x) => (o as Record<string, unknown>)[x] ?? null)) };
}
function unpack<T>(p: Packed): T[] {
  return p.v.map((r) => { const o: Record<string, unknown> = {}; p.k.forEach((x, i) => { o[x] = r[i]; }); return o as T; });
}
function packModel(m: Model) { return { status: pack(m.status), items: pack(m.items), calls: pack(m.calls), warehouse: pack(m.warehouse) }; }
function unpackModel(p: ReturnType<typeof packModel>): Model {
  const status = unpack<OrderStatus>(p.status);
  return { status, orders: status, items: unpack<ItemRec>(p.items), calls: unpack<CallRec>(p.calls), warehouse: unpack<WarehouseRec>(p.warehouse) };
}

function readSnapshot(): Model | null {
  const at = dataAt();
  const n = Number(props().getProperty('SNAPSHOT_N') ?? 0);
  if (!at || !n) return null;
  const sh = dataBook().getSheetByName(SNAP_TAB);
  if (!sh || sh.getLastRow() < n) return null;
  try {
    const text = sh.getRange(1, 1, n, 1).getValues().map((r) => String(r[0]).slice(1)).join('');
    return unpackModel(JSON.parse(text));
  } catch { return null; }
}

function writeSnapshot(m: Model) {
  const book = dataBook();
  const sh = book.getSheetByName(SNAP_TAB) ?? book.insertSheet(SNAP_TAB);
  const text = JSON.stringify(packModel(m));
  const rows: string[][] = [];
  // 'x' in front keeps a piece that happens to start with = + or - from being read as a formula.
  for (let i = 0; i < text.length; i += CHUNK) rows.push(['x' + text.slice(i, i + CHUNK)]);
  const old = sh.getLastRow();
  if (old > rows.length) sh.getRange(rows.length + 1, 1, old - rows.length, 1).clearContent();
  if (rows.length) sh.getRange(1, 1, rows.length, 1).setValues(rows);
  try { sh.hideSheet(); } catch { /* the only visible tab can't be hidden */ }
  props().setProperties({ SNAPSHOT_AT: new Date().toISOString(), SNAPSHOT_N: String(rows.length) });
}

const ORDER_TAB_COLS: [string, keyof OrderStatus][] = [
  ['Order', 'order_no'], ['Date', 'order_date'], ['Customer', 'customer_name'], ['Phone', 'phone'], ['City', 'city'], ['State', 'state'],
  ['Pincode', 'pincode'], ['Payment', 'payment_type'], ['Total', 'total'], ['Stage', 'stage'], ['Call stage', 'call_stage'],
  ['Calls', 'call_count'], ['Last call by', 'last_call_agent'], ['Last call result', 'last_call_action'], ['Warehouse', 'warehouse_status'],
  ['Courier', 'courier'], ['Packed by', 'packed_by'], ['Pack date', 'pack_date'], ['Cancelled at', 'cancelled_at'],
];

/** The readable copy: one clean row per order, newest first. */
function writeOrdersTab(m: Model) {
  const book = dataBook();
  const sh = book.getSheetByName(ORDERS_TAB) ?? book.insertSheet(ORDERS_TAB);
  const rows = [...m.status].sort((a, b) => b.created_at.localeCompare(a.created_at))
    .map((o) => ORDER_TAB_COLS.map(([, k]) => (o[k] ?? '') as string | number));
  sh.clearContents();
  sh.getRange(1, 1, 1, ORDER_TAB_COLS.length).setValues([ORDER_TAB_COLS.map(([h]) => h)]).setFontWeight('bold');
  sh.setFrozenRows(1);
  if (rows.length) sh.getRange(2, 1, rows.length, ORDER_TAB_COLS.length).setValues(rows);
}

/** Reads the sheets and rewrites the copy. Run by the 10-minute trigger and by "Refresh now". */
export function refreshSnapshot(): Model {
  const m = readModel();
  writeSnapshot(m);
  try { writeOrdersTab(m); } catch (e) { console.error(e); }
  return m;
}

/** After a save from the dashboard: change the copy in place instead of re-reading every sheet. */
export function patchModel(change: (m: Model) => void) {
  const m = loadModel();
  change(m);
  m.status = buildStatus(m.orders, m.calls, m.warehouse);
  writeSnapshot(m);
}


function readModel(): Model {
  const sh = sheetsSetting();
  const o = readRows(openTab(sh.orders.url, sh.orders.tab, 'master (Shopify) sheet'), 'Name', ORDER_COLS);
  const c = sh.calls.url ? readRows(openTab(sh.calls.url, sh.calls.tab, 'call sheet'), 'Order Id', CALL_COLS) : { rows: [] };
  const w = sh.warehouse.url ? readRows(openTab(sh.warehouse.url, sh.warehouse.tab, 'warehouse sheet'), 'ORDER ID', WH_COLS) : { rows: [] };
  const { orders, items } = mapOrders(o.rows);
  const calls = mapCalls(c.rows);
  const warehouse = mapWarehouse(w.rows);
  return { orders, items, calls, warehouse, status: buildStatus(orders, calls, warehouse) };
}

// ------------------------------------------------------------------ overview numbers

const count = <T,>(a: T[], f: (x: T) => boolean) => a.reduce((n, x) => n + (f(x) ? 1 : 0), 0);
const sum = <T,>(a: T[], f: (x: T) => number | null | undefined) => a.reduce((n, x) => n + (Number(f(x)) || 0), 0);
function groupBy<T>(a: T[], key: (x: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const x of a) { const k = key(x); const l = m.get(k); if (l) l.push(x); else m.set(k, [x]); }
  return m;
}
const nameOr = (v: string | null | undefined, dflt: string) => (v && v.trim() ? titleCase(v.trim()) : dflt);

/** All overview numbers for a date range (what dashboard_summary() did). */
export function summary(m: Model, from: string, to: string, payment: string | null) {
  const f = m.status.filter((o) => o.order_date >= from && o.order_date <= to && (!payment || o.payment_type === payment));
  const c = m.calls.filter((x) => x.call_date && x.call_date >= from && x.call_date <= to);
  const cod = (o: OrderStatus) => o.payment_type === 'COD';
  const kpis = {
    total_orders: f.length, total_value: sum(f, (o) => o.total),
    cod: count(f, cod), cod_value: sum(f.filter(cod), (o) => o.total),
    prepaid: count(f, (o) => o.payment_type === 'Prepaid'), prepaid_value: sum(f.filter((o) => o.payment_type === 'Prepaid'), (o) => o.total),
    cod_confirmed: count(f, (o) => cod(o) && o.call_stage === 'Confirmed'),
    cod_cancelled: count(f, (o) => cod(o) && o.call_stage === 'Cancelled'),
    cod_under_review: count(f, (o) => cod(o) && o.call_stage === 'Under Review'),
    cod_not_called: count(f, (o) => cod(o) && o.call_stage === 'Not called yet'),
    packed: count(f, (o) => o.stage === 'Packed'),
    packed_cod: count(f, (o) => o.stage === 'Packed' && cod(o)),
    packed_prepaid: count(f, (o) => o.stage === 'Packed' && o.payment_type === 'Prepaid'),
    ready_to_pack: count(f, (o) => o.stage === 'Ready to pack'),
    on_hold: count(f, (o) => o.stage === 'On Hold'),
    cancelled: count(f, (o) => o.stage === 'Cancelled'),
  };
  const desc = <T,>(a: T[], k: (x: T) => number) => a.sort((x, y) => k(y) - k(x));
  const daily = [...groupBy(f, (o) => o.order_date)].sort(([a], [b]) => a.localeCompare(b)).map(([day, l]) => ({
    day, cod: count(l, cod), prepaid: count(l, (o) => o.payment_type === 'Prepaid'), packed: count(l, (o) => o.stage === 'Packed'),
    remaining: count(l, (o) => ['Not called yet', 'Under Review', 'Ready to pack', 'On Hold'].includes(o.stage)),
  }));
  const packedRows = f.filter((o) => o.stage === 'Packed');
  const ordersOf = new Set(f.map((o) => o.order_no));
  const itemGroups = groupBy(m.items.filter((i) => ordersOf.has(i.order_no)), (i) => (i.name && i.name.trim()) || i.sku || '');
  return {
    kpis, daily,
    stages: desc([...groupBy(f, (o) => o.stage)].map(([stage, l]) => ({ stage, n: l.length })), (x) => x.n),
    agents: desc([...groupBy(c, (x) => nameOr(x.agent, 'Unknown'))].map(([agent, l]) => ({
      agent, calls: l.length, orders: new Set(l.map((x) => x.order_no)).size,
      confirmed: count(l, (x) => /^processed/i.test(x.action ?? '')), cancelled: count(l, (x) => /^cancel/i.test(x.action ?? '')),
      under_review: count(l, (x) => /^under review/i.test(x.action ?? '')),
    })), (x) => x.calls),
    packers: desc([...groupBy(packedRows, (o) => nameOr(o.packed_by, 'Unknown'))].map(([packed_by, l]) => ({ packed_by, packed: l.length })), (x) => x.packed),
    couriers: desc([...groupBy(packedRows, (o) => o.courier || 'Not set')].map(([courier, l]) => ({ courier, n: l.length, cod: count(l, cod) })), (x) => x.n),
    hold_reasons: desc([...groupBy(f.filter((o) => o.stage === 'On Hold'), (o) => o.issue_reason || o.warehouse_remark || 'No reason given')].map(([reason, l]) => ({ reason, n: l.length })), (x) => x.n),
    states: desc([...groupBy(f, (o) => nameOr(o.state, 'Unknown'))].map(([state, l]) => ({ state, n: l.length, cod: count(l, cod), cancelled: count(l, (o) => o.call_stage === 'Cancelled') })), (x) => x.n).slice(0, 15),
    products: desc([...itemGroups].filter(([k]) => k).map(([product, l]) => ({ product, qty: sum(l, (i) => i.quantity), orders: new Set(l.map((i) => i.order_no)).size })), (x) => x.qty).slice(0, 15),
  };
}

// ------------------------------------------------------------------ data issues

export function dataIssues(m: Model, limit = 500) {
  const orderSet = new Set(m.orders.map((o) => o.order_no));
  const list = (rows: Record<string, unknown>[]) => ({ n: rows.length, rows: rows.slice(0, limit) });
  const byDesc = <T,>(a: T[], k: (x: T) => string | null) => a.sort((x, y) => (k(y) ?? '').localeCompare(k(x) ?? ''));
  const callsBy = groupBy(m.calls, (c) => c.order_no);
  const twoHoursAgo = new Date(Date.now() - 48 * 3600000).toISOString();

  const conflicting = [...callsBy].filter(([, l]) => l.some((c) => /^processed/i.test(c.action ?? '')) && l.some((c) => /^cancel/i.test(c.action ?? '')))
    .map(([order_no, l]) => ({
      order_no, actions: [...new Set(l.map((c) => c.action))].join(' / '), calls: l.length,
      agents: [...new Set(l.map((c) => c.agent).filter(Boolean))].join(', '), last_call: l.map((c) => c.call_date ?? '').sort().pop() || null,
    }));
  const dupCalls = [...groupBy(m.calls, (c) => `${c.order_no}|${c.attempt}|${c.call_date}`)].filter(([, l]) => l.length > 1).map(([, l]) => ({
    order_no: l[0].order_no, attempt: l[0].attempt, call_date: l[0].call_date, times: l.length,
    agents: [...new Set(l.map((c) => c.agent).filter(Boolean))].join(', '), sheet_rows: l.map((c) => c.sheet_row).sort((a, b) => a - b).join(', '),
  }));
  const sameDay = [...groupBy(m.orders.filter((o) => o.phone && !o.cancelled_at), (o) => `${o.phone}|${istDate(o.created_at)}`)].filter(([, l]) => l.length > 1).map(([k, l]) => ({
    phone: l[0].phone, day: k.split('|')[1], orders: l.length,
    order_nos: l.sort((a, b) => a.created_at.localeCompare(b.created_at)).map((o) => o.order_no).join(', '), customer_name: l[0].customer_name,
  }));

  return {
    cancelled_packed: list(byDesc(m.status.filter((o) => o.warehouse_status === 'Packed' && (o.cancelled_at || /^cancel/i.test(o.last_call_action ?? ''))), (o) => o.created_at)),
    conflicting_calls: list(byDesc(conflicting, (x) => x.last_call)),
    cod_packed_no_call: list(byDesc(m.status.filter((o) => o.payment_type === 'COD' && o.warehouse_status === 'Packed' && o.call_count === 0), (o) => o.created_at)),
    waiting_long: list(m.status.filter((o) => o.payment_type === 'COD' && ['Not called yet', 'Under Review'].includes(o.call_stage) && o.stage !== 'Cancelled' && o.created_at < twoHoursAgo).sort((a, b) => a.created_at.localeCompare(b.created_at))),
    calls_unknown_order: list(byDesc(m.calls.filter((c) => !orderSet.has(c.order_no)), (c) => c.call_date)),
    warehouse_unknown_order: list(byDesc(m.warehouse.filter((w) => !orderSet.has(w.order_no)).map((w) => ({ ...w })), (w) => w.pack_date)),
    duplicate_calls: list(byDesc(dupCalls, (x) => x.call_date)),
    repeat_customer_same_day: list(byDesc(sameDay, (x) => x.day)),
  };
}
