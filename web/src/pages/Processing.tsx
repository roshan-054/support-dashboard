import { useEffect, useMemo, useState } from 'react';
import { AISENSY_CONFIRMED, loadDrillCached, type DashboardData, type DrillOrder, type OrderLine } from '../api';
import { NO_FILTER, describe, isFiltered, matchOrder, type OrderFilter } from '../components/StatusFilter';
import { KpiGroup, KpiGroups } from '../components/Kpi';
import { DataTable, NOT_ATTEMPTED, CS_CONFIRMED, csText, Tag, type Col } from '../components/Table';
import { Icon } from '../components/Icon';
import { downloadOrders, useDrill } from '../components/Drill';
import { dailySeries, daysBetween, fmtDate, fmtNum, pct, todayIso } from '../lib';
import { DailyChart } from '../components/DailyChart';
import { OrderLink } from '../components/OrderPop';
import { useOrderFacts } from '../components/CustomerFlags';
import { customerFlag } from '../components/OrderPanel';

const orderCols = (withResponse: boolean): Col<OrderLine & Record<string, unknown>>[] => [
  { key: 'order_date', label: 'Order date', render: (r) => fmtDate(r.order_date), csv: (r) => r.order_date },
  { key: 'order_name', label: 'Order ID', render: (r) => <OrderLink orderKey={r.order_key} name={r.order_name} />, csv: (r) => r.order_name },
  { key: 'cs_action', label: 'Confirmation status', render: (r) => <Tag value={r.cs_action} />, csv: (r) => csText(r.cs_action) },
  { key: 'call_attempt', label: 'Call attempt' },
  { key: 'call_done_by', label: 'Call done by' },
  { key: 'calling_date', label: 'Calling date', render: (r) => fmtDate(r.calling_date), csv: (r) => r.calling_date },
  ...(withResponse ? [{ key: 'customer_response', label: 'Customer response' } as Col<OrderLine & Record<string, unknown>>] : []),
  { key: 'wh_remark', label: 'Warehouse remark', remark: true, width: '360px' },
];

/** A pick in a status table: a date, or a date plus one CS action ('' = not attempted). */
type Pick = { date: string; action?: string } | null;

function samePick(a: Pick, b: Pick) {
  return !!a && !!b && a.date === b.date && a.action === b.action;
}

function FilterNote({ pick, onClear }: { pick: Pick; onClear: () => void }) {
  if (!pick) return null;
  return (
    <span className="filter-note">
      Showing {fmtDate(pick.date)}{pick.action !== undefined ? ` · ${csText(pick.action)}` : ''}
      <button onClick={onClear} aria-label="Clear filter"><Icon name="x" size={12} /> Clear</button>
    </span>
  );
}

