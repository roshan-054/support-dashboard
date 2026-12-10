import type { DashboardData, OrderLine } from '../api';
import { Kpi, KpiRow } from '../components/Kpi';
import { DataTable, Tag, type Col } from '../components/Table';
import { fmtDate, pct } from '../lib';

const orderCols = (withResponse: boolean): Col<OrderLine & Record<string, unknown>>[] => [
  { key: 'order_date', label: 'Order date', render: (r) => fmtDate(r.order_date), csv: (r) => r.order_date, width: '110px' },
  { key: 'order_name', label: 'Order ID', width: '110px' },
  { key: 'cs_action', label: 'CS action', render: (r) => <Tag value={r.cs_action} /> },
  { key: 'call_attempt', label: 'Call attempt' },
  { key: 'call_done_by', label: 'Call done by' },
  { key: 'calling_date', label: 'Calling date', render: (r) => fmtDate(r.calling_date), csv: (r) => r.calling_date },
  ...(withResponse ? [{ key: 'customer_response', label: 'Customer response' } as Col<OrderLine & Record<string, unknown>>] : []),
  { key: 'wh_remark', label: 'Warehouse remark' },
];

export function Processing({ data }: { data: DashboardData }) {
  const k = data.kpis;
  const prepaid = data.prepaid_daily.map((r) => ({ ...r, day: fmtDate(r.date) }));
  const cod = data.cod_daily.map((r) => ({ ...r, day: fmtDate(r.date), action: r.cs_action ?? '' }));

  return (
    <>
      <KpiRow>
        <Kpi label="Order count" value={k.orders} />
        <Kpi label="Total processed" value={k.processed} tone="muted" hint={pct(k.processed, k.orders) + ' of orders'} />
        <Kpi label="Not processed" value={k.not_processed} tone="muted" />
        <Kpi label="Prepaid orders" value={k.prepaid} tone="prepaid" />
        <Kpi label="Prepaid processed" value={k.pop} tone="prepaid" hint="POP" />
        <Kpi label="Prepaid not processed" value={k.pnp} tone="prepaid" hint="PNP" />
        <Kpi label="COD orders" value={k.cod} tone="cod" />
        <Kpi label="COD processed" value={k.cod_processed} tone="cod" />
        <Kpi label="COD not processed" value={k.codnp} tone="cod" hint="CODNP" />
      </KpiRow>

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
