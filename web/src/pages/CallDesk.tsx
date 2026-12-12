import { useEffect, useMemo, useState } from 'react';
import { AISENSY_CONFIRMED, db, loadDrillCached, type DashboardData, type DrillOrder, type Staff } from '../api';
import { DataTable, NOT_ATTEMPTED, Tag } from '../components/Table';
import { Icon } from '../components/Icon';
import { fmtDate, fmtWhen } from '../lib';

// The call sheet's own dropdown lists (Order_confirmation_call), so rows written from here look like the team's.
const REASONS = ['COD Orders Confirmation', 'Call not pickup', 'Wrong Address', 'Wrong Number', 'address incomplete', 'pincode not servicable',
  'RTO / NDR', 'Not Delivered Order', 'Customer Refused to accept order', 'Prepaid Orders Issue', 'Payment Failed', 'Lost'];
const ATTEMPTS = ['Call Attempt 1', 'Call Attempt 2', 'Call Attempt 3', 'Call Attempt 0'];
const ACTIONS = ['Processed', 'CANCEL', 'Under Review', 'HOLD', 'Follow up', 'No action required', 'Re -Order'];
const CALLERS = ['Prince', 'Vishal', 'Shivansh', 'Anjali', 'Bhoomi'];
const STATUSES = ['Done', 'In Progress', 'Not Done'];
const RESPONSES = ['confirmed the order', 'Customer did not answered the call', 'Customer wants to cancel the order', 'Switched off / not reachable', 'Asked to call later'];
const PLATFORMS = ['Website', 'Shiprocket', 'E-kart', 'Amozon shipping'];

export type CallEntry = {
  id: number; order_key: string; order_name: string | null; calling_date: string; reason: string | null; call_attempt: string | null;
  customer_response: string | null; call_done_by: string | null; action: string | null; remarks: string | null; status: string | null;
  created_at: string; sheet_row: number | null; sheet_error: string | null;
};
type Customer = { customer_name: string | null; phone: string | null; total: number | null };
type Queue = 'todo' | 'review' | 'today' | 'all';
type Row = DrillOrder & {
  customer: string; phone: string; amount: number | null; status: string; attempts: string; last: string; entry?: CallEntry;
};

const istToday = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);

function nextAttempt(cur: string | null | undefined) {
  const n = Number(String(cur ?? '').match(/(\d)/)?.[1] ?? 0);
  return `Call Attempt ${Math.min(3, n + 1)}`;
}

