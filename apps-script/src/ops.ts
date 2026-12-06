// Overview, call queue, warehouse queue, order search and the full report download.
// Entries are checked for duplicates and written straight into the call and warehouse sheets.
import { CALL_ACTIONS, COURIERS, CUSTOMER_RESPONSES, HOLD_REASONS, mapCalls, mapWarehouse, normOrderNo, sheetDate, todayIST } from '../../shared/normalize.ts';
import { readRange } from '../../shared/range.ts';
import { need, type User } from './auth.ts';
import { csv } from './csv.ts';
import { bumpCache, cached, fail, locked, on, openTab, readRows, readTab, s, tab, writeRow, type Body } from './gas.ts';
import { CALL_COLS, dataAt, loadModel, patchModel, refreshSnapshot, sheetsSetting, summary, WH_COLS, type OrderStatus } from './model.ts';

type Q = Record<string, string>;
const params = (b: Body): Q => Object.fromEntries(Object.entries((b.params as Q) ?? {}).map(([k, v]) => [k, String(v)]));

/** Order states, cached for a minute (cleared whenever someone saves). Too big for one cache entry, so per page. */
const statusRows = () => loadModel().status;

export function overview(u: User, b: Body) {
  need(u, 'overview');
  const r = readRange(params(b));
  return { ...cached(`overview:${r.from}:${r.to}:${r.payment}`, 60, () => ({ range: r, summary: summary(loadModel(), r.from, r.to, r.payment) })), dataAt: dataAt() };
}

const REPORT_COLS: [keyof OrderStatus, string][] = [
  ['order_no', 'Order'], ['created_at', 'Placed at'], ['customer_name', 'Customer'], ['phone', 'Phone'],
  ['city', 'City'], ['state', 'State'], ['pincode', 'Pincode'], ['payment_type', 'Payment'], ['total', 'Amount'],
  ['financial_status', 'Financial status'], ['stage', 'Stage'], ['call_stage', 'Call stage'], ['call_count', 'Calls'],
  ['last_call_date', 'Last call date'], ['last_call_agent', 'Called by'], ['last_call_action', 'Call outcome'],
  ['last_call_response', 'Customer response'], ['warehouse_status', 'Warehouse status'], ['pack_date', 'Pack date'],
  ['processed_by', 'Processed by'], ['packed_by', 'Packed by'], ['courier', 'Courier'], ['issue_reason', 'Hold reason'],
  ['warehouse_remark', 'Warehouse remark'], ['cancelled_at', 'Cancelled at'],
];
const ist = (v: unknown) => (v ? new Date(String(v)).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) : '');

export function exportOverview(u: User, b: Body) {
  need(u, 'export');
  const r = readRange(params(b));
  const rows = statusRows().filter((o) => o.order_date >= r.from && o.order_date <= r.to && (!r.payment || o.payment_type === r.payment))
    .sort((a, b2) => a.created_at.localeCompare(b2.created_at));
  return csv(`order-report_${r.from}_to_${r.to}${r.payment ? '_' + r.payment : ''}.csv`, REPORT_COLS.map((c) => c[1]),
    rows.map((o) => REPORT_COLS.map(([k]) => (k === 'created_at' || k === 'cancelled_at' ? ist(o[k]) : o[k]))));
}

const CALL_TABS: [string, string[]][] = [
  ['All remaining', ['Not called yet', 'Under Review']],
  ['Not called yet', ['Not called yet']],
  ['Under Review', ['Under Review']],
];

export function callQueue(u: User, b: Body) {
  need(u, 'calls_view');
  const p = params(b);
  const r = readRange({ range: '7d', ...p });
  const t = CALL_TABS.find(([x]) => x === p.tab) ?? CALL_TABS[0];
  return cached(`calls:${r.from}:${r.to}:${t[0]}`, 60, () => {
    const rows = statusRows().filter((o) => o.payment_type === 'COD' && t[1].includes(o.call_stage) && o.order_date >= r.from && o.order_date <= r.to)
      .sort((a, b2) => a.created_at.localeCompare(b2.created_at));
    return {
      range: r, tab: t[0], tabs: CALL_TABS.map((x) => x[0]), count: rows.length, actions: CALL_ACTIONS, responses: CUSTOMER_RESPONSES,
      rows: rows.slice(0, 300).map((o) => ({
        order_no: o.order_no, created_at: o.created_at, customer_name: o.customer_name, phone: o.phone, city: o.city, state: o.state,
        total: o.total, call_stage: o.call_stage, call_count: o.call_count, last_call_agent: o.last_call_agent, last_call_response: o.last_call_response,
      })),
    };
  });
}

function logActivity(order_no: string, stage: string, oldV: string | null, newV: string, by: string) {
  writeRow(tab('Activity', ['changed_at', 'order_no', 'stage', 'old_value', 'new_value', 'changed_by']), null,
    { changed_at: new Date().toISOString(), order_no, stage, old_value: oldV ?? '', new_value: newV, changed_by: by });
}

