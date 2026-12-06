// Overview, call queue, warehouse queue, order search and the full report download.
import { db, fail, fetchAll, lastSyncAt, must, need, s, on, type Body, type User } from './core.ts';
import { readRange } from '../_shared/range.ts';
import { CALL_ACTIONS, COURIERS, CUSTOMER_RESPONSES, HOLD_REASONS, normOrderNo, todayIST } from '../_shared/normalize.ts';
import { csv } from './csv.ts';

type Q = Record<string, string>;
const params = (b: Body): Q => Object.fromEntries(Object.entries((b.params as Q) ?? {}).map(([k, v]) => [k, String(v)]));

export async function overview(u: User, b: Body) {
  need(u, 'overview');
  const r = readRange(params(b));
  const [summary, dataAt] = await Promise.all([db().rpc('dashboard_summary', { p_from: r.from, p_to: r.to, p_payment: r.payment }), lastSyncAt()]);
  return { range: r, summary: must(summary), dataAt };
}

const REPORT_COLS: [string, string][] = [
  ['order_no', 'Order'], ['created_at', 'Placed at'], ['customer_name', 'Customer'], ['phone', 'Phone'],
  ['city', 'City'], ['state', 'State'], ['pincode', 'Pincode'], ['payment_type', 'Payment'], ['total', 'Amount'],
  ['financial_status', 'Financial status'], ['stage', 'Stage'], ['call_stage', 'Call stage'], ['call_count', 'Calls'],
  ['last_call_date', 'Last call date'], ['last_call_agent', 'Called by'], ['last_call_action', 'Call outcome'],
  ['last_call_response', 'Customer response'], ['warehouse_status', 'Warehouse status'], ['pack_date', 'Pack date'],
  ['processed_by', 'Processed by'], ['packed_by', 'Packed by'], ['courier', 'Courier'], ['issue_reason', 'Hold reason'],
  ['warehouse_remark', 'Warehouse remark'], ['cancelled_at', 'Cancelled at'],
];

export async function exportOverview(u: User, b: Body) {
  need(u, 'export');
  const r = readRange(params(b));
  const rows = await fetchAll<Record<string, unknown>>((from, to) => {
    let q = db().from('order_status').select(REPORT_COLS.map((c) => c[0]).join(','))
      .gte('order_date', r.from).lte('order_date', r.to).order('created_at').range(from, to);
    if (r.payment) q = q.eq('payment_type', r.payment);
    return q as unknown as PromiseLike<{ data: Record<string, unknown>[] | null; error: { message: string } | null }>;
  });
  for (const row of rows) for (const k of ['created_at', 'cancelled_at']) {
    if (row[k]) row[k] = new Date(String(row[k])).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });
  }
  return csv(`order-report_${r.from}_to_${r.to}${r.payment ? '_' + r.payment : ''}.csv`, REPORT_COLS.map((c) => c[1]), rows.map((row) => REPORT_COLS.map(([k]) => row[k])));
}

const CALL_TABS: [string, string[]][] = [
  ['All remaining', ['Not called yet', 'Under Review']],
  ['Not called yet', ['Not called yet']],
  ['Under Review', ['Under Review']],
];

export async function callQueue(u: User, b: Body) {
  need(u, 'calls_view');
  const p = params(b);
  const r = readRange({ range: '7d', ...p });
  const tab = CALL_TABS.find(([t]) => t === p.tab) ?? CALL_TABS[0];
  const { data, error, count } = await db().from('order_status')
    .select('order_no,created_at,customer_name,phone,city,state,total,call_stage,call_count,last_call_agent,last_call_response,last_call_date', { count: 'exact' })
    .eq('payment_type', 'COD').in('call_stage', tab[1])
    .gte('order_date', r.from).lte('order_date', r.to)
    .order('created_at', { ascending: true }).limit(300);
  if (error) throw new Error(error.message);
  return { range: r, tab: tab[0], tabs: CALL_TABS.map((t) => t[0]), rows: data ?? [], count: count ?? 0, actions: CALL_ACTIONS, responses: CUSTOMER_RESPONSES };
}

const FINAL = /^(processed|cancel)/i;

/**
 * Logs a call. Saved in the database first; the sync adds it to the call sheet within a minute.
 * Refused: unknown order, the same attempt twice, or a confirmed/cancelled order without "log anyway".
 */
export async function logCall(u: User, b: Body) {
  need(u, 'calls_edit');
  const agent = u.display_name;
  const orderNo = normOrderNo(s(b, 'order_no'));
  const action = s(b, 'outcome');
  if (!orderNo || !CALL_ACTIONS.includes(action)) fail('Pick the outcome of the call.');
  const sb = db();
  const order = must(await sb.from('orders').select('customer_name,phone,email').eq('order_no', orderNo).maybeSingle()) as { customer_name: string | null; phone: string | null; email: string | null } | null;
  if (!order) fail(`${orderNo} is not in the order list. Check the order ID.`);
  const prev = (must(await sb.from('calls').select('attempt,action,agent,call_date').eq('order_no', orderNo).order('id', { ascending: false }).limit(20)) ?? []) as { attempt: number | null; action: string | null; agent: string | null; call_date: string | null }[];
  const attempt = Number(s(b, 'attempt')) || Math.min((prev[0]?.attempt ?? 0) + 1, 5);
  const same = prev.find((p) => p.attempt === attempt);
  if (same) fail(`Not saved: call attempt ${attempt} for ${orderNo} was already logged by ${same.agent ?? 'someone'}${same.call_date ? ' on ' + same.call_date : ''}. Pick the next attempt.`);
  const final = prev.find((p) => p.action && FINAL.test(p.action));
  if (final && !on(b, 'override')) fail(`Not saved: ${orderNo} is already marked "${final.action}" by ${final.agent ?? 'someone'}. Tick "log anyway" if the customer changed their mind.`);
  const kind = s(b, 'response_type');
  const detail = s(b, 'response');
  if (kind === 'Other' && !detail) fail('You picked "Other": write what the customer said in Details.');
  const response = [CUSTOMER_RESPONSES.includes(kind) && kind !== 'Other' ? kind : '', detail].filter(Boolean).join(': ') || null;
  must(await sb.from('calls').insert({
    order_no: orderNo, call_date: todayIST(), customer_name: order!.customer_name, phone: order!.phone, email: order!.email,
    platform: 'Website', reason: 'COD Orders Confirmation', attempt, customer_response: response, agent, action,
    remarks: s(b, 'remarks') || null, status: action === 'Under Review' ? 'Not Done' : 'Done', updated_by: agent, sheet_dirty: true,
  }));
  must(await sb.from('activity_log').insert({ order_no: orderNo, stage: 'call', old_value: prev[0]?.action ?? null, new_value: action, changed_by: agent }));
  return { message: `Saved call for ${orderNo}. It goes into the call sheet within a minute.` };
}

