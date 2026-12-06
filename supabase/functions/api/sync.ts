// Endpoint for the Google Apps Script sync: POST <function url>/api/sync, protected by the sync key from Settings.
//   push: sheet rows -> database (skips rows changed in the dashboard that are not yet written back)
//   pull: dashboard changes the sheets still need (+ whether an admin asked the script to update itself)
//   ack:  the script wrote those changes; clear the flags
//   config: which sheets and tabs to sync, plus the connected sheets
//   push_linked / linked_error: rows of one connected sheet, or why it could not be read
//   script_status: the script reports its version after checking for updates
import { chunk, db, getSetting, must, noteSync, safeEqual, setSetting, sheetId, syncSetting, DEFAULT_SHEETS, type SheetsSetting } from './core.ts';
import { mapCalls, mapOrders, mapWarehouse, sheetDate, type SheetRow } from '../_shared/normalize.ts';
import { derive, type Mapping, type View } from '../_shared/linked.ts';

export async function syncHandler(req: Request): Promise<{ status: number; body: unknown }> {
  const given = (req.headers.get('x-sync-secret') ?? '').trim();
  const key = (await getSetting<{ key: string }>('sync_key', { key: '' })).key;
  if (!key) return { status: 401, body: { error: 'No sync key yet. In the dashboard, open Settings and click "Create sync key".' } };
  if (!safeEqual(given, key)) return { status: 401, body: { error: `Wrong sync key (Apps Script sent ${given.length} characters). Copy the key from dashboard Settings and run setSyncKey.` } };
  const body = await req.json();
  if (body.action === 'push') return { status: 200, body: await push(body) };
  if (body.action === 'push_linked') return { status: 200, body: await pushLinked(body) };
  if (body.action === 'linked_error') return { status: 200, body: await linkedError(body) };
  if (body.action === 'pull') return { status: 200, body: await pull() };
  if (body.action === 'ack') return { status: 200, body: await ack(body) };
  if (body.action === 'config') return { status: 200, body: await config() };
  if (body.action === 'script_status') return { status: 200, body: await scriptStatus(body) };
  if (body.action === 'source_error') return { status: 200, body: await sourceError(body) };
  if (body.action === 'full_sync_done') return { status: 200, body: await fullSyncDone(body) };
  return { status: 400, body: { error: 'Unknown action' } };
}

async function config() {
  const sh = await getSetting<SheetsSetting>('sheets', DEFAULT_SHEETS);
  const pick = (k: keyof SheetsSetting) => ({ id: sheetId(sh[k].url), tab: sh[k].tab });
  const linked = (must(await db().from('linked_sheets').select('id,spreadsheet_id,tab,header_row').eq('active', true).order('id')) ?? []) as { id: number; spreadsheet_id: string; tab: string; header_row: number | null }[];
  const relinks = (must(await db().from('app_settings').select('key,value').like('key', 'relink_%')) ?? []) as { key: string; value: { at: string } }[];
  const epoch = Object.fromEntries(relinks.map((r) => [r.key.slice(7), r.value.at]));
  const sync = await syncSetting();
  const req = await getSetting<{ requested_at?: string }>('sync_request', {});
  return {
    sync, full_sync_requested_at: req.requested_at ?? '',
    orders: pick('orders'), calls: pick('calls'), warehouse: pick('warehouse'),
    linked: linked.map((l) => ({ id: l.id, sheet: l.spreadsheet_id, tab: l.tab, header_row: l.header_row, epoch: epoch[String(l.id)] ?? '' })),
  };
}

/** The script reports which version it runs (after its hourly check or an update asked for in Settings). */
async function scriptStatus(b: Record<string, unknown>) {
  await setSetting('script_status', { ...b, action: undefined, at: new Date().toISOString() }, 'sync');
  if (b.handled_request) await setSetting('script_update', {}, 'sync');
  return { ok: true };
}

type PushBody = { source: 'orders' | 'calls' | 'warehouse'; rows: SheetRow[]; full_row_count?: number };

type LinkedPush = {
  linked_id: number; header_row: number; headers: string[];
  rows: { _row: number; values: Record<string, unknown> | null }[];   // values null = the row is now empty
  full_row_count?: number;
};