const FINAL = /^(processed|cancel)/i;

/**
 * Logs a call straight into the call sheet. Refused: unknown order, the same attempt twice,
 * or an order already confirmed/cancelled without "log anyway".
 */
export function logCall(u: User, b: Body) {
  need(u, 'calls_edit');
  const orderNo = normOrderNo(s(b, 'order_no'));
  const action = s(b, 'outcome');
  if (!orderNo || !CALL_ACTIONS.includes(action)) fail('Pick the outcome of the call.');
  const kind = s(b, 'response_type');
  const detail = s(b, 'response');
  if (kind === 'Other' && !detail) fail('You picked "Other": write what the customer said in Details.');
  const response = [CUSTOMER_RESPONSES.includes(kind) && kind !== 'Other' ? kind : '', detail].filter(Boolean).join(': ');
  const order = statusRows().find((o) => o.order_no === orderNo) ?? fail(`${orderNo} is not in the order list. Check the order ID.`);
  const sh = sheetsSetting();
  return locked(() => {
    const sheet = openTab(sh.calls.url, sh.calls.tab, 'call sheet');
    const { rows, hm } = readRows(sheet, 'Order Id', CALL_COLS);
    const prev = mapCalls(rows).filter((c) => c.order_no === orderNo).sort((a, c) => c.sheet_row - a.sheet_row);
    const attempt = Number(s(b, 'attempt')) || Math.min((prev[0]?.attempt ?? 0) + 1, 5);
    const same = prev.find((p) => p.attempt === attempt);
    if (same) fail(`Not saved: call attempt ${attempt} for ${orderNo} was already logged by ${same.agent ?? 'someone'}${same.call_date ? ' on ' + same.call_date : ''} (call sheet row ${same.sheet_row}). Pick the next attempt.`);
    const final = prev.find((p) => p.action && FINAL.test(p.action));
    if (final && !on(b, 'override')) fail(`Not saved: ${orderNo} is already marked "${final.action}" by ${final.agent ?? 'someone'}. Tick "log anyway" if the customer changed their mind.`);
    const nextSno = rows.reduce((m, r) => { const n = Number(r['S.NO']); return isFinite(n) && n > m ? n : m; }, 0) + 1;
    const values: Record<string, unknown> = {
      'S.NO': nextSno, Calling_Date: sheetDate(todayIST()), 'Order Id': orderNo, 'Customer Name': order.customer_name ?? '',
      'Mobile No.': order.phone ?? '', 'Email Id': order.email ?? '', Platform: 'Website', 'Reason to call': 'COD Orders Confirmation',
      'Call Attempts': `Call Attempt ${attempt}`, 'Customer Response': response, 'Call Done by': u.display_name, 'Action on Order': action,
      REMARKS: s(b, 'remarks'), Status: action === 'Under Review' ? 'Not Done' : 'Done',
    };
    const width = sheet.getLastColumn();
    const out = new Array(width).fill('');
    Object.keys(values).forEach((h) => { if (h in hm.cols) out[hm.cols[h]] = values[h]; });
    const row = Math.max(sheet.getLastRow(), hm.row) + 1;
    sheet.getRange(row, 1, 1, width).setValues([out]);
    logActivity(orderNo!, 'call', prev[0]?.action ?? null, action, u.display_name);
    const added = mapCalls([{ ...values, _row: row }]);
    patchModel((m) => { m.calls.push(...added); });
    bumpCache();
    return { message: `Saved call for ${orderNo} in the call sheet (row ${row}).` };
  });
}

const WH_TABS = ['Ready to pack', 'On Hold', 'Packed'];

export function warehouseQueue(u: User, b: Body) {
  need(u, 'warehouse_view');
  const p = params(b);
  const r = readRange({ range: '7d', ...p });
  const t = WH_TABS.includes(p.tab) ? p.tab : WH_TABS[0];
  return cached(`wh:${r.from}:${r.to}:${t}:${r.payment}`, 60, () => {
    const rows = statusRows().filter((o) => o.stage === t && o.order_date >= r.from && o.order_date <= r.to && (!r.payment || o.payment_type === r.payment))
      .sort((a, b2) => (t === 'Packed' ? -1 : 1) * a.created_at.localeCompare(b2.created_at));
    return {
      range: r, tab: t, tabs: WH_TABS, count: rows.length, couriers: COURIERS.filter((c) => c !== 'Velocity'), holdReasons: HOLD_REASONS,
      rows: rows.slice(0, 300).map((o) => ({
        order_no: o.order_no, created_at: o.created_at, customer_name: o.customer_name, city: o.city, state: o.state, pincode: o.pincode,
        payment_type: o.payment_type, total: o.total, stage: o.stage, courier: o.courier, processed_by: o.processed_by, packed_by: o.packed_by,
        issue_reason: o.issue_reason, warehouse_remark: o.warehouse_remark, pack_date: o.pack_date,
      })),
    };
  });
}

