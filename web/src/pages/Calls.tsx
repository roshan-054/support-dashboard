import type { DashboardData, OrderLine } from '../api';
import { Kpi, KpiRow } from '../components/Kpi';
import { DataTable, Tag } from '../components/Table';
import { dailySeries, daysBetween, fmtDate, pct, todayIso } from '../lib';

export function Calls({ data }: { data: DashboardData }) {
  const k = data.kpis;
  const last = data.range.to < todayIso() ? data.range.to : todayIso();
  const dates = daysBetween(data.range.from, last);
  const byAction = (a: string) => dailySeries(data.cod_daily, dates, (r) => (r.cs_action === a ? r.total : 0));
  const orders = data.orders_daily.map((r) => ({ ...r, day: fmtDate(r.date) }));
  const calls = data.calls_daily.map((r) => ({ ...r, day: fmtDate(r.date) }));
  const status = data.call_status.map((r) => ({ ...r, day: fmtDate(r.date) }));

  return (
    <>
      <KpiRow>
        <Kpi label="Order count" value={k.orders} series={dailySeries(data.orders_daily, dates, (r) => r.total)} />
        <Kpi label="COD orders" value={k.cod} tone="cod" series={dailySeries(data.orders_daily, dates, (r) => r.cod)} />
        <Kpi label="Prepaid orders" value={k.prepaid} tone="prepaid" series={dailySeries(data.orders_daily, dates, (r) => r.prepaid)} />
        <Kpi label="Calls made" value={k.calls_on_date} series={dailySeries(data.calls_daily, dates, (r) => r.calls)} note="by calling date" />
      </KpiRow>
      <KpiRow>
        <Kpi label="Order processed (CS)" value={k.cs_processed} tone="good" series={byAction('Processed')} note={`${pct(k.cs_processed, k.cod)} of COD`} />
        <Kpi label="Order cancel (CS)" value={k.cs_cancel} tone="bad" series={byAction('Cancel')} note={`${pct(k.cs_cancel, k.cod)} of COD`} />
        <Kpi label="Under review" value={k.under_review} tone="warn" series={byAction('Under Review')} note={`${pct(k.under_review, k.cod)} of COD`} />
        <Kpi label="Orders called" value={k.called_orders} note={`${pct(k.called_orders, k.cod)} of COD · by order date`} />
      </KpiRow>

      <div className="grid-2">
        <DataTable
          title="Daily orders count"
          rows={orders}
          totals
          csvName="daily-orders.csv"
          cols={[
            { key: 'day', label: 'Order date', csv: (r) => r.date },
            { key: 'cod', label: 'COD', num: true },
            { key: 'prepaid', label: 'Prepaid', num: true },
            { key: 'total', label: 'Orders', num: true, heat: 'blue' },
          ]}
        />
        <DataTable
          title="Daily calls by calling date"
          rows={calls}
          totals
          csvName="daily-calls.csv"
          cols={[
            { key: 'day', label: 'Calling date', csv: (r) => r.date },
            { key: 'orders', label: 'Orders called', num: true },
            { key: 'calls', label: 'Calls', num: true, heat: 'blue' },
          ]}
        />
      </div>

      <DataTable
          title="Call record with status"
          rows={status}
          totals
          groupFirst
          pageSize={40}
          csvName="call-status.csv"
          cols={[
            { key: 'day', label: 'Calling date', csv: (r) => r.date },
            { key: 'reason', label: 'Reason to call' },
            { key: 'action', label: 'Call status', render: (r) => <Tag value={r.action === '(blank)' ? null : r.action} /> },
            { key: 'calls', label: 'Calls', num: true, heat: 'blue' },
          ]}
        />

      <DataTable
        title="Under review orders"
        subtitle="Orders in this range whose latest call says Under Review."
        rows={data.under_review as (OrderLine & Record<string, unknown>)[]}
        pageSize={50}
        search
        csvName="under-review.csv"
        empty="No orders under review in this range."
        cols={[
          { key: 'order_date', label: 'Order date', render: (r) => fmtDate(r.order_date), csv: (r) => r.order_date },
          { key: 'order_name', label: 'Order ID' },
          { key: 'payment_type', label: 'Type' },
          { key: 'call_attempt', label: 'Call attempt' },
          { key: 'calling_date', label: 'Calling date', render: (r) => fmtDate(r.calling_date), csv: (r) => r.calling_date },
          { key: 'call_done_by', label: 'Call done by' },
          { key: 'customer_response', label: 'Customer response' },
        ]}
      />
    </>
  );
}