/** Order date dropdown and customer chips for a not-processed list (same chips as Make calls). */
type LFlag = 'all' | 'suspicious' | 'repeat' | 'badaddr' | 'remark';
type LFilter = { day: string; flag: LFlag };
function useListFilter(rows: (OrderLine & Record<string, unknown>)[]) {
  const [f, setF] = useState<LFilter>({ day: '', flag: 'all' });
  const facts = useOrderFacts(rows.map((r) => r.order_key));
  const test = (r: OrderLine, flag: LFlag) => {
    if (flag === 'all') return true;
    if (flag === 'remark') return !!r.wh_remark;
    if (flag === 'badaddr') return facts.tags(r.order_key).some((t) => /address/i.test(t));
    const cf = customerFlag(facts.hist(r.order_key))?.label;
    return flag === 'suspicious' ? cf === 'Suspicious' : cf === 'Repeat customer';
  };
  const onDay = f.day ? rows.filter((r) => r.order_date === f.day) : rows;
  const out = onDay.filter((r) => test(r, f.flag));
  const days = new Map<string, number>();
  for (const r of rows) days.set(r.order_date, (days.get(r.order_date) ?? 0) + 1);
  const select = (
      <label className="conf-select">
        <span>Order date</span>
        <select value={f.day} onChange={(e) => setF({ ...f, day: e.target.value })}>
          <option value="">All dates ({rows.length})</option>
          {[...days.keys()].sort().reverse().map((d) => <option key={d} value={d}>{fmtDate(d)} ({days.get(d)})</option>)}
        </select>
      </label>
  );
  const flags = (
      <span className="cd-flagbar np-flags" role="group" aria-label="Customer filters">
        {([['all', 'Everyone'], ['repeat', '↻ Repeat'], ['suspicious', '⚠ Suspicious'], ['remark', '✎ Warehouse remark']] as [LFlag, string][]).map(([k, label]) => (
          <button key={k} className={`chip cd-fchip cd-f-${k}${f.flag === k ? ' on' : ''}`} onClick={() => setF({ ...f, flag: k })}>
            {label}<span className="cd-fn">{k === 'all' || k === 'remark' || facts.ready ? onDay.filter((r) => test(r, k)).length : '…'}</span>
          </button>
        ))}
      </span>
  );
  return { rows: out, select, flags, key: `${f.day}|${f.flag}`, active: !!f.day || f.flag !== 'all' };
}

function RemarkCount({ rows }: { rows: { wh_remark?: string | null }[] }) {
  const n = rows.filter((r) => r.wh_remark).length;
  return n ? <span className="remark-count"><span className="remark-dot" aria-hidden="true" />{n} with a warehouse remark</span> : null;
}

/** Quick filter on a not-processed list by confirmation status, with counts. */
const CONF_CHIPS: { key: string; label: string; test: (a: string | null) => boolean }[] = [
  { key: 'all', label: 'All', test: () => true },
  { key: 'none', label: NOT_ATTEMPTED, test: (a) => !a },
  { key: 'Under Review', label: 'Under review', test: (a) => a === 'Under Review' },
  { key: 'Cancel', label: 'Cancel', test: (a) => a === 'Cancel' },
  { key: 'Processed', label: CS_CONFIRMED, test: (a) => a === 'Processed' },
  { key: 'AiSensy confirmed', label: 'AiSensy confirmed', test: (a) => a === 'AiSensy confirmed' },
  { key: 'Prepaid confirmed', label: 'Prepaid confirmed', test: (a) => a === 'Prepaid confirmed' },
  { key: 'other', label: 'Other', test: (a) => !!a && !['Under Review', 'Cancel', 'Processed', 'AiSensy confirmed', 'Prepaid confirmed'].includes(a) },
];
function confTest(key: string) {
  return (CONF_CHIPS.find((c) => c.key === key) ?? CONF_CHIPS[0]).test;
}
function ConfChips({ rows, value, onChange }: { rows: { cs_action: string | null }[]; value: string; onChange: (k: string) => void }) {
  return (
    <label className="conf-select">
      <span>Confirmation status</span>
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        {CONF_CHIPS.map((c) => {
          const n = rows.filter((r) => c.test(r.cs_action)).length;
          if (!n && c.key !== 'all' && c.key !== value && c.key !== AISENSY_CONFIRMED) return null;
          return <option key={c.key} value={c.key}>{c.label} ({n})</option>;
        })}
      </select>
    </label>
  );
}

function scrollTo(id: string) {
  requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }));
}

const isCancelled = (o: DrillOrder) => /cancel/i.test(o.cs_action ?? '');
/** Net orders: leaves out cancelled orders and orders still under review (not shipped). */
const isNet = (o: DrillOrder) => o.wh_processed || !(isCancelled(o) || /under\s*review/i.test(o.cs_action ?? ''));