/** Stores rows of a connected sheet. Rows added in the dashboard that are not yet in the sheet are left alone. */
async function pushLinked({ linked_id, headers, rows, full_row_count }: LinkedPush) {
  const sb = db();
  const sheet = must(await sb.from('linked_sheets').select('id,name,mapping,view').eq('id', linked_id).maybeSingle()) as { id: number; name: string; mapping: Mapping; view: View } | null;
  if (!sheet) return { ok: false, error: 'This connected sheet was removed from the dashboard.' };
  const keep = rows.filter((r) => r.values && Object.values(r.values).some((v) => String(v ?? '').trim() !== ''));
  const empty = rows.filter((r) => !keep.includes(r)).map((r) => r._row);
  const recs = keep.map((r) => ({
    linked_id, row_no: r._row, data: r.values!, sheet_dirty: false, ...derive(r.values!, sheet.mapping, sheet.view.unique_by),
  }));
  for (const part of chunk(recs, 500)) must(await sb.from('linked_rows').upsert(part, { onConflict: 'linked_id,row_no' }));
  for (const part of chunk(empty, 500)) must(await sb.from('linked_rows').delete().eq('linked_id', linked_id).in('row_no', part));
  let removed = 0;
  if (full_row_count) {
    const res = must(await sb.from('linked_rows').delete().eq('linked_id', linked_id).gt('row_no', full_row_count).select('id'));
    removed = res?.length ?? 0;
  }
  const { count } = await sb.from('linked_rows').select('id', { count: 'exact', head: true }).eq('linked_id', linked_id);
  must(await sb.from('linked_sheets').update({ headers, row_count: count ?? 0, last_sync_at: new Date().toISOString(), last_error: null }).eq('id', linked_id));
  await noteSync(sheet.name, count ?? 0);
  return { ok: true, rows: recs.length, emptied: empty.length, removed };
}

/** The script could not read a connected sheet (no access, tab renamed...). Shown on the sheet's page. */
async function linkedError({ linked_id, error }: { linked_id: number; error: string }) {
  const row = must(await db().from('linked_sheets').update({ last_error: String(error).slice(0, 500), last_sync_at: new Date().toISOString() }).eq('id', linked_id).select('name').maybeSingle()) as { name: string } | null;
  if (row) await noteSync(row.name, 0, String(error).slice(0, 300));
  return { ok: true };
}

const LABEL = { orders: 'Orders', calls: 'Calls', warehouse: 'Warehouse' } as const;
const TABLE = { orders: 'orders', calls: 'calls', warehouse: 'warehouse' } as const;
async function push(body: PushBody) {
  const out = await pushRows(body);
  const { count } = await db().from(TABLE[body.source]).select('*', { count: 'exact', head: true });
  await noteSync(LABEL[body.source], count ?? 0);
  return out;
}

/** The script couldn't read one of the main sheets (no access, tab renamed...). */
async function sourceError({ source, error }: { source: 'orders' | 'calls' | 'warehouse'; error: string }) {
  await noteSync(LABEL[source] ?? String(source), 0, String(error).slice(0, 300));
  return { ok: true };
}

/** The script finished the full sync asked for with "Sync now". */
async function fullSyncDone({ requested_at }: { requested_at: string }) {
  const cur = await getSetting<{ requested_at?: string }>('sync_request', {});
  if (cur.requested_at === requested_at) await setSetting('sync_request', {}, 'sync');
  return { ok: true };
}

async function pushRows({ source, rows, full_row_count }: PushBody) {
  const sb = db();
  if (source === 'orders') {
    const { orders, items } = mapOrders(rows);
    for (const part of chunk(orders, 500)) must(await sb.from('orders').upsert(part, { onConflict: 'order_no' }));
    for (const part of chunk([...new Set(items.map((i) => i.order_no))], 300)) {
      must(await sb.from('order_items').delete().in('order_no', part));
    }
    for (const part of chunk(items, 1000)) must(await sb.from('order_items').insert(part));
    return { ok: true, orders: orders.length, items: items.length };
  }

  if (source === 'calls') {
    const dirty = new Set(
      (must(await sb.from('calls').select('sheet_row').eq('sheet_dirty', true)) ?? []).map((r: { sheet_row: number | null }) => r.sheet_row),
    );
    const recs = mapCalls(rows).filter((c) => !dirty.has(c.sheet_row));
    for (const part of chunk(recs, 500)) must(await sb.from('calls').upsert(part, { onConflict: 'sheet_row' }));
    let removed = 0;
    if (full_row_count) {
      // Rows past the end of the sheet were deleted there; remove them here too.
      const res = must(await sb.from('calls').delete().gt('sheet_row', full_row_count).eq('sheet_dirty', false).select('id'));
      removed = res?.length ?? 0;
    }
    return { ok: true, calls: recs.length, skipped_pending: dirty.size, removed };
  }

  if (source === 'warehouse') {
    const dirty = new Set(
      (must(await sb.from('warehouse').select('order_no').eq('sheet_dirty', true)) ?? []).map((r: { order_no: string }) => r.order_no),
    );
    const recs = mapWarehouse(rows).filter((w) => !dirty.has(w.order_no));
    for (const part of chunk(recs, 500)) must(await sb.from('warehouse').upsert(part, { onConflict: 'order_no' }));
    return { ok: true, warehouse: recs.length, skipped_pending: dirty.size };
  }
  throw new Error('Unknown source');
}

