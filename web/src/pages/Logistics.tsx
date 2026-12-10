import { useState } from 'react';
import type { DashboardData, ReturnLine, ReturnsReport } from '../api';
import { DataTable } from '../components/Table';
import { Icon } from '../components/Icon';
import { Kpi, KpiRow } from '../components/Kpi';
import { fmtDate, pct } from '../lib';

/** What the returned-orders list is filtered to, picked by clicking a number in a card above it. */
type Pick = { kind: 'partner' | 'date' | 'product'; value: string; label: string } | null;

function scrollTo(id: string) {
  requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }));
}

function matches(r: ReturnLine, p: Pick) {
  if (!p) return true;
  if (p.kind === 'partner') return r.partner === p.value;
  if (p.kind === 'date') return r.return_date === p.value;
  return (r.product ?? r.sku ?? 'Unknown') === p.value;
}

export function Logistics({ data }: { data: DashboardData }) {
  const ret = data.returns;
  if (!ret || !ret.source) return <OldLogistics data={data} waiting={!ret} />;
  return <Returns data={data} ret={ret} />;
}

function Returns({ data, ret }: { data: DashboardData; ret: ReturnsReport }) {
  const [pick, setPick] = useState<Pick>(null);
  const choose = (p: NonNullable<Pick>) => {
    setPick((cur) => (cur && cur.kind === p.kind && cur.value === p.value ? null : p));
    scrollTo('returned-orders');
  };
  const k = ret.kpis;
  const processed = ret.partners.reduce((n, r) => n + r.processed, 0);
  const returned = ret.partners.reduce((n, r) => n + r.returned, 0);
  const partners = ret.partners.map((r) => ({ ...r, rto_pct: r.processed ? pct(r.returned, r.processed) : '—' }));
  const daily = ret.daily.map((r) => ({ ...r, day: fmtDate(r.date) }));
  const products = ret.products.map((r) => ({ ...r, share: pct(r.returns, k.returns) }));
  const list = ret.list.filter((r) => matches(r, pick));
  const recent = data.range.to >= (ret.last_return_date ?? '');

  return (
    <>
      <KpiRow>
        <Kpi label="Orders processed" value={processed} tone="good" note={`${ret.partners.filter((p) => p.processed).length} logistic partners, by processed date`} />
        <Kpi label="Returned so far" value={returned} tone="bad" note={`${pct(returned, processed)} RTO of the orders processed in this range`} />
        <Kpi label="Returns received" value={k.returns} tone="warn" note={`by return date · ${k.cod} COD · ${k.prepaid} prepaid ${k.returns - k.cod - k.prepaid ? ` · ${k.returns - k.cod - k.prepaid} not in Shopify` : ''}`} />
        <Kpi label="Damaged or wrong" value={k.damaged + k.wrong} tone="neutral" note={`${k.damaged} damaged · ${k.wrong} wrong return · ${k.lost} lost`} />
      </KpiRow>
      {recent ? (
        <p className="sub note-line">
          Parcels take about {k.avg_days != null ? Math.round(k.avg_days) : 'three to four weeks'}{k.avg_days != null ? ' days' : ''} on average to come back, so the RTO % of recent days keeps rising
          as returns arrive. The returns sheet runs to {fmtDate(ret.last_return_date)}. For a settled RTO %, pick Last month or Last 90 days.
        </p>
      ) : null}

      <div className="grid-2">
        <DataTable
          title="Logistic partner record"
          subtitle="Orders processed in this range (by processed date), how many have come back so far, and returns received in this range (by return date)."
          rows={partners}
          totals
          clickHint="Click a partner to see its returned orders."
          onCellClick={(r) => choose({ kind: 'partner', value: r.partner, label: r.partner })}
          selected={(r, col) => col === 'partner' && pick?.kind === 'partner' && pick.value === r.partner}
          csvName="logistic-partners.csv"
          cols={[
            { key: 'partner', label: 'Logistic partner' },
            { key: 'processed', label: 'Orders processed', num: true, heat: 'orange' },
            { key: 'returned', label: 'Returned so far', num: true },
            { key: 'rto_pct', label: 'RTO %', num: true, sum: false, render: (r) => r.rto_pct },
            { key: 'returns_in_range', label: 'Returns received', num: true, heat: 'blue' },
          ]}
          footNote={k.returns - k.matched > 0 ? <span className="sub">"Unknown" = returns whose order ID is blank or not in the warehouse sheet.</span> : undefined}
        />
        <DataTable
          title="Returned products"
          subtitle="Returns received in this range, by product."
          rows={products}
          totals
          pageSize={10}
          clickHint="Click a product to see its returned orders."
          onCellClick={(r) => choose({ kind: 'product', value: r.product, label: r.product })}
          selected={(r, col) => col === 'product' && pick?.kind === 'product' && pick.value === r.product}
          csvName="returned-products.csv"
          cols={[
            { key: 'product', label: 'Product' },
            { key: 'sku', label: 'SKU' },
            { key: 'returns', label: 'Returns', num: true, heat: 'blue' },
            { key: 'units', label: 'Units', num: true },
            { key: 'share', label: 'Share', num: true, sum: false, render: (r) => r.share },
          ]}
        />
      </div>

      <DataTable
        title="Returns by return date"
        subtitle="Parcels received back at the warehouse each day, split by payment type and condition."
        rows={daily}
        totals
        clickHint="Click a date to see the orders."
        onCellClick={(r) => choose({ kind: 'date', value: r.date, label: fmtDate(r.date) })}
        selected={(r, col) => col === 'day' && pick?.kind === 'date' && pick.value === r.date}
        empty="No returns received in this range."
        csvName="returns-by-date.csv"
        cols={[
          { key: 'day', label: 'Return date', csv: (r) => r.date },
          { key: 'returns', label: 'Returns', num: true, heat: 'blue' },
          { key: 'cod', label: 'COD', num: true },
          { key: 'prepaid', label: 'Prepaid', num: true },
          { key: 'received', label: 'Received OK', num: true },
          { key: 'wrong', label: 'Wrong return', num: true },
          { key: 'damaged', label: 'Damaged', num: true },
          { key: 'lost', label: 'Lost / not delivered', num: true },
        ]}
      />

      <div id="returned-orders">
        <DataTable
          title="Returned orders"
          subtitle="Every return received in this range, newest first, with its courier and order details."
          rows={list as (ReturnLine & Record<string, unknown>)[]}
          search
          pageSize={50}
          rowClass={(r) => (r.remark || /wrong|damage|lost/i.test(`${r.return_status ?? ''} ${r.damage === 'Yes' ? 'damage' : ''}`) ? 'has-remark' : undefined)}
          filterNote={pick ? (
            <span className="filter-note">
              Showing {pick.label}
              <button onClick={() => setPick(null)} aria-label="Clear filter"><Icon name="x" size={12} /> Clear</button>
            </span>
          ) : undefined}
          empty={pick ? 'No returns for this selection.' : 'No returns received in this range.'}
          csvName="returned-orders.csv"
          cols={[
            { key: 'return_date', label: 'Return date', render: (r) => fmtDate(r.return_date) },
            { key: 'order_id', label: 'Order ID' },
            { key: 'order_date', label: 'Order date', render: (r) => fmtDate(r.order_date) },
            { key: 'partner', label: 'Courier' },
            { key: 'payment_type', label: 'Payment', render: (r) => r.payment_type ?? '—' },
            { key: 'product', label: 'Product', render: (r) => r.product ?? r.sku ?? '—', csv: (r) => r.product ?? r.sku },
            { key: 'qty', label: 'Qty', num: true },
            { key: 'tracking_id', label: 'Tracking ID' },
            { key: 'return_status', label: 'Return status' },
            { key: 'damage', label: 'Damaged' },
            { key: 'remark', label: 'Remark', remark: true },
          ]}
        />
      </div>
    </>
  );
}