/** Updates (or adds) the order's row in the warehouse sheet. A cancelled order can't be marked packed. */
export function updateWarehouse(u: User, b: Body) {
  need(u, 'warehouse_edit');
  const orderNo = normOrderNo(s(b, 'order_no'));
  const status = s(b, 'status');
  if (!orderNo || !['Pending', 'Packed', 'On Hold', 'Cancelled'].includes(status)) fail('Pick a status.');
  const st = statusRows().find((o) => o.order_no === orderNo);
  if (status === 'Packed' && (st?.cancelled_at || /^cancel/i.test(st?.last_call_action ?? ''))) {
    fail(`Not saved: ${orderNo} is cancelled (${st?.cancelled_at ? 'in Shopify' : 'on the confirmation call'}), so it can't be packed. Check with the support team.`);
  }
  const courier = s(b, 'courier');
  const reason = s(b, 'issue_reason');
  const sh = sheetsSetting();
  return locked(() => {
    const sheet = openTab(sh.warehouse.url, sh.warehouse.tab, 'warehouse sheet');
    const { rows, hm } = readRows(sheet, 'ORDER ID', WH_COLS);
    const prev = mapWarehouse(rows).find((w) => w.order_no === orderNo);
    const packDate = status === 'Packed' ? (prev?.pack_date ?? todayIST()) : prev?.pack_date ?? null;
    const values: Record<string, unknown> = {
      'ORDER ID': orderNo, Processed_By: s(b, 'processed_by'),
      'Order Process Status': status === 'On Hold' ? 'ISSUE' : status === 'Packed' ? 'OK' : '',
      'Packed By': s(b, 'packed_by'), 'Logistic Partner': COURIERS.includes(courier) ? courier : '',
      Remark: [status === 'On Hold' && HOLD_REASONS.includes(reason) ? reason : '', s(b, 'remark')].filter(Boolean).join(' - '),
      'Processed Date': packDate ? sheetDate(packDate).replace(/-(\d{2})$/, '-20$1') : '',
      'CS_Order Action_Status': status === 'Cancelled' ? 'CANCEL' : 'Processed',
    };
    if (s(b, 'shipping_charge')) values['Shipping Charges'] = Number(s(b, 'shipping_charge'));
    const width = sheet.getLastColumn();
    const row = prev?.sheet_row ?? Math.max(sheet.getLastRow(), hm.row) + 1;
    const cur = prev ? sheet.getRange(row, 1, 1, width).getValues()[0] : new Array(width).fill('');
    Object.keys(values).forEach((h) => { if (h in hm.cols) cur[hm.cols[h]] = values[h]; });
    sheet.getRange(row, 1, 1, width).setValues([cur]);
    logActivity(orderNo!, 'warehouse', prev?.status ?? null, status, u.display_name);
    const rec: Record<string, unknown> = { _row: row };
    hm.headers.forEach((h, c) => { if (h && !(h in rec)) { let x = cur[c] as unknown; if (x instanceof Date) x = x.toISOString(); rec[h] = x; } });
    const fresh = mapWarehouse([rec]);
    patchModel((m) => { m.warehouse = m.warehouse.filter((w) => w.order_no !== orderNo).concat(fresh); });
    bumpCache();
    return { message: `${orderNo} set to ${status} in the warehouse sheet (row ${row}).` };
  });
}

export function findOrder(u: User, b: Body) {
  need(u, 'orders');
  const q = s(b, 'q');
  if (!q) return { matches: [] };
  const m = loadModel();
  const digits = q.replace(/\D/g, '');
  const orderNo = normOrderNo(q);
  const want = new Set([orderNo, '#' + digits, '#OD-' + digits]);
  const matches = m.status.filter((o) =>
    digits.length >= 10 ? (o.phone ?? '').includes(digits.slice(-10))
      : orderNo ? want.has(o.order_no)
      : (o.customer_name ?? '').toLowerCase().includes(q.toLowerCase()),
  ).sort((a, b2) => b2.created_at.localeCompare(a.created_at)).slice(0, 20);
  if (matches.length !== 1) return { matches };
  const no = matches[0].order_no;
  const log = readTab(tab('Activity', ['changed_at', 'order_no', 'stage', 'old_value', 'new_value', 'changed_by'])).filter((r) => r.order_no === no)
    .map((r, i) => ({ id: i, changed_at: String(r.changed_at), stage: r.stage, old_value: r.old_value || null, new_value: r.new_value, changed_by: r.changed_by }));
  return {
    matches,
    items: m.items.filter((i) => i.order_no === no).map((i, k) => ({ id: k, ...i })),
    calls: m.calls.filter((c) => c.order_no === no).map((c) => ({ id: c.sheet_row, ...c })),
    log,
  };
}

/** "Refresh now": read the sheets again right away (new Shopify orders, edits made in the sheets). */
export function refreshData(u: User) {
  need(u, 'overview');
  locked(() => refreshSnapshot());
  bumpCache();
  return { message: 'Data refreshed from the sheets.' };
}
