import { searchOrders, type Hit } from '../findOrders';
import { useEffect, useMemo, useState } from 'react';
import { AISENSY_CONFIRMED, defaultConfirmation, admin, db, loadDrillCached, peekDrill, forgetDrill, loadDeskCustomers, type DashboardData, type DrillOrder, type Staff } from '../api';
import { DataTable, NOT_ATTEMPTED, CS_CONFIRMED, csText, Tag, type Col } from '../components/Table';
import { Icon } from '../components/Icon';
import { fmtDate, fmtPhone, fmtWhen } from '../lib';
import { OrderFlags, isAisensyConfirmedTag, orderFlags } from '../components/OrderTags';
import { LOG_FOR } from '../components/OrderPop';
import { CopyButton, CustomerFlag, customerFlag, OrderPanel, type CustomerHistory } from '../components/OrderPanel';
import { useMarks } from '../components/SuspiciousMarks';
import { useCallOptions, type CallOptions } from '../callOptions';
import { VideoButton } from '../components/Videos';
import { inRange, ListDates, type Range } from '../components/DateRange';

// Callers, actions, reasons and responses come from Settings > Make calls (defaults: the call sheet's own lists).

export type CallEntry = {
  id: number; order_key: string; order_name: string | null; calling_date: string; reason: string | null; call_attempt: string | null;
  customer_response: string | null; call_done_by: string | null; action: string | null; remarks: string | null; status: string | null;
  created_at: string; sheet_row: number | null; sheet_error: string | null; customer_name?: string | null; phone?: string | null;
  undone_at?: string | null; sheet_removed_at?: string | null; action_norm?: string | null;
};
type Customer = { customer_name: string | null; phone: string | null; total: number | null; tags?: string[] | null; created_at?: string | null };
type Queue = 'todo' | 'review' | 'today' | 'remarks' | 'all' | 'log';
type Flag = 'all' | 'suspicious' | 'repeat' | 'badaddr' | 'aisensy' | 'cancelled';
type Row = DrillOrder & {
  customer: string; phone: string; amount: number | null; status: string; attempts: string; last: string; entry?: CallEntry;
  flags: string; hist?: CustomerHistory; tags: string[]; remark: string; wh: string;
};