export function CallDesk({ data, me }: { data: DashboardData; me: Staff | null }) {
  const [orders, setOrders] = useState<DrillOrder[] | null>(null);
  const [entries, setEntries] = useState<CallEntry[]>([]);
  const [customers, setCustomers] = useState<Map<string, Customer>>(new Map());
  const [queue, setQueue] = useState<Queue>('todo');
  const [codOnly, setCodOnly] = useState(true);
  const [open, setOpen] = useState<Row | null>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [tableReady, setTableReady] = useState(true);

  // A new range starts empty; a live refresh of the same range keeps the list on screen until the new rows arrive.
  const rangeKey = `${data.range.from}|${data.range.to}`;
  useEffect(() => { setOrders(null); }, [rangeKey]);
  useEffect(() => {
    let alive = true;
    loadDrillCached(data.range.from, data.range.to).then((d) => alive && setOrders(d.orders), () => alive && setOrders((cur) => cur ?? []));
    return () => { alive = false; };
  }, [data]);

  // calls logged here in the range (newest first), kept live
  useEffect(() => {
    let alive = true;
    const load = () =>
      db().from('call_entries').select('*').gte('created_at', `${data.range.from}T00:00:00+05:30`).order('id', { ascending: false }).limit(2000)
        .then(({ data: rows, error }) => {
          if (!alive) return;
          if (error) { setTableReady(false); return; }
          setTableReady(true);
          setEntries((rows ?? []) as CallEntry[]);
        });
    load();
    const ch = db().channel('call-entries').on('postgres_changes', { event: '*', schema: 'public', table: 'call_entries' }, () => load()).subscribe();
    return () => { alive = false; db().removeChannel(ch); };
  }, [data.range.from]);

  const keys = useMemo(() => (orders ?? []).map((o) => o.order_key).filter(Boolean).sort().join(','), [orders]);
  useEffect(() => {
    if (!keys) return;
    if (keys.split(',').every((k) => customers.has(k))) return; // already have them all
    let alive = true;
    const list = keys.split(',');
    const chunks: string[][] = [];
    for (let i = 0; i < list.length; i += 150) chunks.push(list.slice(i, i + 150));
    Promise.all(chunks.map((c) => db().from('orders').select('order_key,customer_name,phone,total').in('order_key', c))).then((res) => {
      if (!alive) return;
      const m = new Map<string, Customer>();
      for (const r of res) for (const x of (r.data ?? []) as ({ order_key: string } & Customer)[]) m.set(x.order_key, x);
      setCustomers(m);
    }, () => {});
    return () => { alive = false; };
  }, [keys]);

  const latestEntry = useMemo(() => {
    const m = new Map<string, CallEntry>();
    for (const e of entries) if (!m.has(e.order_key)) m.set(e.order_key, e); // entries are newest first
    return m;
  }, [entries]);

  const today = istToday();
  const rows: Row[] = useMemo(() => (orders ?? [])
    .filter((o) => !codOnly || o.payment_type === 'COD')
    .map((o) => {
      const e = latestEntry.get(o.order_key);
      const useEntry = e && (!o.calling_date || e.calling_date >= o.calling_date);
      const c = customers.get(o.order_key);
      const status = useEntry ? e!.action ?? '' : o.cs_action ?? (o.aisensy ? AISENSY_CONFIRMED : '');
      return {
        ...o,
        customer: c?.customer_name ?? '',
        phone: c?.phone ?? '',
        amount: c?.total ?? null,
        status,
        attempts: (useEntry ? e!.call_attempt : o.call_attempt) ?? '',
        last: useEntry ? `${fmtDate(e!.calling_date)} · ${e!.call_done_by ?? ''}` : o.calling_date ? `${fmtDate(o.calling_date)} · ${o.call_done_by ?? ''}` : '',
        entry: useEntry ? e : undefined,
      };
    }), [orders, codOnly, latestEntry, customers]);

  const inQueue = (r: Row, q: Queue) => {
    const s = r.status.toLowerCase();
    if (q === 'todo') return !r.status;
    if (q === 'review') return /review|hold|follow/.test(s);
    if (q === 'today') return (r.entry?.calling_date ?? r.calling_date) === today;
    return true;
  };
  const counts = { todo: rows.filter((r) => inQueue(r, 'todo')).length, review: rows.filter((r) => inQueue(r, 'review')).length, today: rows.filter((r) => inQueue(r, 'today')).length, all: rows.length };
  const shown = rows.filter((r) => inQueue(r, queue));
  const noCustomer = rows.length > 0 && !rows.some((r) => r.phone);

  return (
    <>
      {!tableReady ? <p className="banner warn">Make calls needs a database update. Apps Script applies it within about 10 minutes; then this page works.</p> : null}
      {note ? <div className={`banner ${note.ok ? 'ok' : 'warn'}`} role="status">{note.text}<button className="link" onClick={() => setNote(null)} aria-label="Close"><Icon name="x" size={12} /></button></div> : null}
      <DataTable
        title="Orders to call"
        subtitle={`Orders placed in this range. Log a call and it is saved at once, then added to the call sheet within a minute.${noCustomer ? ' Customer names and phones appear once Shopify customer details are turned on in Settings › Shopify.' : ''}`}
        chips={<>
          {([['todo', 'To call'], ['review', 'Under review / follow up'], ['today', 'Called today'], ['all', 'All']] as [Queue, string][]).map(([q, label]) => (
            <button key={q} className={`chip${queue === q ? ' on' : ''}`} onClick={() => setQueue(q)}>{label} ({counts[q]})</button>
          ))}
          <label className="chip-check"><input type="checkbox" checked={codOnly} onChange={(e) => setCodOnly(e.target.checked)} /> COD only</label>
        </>}
        rows={shown as (Row & Record<string, unknown>)[]}
        resetPageOn={`${rangeKey}|${queue}|${codOnly}`}
        search
        pageSize={50}
        empty={orders === null ? 'Loading orders…' : queue === 'todo' ? 'Nothing left to call in this range.' : 'No orders here.'}
        csvName="call-desk.csv"
        cols={[
          { key: 'order_date', label: 'Order date', render: (r) => fmtDate(r.order_date) },
          { key: 'order_name', label: 'Order ID' },
          { key: 'customer', label: 'Customer', render: (r) => r.customer || '—' },
          { key: 'phone', label: 'Phone', render: (r) => (r.phone ? <a href={`tel:${r.phone.replace(/[^\d+]/g, '')}`}>{r.phone}</a> : '—') },
          { key: 'amount', label: 'Amount', num: true, sum: false, render: (r) => (r.amount == null ? '—' : `₹${Math.round(r.amount).toLocaleString('en-IN')}`) },
          { key: 'status', label: 'Confirmation status', render: (r) => <Tag value={r.status || null} />, csv: (r) => r.status || NOT_ATTEMPTED },
          { key: 'attempts', label: 'Attempts', render: (r) => r.attempts.replace('Call Attempt ', '') || '—' },
          { key: 'last', label: 'Last call', render: (r) => r.last || '—' },
          { key: 'entry', label: 'Sheet', sum: false, render: (r) => (r.entry ? (r.entry.sheet_row ? <span className="tag tag-good" title={`Row ${r.entry.sheet_row}`}>✓ In sheet</span> : <span className="tag tag-warn" title={`Saved ${fmtWhen(r.entry.created_at)}`}>Adding…</span>) : ''), csv: (r) => (r.entry ? (r.entry.sheet_row ? 'In sheet' : 'Pending') : '') },
          { key: 'order_key', label: '', sum: false, render: (r) => <button className="primary small" onClick={() => setOpen(r)}><Icon name="phone" size={13} /> Log call</button>, csv: () => '' },
        ]}
      />
      {open ? (
        <LogCall
          row={open}
          me={me}
          onClose={() => setOpen(null)}
          onSaved={(e) => {
            setEntries((cur) => [e, ...cur.filter((x) => x.id !== e.id)]);
            setOpen(null);
            setNote({ ok: true, text: `Saved ${e.order_name ?? e.order_key}: ${e.action ?? 'call logged'}. It goes into the call sheet within a minute.` });
          }}
        />
      ) : null}
    </>
  );
}