// How the not processed COD orders split by their confirmation status (from the latest call, or AiSensy).
// An order confirmed both on AiSensy and by a CS call counts once, under AiSensy confirmed.
const csConfirmed = (o: DrillOrder) => /^processed$/i.test((o.cs_action ?? '').trim());
const NP_SPLIT: [string, (o: DrillOrder) => boolean, 'good' | 'warn' | 'neutral' | 'bad'][] = [
  [CS_CONFIRMED, (o) => csConfirmed(o) && !o.aisensy, 'good'],
  [AISENSY_CONFIRMED, (o) => o.cs_action === AISENSY_CONFIRMED || (!!o.aisensy && (csConfirmed(o) || !(o.cs_action ?? '').trim())), 'good'],
  ['Under review', (o) => /under\s*review/i.test(o.cs_action ?? ''), 'warn'],
  ['Not attempted', (o) => !(o.cs_action ?? '').trim() && !o.aisensy, 'neutral'],
];

/** Before the order rows load: take cancelled COD orders out of CODNP using the daily COD counts (grouped by confirmation status). */
function quickCancelled(data: DashboardData): DashboardData {
  const k = { ...data.kpis };
  k.cod_cancelled = data.cod_daily.filter((r) => /cancel/i.test(r.cs_action ?? '')).reduce((a, r) => a + r.total - r.processed, 0);
  k.codnp = k.cod - k.cod_processed - k.cod_cancelled;
  k.cancelled = k.cod_cancelled; // support only calls COD orders
  k.not_processed = k.orders - k.processed - k.cancelled;
  return { ...data, kpis: k };
}

/** Rebuild this page's numbers from the order rows, for the orders that match the status filter. */
function derive(data: DashboardData, orders: DrillOrder[]): DashboardData {
  const k = { ...data.kpis };
  const n = (f: (o: DrillOrder) => boolean) => orders.filter(f).length;
  k.orders = orders.length;
  k.processed = n((o) => o.wh_processed);
  k.cancelled = n((o) => !o.wh_processed && isCancelled(o));
  k.not_processed = k.orders - k.processed - k.cancelled;
  k.prepaid = n((o) => o.payment_type === 'Prepaid');
  k.pop = n((o) => o.payment_type === 'Prepaid' && o.wh_processed);
  k.pnp = k.prepaid - k.pop;
  k.cod = n((o) => o.payment_type === 'COD');
  k.cod_processed = n((o) => o.payment_type === 'COD' && o.wh_processed);
  // cancelled by support and not shipped: its own bucket, not "not processed"
  k.cod_cancelled = n((o) => o.payment_type === 'COD' && !o.wh_processed && isCancelled(o));
  k.codnp = k.cod - k.cod_processed - k.cod_cancelled;
  k.cod_np_split = NP_SPLIT.map(([, test]) => n((o) => o.payment_type === 'COD' && !o.wh_processed && test(o)));
  k.net_cod = n((o) => o.payment_type === 'COD' && isNet(o));
  k.net_prepaid = n((o) => o.payment_type !== 'COD' && isNet(o));
  const byDate = new Map<string, DrillOrder[]>();
  for (const o of orders) byDate.set(o.order_date, [...(byDate.get(o.order_date) ?? []), o]);
  const dates = [...byDate.keys()].sort();
  const codDaily: DashboardData['cod_daily'] = [];
  for (const d of dates) {
    const cods = byDate.get(d)!.filter((o) => o.payment_type === 'COD');
    const actions = [...new Set(cods.map((o) => o.cs_action ?? null))].sort((a, b) => (a === null ? 1 : b === null ? -1 : a.localeCompare(b)));
    for (const a of actions) {
      const g = cods.filter((o) => (o.cs_action ?? null) === a);
      codDaily.push({ date: d, cs_action: a, total: g.length, processed: g.filter((o) => o.wh_processed).length });
    }
  }
  const list = (pay: string) =>
    orders
      .filter((o) => o.payment_type === pay && !o.wh_processed && /^\d+$/.test(o.order_key))
      .sort((a, b) => a.order_date.localeCompare(b.order_date) || Number(a.order_key) - Number(b.order_key));
  return {
    ...data,
    kpis: k,
    orders_daily: dates.map((d) => {
      const g = byDate.get(d)!;
      return { date: d, total: g.length, cod: g.filter((o) => o.payment_type === 'COD').length, prepaid: g.filter((o) => o.payment_type === 'Prepaid').length };
    }),
    prepaid_daily: dates
      .map((d) => byDate.get(d)!.filter((o) => o.payment_type === 'Prepaid'))
      .filter((g) => g.length)
      .map((g) => ({ date: g[0].order_date, total: g.length, processed: g.filter((o) => o.wh_processed).length })),
    cod_daily: codDaily,
    prepaid_not_processed: list('Prepaid'),
    cod_not_processed: list('COD'),
  };
}

