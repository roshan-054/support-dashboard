import { useEffect, useMemo, useState } from 'react';
import { AISENSY_CONFIRMED, db, loadDrillCached, type DashboardData, type DrillOrder, type Staff } from '../api';
import { DataTable, NOT_ATTEMPTED, Tag } from '../components/Table';
import { Icon } from '../components/Icon';
import { fmtDate, fmtWhen } from '../lib';
import { useCallOptions, type CallOptions } from '../callOptions';

// Callers, actions, reasons and responses come from Settings > Make calls (defaults: the call sheet's own lists).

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

const AVATAR = ['#2563eb', '#16a34a', '#d97706', '#db2777', '#7c3aed', '#0891b2', '#dc2626', '#65a30d'];
function avatarColor(seed: string) {
  let h = 0;
  for (const c of seed) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return AVATAR[h % AVATAR.length];
}
function initials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return parts.length ? (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase() : '?';
}
function Dots({ n }: { n: number }) {
  return (
    <span className="cd-dots" title={n ? `Call attempt ${n}` : 'Not called'}>
      {[1, 2, 3].map((i) => <span key={i} className={i <= n ? 'on' : ''} />)}
    </span>
  );
}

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
  const options = useCallOptions();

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
  const todayRows = rows.filter((r) => inQueue(r, 'today'));
  const todayStats = {
    confirmed: todayRows.filter((r) => /process|confirm/i.test(r.status)).length,
    cancelled: todayRows.filter((r) => /cancel/i.test(r.status)).length,
  };
  const noCustomer = rows.length > 0 && !rows.some((r) => r.phone);

  return (
    <>
      {!tableReady ? <p className="banner warn">Make calls needs a database update. Apps Script applies it within about 10 minutes; then this page works.</p> : null}
      {note ? <div className={`banner ${note.ok ? 'ok' : 'warn'}`} role="status">{note.text}<button className="link" onClick={() => setNote(null)} aria-label="Close"><Icon name="x" size={12} /></button></div> : null}
      <div className="cd-tiles" role="tablist" aria-label="Call queues">
        {([
          ['todo', 'To call', 'Not called yet', 'blue', 'phone'],
          ['review', 'Follow up', 'Under review, hold, follow up', 'amber', 'refresh'],
          ['today', 'Called today', `${todayStats.confirmed} confirmed · ${todayStats.cancelled} cancelled`, 'green', 'check'],
          ['all', 'All orders', codOnly ? 'COD orders in this range' : 'Every order in this range', 'grey', 'box'],
        ] as [Queue, string, string, string, string][]).map(([q, label, sub, tone, icon]) => (
          <button key={q} role="tab" aria-selected={queue === q} className={`cd-tile cd-${tone}${queue === q ? ' on' : ''}`} onClick={() => setQueue(q)}>
            <span className="cd-ico"><Icon name={icon} size={18} /></span>
            <span className="cd-txt">
              <span className="cd-label">{label}</span>
              <span className="cd-num">{orders === null ? '…' : counts[q].toLocaleString('en-IN')}</span>
              <span className="cd-sub">{sub}</span>
            </span>
          </button>
        ))}
      </div>
      <DataTable
        title="Orders to call"
        subtitle={`Orders placed in this range. Log a call and it is saved at once, then added to the call sheet within a minute.${noCustomer ? ' Customer names and phones appear once Shopify customer details are turned on in Settings › Shopify.' : ''}`}
        chips={<label className="chip-check"><input type="checkbox" checked={codOnly} onChange={(e) => setCodOnly(e.target.checked)} /> COD orders only</label>}
        rows={shown as (Row & Record<string, unknown>)[]}
        resetPageOn={`${rangeKey}|${queue}|${codOnly}`}
        search
        pageSize={50}
        empty={orders === null ? 'Loading orders…' : queue === 'todo' ? 'Nothing left to call in this range.' : 'No orders here.'}
        csvName="call-desk.csv"
        cols={[
          { key: 'order_date', label: 'Order date', render: (r) => fmtDate(r.order_date) },
          { key: 'order_name', label: 'Order ID', render: (r) => <span className="cd-order">{r.order_name}<span className={`cd-pay ${r.payment_type === 'COD' ? 'cod' : 'pre'}`}>{r.payment_type}</span></span> },
          { key: 'customer', label: 'Customer', render: (r) => (
            <span className="cd-cust">
              <span className="cd-avatar" style={{ background: avatarColor(r.customer || r.order_name) }}>{initials(r.customer)}</span>
              <span className="cd-who">
                <span className="cd-name">{r.customer || 'Unknown customer'}</span>
                {r.phone ? <a className="cd-phone" href={`tel:${r.phone.replace(/[^\d+]/g, '')}`}><Icon name="phone" size={11} /> {r.phone}</a> : <span className="cd-phone muted">No phone</span>}
              </span>
            </span>
          ), csv: (r) => [r.customer, r.phone].filter(Boolean).join(' · ') },
          { key: 'amount', label: 'Amount', num: true, sum: false, render: (r) => (r.amount == null ? '—' : `₹${Math.round(r.amount).toLocaleString('en-IN')}`) },
          { key: 'status', label: 'Confirmation status', render: (r) => <Tag value={r.status || null} />, csv: (r) => r.status || NOT_ATTEMPTED },
          { key: 'attempts', label: 'Attempts', render: (r) => <Dots n={Number(r.attempts.match(/\d/)?.[0] ?? 0)} />, csv: (r) => r.attempts },
          { key: 'last', label: 'Last call', render: (r) => r.last || '—' },
          { key: 'entry', label: 'Sheet', sum: false, render: (r) => (r.entry ? (r.entry.sheet_row ? <span className="tag tag-good" title={`Row ${r.entry.sheet_row}`}>✓ In sheet</span> : <span className="tag tag-warn" title={`Saved ${fmtWhen(r.entry.created_at)}`}>Adding…</span>) : ''), csv: (r) => (r.entry ? (r.entry.sheet_row ? 'In sheet' : 'Pending') : '') },
          { key: 'order_key', label: '', sum: false, render: (r) => <button className="cd-log" onClick={() => setOpen(r)}><Icon name="phone" size={13} /> Log call</button>, csv: () => '' },
        ]}
      />
      {open ? (
        <LogCall
          row={open}
          me={me}
          options={options}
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

function LogCall({ row, me, options, onClose, onSaved }: { row: Row; me: Staff | null; options: CallOptions; onClose: () => void; onSaved: (e: CallEntry) => void }) {
  const { callers: CALLERS, actions: ACTIONS, reasons: REASONS, responses: RESPONSES, attempts: ATTEMPTS, statuses: STATUSES, platforms: PLATFORMS } = options;
  const next = nextAttempt(row.attempts);
  const myName = CALLERS.find((n) => n.toLowerCase() === (me?.name ?? '').trim().toLowerCase().split(' ')[0]) ?? (CALLERS.includes(localStorage.getItem('calldesk.caller') ?? '') ? localStorage.getItem('calldesk.caller')! : '');
  const [f, setF] = useState({
    reason: REASONS[0] ?? '',
    call_attempt: ATTEMPTS.includes(next) ? next : ATTEMPTS[0] ?? '',
    customer_response: '',
    action: '',
    call_done_by: myName,
    remarks: '',
    status: STATUSES[0] ?? '',
    platform: PLATFORMS[0] ?? '',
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
          <div className="cd-dhead">
            <span className="cd-avatar big" style={{ background: avatarColor(row.customer || row.order_name) }}>{initials(row.customer)}</span>
            <div>
              <h2>{row.customer || 'Customer'}</h2>
              <div className="cd-meta">
                <span className="cd-pill">{row.order_name}</span>
                <span className={`cd-pay ${row.payment_type === 'COD' ? 'cod' : 'pre'}`}>{row.payment_type}</span>
                {row.amount != null ? <span className="cd-pill strong">₹{Math.round(row.amount).toLocaleString('en-IN')}</span> : null}
                <span className="cd-pill">Ordered {fmtDate(row.order_date)}</span>
              </div>
            </div>
          </div>
          <div className="card-tools"><button className="icon-btn" onClick={onClose} aria-label="Close"><Icon name="x" size={14} /></button></div>
        </header>
        {row.phone ? (
          <a className="cd-callbar" href={`tel:${row.phone.replace(/[^\d+]/g, '')}`}>
            <Icon name="phone" size={16} /> Call {row.phone}
            <span className="cd-callbar-sub">{row.attempts ? `Last: ${row.attempts}${row.last ? ' · ' + row.last : ''}` : 'First call for this order'}</span>
          </a>
        ) : null}
        <div className="call-form">
          <label>Action on order
            <div className="choice-row">
              {ACTIONS.map((a) => {
                const tone = /cancel/i.test(a) ? 'bad' : /review|hold|follow/i.test(a) ? 'warn' : /process|confirm/i.test(a) ? 'good' : 'none';
                return <button key={a} type="button" className={`cd-act cd-act-${tone}${f.action === a ? ' on' : ''}`} onClick={() => setF((x) => ({ ...x, action: a }))}>{tone === 'good' ? '✓ ' : tone === 'bad' ? '✕ ' : tone === 'warn' ? '! ' : ''}{a}</button>;
              })}
            </div>
          </label>
          <label>Customer response
            <input value={f.customer_response} onChange={set('customer_response')} placeholder="What the customer said" />
            <span className="choice-row small">
              {RESPONSES.map((r) => <button key={r} type="button" className={`chip${f.customer_response === r ? ' on' : ''}`} onClick={() => setF((x) => ({ ...x, customer_response: r }))}>{r}</button>)}
            </span>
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
            <button className="primary cd-save" onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save call'}</button>
          </div>
        </div>
      </section>
    </>
  );
}
