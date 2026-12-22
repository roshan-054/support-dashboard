import { AISENSY_CONFIRMED, type DashboardData, type DrillOrder, type OrderLine, type OrderCallsDay } from '../api';
import { useDrill } from '../components/Drill';
import { KpiGroup, KpiGroups } from '../components/Kpi';
import { DataTable, Tag } from '../components/Table';
import { fmtDate, pct } from '../lib';
import { OrderFlags, flagsCsv, useOrderTags, useSupportRemarks } from '../components/OrderTags';

export function Calls({ data }: { data: DashboardData }) {
  const k = data.kpis;
  const urTags = useOrderTags(data.under_review.map((r) => r.order_key));
  const urRemarks = useSupportRemarks(data.under_review.map((r) => r.order_key), data);
  const urWithRemark = data.under_review.filter((r) => urRemarks.remarks.has(r.order_key)).length;
  const orders = data.orders_daily.map((r) => ({ ...r, day: fmtDate(r.date) }));
  const calls = data.calls_daily.map((r) => ({ ...r, day: fmtDate(r.date) }));
  const status = data.call_status.map((r) => ({ ...r, day: fmtDate(r.date) }));
  const drill = useDrill(data.range.from, data.range.to);
  const extra = data.extra;
  const detailed = !!extra?.calls_by_order_date.some((r) => r.cod_called !== undefined);
  // before the database update lands, fill the basic columns from the older fields
  const byOrder = (extra?.calls_by_order_date ?? []).map((r) => ({
    ...r,
    day: fmtDate(r.date),
    prepaid: r.prepaid ?? r.orders - r.cod,
    cod_called: r.cod_called ?? r.called,
    cod_not_called: r.cod_not_called ?? r.remaining,
  })) as (OrderCallsDay & { day: string } & Record<string, unknown>)[];
  // AiSensy confirmed COD orders need no call (after the database update adds cod_aisensy)
  const hasAi = byOrder.some((r) => r.cod_aisensy !== undefined);
  // confirmed on AiSensy and no call outcome (no call, or a call-sheet row without an action)
  const aiOnly = (o: DrillOrder) => o.cs_action === AISENSY_CONFIRMED;
  const toCall = (r: Record<string, unknown>) => Number(r.cod) - Number(r.cod_aisensy ?? 0);

  return (
    <>
      <KpiGroups fit>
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
          title="Customer confirmation (latest call)"
          tone="good"
          bar
          items={[
            { label: 'Orders called', value: k.called_orders, note: `${pct(k.called_orders, k.cod)} of COD` },
            { label: 'Confirmed by CS', value: k.cs_processed, tone: 'good', note: pct(k.cs_processed, k.called_orders) },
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
          subtitle="Number of orders placed on each date."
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
          subtitle="Number of calls the support team made on each date."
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
            { key: 'calls', label: 'Calls', num: true, heat: 'blue' },
          ]}
        />
      </div>

      <DataTable
        title="Calls by order date"
        subtitle={detailed
          ? 'Orders by the date they were placed. For COD orders: how many were called, how many are left (AiSensy confirmed orders need no call), and what the latest call decided.'
          : 'Orders by the date they were placed: how many COD orders were called and how many are left. The call outcome columns appear after the next database update (within about 10 minutes).'}
        rows={byOrder}
        totals
        clickHint="Click a number to see those orders."
        empty={extra === null ? 'This card appears once Apps Script has applied the latest database update (within about 10 minutes).' : 'No orders in this range.'}
        onCellClick={(r, col) => {
          if (col === 'day' || col === 'called_pct') return;
          const titles: Record<string, string> = {
            orders: 'All orders', prepaid: 'Prepaid orders', cod: 'COD orders', cod_called: 'COD orders called', cod_not_called: 'COD orders not called yet (AiSensy confirmed left out)', cod_aisensy: 'COD orders confirmed on AiSensy, no call needed',
            cod_confirmed: 'COD orders confirmed on the call', cod_cancelled: 'COD orders cancelled on the call', cod_review: 'COD orders under review',
            cod_other: 'COD orders called, other or no status', prepaid_called: 'Prepaid orders called',
          };
          const known = ['Processed', 'Cancel', 'Under Review'];
          const test: Record<string, (o: DrillOrder) => boolean> = {
            orders: () => true,
            prepaid: (o) => o.payment_type === 'Prepaid',
            prepaid_called: (o) => o.payment_type === 'Prepaid' && o.calls > 0,
            cod: (o) => o.payment_type === 'COD',
            cod_called: (o) => o.payment_type === 'COD' && o.calls > 0 && !(hasAi && aiOnly(o)),
            cod_not_called: (o) => o.payment_type === 'COD' && o.calls === 0 && !(hasAi && aiOnly(o)),
            cod_aisensy: (o) => o.payment_type === 'COD' && aiOnly(o),
            cod_confirmed: (o) => o.payment_type === 'COD' && o.calls > 0 && o.cs_action === 'Processed',
            cod_cancelled: (o) => o.payment_type === 'COD' && o.calls > 0 && o.cs_action === 'Cancel',
            cod_review: (o) => o.payment_type === 'COD' && o.calls > 0 && o.cs_action === 'Under Review',
            cod_other: (o) => o.payment_type === 'COD' && o.calls > 0 && !known.includes(o.cs_action ?? '') && !(hasAi && aiOnly(o)),
          };
          const t = test[col];
          if (!t) return;
          drill.open({ kind: 'orders', title: `${titles[col]}, ${fmtDate(r.date)}`, filter: (o) => o.order_date === r.date && t(o) });
        }}
        csvName="calls-by-order-date.csv"
        cols={[
          { key: 'day', label: 'Order date', csv: (r) => r.date },
          { key: 'orders', label: 'Orders', num: true },
          { key: 'prepaid', label: 'Prepaid', num: true },
          { key: 'cod', label: 'COD', num: true },
          { key: 'cod_called', label: 'COD called', num: true, heat: 'orange' },
          { key: 'cod_not_called', label: 'Not called yet', num: true, heat: 'blue' },
          ...(hasAi ? [{ key: 'cod_aisensy', label: 'AiSensy confirmed', num: true }] : []),
          { key: 'called_pct', label: '% called', num: true, sum: false as const, render: (r) => (toCall(r) ? `${Math.round((Number(r.cod_called) / toCall(r)) * 100)}%` : '—'), csv: (r) => (toCall(r) ? Math.round((Number(r.cod_called) / toCall(r)) * 100) : '') },
          ...(detailed ? [
            { key: 'cod_confirmed', label: 'Confirmed', num: true },
            { key: 'cod_cancelled', label: 'Cancelled', num: true },
            { key: 'cod_review', label: 'Under review', num: true },
            { key: 'cod_other', label: 'Other / no status', num: true },
            { key: 'prepaid_called', label: 'Prepaid called', num: true },
          ] : []),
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
        rows={data.under_review.map((r) => ({ ...r, flags: flagsCsv(urTags.get(r.order_key)), cs_remark: urRemarks.remarks.get(r.order_key) ?? '' })) as (OrderLine & { flags: string; cs_remark: string } & Record<string, unknown>)[]}
        pageSize={50}
        search
        csvName="under-review.csv"
        empty="No orders under review in this range."
        footNote={urRemarks.failed ? <span className="error">Could not load the support remarks. Refresh to try again.</span>
          : urWithRemark ? <span className="remark-count"><span className="remark-dot" aria-hidden="true" />{urWithRemark} with a support remark</span> : undefined}
        cols={[
          { key: 'order_date', label: 'Order date', render: (r) => fmtDate(r.order_date), csv: (r) => r.order_date },
          { key: 'order_name', label: 'Order ID' },
          { key: 'payment_type', label: 'Type' },
          { key: 'call_attempt', label: 'Call attempt' },
          { key: 'calling_date', label: 'Calling date', render: (r) => fmtDate(r.calling_date), csv: (r) => r.calling_date },
          { key: 'call_done_by', label: 'Call done by' },
          { key: 'customer_response', label: 'Customer response' },
          { key: 'cs_remark', label: 'Support remark', width: '280px', render: (r) => (r.cs_remark ? <span className="remark remark-full">{r.cs_remark}</span> : '') },
          { key: 'flags', label: 'Shopify tags', render: (r) => <OrderFlags tags={urTags.get(r.order_key)} />, csv: (r) => r.flags },
        ]}
      />
      {drill.modal}
    </>
  );
}