export function Processing({ data, filter = NO_FILTER }: { data: DashboardData; filter?: OrderFilter }) {
  const filtered = isFiltered(filter);
  const [orders, setOrders] = useState<DrillOrder[] | null>(null);
  const [err, setErr] = useState('');
  // The order rows are loaded even without a filter: they carry the AiSensy confirmation (from Shopify tags),
  // which the summary counts from the server don't, so every table and dropdown can show "AiSensy confirmed".
  useEffect(() => {
    let alive = true;
    setErr('');
    loadDrillCached(data.range.from, data.range.to)
      .then((d) => { if (alive) setOrders(d.orders); })
      .catch((e: Error) => { if (alive) setErr(e.message); });
    return () => { alive = false; };
  }, [data]);
  const matching = useMemo(() => (orders ? (filtered ? orders.filter((o) => matchOrder(o, filter)) : orders) : null), [filtered, orders, filter]);
  const view = useMemo(() => (matching ? derive(data, matching) : quickCancelled(data)), [data, matching]);

  // Wait for the fresh order rows: the summary alone has no AiSensy or Confirmed / Under review split.
  if (!orders && !err) {
    return (
      <div className="skeleton" aria-label="Loading">
        <div className="sk sk-row" /><div className="sk sk-row" /><div className="sk sk-big" />
      </div>
    );
  }
  if (!filtered) return <ProcessingView data={view} filter={filter} />;
  return (
    <>
      <div className="filter-banner">
        <Icon name="box" size={16} />
        <span className="grow">
          Showing <b>{describe(filter)}</b>{matching ? <> · <b>{matching.length.toLocaleString('en-IN')}</b> orders</> : err ? '' : ' · getting the orders…'}
        </span>
        {err ? <span className="error">{err}</span> : null}
        <button className="ghost" disabled={!matching} onClick={() => matching && downloadOrders(`orders-${data.range.from}-to-${data.range.to}.csv`, matching)}>
          Download CSV
        </button>
      </div>
      <div className={matching ? '' : 'dim'}>
        <ProcessingView data={view} filter={filter} />
      </div>
    </>
  );
}

