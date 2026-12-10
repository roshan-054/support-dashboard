import type { DashboardData, OrderLine } from '../api';
import { KpiGroup, KpiGroups } from '../components/Kpi';
import { DataTable, Tag, type Col } from '../components/Table';
import { dailySeries, daysBetween, fmtDate, pct, todayIso } from '../lib';
import { DailyChart } from '../components/DailyChart';

const orderCols = (withResponse: boolean): Col<OrderLine & Record<string, unknown>>[] => [
  { key: 'order_date', label: 'Order date', render: (r) => fmtDate(r.order_date), csv: (r) => r.order_date },
  { key: 'order_name', label: 'Order ID' },
  { key: 'cs_action', label: 'CS action', render: (r) => <Tag value={r.cs_action} /> },
  { key: 'call_attempt', label: 'Call attempt' },
  { key: 'call_done_by', label: 'Call done by' },
  { key: 'calling_date', label: 'Calling date', render: (r) => fmtDate(r.calling_date), csv: (r) => r.calling_date },
  ...(withResponse ? [{ key: 'customer_response', label: 'Customer response' } as Col<OrderLine & Record<string, unknown>>] : []),
  { key: 'wh_remark', label: 'Warehouse remark' },
];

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
          csvName="cod-processed-status.csv"
          cols={[
            { key: 'day', label: 'Order date', csv: (r) => r.date },
            { key: 'action', label: 'CS action', render: (r) => <Tag value={r.cs_action} /> },
            { key: 'total', label: 'Total COD orders', num: true, heat: 'blue' },
            { key: 'processed', label: 'COD processed', num: true, heat: 'orange' },
          ]}
        />
      </div>

      <div className="grid-2">
        <DataTable
          title="Prepaid orders not processed"
          rows={data.prepaid_not_processed as (OrderLine & Record<string, unknown>)[]}
          cols={orderCols(false)}
          pageSize={50}
          search
          csvName="prepaid-not-processed.csv"
          empty="Every prepaid order in this range is processed."
        />
        <DataTable
          title="COD orders not processed"
          rows={data.cod_not_processed as (OrderLine & Record<string, unknown>)[]}
          cols={orderCols(true)}
          pageSize={50}
          search
          csvName="cod-not-processed.csv"
          empty="Every COD order in this range is processed."
        />
      </div>
    </>
  );
}