async function pull() {
  const sb = db();
  const calls = must(await sb.from('calls').select('*').eq('sheet_dirty', true).order('id').limit(300)) ?? [];
  const wh = must(await sb.from('warehouse').select('*').eq('sheet_dirty', true).order('updated_at').limit(300)) ?? [];
  const linked = must(await sb.from('linked_rows').select('id,linked_id,row_no,data,updated_at').eq('sheet_dirty', true).order('id').limit(300)) ?? [];
  const upd = await getSetting<{ requested_at?: string }>('script_update', {});

  return {
    update_script: !!upd.requested_at,
    // Values are keyed by the call sheet's own header names.
    calls: calls.map((c) => ({
      id: c.id,
      updated_at: c.updated_at,
      sheet_row: c.sheet_row,
      values: {
        Calling_Date: c.call_date ? sheetDate(c.call_date) : '',
        'Order Id': c.order_no,
        'Customer Name': c.customer_name ?? '',
        'Mobile No.': c.phone ?? '',
        'Email Id': c.email ?? '',
        Platform: c.platform ?? 'Website',
        'Reason to call': c.reason ?? '',
        'Call Attempts': c.attempt != null ? `Call Attempt ${c.attempt}` : '',
        'Customer Response': c.customer_response ?? '',
        'Call Done by': c.agent ?? '',
        'Action on Order': c.action ?? '',
        REMARKS: c.remarks ?? '',
        'Ticked ID': c.ticket_id ?? '',
        Status: c.status ?? 'Done',
      },
    })),
    // The sheet's current layout is one row per order.
    warehouse: wh.map((w) => {
      const first = {
        'ORDER ID': w.order_no,
        'Processed_By': w.processed_by ?? '',
        'Order Process Status': w.status === 'On Hold' ? 'ISSUE' : w.status === 'Packed' ? 'OK' : '',
        'Packed By': w.packed_by ?? '',
        'Logistic Partner': w.courier ?? '',
        Remark: [w.issue_reason && w.status === 'On Hold' ? w.issue_reason : '', w.remark ?? ''].filter(Boolean).join(' - '),
        'Shipping Charges': w.shipping_charge ?? '',
        'Processed Date': w.pack_date ? sheetDate(w.pack_date).replace(/-(\d{2})$/, '-20$1') : '',
        'CS_Order Action_Status': w.status === 'Cancelled' ? 'CANCEL' : 'Processed',
      };
      return {
        order_no: w.order_no,
        updated_at: w.updated_at,
        sheet_row: w.sheet_row,
        values: first,
      };
    }),
    // Rows added to connected sheets in the dashboard, keyed by the sheet's header names.
    linked: linked.map((l: { id: number; linked_id: number; row_no: number | null; data: Record<string, unknown>; updated_at: string }) => ({
      id: l.id, linked_id: l.linked_id, sheet_row: l.row_no, updated_at: l.updated_at, values: l.data,
    })),
  };
}

type AckBody = {
  calls?: { id: number; sheet_row: number; updated_at: string }[];
  warehouse?: { order_no: string; sheet_row: number; updated_at: string }[];
  linked?: { id: number; sheet_row: number; updated_at: string }[];
};

async function ack({ calls = [], warehouse = [], linked = [] }: AckBody) {
  const sb = db();
  // Only clear the flag if nobody edited the row again since it was pulled.
  for (const c of calls) {
    must(await sb.from('calls').update({ sheet_dirty: false, sheet_row: c.sheet_row }).eq('id', c.id).eq('updated_at', c.updated_at));
  }
  for (const w of warehouse) {
    must(await sb.from('warehouse').update({ sheet_dirty: false, sheet_row: w.sheet_row }).eq('order_no', w.order_no).eq('updated_at', w.updated_at));
  }
  for (const l of linked) {
    // If the sheet row was already read back in, keep the dashboard's copy (it has the same values).
    const own = must(await sb.from('linked_rows').select('linked_id').eq('id', l.id).maybeSingle()) as { linked_id: number } | null;
    if (own) must(await sb.from('linked_rows').delete().eq('linked_id', own.linked_id).eq('row_no', l.sheet_row).neq('id', l.id));
    must(await sb.from('linked_rows').update({ sheet_dirty: false, row_no: l.sheet_row }).eq('id', l.id).eq('updated_at', l.updated_at));
  }
  return { ok: true };
}