function ProcessingView({ data, filter }: { data: DashboardData; filter: OrderFilter }) {
  const k = data.kpis;
  const show = (title: string, f: (o: DrillOrder) => boolean) => () =>
    drill.open({ kind: 'orders', title: `${title}${isFiltered(filter) ? ` (${describe(filter)})` : ''}`, filter: (o) => matchOrder(o, filter) && f(o) });
  const last = data.range.to < todayIso() ? data.range.to : todayIso();
  const dates = daysBetween(data.range.from, last);
  const od = data.orders_daily;
  const s = {
    prepaid: dailySeries(od, dates, (r) => r.prepaid),
    cod: dailySeries(od, dates, (r) => r.cod),
  };
  const chartDays = dates.map((d, i) => ({ date: d, cod: s.cod[i], prepaid: s.prepaid[i] }));
  const prepaid = data.prepaid_daily.map((r) => ({ ...r, day: fmtDate(r.date) }));
  const cod = data.cod_daily.map((r) => ({ ...r, day: fmtDate(r.date), action: r.cs_action ?? '' }));
  const [codPick, setCodPick] = useState<Pick>(null);
  const drill = useDrill(data.range.from, data.range.to);
  const [prepPick, setPrepPick] = useState<Pick>(null);

  const [codConf, setCodConf] = useState('all');
  const [prepConf, setPrepConf] = useState('all');
  // Cancelled orders are not "not processed" (they have their own Cancelled figure), unless a Cancel row was clicked.
  const keepCancelled = /cancel/i.test(codPick?.action ?? '');
  const codPicked = (data.cod_not_processed as (OrderLine & Record<string, unknown>)[]).filter(
    (r) => (keepCancelled || !/cancel/i.test(r.cs_action ?? '')) &&
      (!codPick || (r.order_date === codPick.date && (codPick.action === undefined || (r.cs_action ?? '') === codPick.action))),
  );
  const prepPicked = (data.prepaid_not_processed as (OrderLine & Record<string, unknown>)[]).filter(
    (r) => !/cancel/i.test(r.cs_action ?? '') && (!prepPick || r.order_date === prepPick.date),
  );
  const codConfRows = codPicked.filter((r) => confTest(codConf)(r.cs_action));
  const prepConfRows = prepPicked.filter((r) => confTest(prepConf)(r.cs_action));
  const codF = useListFilter(codConfRows);
  const prepF = useListFilter(prepConfRows);
  const codRows = codF.rows;
  const prepRows = prepF.rows;

  return (
    <>
      <KpiGroups layout="strip">
        {k.net_cod != null ? (() => {
          const net = k.net_cod + (k.net_prepaid ?? 0);
          const gap = k.orders - net;
          return (
            <KpiGroup
              layout="strip"
              title="Net orders"
              icon="check"
              hero
              bar
              items={[
                { label: 'Net orders', value: net, onClick: show('Net orders (cancelled and under review left out)', isNet) },
                { label: 'COD', value: k.net_cod, onClick: show('Net COD orders (cancelled and under review left out)', (o) => o.payment_type === 'COD' && isNet(o)), tone: 'cod', note: pct(k.net_cod, net) },
                { label: 'Prepaid', value: k.net_prepaid ?? 0, onClick: show('Net prepaid orders (cancelled and under review left out)', (o) => o.payment_type !== 'COD' && isNet(o)), tone: 'prepaid', note: pct(k.net_prepaid ?? 0, net) },
                { label: 'Cancelled, in review', value: gap, text: gap > 0 ? `−${fmtNum(gap)}` : '0', noBar: true, onClick: show('Left out of Net orders (cancelled or under review)', (o) => !isNet(o)) },
              ]}
            />
          );
        })() : null}
        <KpiGroup
          layout="strip"
          title="All orders"
          icon="box"
          bar
          items={[
            { label: 'Order count', value: k.orders, onClick: show('All orders', () => true) },
            { label: 'Processed', value: k.processed, onClick: show('Processed orders', (o) => o.wh_processed), tone: 'good', note: pct(k.processed, k.orders) },
            { label: 'Not processed', value: k.not_processed, onClick: show('Orders not processed, cancelled left out', (o) => !o.wh_processed && (k.cancelled == null || !isCancelled(o))), tone: 'bad', note: pct(k.not_processed, k.orders) },
            ...(k.cancelled != null ? [{ label: 'Cancelled', value: k.cancelled, onClick: show('Orders cancelled (not shipped)', (o) => !o.wh_processed && isCancelled(o)), tone: 'warn' as const, note: pct(k.cancelled, k.orders) }] : []),
          ]}
        />
        <KpiGroup
          layout="strip"
          title="Prepaid"
          icon="card"
          tone="prepaid"
          bar
          items={[
            { label: 'Prepaid orders', value: k.prepaid, onClick: show('Prepaid orders', (o) => o.payment_type === 'Prepaid') },
            { label: 'Processed', code: 'POP', value: k.pop, onClick: show('Prepaid orders processed (POP)', (o) => o.payment_type === 'Prepaid' && o.wh_processed), tone: 'good', note: pct(k.pop, k.prepaid) },
            { label: 'Not processed', code: 'PNP', value: k.pnp, onClick: show('Prepaid orders not processed (PNP)', (o) => o.payment_type === 'Prepaid' && !o.wh_processed), tone: 'bad', note: pct(k.pnp, k.prepaid) },
            { label: 'Share of all orders', value: k.prepaid, text: '', note: pct(k.prepaid, k.orders), noBar: true },
          ]}
        />
        <KpiGroup
          layout="strip"
          splitTitle="Why not processed"
          title="COD"
          icon="cash"
          tone="cod"
          bar
          items={[
            { label: 'COD orders', value: k.cod, onClick: show('COD orders', (o) => o.payment_type === 'COD'), note: `${pct(k.cod, k.orders)} of all orders` },
            { label: 'Processed', value: k.cod_processed, onClick: show('COD orders processed', (o) => o.payment_type === 'COD' && o.wh_processed), tone: 'good', note: pct(k.cod_processed, k.cod) },
            { label: 'Not processed', code: 'CODNP', value: k.codnp, onClick: show('COD orders not processed (CODNP), cancelled left out', (o) => o.payment_type === 'COD' && !o.wh_processed && (k.cod_cancelled == null || !isCancelled(o))), tone: 'bad', note: pct(k.codnp, k.cod) },
            // not processed (CODNP) split by confirmation status; not part of the bar
            ...(k.cod_np_split ? NP_SPLIT.map(([label, test, tone], i) => ({
              label, value: k.cod_np_split![i], tone, noBar: true, small: true, note: `${pct(k.cod_np_split![i], k.codnp)} of NP`,
              onClick: show(`COD orders not processed · ${label}`, (o) => o.payment_type === 'COD' && !o.wh_processed && test(o)),
            })) : []),
            // cancelled sits on the right, after the not processed split
            ...(k.cod_cancelled != null ? [{ label: 'Cancelled', value: k.cod_cancelled, onClick: show('COD orders cancelled (not shipped)', (o) => o.payment_type === 'COD' && !o.wh_processed && isCancelled(o)), tone: 'warn' as const, sep: true, note: pct(k.cod_cancelled, k.cod) }] : []),
          ]}
        />
      </KpiGroups>

      <DailyChart title="Daily orders" days={chartDays} />

      <div className="grid-2">
        <DataTable
          title="Prepaid order processed status"
          subtitle="By order date. Processed = the order is in the warehouse sheet with a status or courier."
          rows={prepaid}
          totals
          clickHint="Click a date to filter the list below, or a number to see those orders."
          onCellClick={(r, col) => {
            if (col === 'total' || col === 'processed') {
              drill.open({
                kind: 'orders',
                title: `Prepaid orders, ${fmtDate(r.date)}${col === 'processed' ? ', processed' : ''}`,
                filter: (o) => matchOrder(o, filter) && o.payment_type === 'Prepaid' && o.order_date === r.date && (col === 'total' || o.wh_processed),
              });
              return;
            }
            const next = { date: r.date };
            setPrepPick(samePick(prepPick, next) ? null : next);
            scrollTo('prepaid-np');
          }}
          selected={(r, col) => col === 'day' && prepPick?.date === r.date}
          csvName="prepaid-processed-status.csv"
          cols={[
            { key: 'day', label: 'Order date', csv: (r) => r.date },
            { key: 'total', label: 'Total prepaid orders', num: true, heat: 'blue' },
            { key: 'processed', label: 'Prepaid processed', num: true, heat: 'orange' },
          ]}
        />
        <DataTable
          title="COD order processed status"
          subtitle="By order date and the confirmation status from the latest customer call."
          rows={cod}
          totals
          groupFirst
          clickHint="Click a date or confirmation status to filter the list below, or a number to see those orders."
          onCellClick={(r, col) => {
            if (col === 'processed' && /cancel/i.test(r.action) && !r.processed) return;
            if (col === 'total' || col === 'processed') {
              drill.open({
                kind: 'orders',
                title: `COD orders, ${fmtDate(r.date)} · ${csText(r.cs_action)}${col === 'processed' ? ', processed by warehouse' : ''}`,
                filter: (o) => matchOrder(o, filter) && o.payment_type === 'COD' && o.order_date === r.date && (o.cs_action ?? '') === r.action && (col === 'total' || o.wh_processed),
              });
              return;
            }
            const next: Pick = col === 'day' ? { date: r.date } : { date: r.date, action: r.action };
            setCodPick(samePick(codPick, next) ? null : next);
            scrollTo('cod-np');
          }}
          selected={(r, col) =>
            col !== 'total' && col !== 'processed' && !!codPick && codPick.date === r.date && (col === 'day' ? codPick.action === undefined : codPick.action === r.action)
          }
          csvName="cod-processed-status.csv"
          cols={[
            { key: 'day', label: 'Order date', csv: (r) => r.date },
            { key: 'action', label: 'Confirmation status', render: (r) => <Tag value={r.cs_action} />, csv: (r) => csText(r.cs_action) },
            { key: 'total', label: 'Total COD orders', num: true, heat: 'blue' },
            {
              key: 'processed', label: 'COD processed', num: true, heat: 'orange',
              // a cancelled order is never processed, so a 0 there isn't pending work
              render: (r) => (/cancel/i.test(r.action) && !r.processed ? <span className="muted" title="Cancelled orders aren't processed">—</span> : fmtNum(r.processed)),
              csv: (r) => (/cancel/i.test(r.action) && !r.processed ? '' : r.processed),
            },
          ]}
        />
      </div>

      <div className="grid-2">
        <div id="prepaid-np" className="anchor">
        <DataTable
          title="Prepaid orders not processed"
          subtitle="Cancelled orders are left out."
          filterNote={prepPick ? <FilterNote pick={prepPick} onClear={() => setPrepPick(null)} /> : undefined}
          rows={prepRows}
          chipsBelow
          chips={<div className="np-filters"><div className="np-selects"><ConfChips rows={prepPicked} value={prepConf} onChange={setPrepConf} />{prepF.select}</div>{prepF.flags}</div>}
          rowClass={(r) => (r.wh_remark ? 'has-remark' : undefined)}
          footNote={<RemarkCount rows={prepRows} />}
          cols={orderCols(false)}
          pageSize={50}
          search
          csvName="prepaid-not-processed.csv"
          empty={prepPick || prepConf !== 'all' || prepF.active ? 'No unprocessed prepaid orders for this selection.' : 'Every prepaid order in this range is processed.'}
        />
        </div>
        <div id="cod-np" className="anchor">
        <DataTable
          title="COD orders not processed"
          subtitle={keepCancelled ? undefined : 'Cancelled orders are left out (see Cancelled on the COD card).'}
          filterNote={codPick ? <FilterNote pick={codPick} onClear={() => setCodPick(null)} /> : undefined}
          rows={codRows}
          chipsBelow
          chips={<div className="np-filters"><div className="np-selects"><ConfChips rows={codPicked} value={codConf} onChange={setCodConf} />{codF.select}</div>{codF.flags}</div>}
          rowClass={(r) => (r.wh_remark ? 'has-remark' : undefined)}
          footNote={<RemarkCount rows={codRows} />}
          cols={orderCols(true)}
          pageSize={50}
          search
          csvName="cod-not-processed.csv"
          empty={codPick || codConf !== 'all' || codF.active ? 'No unprocessed COD orders for this selection.' : 'Every COD order in this range is processed.'}
        />
        </div>
      </div>
      {drill.modal}
    </>
  );
}