/** Before the returns sheet is added (or before the database update lands): the RTO Calls tab as before. */
function OldLogistics({ data, waiting }: { data: DashboardData; waiting: boolean }) {
  const rows = data.logistics.map((r) => ({ ...r, rto_pct: pct(r.rto, r.processed) }));
  const processed = data.logistics.reduce((n, r) => n + r.processed, 0);
  const rto = data.logistics.reduce((n, r) => n + r.rto, 0);
  return (
    <div className="narrow">
      <p className="sub note-line">
        {waiting
          ? 'The returns analysis appears once Apps Script has applied the latest database update (within about 10 minutes).'
          : 'Add the returns sheet in Settings › Google Sheets › More sheets (name it "Returns", tab D2C) to see RTO by courier and the returned orders.'}
      </p>
      <KpiRow>
        <Kpi label="Orders processed" value={processed} tone="good" note={`${data.logistics.length} logistic partners`} />
        <Kpi label="RTO" value={rto} tone="bad" note={`${pct(rto, processed)} of processed`} />
      </KpiRow>
      <DataTable
        title="Logistic partner record"
        subtitle="Orders the warehouse processed in this range (by processed date). RTO = order is on the RTO Calls tab with an RTO status."
        rows={rows}
        totals
        csvName="logistic-partners.csv"
        cols={[
          { key: 'partner', label: 'Logistic partner' },
          { key: 'processed', label: 'Orders processed', num: true, heat: 'orange' },
          { key: 'rto', label: 'RTO', num: true, heat: 'blue' },
          { key: 'rto_pct', label: 'RTO %', num: true, sum: false, render: (r) => r.rto_pct },
        ]}
      />
    </div>
  );
}
