import type { DashboardData, OrderLine, OrderCallsDay } from '../api';
import { useDrill } from '../components/Drill';
import { KpiGroup, KpiGroups } from '../components/Kpi';
import { DataTable, Tag } from '../components/Table';
import { fmtDate, pct } from '../lib';

export function Calls({ data }: { data: DashboardData }) {
  const k = data.kpis;
  const orders = data.orders_daily.map((r) => ({ ...r, day: fmtDate(r.date) }));
  const calls = data.calls_daily.map((r) => ({ ...r, day: fmtDate(r.date) }));
  const status = data.call_status.map((r) => ({ ...r, day: fmtDate(r.date) }));
  const drill = useDrill(data.range.from, data.range.to);
  const extra = data.extra;
  const byOrder = (extra?.calls_by_order_date ?? []).map((r) => ({ ...r, day: fmtDate(r.date) })) as (OrderCallsDay & { day: string } & Record<string, unknown>)[];
  const aisensyReady = !!extra?.aisensy_source;

  return (
    <>
      <KpiGroups wideMiddle>
        <KpiGroup
          title="Orders"
          bar
          items={[
            { label: 'Order count', value: k.orders },
            { label: 'COD', value: k.cod, tone: 'cod', note: pct(k.cod, k.orders) },
            { label: 'Prepaid', value: k.prepaid, tone: 'prepaid', note: pct(k.prepaid, k.orders) },
          ]}
        />
        <KpiGroup
          title="CS call outcome (latest call)"
          tone="good"
          bar
          items={[
            { label: 'Orders called', value: k.called_orders, note: `${pct(k.called_orders, k.cod)} of COD` },
            { label: 'Processed', value: k.cs_processed, tone: 'good', note: pct(k.cs_processed, k.called_orders) },
            { label: 'Cancel', value: k.cs_cancel, tone: 'bad', note: pct(k.cs_cancel, k.called_orders) },
            { label: 'Under review', value: k.under_review, tone: 'warn', note: pct(k.under_review, k.called_orders) },
          ]}
        />
        <KpiGroup
          title="Calls"
          items={[
            { label: 'Calls made', value: k.calls_on_date, note: 'by calling date' },
            { label: 'Calls per day', value: Math.round(k.calls_on_date / Math.max(1, data.calls_daily.length)), note: 'average' },
          ]}
        />
      </KpiGroups>

      <div className="grid-2">
        <DataTable
          title="Daily orders count"
          rows={orders}
          totals
          clickHint="Click a number to see those orders."
          onCellClick={(r, col) => {
            if (col === 'day') return;
            const type = col === 'cod' ? 'COD' : col === 'prepaid' ? 'Prepaid' : '';
            drill.open({ kind: 'orders', title: `${type || 'All'} orders, ${fmtDate(r.date)}`, filter: (o) => o.order_date === r.date && (!type || o.payment_type === type) });
          }}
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
          clickHint="Click a number to see those calls."
          onCellClick={(r, col) => {
            if (col === 'day') return;
            drill.open({ kind: 'calls', title: `Calls on ${fmtDate(r.date)}`, filter: (c) => c.calling_date === r.date });
          }}
          csvName="daily-calls.csv"
          cols={[
            { key: 'day', label: 'Calling date', csv: (r) => r.date },
            { key: 'orders', label: 'Orders called', num: true },
            { key: 'calls', label: 'Calls', num: true, heat: 'blue' },
          ]}
        />
      </div>

      <DataTable
        title="Calls by order date"
        subtitle={aisensyReady
          ? 'COD orders per order date: AiSensy-confirmed ones need no call; of the rest, how many were called and how many are left.'
          : 'COD orders per order date: how many were called and how many are left. The AiSensy column fills in once an AiSensy sheet is added in Settings › Google Sheets.'}
        rows={byOrder}
        totals
        clickHint="Click a number to see those orders."
        empty={extra === null ? 'This card appears once Apps Script has applied the latest database update (within about 10 minutes).' : 'No orders in this range.'}
        onCellClick={(r, col) => {
          if (col === 'day') return;
          const base = (o: { order_date: string; payment_type: string }) => o.order_date === r.date && (col === 'orders' || o.payment_type === 'COD');
          const titles: Record<string, string> = { orders: 'All orders', cod: 'COD orders', aisensy: 'AiSensy-confirmed COD orders', need_call: 'COD orders that need a call', called: 'COD orders called', remaining: 'COD orders not called yet' };
          drill.open({
            kind: 'orders',
            title: `${titles[col] ?? 'Orders'}, ${fmtDate(r.date)}`,
            filter: (o) =>
              base(o) &&
              (col === 'aisensy' ? o.aisensy
                : col === 'need_call' ? !o.aisensy
                : col === 'called' ? !o.aisensy && o.calls > 0
                : col === 'remaining' ? !o.aisensy && o.calls === 0
                : true),
          });
        }}
        csvName="calls-by-order-date.csv"
        cols={[
          { key: 'day', label: 'Order date', csv: (r) => r.date },
          { key: 'orders', label: 'Orders', num: true },
          { key: 'cod', label: 'COD', num: true },
          { key: 'aisensy', label: 'AiSensy confirmed', num: true, ...(aisensyReady ? {} : { sum: false as const }), render: (r) => (aisensyReady ? r.aisensy : <span className="sub" title="Add the AiSensy sheet in Settings › Google Sheets">pending</span>) },
          { key: 'need_call', label: 'Need a call', num: true },
          { key: 'called', label: 'Called', num: true, heat: 'orange' },
          { key: 'remaining', label: 'Not called yet', num: true, heat: 'blue' },
        ]}
      />

      <DataTable
          title="Call record with status"
          rows={status}
          totals
          groupFirst
          pageSize={40}
          clickHint="Click a number to see the calls and orders behind it."
          onCellClick={(r, col) => {
            if (col !== 'calls') return;
            drill.open({
              kind: 'calls',
              title: `${r.action === '(blank)' ? 'No status' : r.action} calls, ${fmtDate(r.date)}`,
              filter: (c) => c.calling_date === r.date && c.reason === r.reason && c.action === r.action,
            });
          }}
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
      {drill.modal}
    </>
  );
}