const AVATAR = ['lav', 'grn', 'yel', 'pnk', 'blue', 'pch'];
/** A pastel tone picked from the name, the same one every time. */
function avatarTone(seed: string) {
  let h = 0;
  for (const c of seed) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return `av-${AVATAR[h % AVATAR.length]}`;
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

// orders found with "Find any order" (so the details panel can open Log call for them too)
const found: { current: Map<string, Row> } = { current: new Map() };

/** Search every order (any date, prepaid and AiSensy-confirmed too) by order ID, phone or email, then log a call. */
function FindOrder({ latest, onOpen, onLog }: { latest: Map<string, CallEntry>; onOpen: (key: string) => void; onLog: (r: Row) => void }) {
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<Hit[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  useEffect(() => {
    const t = q.trim();
    if (t.length < 3) { setHits(null); setErr(''); return; }
    let alive = true;
    const timer = setTimeout(async () => {
      setBusy(true);
      const r = await searchOrders(t);
      if (!alive) return;
      setBusy(false);
      if (r.error) { setErr(r.error); setHits([]); return; }
      setErr('');
      setHits(r.hits);
    }, 300);
    return () => { alive = false; clearTimeout(timer); };
  }, [q]);

  const toRow = (h: Hit): Row => {
    const e = latest.get(h.order_key);
    const row = {
      order_key: h.order_key, order_name: h.order_name, order_date: h.order_date, payment_type: h.payment_type,
      customer: h.customer_name ?? '', phone: h.phone ?? '', amount: h.total, status: e?.action ?? '', attempts: e?.call_attempt ?? '',
      last: e ? `${fmtDate(e.calling_date)} · ${e.call_done_by ?? ''}` : '', entry: e, flags: '', tags: h.tags ?? [],
    } as unknown as Row;
    found.current.set(h.order_key, row);
    return row;
  };

  return (
    <section className="card cd-find">
      <div className="cd-find-bar">
        <Icon name="search" size={15} />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find any order to log a call: order ID, phone number or email (all dates, prepaid and AiSensy confirmed too)" aria-label="Find any order" />
        {busy ? <span className="muted">Searching…</span> : q ? <button className="link" onClick={() => setQ('')} aria-label="Clear search"><Icon name="x" size={12} /></button> : null}
      </div>
      {hits ? (
        <div className="cd-find-list">
          {err ? <div className="muted cd-find-empty">{err}</div> : null}
          {!hits.length && !err ? <div className="muted cd-find-empty">No order matches “{q.trim()}”.</div> : null}
          {hits.map((h) => {
            const ph = fmtPhone(h.phone);
            const e = latest.get(h.order_key);
            const ai = (h.tags ?? []).some(isAisensyConfirmedTag);
            return (
              <div key={h.order_key} className="cd-find-row">
                <span className="cd-order"><button className="cd-oid" onClick={() => { toRow(h); onOpen(h.order_key); }}>{h.order_name}</button><VideoButton orderKey={h.order_key} name={h.order_name} /></span>
                <span className={`cd-pay ${h.payment_type === 'COD' ? 'cod' : 'pre'}`}>{h.payment_type}</span>
                <span className="muted">{fmtDate(h.order_date)}</span>
                <span className="cd-find-name">{h.customer_name || '—'}</span>
                <span className="muted">{ph?.text ?? ''}</span>
                <span>{h.total != null ? `₹${Math.round(h.total).toLocaleString('en-IN')}` : ''}</span>
                <span className="cd-find-tags">
                  {h.cancelled_at ? <span className="tag tag-bad">Cancelled</span> : null}
                  {ai ? <span className="tag tag-good">✓ AiSensy confirmed</span> : null}
                  {e ? <Tag value={e.action} /> : null}
                </span>
                <button className="cd-log" onClick={() => onLog(toRow(h))}><Icon name="phone" size={12} /> Log call</button>
              </div>
            );
          })}
        </div>
      ) : null}
    </section>
  );
}

/** Ask for the sheet sync to write dashboard calls into the sheet now (instead of waiting for its timer). */
function syncSheetNow(onError: (msg: string) => void) {
  admin<{ added?: string; removed?: string; busy?: boolean }>('syncCalls', {}, 90000).then((r) => {
    const bad = [r?.added, r?.removed].find((x) => typeof x === 'string' && x.startsWith('Error'));
    if (bad) onError(`Call sheet: ${bad}`);
  }, (e: Error) => onError(`Call sheet will update on the next sync (${e.message})`));
}

const istToday = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);

function nextAttempt(cur: string | null | undefined) {
  const n = Number(String(cur ?? '').match(/(\d)/)?.[1] ?? 0);
  return `Call Attempt ${Math.min(3, n + 1)}`;
}

/** The calls logged since a date, newest first. The database returns at most 1,000 rows a time, so read on until done. */
async function readEntries(since: string): Promise<CallEntry[] | null> {
  const all: CallEntry[] = [];
  for (let page = 0; page < 20; page++) {
    let q = db().from('call_entries').select('*').gte('created_at', since).order('id', { ascending: false }).limit(1000);
    if (all.length) q = q.lt('id', all[all.length - 1].id);
    const { data: rows, error } = await q;
    if (error) return null;
    all.push(...((rows ?? []) as CallEntry[]));
    if ((rows ?? []).length < 1000) break;
  }
  return all;
}

// Customer names and history last shown, so coming back to this page shows them at once.
let lastCustomers: { customers: Map<string, Customer>; history: Map<string, CustomerHistory> } | null = null;

/** data is a new object whenever the lists should load again (new range, Refresh, or new data synced). */
export function CallDesk({ data, me }: { data: Pick<DashboardData, 'range'>; me: Staff | null }) {
  const [orders, setOrders] = useState<DrillOrder[] | null>(null);
  const [entries, setEntries] = useState<CallEntry[]>([]);
  const [customers, setCustomers] = useState<Map<string, Customer>>(() => lastCustomers?.customers ?? new Map());
  const [queue, setQueue] = useState<Queue>('todo');
  const [codOnly, setCodOnly] = useState(true);
  const [open, setOpen] = useState<Row | null>(null);
  const [panel, setPanel] = useState<string | null>(null);
  const [flag, setFlag] = useState<Flag>('all');
  const [day, setDay] = useState<Range | null>(null); // dates picked in the list's calendar (null = all dates)
  const [logStatus, setLogStatus] = useState(''); // Logged calls status dropdown ('' = all)
  const [remarkWho, setRemarkWho] = useState(''); // Remarks list: who left the remark ('' = anyone)
  const [listStatus, setListStatus] = useState(''); // Called today / All orders: one confirmation status from the score card ('' = all)
  const [history, setHistory] = useState<Map<string, CustomerHistory>>(() => lastCustomers?.history ?? new Map());
  const [undoing, setUndoing] = useState<number | null>(null);
  const [lastSaved, setLastSaved] = useState<CallEntry | null>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  // Success messages close by themselves, a little later when they offer Undo. Errors stay until closed.
  useEffect(() => {
    if (!note?.ok || undoing != null) return;
    const timer = setTimeout(() => { setNote(null); setLastSaved(null); }, lastSaved ? 10000 : 5000);
    return () => clearTimeout(timer);
  }, [note, lastSaved, undoing]);
  const [tableReady, setTableReady] = useState(true);
  const options = useCallOptions();
  // Remarks: edited here (shown at once, then written to the sheet) and solved ones (hidden from the Remarks list)
  const [remarkEdits, setRemarkEdits] = useState<Map<string, string>>(new Map());
  const [editRemark, setEditRemark] = useState<Row | null>(null);
  const [solved, setSolved] = useState<Map<string, { snapshot: string | null; solved_at: string; solved_by_name: string | null }>>(new Map());
  const [showSolved, setShowSolved] = useState(false);
  useEffect(() => {
    db().from('remark_solved').select('*').then(({ data: d, error }) => {
      if (!error) setSolved(new Map(((d ?? []) as { order_key: string; snapshot: string | null; solved_at: string; solved_by_name: string | null }[]).map((x) => [x.order_key, x])));
    });
  }, []);

  // A new range starts empty; a live refresh of the same range keeps the list on screen until the new rows arrive.
  // The last rows seen for this range show at once (even after a reload) while fresh ones load in the background.
  const rangeKey = `${data.range.from}|${data.range.to}`;
  useEffect(() => { setDay(null); setLogStatus(''); setRemarkWho(''); setListStatus(''); }, [rangeKey, queue]);
  const [loadErr, setLoadErr] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => { setOrders(peekDrill(data.range.from, data.range.to)?.orders ?? null); }, [rangeKey]);
  useEffect(() => {
    let alive = true;
    setLoadErr('');
    const slow = setTimeout(() => alive && setLoadErr('slow'), 20000);
    loadDrillCached(data.range.from, data.range.to).then(
      (d) => { if (alive) { setOrders(d.orders); setLoadErr(''); } },
      (e: Error) => { if (alive) { setOrders((cur) => cur ?? []); setLoadErr(e.message || 'Could not load the orders.'); } },
    ).finally(() => clearTimeout(slow));
    return () => { alive = false; clearTimeout(slow); };
  }, [data, retry]);

  // calls logged here in the range (newest first), kept live
  useEffect(() => {
    let alive = true;
    const since = `${data.range.from}T00:00:00+05:30`;
    readEntries(since).then((rows) => {
      if (!alive) return;
      setTableReady(!!rows);
      if (rows) setEntries(rows);
    }, () => {});
    // a call logged or changed by anyone: read only those rows again, not the whole list
    const changed = new Set<number>();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const readChanged = async () => {
      timer = undefined;
      const ids = [...changed];
      changed.clear();
      const { data: rows, error } = await db().from('call_entries').select('*').in('id', ids).gte('created_at', since);
      if (!alive || error) return;
      setEntries((cur) => [...((rows ?? []) as CallEntry[]), ...cur.filter((x) => !ids.includes(x.id))].sort((a, b) => b.id - a.id));
    };
    const ch = db().channel('call-entries').on('postgres_changes', { event: '*', schema: 'public', table: 'call_entries' }, (msg) => {
      const id = (msg.new as { id?: number }).id ?? (msg.old as { id?: number }).id;
      if (id == null) return;
      changed.add(id);
      timer ??= setTimeout(readChanged, 300);
    }).subscribe();
    return () => { alive = false; clearTimeout(timer); db().removeChannel(ch); };
  }, [data.range.from]);

  // Customer names, tags and history for the whole range in one request, alongside the orders.
  const [perOrder, setPerOrder] = useState(false); // the database update has not run yet: ask per order, as before
  useEffect(() => {
    let alive = true;
    loadDeskCustomers(data.range.from, data.range.to).then((list) => {
      if (!alive) return;
      setPerOrder(!list);
      if (!list) return;
      const c = new Map<string, Customer>(), h = new Map<string, CustomerHistory>();
      for (const x of list) {
        c.set(x.order_key, x);
        if (x.h) h.set(x.order_key, { orders: x.h[0], returns: x.h[1], cancelled: x.h[2], delivered: x.h[3], inTransit: x.h[4], phone10: x.phone10 });
      }
      lastCustomers = { customers: c, history: h };
      setCustomers(c);
      setHistory(h);
    }, () => { if (alive) setPerOrder(true); });
    return () => { alive = false; };
  }, [data, retry]);

  const keys = useMemo(() => (perOrder ? orders ?? [] : []).map((o) => o.order_key).filter(Boolean).sort().join(','), [orders, perOrder]);
  useEffect(() => {
    if (!keys) return;
    if (keys.split(',').every((k) => customers.has(k))) return; // already have them all
    let alive = true;
    const list = keys.split(',');
    const chunks: string[][] = [];
    for (let i = 0; i < list.length; i += 150) chunks.push(list.slice(i, i + 150));
    Promise.all(chunks.map((c) => db().from('orders').select('order_key,customer_name,phone,total,tags,created_at').in('order_key', c))).then((res) => {
      if (!alive) return;
      const m = new Map<string, Customer>();
      for (const r of res) for (const x of (r.data ?? []) as ({ order_key: string } & Customer)[]) m.set(x.order_key, x);
      setCustomers(m);
    }, () => {});
    return () => { alive = false; };
  }, [keys]);

  // how many orders and returns each customer has in total (matched by mobile number)
  useEffect(() => {
    if (!keys) return;
    let alive = true;
    const list = keys.split(',');
    const chunks: string[][] = [];
    for (let i = 0; i < list.length; i += 300) chunks.push(list.slice(i, i + 300));
    Promise.all(chunks.map((c) => db().rpc('customer_history', { p_keys: c }))).then((res) => {
      if (!alive) return;
      const m = new Map<string, CustomerHistory>();
      for (const r of res) for (const x of (r.data ?? []) as { order_key: string; phone10?: string | null; orders_total: number; returns_total: number; cancelled_total: number; delivered_total?: number; in_transit_total?: number }[]) {
        m.set(x.order_key, { orders: x.orders_total, returns: x.returns_total, cancelled: x.cancelled_total, delivered: x.delivered_total, inTransit: x.in_transit_total, phone10: x.phone10 });
      }
      setHistory(m);
    }, () => {});
    return () => { alive = false; };
  }, [keys]); // a new call does not change order history, so no reload per call

  const latestEntry = useMemo(() => {
    const m = new Map<string, CallEntry>();
    for (const e of entries) if (!e.undone_at && !m.has(e.order_key)) m.set(e.order_key, e); // entries are newest first
    return m;
  }, [entries]);
  // undone calls: the sheet still shows them until its row is removed, so ignore that sheet status
  const undoneOf = useMemo(() => {
    const m = new Map<string, CallEntry[]>();
    for (const e of entries) if (e.undone_at) m.set(e.order_key, [...(m.get(e.order_key) ?? []), e]);
    return m;
  }, [entries]);

  const marksV = useMarks(); // customers marked suspicious by hand
  const today = istToday();
  // every order of the range (All orders shows prepaid too); the other lists follow "COD orders only"
  const allRows: Row[] = useMemo(() => (orders ?? [])
    .map((o) => {
      const e = latestEntry.get(o.order_key);
      const useEntry = e && (!o.calling_date || e.calling_date >= o.calling_date);
      const sheetIsUndone = !useEntry && !!o.cs_action && (undoneOf.get(o.order_key) ?? []).some((u) => (u.action_norm ?? u.action) === o.cs_action && (!o.calling_date || u.calling_date === o.calling_date));
      if (sheetIsUndone) o = { ...o, cs_action: defaultConfirmation(o), calling_date: null, call_attempt: null, call_done_by: null } as DrillOrder;
      const c = customers.get(o.order_key);
      const status = useEntry ? e!.action ?? '' : o.cs_action ?? defaultConfirmation(o) ?? '';
      const h = history.get(o.order_key);
      const hist = h && { ...h, placedAt: c?.created_at };
      const tags = c?.tags ?? [];
      const flags = [customerFlag(hist)?.label, ...orderFlags(tags).filter((f) => f.tone === 'bad').map((f) => f.label)].filter(Boolean).join(', ');
      return {
        ...o,
        customer: c?.customer_name ?? '',
        phone: c?.phone ?? '',
        amount: c?.total ?? null,
        status,
        attempts: (useEntry ? e!.call_attempt : o.call_attempt) ?? '',
        last: useEntry ? `${fmtDate(e!.calling_date)} · ${e!.call_done_by ?? ''}` : o.calling_date ? `${fmtDate(o.calling_date)} · ${o.call_done_by ?? ''}` : '',
        entry: useEntry ? e : undefined,
        flags, hist, tags,
        remark: (remarkEdits.get(o.order_key) ?? (useEntry ? e!.remarks : o.cs_remark) ?? '').trim(),
        wh: o.wh_processed ? 'Processed' : (o.wh_status || ''),
      };
    }), [orders, latestEntry, undoneOf, customers, history, remarkEdits, marksV]); // eslint-disable-line react-hooks/exhaustive-deps
  const rows = useMemo(() => (codOnly ? allRows.filter((r) => r.payment_type === 'COD') : allRows), [allRows, codOnly]);
  // "Log call" from an order pop-up on another page: open the call form for that order here
  useEffect(() => {
    const k = sessionStorage.getItem(LOG_FOR);
    if (!k || !rows.length) return;
    sessionStorage.removeItem(LOG_FOR);
    const r = rows.find((x) => x.order_key === k);
    if (r) setOpen(r); else setPanel(k);
  }, [rows]);

  const remarkSnap = (r: Row) => `${r.remark}|${(r.wh_remark ?? '').trim()}`;
  // solved stays solved until a remark changes
  const isSolved = (r: Row) => { const x = solved.get(r.order_key); return !!x && (x.snapshot ?? '') === remarkSnap(r); };
  const anyRemark = (r: Row) => !!r.remark || !!(r.wh_remark ?? '').trim();
  const hasRemark = (r: Row) => anyRemark(r) && !isSolved(r);
  // Solved remarks, the last one solved first
  const solvedRows = allRows.filter((r) => anyRemark(r) && isSolved(r))
    .sort((a, b) => Date.parse(solved.get(b.order_key)!.solved_at) - Date.parse(solved.get(a.order_key)!.solved_at));
  const remarkRows = showSolved ? solvedRows : allRows.filter(hasRemark);
  const solvedView = queue === 'remarks' && showSolved;
  async function markSolved(r: Row, yes: boolean) {
    const { error } = await db().rpc('set_remark_solved', { p_order_key: r.order_key, p_solved: yes, p_snapshot: remarkSnap(r) });
    if (error) { setNote({ ok: false, text: /set_remark_solved/.test(error.message) ? 'The database update for this is still being applied (within about 10 minutes). Try again shortly.' : error.message }); return; }
    setSolved((m) => { const n = new Map(m); if (yes) n.set(r.order_key, { snapshot: remarkSnap(r), solved_at: new Date().toISOString(), solved_by_name: me?.name ?? null }); else n.delete(r.order_key); return n; });
    setNote({ ok: true, text: yes ? `${r.order_name}: remark marked solved.` : `${r.order_name}: back in Remarks.` });
  }
  const remarkBy = (r: Row) => (r.remark && (r.wh_remark ?? '').trim() ? 'Both' : r.remark ? 'Customer support' : 'Warehouse');
  const inQueue = (r: Row, q: Queue) => {
    const s = r.status.toLowerCase();
    if (q === 'todo') return !r.status;
    if (q === 'review') return /review|hold|follow/.test(s) && !r.wh_processed; // already shipped: nothing to follow up
    if (q === 'today') return (r.entry?.calling_date ?? r.calling_date) === today;
    if (q === 'remarks') return hasRemark(r);
    return true;
  };
  const logged = entries.filter((e) => e.created_at.slice(0, 10) <= `${data.range.to}`);
  const counts = { todo: rows.filter((r) => inQueue(r, 'todo')).length, review: rows.filter((r) => inQueue(r, 'review')).length, today: rows.filter((r) => inQueue(r, 'today')).length, remarks: allRows.filter(hasRemark).length, all: allRows.length, log: logged.filter((e) => !e.undone_at).length };
  const hasFlag = (r: Row, f: Flag) => f === 'all' || (f === 'aisensy' ? r.status === AISENSY_CONFIRMED : f === 'cancelled' ? /cancel/i.test(r.status) : f === 'suspicious' ? /Suspicious/.test(r.flags) : f === 'repeat' ? /Repeat/.test(r.flags) : /Bad address/.test(r.flags));
  const inList = queue === 'all' || queue === 'log' ? allRows : queue === 'remarks' ? remarkRows.filter((r) => !remarkWho || remarkBy(r) === remarkWho) : rows.filter((r) => inQueue(r, queue));
  const flagCounts = { suspicious: inList.filter((r) => hasFlag(r, 'suspicious')).length, repeat: inList.filter((r) => hasFlag(r, 'repeat')).length, badaddr: inList.filter((r) => hasFlag(r, 'badaddr')).length, aisensy: inList.filter((r) => hasFlag(r, 'aisensy')).length, cancelled: inList.filter((r) => hasFlag(r, 'cancelled')).length }; // every count follows the selected card
  const withScore = queue === 'today' || queue === 'all';
  const flagNow: Flag = withScore && (flag === 'aisensy' || flag === 'cancelled') ? 'all' : flag; // those two are statuses in the score card here
  const flagged = inList.filter((r) => hasFlag(r, flagNow));
  const onDayRows = day ? flagged.filter((r) => inRange(r.order_date, day)) : flagged;
  // Called today / All orders score card: orders by confirmation status and by caller, following the filters above
  const statusOf = (r: Row) => normStatus(r.status);
  const shown = withScore && listStatus ? onDayRows.filter((r) => statusOf(r) === listStatus) : onDayRows;
  const scoreStatus = withScore ? countBy(onDayRows, statusOf) : [];
  const scoreCallers = withScore ? countBy(shown.filter((r) => r.entry?.call_done_by || r.call_done_by), (r) => (r.entry?.call_done_by || r.call_done_by)!) : [];
  // Logged calls by the day they were saved (India time)
  const savedDay = (e: CallEntry) => new Date(e.created_at).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const logLabel = (e: CallEntry) => (e.undone_at ? 'Undone' : normStatus(e.action));
  const loggedOnDay = day ? logged.filter((e) => inRange(savedDay(e), day)) : logged;
  const loggedShown = logStatus ? loggedOnDay.filter((e) => logLabel(e) === logStatus) : loggedOnDay;
  // Summary of the calls on the picked day: totals by outcome (click one to filter) and by caller.
  const liveOnDay = loggedOnDay.filter((e) => !e.undone_at);
  const logByStatus = countBy(liveOnDay, logLabel);
  const logByCaller = countBy(loggedShown.filter((e) => !e.undone_at), (e) => e.call_done_by || '—');
  const undoneOnDay = loggedOnDay.length - liveOnDay.length;

  // Remarks list: the remarks come before these, so they stay in view next to the Solved button
  const whCols = [
    { key: 'wh' as const, label: 'Warehouse', render: (r: Row) => (r.wh_processed ? <span className="tag tag-good" title={[r.wh_status, r.processed_date ? fmtDate(r.processed_date) : ''].filter(Boolean).join(' · ')}>✓ Processed{r.processed_date ? ` · ${fmtDate(r.processed_date)}` : ''}</span> : <span className="tag tag-none">{r.wh || 'Not processed'}</span>), csv: (r: Row) => (r.wh_processed ? `Processed${r.processed_date ? ' ' + fmtDate(r.processed_date) : ''}` : r.wh || 'Not processed') },
    { key: 'courier' as const, label: 'Courier', render: (r: Row) => (r.logistic_partner ? <span>{r.logistic_partner}</span> : <span style={{ color: 'var(--text-3)' }}>—</span>), csv: (r: Row) => r.logistic_partner || '' },
  ];

  async function undo(e: CallEntry) {
    setUndoing(e.id);
    const { data: u, error } = await db().rpc('undo_call', { p_id: e.id });
    setUndoing(null);
    if (error) { setNote({ ok: false, text: `Could not undo: ${error.message}` }); return; }
    setEntries((cur) => cur.map((x) => (x.id === e.id ? { ...x, ...(u as CallEntry) } : x)));
    if (lastSaved?.id === e.id) setLastSaved(null);
    syncSheetNow((m) => setNote({ ok: false, text: m }));
    setNote({ ok: true, text: `Undone: ${e.order_name ?? e.order_key} (${e.action ?? 'call'}) is back in the list.${e.sheet_row ? ' Its row is removed from the call sheet within a minute.' : ''}` });
  }
  const todayRows = rows.filter((r) => inQueue(r, 'today'));
  const todayStats = {
    confirmed: todayRows.filter((r) => /process|confirm/i.test(r.status)).length,
    cancelled: todayRows.filter((r) => /cancel/i.test(r.status)).length,
  };
  const noCustomer = rows.length > 0 && !rows.some((r) => r.phone);

  return (
    <>
      {loadErr ? (
        <div className="banner warn" role="status">
          <span className="cd-note">{loadErr === 'slow' ? (orders ? 'Fresh orders are taking long to load; showing the last ones loaded.' : 'Orders are taking longer than usual to load.') : `Orders did not load: ${loadErr}`}</span>
          <button className="cd-undo" onClick={() => { forgetDrill(); setRetry((n) => n + 1); }}><Icon name="refresh" size={12} /> Try again</button>
        </div>
      ) : null}
      {!tableReady ? <p className="banner warn">Make calls needs a database update. It is applied by itself within about 10 minutes; then this page works.</p> : null}
      {note ? (
        <div className={`banner ${note.ok ? 'ok' : 'warn'}`} role="status">
          <span className="cd-note">{note.text}</span>
          {lastSaved && !lastSaved.undone_at ? <button className="cd-undo" onClick={() => undo(lastSaved)} disabled={undoing === lastSaved.id}><Icon name="undo" size={12} /> {undoing === lastSaved.id ? 'Undoing…' : 'Undo'}</button> : null}
          <button className="link" onClick={() => { setNote(null); setLastSaved(null); }} aria-label="Close"><Icon name="x" size={12} /></button>
        </div>
      ) : null}
      <FindOrder
        latest={latestEntry}
        onOpen={(k) => setPanel(k)}
        onLog={(r) => setOpen(r)}
      />
      <div className="cd-tiles" role="tablist" aria-label="Call queues">
        {([
          ['todo', 'To call', 'Not called yet', 'blue', 'phone'],
          ['review', 'Follow up', 'Review or hold', 'amber', 'refresh'],
          ['today', 'Called today', `${todayStats.confirmed} ok, ${todayStats.cancelled} cancelled`, 'green', 'check'],
          ['all', 'All orders', 'COD and prepaid', 'grey', 'box'],
          ['remarks', 'Remarks', 'To be solved', 'rose', 'alert'],
          ['log', 'Logged calls', 'Can be undone', 'violet', 'history'],
        ] as [Queue, string, string, string, string][]).map(([q, label, sub, tone, icon]) => (
          <button key={q} role="tab" aria-selected={queue === q} className={`cd-tile cd-${tone}${queue === q ? ' on' : ''}`} onClick={() => { setQueue(q); setShowSolved(false); }}>
            <span className="cd-ico"><Icon name={icon} size={18} /></span>
            <span className="cd-txt">
              <span className="cd-label">{label}</span>
              <span className="cd-num">{orders === null ? '…' : counts[q].toLocaleString('en-IN')}</span>
              <span className="cd-sub">{sub}</span>
            </span>
          </button>
        ))}
      </div>
      {queue === 'log' ? (
        <div className="compact cd-logged">
        <DataTable
          title="Logged calls"
          chips={<>
            <ListDates label="Saved on" days={logged.map(savedDay)} value={day} onChange={setDay} />
            <ScoreCard totalLabel="Total calls" total={liveOnDay.length} items={undoneOnDay ? [...logByStatus, ['Undone', undoneOnDay]] : logByStatus} callers={logByCaller} value={logStatus} onChange={setLogStatus} />
          </>}
          chipsBelow
          subtitle="Every call saved on this page in this range, newest first. Undo takes the call back: the order returns to its list and the row is removed from the call sheet."
          rows={loggedShown as (CallEntry & Record<string, unknown>)[]}
          resetPageOn={`${rangeKey}|log|${day?.from}|${day?.to}|${logStatus}`}
          search
          pageSize={50}
          empty={tableReady ? 'No calls logged here in this range yet.' : 'Waiting for the database update.'}
          csvName="logged-calls.csv"
          rowClass={(e) => (e.undone_at ? 'cd-row-undone' : undefined)}
          cols={[
            { key: 'created_at', label: 'Saved on', fit: true, render: (e) => <span title={fmtWhen(e.created_at)}>{fmtSaved(e.created_at)}</span>, csv: (e) => fmtSaved(e.created_at) },
            { key: 'order_name', label: 'Order ID', fit: true, render: (e) => <span className="cd-order"><button className="cd-oid" onClick={() => setPanel(e.order_key)}>{e.order_name ?? e.order_key}</button><VideoButton orderKey={e.order_key} name={e.order_name} /></span>, csv: (e) => e.order_name ?? e.order_key },
            { key: 'customer_name', label: 'Customer', render: (e) => (
              <span className="cd-who-inline">
                <span className="cd-name">{e.customer_name || '—'}</span>
                {fmtPhone(e.phone) ? <span className="cd-phone muted">{fmtPhone(e.phone)!.text}</span> : null}
              </span>
            ), csv: (e) => [e.customer_name, fmtPhone(e.phone)?.text].filter(Boolean).join(' · ') },
            { key: 'action', label: 'Action', fit: true, render: (e) => <Tag value={e.action} /> },
            { key: 'customer_response', label: 'Response', render: (e) => e.customer_response || '—' },
            { key: 'call_done_by', label: 'By', fit: true, render: (e) => e.call_done_by || '—' },
            { key: 'sheet_row', label: 'Sheet', sum: false, fit: true, render: (e) => (
              e.undone_at ? (e.sheet_removed_at || !e.sheet_row ? <span className="tag tag-none" title={e.sheet_error ? 'The row was already gone from the call sheet' : 'Row removed from the call sheet'}>Undone · not in sheet</span> : <span className="tag tag-warn">Removing from sheet…</span>)
                : e.sheet_row ? <span className="tag tag-good" title={`Row ${e.sheet_row}`}>✓ In sheet</span> : <span className="tag tag-warn">Adding…</span>
            ), csv: (e) => (e.undone_at ? 'Undone' : e.sheet_row ? `Row ${e.sheet_row}` : 'Pending') },
            { key: 'id', label: '', sum: false, render: (e) => (e.undone_at ? <span className="muted">Undone {fmtWhen(e.undone_at)}</span> : (
              <button className="cd-undo" onClick={() => undo(e)} disabled={undoing === e.id}><Icon name="undo" size={12} /> {undoing === e.id ? 'Undoing…' : 'Undo'}</button>
            )), csv: () => '', fit: true, sortable: false },
          ]}
        />
        </div>
      ) : (
      <DataTable
        title={solvedView ? 'Solved remarks' : QUEUE_TITLE[queue]}
        subtitle={`${queue === 'all' ? 'Every order placed in this range, COD and prepaid, with its confirmation, warehouse status and remarks. Click an order ID for all details.' : solvedView ? 'Remarks already dealt with, the last one solved first. Undo solved puts an order back in To solve.' : QUEUE_SUB[queue]} Log a call and it is saved at once, then added to the call sheet within a minute.${noCustomer ? ' Customer names and phones appear once Shopify customer details are turned on in Settings › Shopify.' : ''}`}
        chips={<>
          {queue === 'remarks' ? (
            <div className="seg" role="group" aria-label="Which remarks to show">
              <button type="button" aria-pressed={!showSolved} className={showSolved ? '' : 'on'} onClick={() => setShowSolved(false)}><Icon name="alert" size={14} /> To solve <b>{counts.remarks.toLocaleString('en-IN')}</b></button>
              <button type="button" aria-pressed={showSolved} className={showSolved ? 'on done' : 'done'} onClick={() => setShowSolved(true)}><Icon name="check" size={14} /> Solved <b>{solvedRows.length.toLocaleString('en-IN')}</b></button>
            </div>
          ) : null}
          <ListDates label="Order date" days={flagged.map((r) => r.order_date)} value={day} onChange={setDay} />
          {queue === 'remarks' ? <ValuePick label="Remark by" values={remarkRows.map(remarkBy)} value={remarkWho} onChange={setRemarkWho} /> : null}
          {queue === 'all' || queue === 'remarks' ? null : <label className="chip-check"><input type="checkbox" checked={codOnly} onChange={(e) => setCodOnly(e.target.checked)} /> COD orders only</label>}
          <FlagPick value={flagNow} onChange={setFlag} options={([['all', 'Everyone', inList.length], ['suspicious', 'Suspicious', flagCounts.suspicious], ['repeat', 'Repeat customers', flagCounts.repeat], ['badaddr', 'Bad address', flagCounts.badaddr], ...(withScore ? [] : [['aisensy', 'AiSensy confirmed', flagCounts.aisensy], ['cancelled', 'Cancelled', flagCounts.cancelled]])] as [Flag, string, number][])} />
          {withScore ? <ScoreCard totalLabel={queue === 'today' ? 'Total calls' : 'Total orders'} total={onDayRows.length} items={scoreStatus} callers={scoreCallers} value={listStatus} onChange={setListStatus} /> : null}
        </>}
        chipsBelow
        rows={shown as (Row & Record<string, unknown>)[]}
        resetPageOn={`${rangeKey}|${queue}|${showSolved}|${remarkWho}|${codOnly}|${flag}|${day?.from}|${day?.to}|${listStatus}`}
        rowClass={(r) => (/Suspicious/.test(r.flags) ? 'cd-row-sus' : undefined)}
        search
        pageSize={50}
        empty={orders === null ? 'Loading orders…' : queue === 'todo' ? 'Nothing left to call in this range.' : solvedView ? 'No solved remarks in this range.' : queue === 'remarks' ? 'No remarks left to solve.' : 'No orders here.'}
        csvName="call-desk.csv"
        cols={([
          { key: 'order_date', label: 'Order date', render: (r) => fmtDate(r.order_date) },
          { key: 'order_name', label: 'Order ID', render: (r) => <span className="cd-order"><button className="cd-oid" onClick={() => setPanel(r.order_key)} title="Order details">{r.order_name}</button><CopyButton text={r.order_name} label="Copy order ID" /><span className={`cd-pay ${r.payment_type === 'COD' ? 'cod' : 'pre'}`}>{r.payment_type}</span><VideoButton orderKey={r.order_key} name={r.order_name} /></span> },
          { key: 'customer', label: 'Customer', render: (r) => (
            <span className="cd-cust">
              <span className={`cd-avatar ${avatarTone(r.customer || r.order_name)}`}>{initials(r.customer)}</span>
              <span className="cd-who">
                <span className="cd-nameline">
                  <span className="cd-name">{r.customer || 'Unknown customer'}</span>
                  <CustomerFlag h={r.hist} compact />
                  <OrderFlags tags={r.tags.filter((t) => /address/i.test(t))} />
                </span>
                {fmtPhone(r.phone) ? <a className="cd-phone" href={`tel:${fmtPhone(r.phone)!.tel}`}><Icon name="phone" size={11} /> {fmtPhone(r.phone)!.text}</a> : <span className="cd-phone muted">No phone</span>}
              </span>
            </span>
          ), csv: (r) => [r.customer, fmtPhone(r.phone)?.text, r.flags].filter(Boolean).join(' · ') },
          ...(solvedView ? [
            { key: 'solved', label: 'Solved', sortValue: (r: Row) => solved.get(r.order_key)?.solved_at ?? '', render: (r: Row) => {
              const x = solved.get(r.order_key);
              return x ? <span className="cd-solved"><b>{x.solved_by_name || 'Solved'}</b><span>{fmtSaved(x.solved_at)}</span></span> : '—';
            }, csv: (r: Row) => { const x = solved.get(r.order_key); return x ? [fmtSaved(x.solved_at), x.solved_by_name].filter(Boolean).join(' · ') : ''; } },
          ] : []),
          { key: 'amount', label: 'Amount', num: true, sum: false, render: (r) => (r.amount == null ? '—' : `₹${Math.round(r.amount).toLocaleString('en-IN')}`) },
          { key: 'status', label: 'Confirmation status', render: (r) => <Tag value={r.status || null} />, csv: (r) => csText(r.status) },
          { key: 'attempts', label: 'Attempts', render: (r) => <Dots n={Number(r.attempts.match(/\d/)?.[0] ?? 0)} />, csv: (r) => r.attempts },
          { key: 'last', label: 'Last call', render: (r) => r.last || '—' },
          ...(queue === 'all' ? whCols : []),
          ...(queue === 'remarks' ? [
            { key: 'wh_remark' as const, label: 'Warehouse remark', render: (r: Row) => ((r.wh_remark ?? '').trim() ? <span className="cd-remark wh" title={r.wh_remark!}>{r.wh_remark}</span> : <span style={{ color: 'var(--text-3)' }}>—</span>), csv: (r: Row) => r.wh_remark ?? '' },
          ] : []),
          { key: 'remark', label: queue === 'remarks' ? 'Support remark' : 'Remarks', render: (r) => (
            <span className="cd-remark-cell">
              {r.remark ? <span className="cd-remark" title={r.remark}>{r.remark}</span> : <span style={{ color: 'var(--text-3)' }}>—</span>}
              {r.status && r.status !== AISENSY_CONFIRMED && !/^prepaid confirmed$/i.test(r.status) || r.last ? <button className="icon-btn cd-redit" onClick={() => setEditRemark(r)} aria-label="Edit remark" title="Edit remark"><Icon name="edit" size={12} /></button> : null}
            </span>
          ), csv: (r) => r.remark },
          ...(queue === 'remarks' ? whCols : []),
          { key: 'entry', label: 'Sheet', sum: false, render: (r) => (r.entry ? (r.entry.sheet_row ? <span className="tag tag-good" title={`Row ${r.entry.sheet_row}`}>✓ In sheet</span> : <span className="tag tag-warn" title={`Saved ${fmtWhen(r.entry.created_at)}`}>Adding…</span>) : ''), csv: (r) => (r.entry ? (r.entry.sheet_row ? 'In sheet' : 'Pending') : '') },
          { key: 'order_key', label: '', sum: false, sortable: false, pin: true, render: (r) => (
            <span className="cd-acts">
              {queue === 'remarks' ? (isSolved(r)
                ? <button className="cd-undo" onClick={() => markSolved(r, false)} title="Put this remark back in To solve"><Icon name="undo" size={12} /> Undo solved</button>
                : <button className="cd-solve" onClick={() => markSolved(r, true)} title="Remark dealt with: hide it from this list"><Icon name="check" size={12} /> Solved</button>) : null}
              <button className="cd-log" onClick={() => setOpen(r)}><Icon name="phone" size={13} /> Log call</button>
            </span>
          ), csv: () => '' },
        ] as Col<Row>[]).filter((c) => (queue !== 'all' && queue !== 'remarks') || (c.key !== 'attempts' && c.key !== 'entry')) as never}
      />
      )}
      {panel ? (
        <OrderPanel
          orderKey={panel}
          onClose={() => setPanel(null)}
          onOpenOrder={setPanel}
          onLogCall={rows.some((r) => r.order_key === panel) ? () => { setOpen(rows.find((r) => r.order_key === panel)!); setPanel(null); } : found.current.has(panel) ? () => { setOpen(found.current.get(panel)!); setPanel(null); } : undefined}
        />
      ) : null}
      {editRemark ? (
        <EditRemark
          row={editRemark}
          onClose={() => setEditRemark(null)}
          onSaved={(text) => {
            const r = editRemark;
            setRemarkEdits((m) => new Map(m).set(r.order_key, text));
            setEditRemark(null);
            setNote({ ok: true, text: `${r.order_name}: remark saved. The call sheet is updated within a minute.` });
          }}
        />
      ) : null}
      {open ? (
        <LogCall
          row={open}
          me={me}
          options={options}
          onClose={() => setOpen(null)}
          onSaved={(e) => {
            setEntries((cur) => [e, ...cur.filter((x) => x.id !== e.id)]);
            setOpen(null);
            setLastSaved(e);
            syncSheetNow((m) => setNote({ ok: false, text: m }));
            setNote({ ok: true, text: `Saved ${e.order_name ?? e.order_key}: ${e.action ?? 'call logged'}. It goes into the call sheet within a minute.` });
          }}
        />
      ) : null}
    </>
  );
}

