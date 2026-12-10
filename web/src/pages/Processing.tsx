import type { DashboardData, OrderLine } from '../api';
import { Kpi, KpiRow } from '../components/Kpi';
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
    orders: dailySeries(od, dates, (r) => r.total),
    prepaid: dailySeries(od, dates, (r) => r.prepaid),
    cod: dailySeries(od, dates, (r) => r.cod),
    pop: dailySeries(data.prepaid_daily, dates, (r) => r.processed),
    pnp: dailySeries(data.prepaid_daily, dates, (r) => r.total - r.processed),
    codp: dailySeries(data.cod_daily, dates, (r) => r.processed),
    codnp: dailySeries(data.cod_daily, dates, (r) => r.total - r.processed),
  };
  const sum = (a: number[], b: number[]) => a.map((v, i) => v + b[i]);
  const chartDays = dates.map((d, i) => ({ date: d, cod: s.cod[i], prepaid: s.prepaid[i] }));
  const prepaid = data.prepaid_daily.map((r) => ({ ...r, day: fmtDate(r.date) }));
  const cod = data.cod_daily.map((r) => ({ ...r, day: fmtDate(r.date), action: r.cs_action ?? '' }));

  return (
    <>
      <KpiRow>
        <Kpi label="Order count" value={k.orders} series={s.orders} note={`${pct(k.cod, k.orders)} COD · ${pct(k.prepaid, k.orders)} prepaid`} />
        <Kpi label="Total processed" value={k.processed} tone="good" series={sum(s.pop, s.codp)} note={`${pct(k.processed, k.orders)} of orders`} />
        <Kpi label="Not processed" value={k.not_processed} tone="bad" series={sum(s.pnp, s.codnp)} note={`${pct(k.not_processed, k.orders)} of orders`} />
      </KpiRow>
      <KpiRow>
        <Kpi label="Prepaid orders" value={k.prepaid} tone="prepaid" series={s.prepaid} />
        <Kpi label="Prepaid processed (POP)" value={k.pop} tone="prepaid" series={s.pop} note={`${pct(k.pop, k.prepaid)} of prepaid`} />
        <Kpi label="Prepaid not processed (PNP)" value={k.pnp} tone="prepaid" series={s.pnp} note={`${pct(k.pnp, k.prepaid)} of prepaid`} />
        <Kpi label="COD orders" value={k.cod} tone="cod" series={s.cod} />
        <Kpi label="COD processed" value={k.cod_processed} tone="cod" series={s.codp} note={`${pct(k.cod_processed, k.cod)} of COD`} />
        <Kpi label="COD not processed (CODNP)" value={k.codnp} tone="cod" series={s.codnp} note={`${pct(k.codnp, k.cod)} of COD`} />
      </KpiRow>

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
