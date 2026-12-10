import { useState } from 'react';
import type { DashboardData, OrderLine } from '../api';
import { KpiGroup, KpiGroups } from '../components/Kpi';
import { DataTable, NOT_ATTEMPTED, Tag, type Col } from '../components/Table';
import { Icon } from '../components/Icon';
import { useDrill } from '../components/Drill';
import { dailySeries, daysBetween, fmtDate, pct, todayIso } from '../lib';
import { DailyChart } from '../components/DailyChart';

const orderCols = (withResponse: boolean): Col<OrderLine & Record<string, unknown>>[] => [
  { key: 'order_date', label: 'Order date', render: (r) => fmtDate(r.order_date), csv: (r) => r.order_date },
  { key: 'order_name', label: 'Order ID' },
  { key: 'cs_action', label: 'CS action', render: (r) => <Tag value={r.cs_action} />, csv: (r) => r.cs_action || NOT_ATTEMPTED },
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
      Showing {fmtDate(pick.date)}{pick.action !== undefined ? ` · ${pick.action || NOT_ATTEMPTED}` : ''}
      <button onClick={onClear} aria-label="Clear filter"><Icon name="x" size={12} /> Clear</button>
    </span>
  );
}

function RemarkCount({ rows }: { rows: { wh_remark?: string | null }[] }) {
  const n = rows.filter((r) => r.wh_remark).length;
  return n ? <span className="remark-count"><span className="remark-dot" aria-hidden="true" />{n} with a warehouse remark</span> : null;
}

function scrollTo(id: string) {
  requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }));
}

export function Processing({ data }: { data: DashboardData }) {
  const k = data.kpis;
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

  const codRows = (data.cod_not_processed as (OrderLine & Record<string, unknown>)[]).filter(
    (r) => !codPick || (r.order_date === codPick.date && (codPick.action === undefined || (r.cs_action ?? '') === codPick.action)),
  );
  const prepRows = (data.prepaid_not_processed as (OrderLine & Record<string, unknown>)[]).filter(
    (r) => !prepPick || r.order_date === prepPick.date,
  );

  return (
    <>
      <KpiGroups>
        <KpiGroup
          title="All orders"
          bar
          items={[
            { label: 'Order count', value: k.orders, note: `${pct(k.cod, k.orders)} COD · ${pct(k.prepaid, k.orders)} prepaid` },
            { label: 'Processed', value: k.processed, tone: 'good', note: pct(k.processed, k.orders) },
            { label: 'Not processed', value: k.not_processed, tone: 'bad', note: pct(k.not_processed, k.orders) },
          ]}
        />
        <KpiGroup
          title="Prepaid"
          tone="prepaid"
          bar
          items={[
            { label: 'Prepaid orders', value: k.prepaid },
            { label: 'Processed (POP)', value: k.pop, tone: 'good', note: pct(k.pop, k.prepaid) },
            { label: 'Not processed (PNP)', value: k.pnp, tone: 'bad', note: pct(k.pnp, k.prepaid) },
          ]}
        />
        <KpiGroup
          title="COD"
          tone="cod"
          bar
          items={[
            { label: 'COD orders', value: k.cod },
            { label: 'Processed', value: k.cod_processed, tone: 'good', note: pct(k.cod_processed, k.cod) },
            { label: 'Not processed (CODNP)', value: k.codnp, tone: 'bad', note: pct(k.codnp, k.cod) },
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
                filter: (o) => o.payment_type === 'Prepaid' && o.order_date === r.date && (col === 'total' || o.wh_processed),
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
          subtitle="By order date and the latest action from the CS call sheet."
          rows={cod}
          totals
          groupFirst
          clickHint="Click a date or CS action to filter the list below, or a number to see those orders."
          onCellClick={(r, col) => {
            if (col === 'total' || col === 'processed') {
              drill.open({
                kind: 'orders',
                title: `COD orders, ${fmtDate(r.date)} · ${r.cs_action || NOT_ATTEMPTED}${col === 'processed' ? ', processed' : ''}`,
                filter: (o) => o.payment_type === 'COD' && o.order_date === r.date && (o.cs_action ?? '') === r.action && (col === 'total' || o.wh_processed),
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
            { key: 'action', label: 'CS action', render: (r) => <Tag value={r.cs_action} />, csv: (r) => r.cs_action || NOT_ATTEMPTED },
            { key: 'total', label: 'Total COD orders', num: true, heat: 'blue' },
            { key: 'processed', label: 'COD processed', num: true, heat: 'orange' },
          ]}
        />
      </div>

      <div className="grid-2">
        <div id="prepaid-np" className="anchor">
        <DataTable
          title="Prepaid orders not processed"
          filterNote={prepPick ? <FilterNote pick={prepPick} onClear={() => setPrepPick(null)} /> : undefined}
          rows={prepRows}
          rowClass={(r) => (r.wh_remark ? 'has-remark' : undefined)}
          footNote={<RemarkCount rows={prepRows} />}
          cols={orderCols(false)}
          pageSize={50}
          search
          csvName="prepaid-not-processed.csv"
          empty={prepPick ? 'No unprocessed prepaid orders for this date.' : 'Every prepaid order in this range is processed.'}
        />
        </div>
        <div id="cod-np" className="anchor">
        <DataTable
          title="COD orders not processed"
          filterNote={codPick ? <FilterNote pick={codPick} onClear={() => setCodPick(null)} /> : undefined}
          rows={codRows}
          rowClass={(r) => (r.wh_remark ? 'has-remark' : undefined)}
          footNote={<RemarkCount rows={codRows} />}
          cols={orderCols(true)}
          pageSize={50}
          search
          csvName="cod-not-processed.csv"
          empty={codPick ? 'No unprocessed COD orders for this selection.' : 'Every COD order in this range is processed.'}
        />
        </div>
      </div>
      {drill.modal}
    </>
  );
}