function LogCall({ row: picked, me, options, onClose, onSaved }: { row: Row; me: Staff | null; options: CallOptions; onClose: () => void; onSaved: (e: CallEntry) => void }) {
  // opened before the page had the customer's name and phone: read them for this order
  const [who, setWho] = useState<Customer | null>(null);
  const missing = !picked.customer || !picked.phone;
  useEffect(() => {
    if (!missing) return;
    let alive = true;
    db().from('orders').select('customer_name,phone,total').eq('order_key', picked.order_key).maybeSingle()
      .then(({ data }) => { if (alive && data) setWho(data as Customer); }, () => {});
    return () => { alive = false; };
  }, [missing, picked.order_key]);
  const row: Row = who ? { ...picked, customer: picked.customer || (who.customer_name ?? ''), phone: picked.phone || (who.phone ?? '') } : picked;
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
      p: { ...f, customer_response: f.customer_response || (f.action === 'Processed' ? 'confirmed the order' : ''), order_key: row.order_key, order_name: row.order_name, customer_name: row.customer, phone: fmtPhone(row.phone)?.text ?? row.phone },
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
            <span className={`cd-avatar big ${avatarTone(row.customer || row.order_name)}`}>{initials(row.customer)}</span>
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
          <a className="cd-callbar" href={`tel:${fmtPhone(row.phone)!.tel}`}>
            <Icon name="phone" size={16} /> Call {fmtPhone(row.phone)!.text}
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

/** "14 Dec 2026, 3:42 pm" in India time. */
/** [value, count] pairs, most common first. */
function countBy<T>(list: T[], key: (x: T) => string): [string, number][] {
  const m = new Map<string, number>();
  list.forEach((x) => { const k = key(x); m.set(k, (m.get(k) ?? 0) + 1); });
  return [...m.entries()].sort((a, b) => b[1] - a[1]);
}

/** One status name per value: "CANCEL"/"Cancel" -> "Cancel", "Under Review" -> "Under review", sheet "Processed" -> "Confirmed by CS". */
function normStatus(v: string | null | undefined): string {
  const t = csText((v ?? '').trim().replace(/\s+/g, ' '));
  if (t === CS_CONFIRMED || t === NOT_ATTEMPTED || t === AISENSY_CONFIRMED) return t;
  const l = t.toLowerCase();
  if (/^cancel(l?ed)?$/.test(l)) return 'Cancel';
  return l.charAt(0).toUpperCase() + l.slice(1);
}

/** Score card: one tidy strip. Total, each status with count and % (click to filter), callers on the right. */
function ScoreCard({ totalLabel, total, items, callers, value, onChange }: {
  totalLabel: string; total: number; items: [string, number][]; callers: [string, number][]; value: string; onChange: (v: string) => void;
}) {
  if (!total) return null;
  const tone = (k: string) => (/confirm/i.test(k) ? 'good' : /cancel/i.test(k) ? 'bad' : /review|hold|follow/i.test(k) ? 'warn' : 'none');
  const pct = (n: number) => `${Math.round((100 * n) / total)}%`;
  return (
    <div className="score" aria-label="Summary">
      <div className="score-items">
        <button type="button" className={`score-item score-total${!value ? ' on' : ''}`} onClick={() => onChange('')}>
          <span className="score-k">{totalLabel}</span><span className="score-n">{total.toLocaleString('en-IN')}</span>
        </button>
        {items.map(([k, n]) => (
          <button key={k} type="button" className={`score-item score-${tone(k)}${value === k ? ' on' : ''}`} onClick={() => onChange(value === k ? '' : k)} title={`${k}: ${n} (${pct(n)} of ${totalLabel.toLowerCase()}). Click to show only these.`}>
            <span className="score-k"><i className="score-dot" />{k}</span>
            <span className="score-n">{n.toLocaleString('en-IN')}<small>{k === 'Undone' ? '' : pct(n)}</small></span>
          </button>
        ))}
      </div>
      {callers.length ? (
        <div className="score-callers">
          <span className="score-k">Calls by</span>
          <span className="score-cl">{callers.map(([k, n]) => <span key={k}>{k} <b>{n}</b></span>)}</span>
        </div>
      ) : null}
    </div>
  );
}

/** Customer filter as one dropdown with counts. */
function FlagPick({ value, onChange, options }: { value: Flag; onChange: (f: Flag) => void; options: [Flag, string, number][] }) {
  return (
    <label className="conf-select cd-daypick">
      <span>Customers</span>
      <select value={options.some(([k]) => k === value) ? value : 'all'} onChange={(e) => onChange(e.target.value as Flag)}>
        {options.map(([k, label, n]) => <option key={k} value={k}>{label} ({n})</option>)}
      </select>
    </label>
  );
}

function fmtSaved(iso: string): string {
  const d = new Date(iso);
  return `${fmtDate(d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }))}, ${d.toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' })}`;
}

/** Filter by one value (e.g. status), most common first, with counts. */
function ValuePick({ label, values, value, onChange }: { label: string; values: string[]; value: string; onChange: (v: string) => void }) {
  const counts = new Map<string, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  const list = [...counts.keys()].sort((a, b) => counts.get(b)! - counts.get(a)! || a.localeCompare(b));
  return (
    <label className="conf-select cd-daypick">
      <span>{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">All ({values.length})</option>
        {value && !counts.has(value) ? <option value={value}>{value} (0)</option> : null}
        {list.map((v) => <option key={v} value={v}>{v} ({counts.get(v)})</option>)}
      </select>
    </label>
  );
}

const QUEUE_TITLE: Record<string, string> = { todo: 'Orders to call', review: 'Follow up', today: 'Called today', remarks: 'Remarks', all: 'All orders', log: 'Logged calls' };
const QUEUE_SUB: Record<string, string> = {
  todo: 'Orders placed in this range that nobody has called yet.',
  review: 'Orders under review or on hold that the warehouse has not shipped yet.',
  today: 'Orders called today (by calling date), with the result of the call.',
  remarks: 'Orders placed in this range (COD and prepaid) with a remark from the warehouse team or customer support.',
  all: '', log: '',
};

/** Edit the support remark of an order's latest call: saved at once, then written into that row of the call sheet. */
function EditRemark({ row, onClose, onSaved }: { row: { order_key: string; order_name: string; customer: string; remark: string }; onClose: () => void; onSaved: (text: string) => void }) {
  const [text, setText] = useState(row.remark);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [onClose]);
  async function save() {
    setBusy(true);
    setErr('');
    const { error } = await db().rpc('edit_call_remark', { p_order_key: row.order_key, p_remark: text });
    setBusy(false);
    if (error) { setErr(/edit_call_remark/.test(error.message) ? 'The database update for this is still being applied (within about 10 minutes). Try again shortly.' : error.message); return; }
    admin('syncRemarks', {}, 120000).catch(() => {});
    onSaved(text.trim());
  }
  return (
    <>
      <div className="card-backdrop light" onClick={onClose} />
      <section className="card order-panel cp-dialog cp-small" role="dialog" aria-modal="true" aria-label="Edit remark">
        <header className="op-head">
          <div>
            <div className="op-id">Edit remark · {row.order_name}</div>
            <div className="op-sub">{row.customer || 'Latest call for this order'} · changes the REMARKS cell of the latest call in the call sheet</div>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close"><Icon name="x" size={14} /></button>
        </header>
        <div className="op-body">
          <textarea className="cp-text" rows={3} autoFocus value={text} onChange={(e) => setText(e.target.value)} placeholder="Remark (leave empty to clear it)" />
          {err ? <p className="error">{err}</p> : null}
        </div>
        <footer className="op-foot">
          <button onClick={onClose}>Cancel</button>
          <button className="primary cd-save" disabled={busy || text.trim() === row.remark.trim()} onClick={save}>{busy ? 'Saving…' : 'Save remark'}</button>
        </footer>
      </section>
    </>
  );
}