const WH_TABS = ['Ready to pack', 'On Hold', 'Packed'];

export async function warehouseQueue(u: User, b: Body) {
  need(u, 'warehouse_view');
  const p = params(b);
  const r = readRange({ range: '7d', ...p });
  const tab = WH_TABS.includes(p.tab) ? p.tab : WH_TABS[0];
  let q = db().from('order_status')
    .select('order_no,created_at,customer_name,city,state,pincode,payment_type,total,stage,courier,processed_by,packed_by,issue_reason,warehouse_remark,pack_date', { count: 'exact' })
    .eq('stage', tab).gte('order_date', r.from).lte('order_date', r.to)
    .order('created_at', { ascending: tab !== 'Packed' }).limit(300);
  if (r.payment) q = q.eq('payment_type', r.payment);
  const { data, error, count } = await q;
  if (error) throw new Error(error.message);
  return { range: r, tab, tabs: WH_TABS, rows: data ?? [], count: count ?? 0, couriers: COURIERS.filter((c) => c !== 'Velocity'), holdReasons: HOLD_REASONS };
}

/** Sets an order's warehouse status. A cancelled order can't be marked packed. */
export async function updateWarehouse(u: User, b: Body) {
  need(u, 'warehouse_edit');
  const name = u.display_name;
  const orderNo = normOrderNo(s(b, 'order_no'));
  const status = s(b, 'status');
  if (!orderNo || !['Pending', 'Packed', 'On Hold', 'Cancelled'].includes(status)) fail('Pick a status.');
  const sb = db();
  if (status === 'Packed') {
    const st = must(await sb.from('order_status').select('cancelled_at,last_call_action').eq('order_no', orderNo).maybeSingle()) as { cancelled_at: string | null; last_call_action: string | null } | null;
    if (st?.cancelled_at || /^cancel/i.test(st?.last_call_action ?? '')) {
      fail(`Not saved: ${orderNo} is cancelled (${st?.cancelled_at ? 'in Shopify' : 'on the confirmation call'}), so it can't be packed. Check with the support team.`);
    }
  }
  const courier = s(b, 'courier');
  const reason = s(b, 'issue_reason');
  const prev = must(await sb.from('warehouse').select('status,pack_date').eq('order_no', orderNo).maybeSingle()) as { status: string; pack_date: string | null } | null;
  must(await sb.from('warehouse').upsert({
    order_no: orderNo, status,
    pack_date: status === 'Packed' ? (prev?.pack_date ?? todayIST()) : prev?.pack_date ?? null,
    processed_by: s(b, 'processed_by') || null, packed_by: s(b, 'packed_by') || null,
    courier: COURIERS.includes(courier) ? courier : null,
    issue_reason: status === 'On Hold' && HOLD_REASONS.includes(reason) ? reason : null,
    remark: s(b, 'remark') || null,
    shipping_charge: s(b, 'shipping_charge') ? Number(s(b, 'shipping_charge')) : null,
    updated_by: name, sheet_dirty: true,
  }, { onConflict: 'order_no' }));
  must(await sb.from('activity_log').insert({ order_no: orderNo, stage: 'warehouse', old_value: prev?.status ?? null, new_value: status, changed_by: name }));
  return { message: `${orderNo} set to ${status}. It goes into the warehouse sheet within a minute.` };
}

export async function findOrder(u: User, b: Body) {
  need(u, 'orders');
  const q = s(b, 'q');
  if (!q) return { matches: [] };
  const sb = db();
  const digits = q.replace(/\D/g, '');
  const orderNo = normOrderNo(q);
  let query = sb.from('order_status').select('*').order('created_at', { ascending: false }).limit(20);
  if (digits.length >= 10) query = query.ilike('phone', `%${digits.slice(-10)}%`);
  else if (orderNo) query = query.in('order_no', [orderNo, '#' + digits, '#OD-' + digits]);
  else query = query.ilike('customer_name', `%${q.replace(/[%_]/g, '')}%`);
  const matches = (must(await query) ?? []) as Record<string, unknown>[];
  if (matches.length !== 1) return { matches };
  const no = String(matches[0].order_no);
  const [items, calls, log] = await Promise.all([
    sb.from('order_items').select('*').eq('order_no', no).order('id'),
    sb.from('calls').select('*').eq('order_no', no).order('id'),
    sb.from('activity_log').select('*').eq('order_no', no).order('changed_at'),
  ]);
  return { matches, items: items.data ?? [], calls: calls.data ?? [], log: log.data ?? [] };
}