function LogCall({ row, me, onClose, onSaved }: { row: Row; me: Staff | null; onClose: () => void; onSaved: (e: CallEntry) => void }) {
  const myName = CALLERS.find((n) => n.toLowerCase() === (me?.name ?? '').trim().toLowerCase().split(' ')[0]) ?? (localStorage.getItem('calldesk.caller') || '');
  const [f, setF] = useState({
    reason: 'COD Orders Confirmation',
    call_attempt: nextAttempt(row.attempts),
    customer_response: '',
    action: '',
    call_done_by: myName,
    remarks: '',
    status: 'Done',
    platform: 'Website',
  });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));

  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [onClose]);

  async function save() {
    if (!f.action) { setErr('Pick the action on the order.'); return; }
    if (!f.call_done_by) { setErr('Pick who made the call.'); return; }
    setBusy(true);
    setErr('');
    localStorage.setItem('calldesk.caller', f.call_done_by);
    const { data, error } = await db().rpc('log_call', {
      p: { ...f, customer_response: f.customer_response || (f.action === 'Processed' ? 'confirmed the order' : ''), order_key: row.order_key, order_name: row.order_name, customer_name: row.customer, phone: row.phone },
    });
    setBusy(false);
    if (error) { setErr(error.message); return; }
    onSaved(data as CallEntry);
  }

  return (
    <>
      <div className="card-backdrop" onClick={onClose} />
      <section className="card call-dialog" role="dialog" aria-modal="true" aria-label={`Log call for ${row.order_name}`}>
        <header className="card-head">
          <div>
            <h2>Log call · {row.order_name}</h2>
            <p className="sub">
              {row.customer || 'Customer'}{row.phone ? <> · <a href={`tel:${row.phone.replace(/[^\d+]/g, '')}`}>{row.phone}</a></> : null}
              {' · '}{row.payment_type}{row.amount != null ? ` · ₹${Math.round(row.amount).toLocaleString('en-IN')}` : ''} · ordered {fmtDate(row.order_date)}
            </p>
          </div>
          <div className="card-tools"><button className="icon-btn" onClick={onClose} aria-label="Close"><Icon name="x" size={14} /></button></div>
        </header>
        <div className="call-form">
          <label>Action on order
            <div className="choice-row">
              {ACTIONS.map((a) => <button key={a} type="button" className={`chip${f.action === a ? ' on' : ''}`} onClick={() => setF((x) => ({ ...x, action: a }))}>{a}</button>)}
            </div>
          </label>
          <label>Customer response
            <input list="call-responses" value={f.customer_response} onChange={set('customer_response')} placeholder="What the customer said" />
            <datalist id="call-responses">{RESPONSES.map((r) => <option key={r} value={r} />)}</datalist>
          </label>
          <div className="form-grid">
            <label>Reason to call<select value={f.reason} onChange={set('reason')}>{REASONS.map((r) => <option key={r}>{r}</option>)}</select></label>
            <label>Call attempt<select value={f.call_attempt} onChange={set('call_attempt')}>{ATTEMPTS.map((r) => <option key={r}>{r}</option>)}</select></label>
            <label>Call done by<select value={f.call_done_by} onChange={set('call_done_by')}><option value="">Pick…</option>{CALLERS.map((r) => <option key={r}>{r}</option>)}</select></label>
            <label>Status<select value={f.status} onChange={set('status')}>{STATUSES.map((r) => <option key={r}>{r}</option>)}</select></label>
            <label>Platform<select value={f.platform} onChange={set('platform')}>{PLATFORMS.map((r) => <option key={r}>{r}</option>)}</select></label>
          </div>
          <label>Remarks<input value={f.remarks} onChange={set('remarks')} placeholder="Optional" /></label>
          {err ? <p className="error">{err}</p> : null}
          <div className="form-actions">
            <button onClick={onClose} disabled={busy}>Cancel</button>
            <button className="primary" onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save call'}</button>
          </div>
        </div>
      </section>
    </>
  );
}
