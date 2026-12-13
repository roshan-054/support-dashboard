import { useEffect, useMemo, useState } from 'react';
import { db, type DashboardData } from '../api';
import { KpiGroup, KpiGroups } from '../components/Kpi';
import { DataTable, type Col } from '../components/Table';
import { OrderLink, openOrder } from '../components/OrderPop';
import { fmtDate, fmtNum, fmtPhone, pct } from '../lib';

type Customer = {
  phone10: string; name: string | null; place: string | null; last_key: string; orders: number; returns: number; cancelled: number;
  orders_range: number; first_date: string; last_date: string;
  spend?: number; spend_range?: number; returns_range?: number; return_pct?: number;
};
type Coupon = { code: string; uses: number; customers: number; revenue: number; cod: number; returned: number; cancelled: number };
type CouponOrder = {
  order_key: string; order_name: string; order_date: string; name: string | null; phone10: string | null; place: string | null;
  codes: string[]; total: number | null; payment_type: string; returned: boolean; cancelled: boolean;
  customer_orders: number; customer_returns: number;
};
type Report = {
  coupons_ready: boolean;
  summary: {
    customers_range: number; repeat_range: number; new_range: number; customers_all: number; repeat_all: number;
    coupon_orders: number; coupon_customers: number; coupon_codes: number;
    suspicious_all: number; suspicious_range: number; suspicious_returns_range: number;
  };
  repeat: Customer[]; coupons: Coupon[]; coupon_orders: CouponOrder[]; suspicious: Customer[];
};
type R<T> = T & Record<string, unknown>;

const money = (n: number | null | undefined) => (n == null ? '' : `₹${fmtNum(Math.round(n))}`);
const phone = (p: string | null) => fmtPhone(p)?.text ?? '';
const place = (p: string | null) => (p ?? '').replace(/^,\s*/, '').trim();

function Who({ name, phone10, orderKey }: { name: string | null; phone10: string | null; orderKey: string }) {
  return (
    <button className="cd-oid cu-who" onClick={(e) => { e.stopPropagation(); openOrder(orderKey); }} title="View customer and order details">
      {name || phone(phone10) || 'Customer'}
    </button>
  );
}

const outcome = (o: CouponOrder) => (o.returned ? <span className="tag tag-bad">Returned</span> : o.cancelled ? <span className="tag tag-warn">Cancelled</span> : '');

export function Customers({ data }: { data: DashboardData }) {
  const { from, to } = data.range;
  const [rep, setRep] = useState<Report | null>(null);
  const [err, setErr] = useState('');
  const [code, setCode] = useState<string | null>(null);
  const [susRange, setSusRange] = useState(false);

  useEffect(() => {
    let alive = true;
    setErr('');
    db().rpc('customers_report', { p_from: from, p_to: to }).then(({ data: d, error }) => {
      if (!alive) return;
      if (error) setErr(/customers_report/.test(error.message) ? 'This page appears once Apps Script has applied the latest database update (within a few minutes).' : error.message);
      else setRep(d as Report);
    });
    return () => { alive = false; };
  }, [from, to, data]);

  const couponOrders = useMemo(() => (rep?.coupon_orders ?? []).filter((o) => !code || o.codes.includes(code)), [rep, code]);
  const suspicious = useMemo(() => (rep?.suspicious ?? []).filter((c) => !susRange || c.orders_range > 0), [rep, susRange]);

  if (err) return <p className="sub">{err}</p>;
  if (!rep) {
    return <div className="skeleton" aria-label="Loading"><div className="sk sk-row" /><div className="sk sk-row" /><div className="sk sk-big" /></div>;
  }
  const s = rep.summary;

  const repeatCols: Col<R<Customer>>[] = [
    { key: 'name', label: 'Customer', render: (r) => <Who name={r.name} phone10={r.phone10} orderKey={r.last_key} />, csv: (r) => r.name ?? '' },
    { key: 'phone10', label: 'Phone', render: (r) => phone(r.phone10), csv: (r) => r.phone10 },
    { key: 'place', label: 'City', render: (r) => place(r.place), csv: (r) => place(r.place) },
    { key: 'orders_range', label: 'Orders (this period)', num: true, heat: 'blue' },
    { key: 'orders', label: 'Orders (lifetime)', num: true },
    { key: 'returns', label: 'Returns', num: true },
    { key: 'spend', label: 'Spent (lifetime)', num: true, render: (r) => money(r.spend), csv: (r) => r.spend },
    { key: 'first_date', label: 'First order', render: (r) => fmtDate(r.first_date), csv: (r) => r.first_date, sum: false },
    { key: 'last_date', label: 'Last order', render: (r) => fmtDate(r.last_date), csv: (r) => r.last_date, sum: false },
  ];
  const couponCols: Col<R<Coupon>>[] = [
    { key: 'code', label: 'Coupon code', render: (r) => <b>{r.code}</b>, csv: (r) => r.code, width: '130px' },
    { key: 'uses', label: 'Used', num: true, heat: 'blue' },
    { key: 'customers', label: 'Customers', num: true },
    { key: 'revenue', label: 'Value', num: true, render: (r) => money(r.revenue), csv: (r) => r.revenue },
    { key: 'returned', label: 'Returned', num: true },
  ];
  const couponOrderCols: Col<R<CouponOrder>>[] = [
    { key: 'order_date', label: 'Order date', render: (r) => fmtDate(r.order_date), csv: (r) => r.order_date },
    { key: 'order_name', label: 'Order ID', render: (r) => <OrderLink orderKey={r.order_key} name={r.order_name} />, csv: (r) => r.order_name },
    { key: 'codes', label: 'Coupon', render: (r) => r.codes.join(', '), csv: (r) => r.codes.join(', ') },
    { key: 'name', label: 'Customer', csv: (r) => r.name ?? '' },
    { key: 'phone10', label: 'Phone', render: (r) => phone(r.phone10), csv: (r) => r.phone10 ?? '' },
    { key: 'place', label: 'City', render: (r) => place(r.place), csv: (r) => place(r.place) },
    { key: 'payment_type', label: 'Type' },
    { key: 'total', label: 'Order value', num: true, render: (r) => money(r.total), csv: (r) => r.total },
    { key: 'customer_orders', label: 'Customer orders', num: true, sum: false },
    { key: 'returned', label: 'Status', render: outcome, csv: (r) => (r.returned ? 'Returned' : r.cancelled ? 'Cancelled' : ''), sum: false },
  ];
  const susCols: Col<R<Customer>>[] = [
    { key: 'name', label: 'Customer', render: (r) => <Who name={r.name} phone10={r.phone10} orderKey={r.last_key} />, csv: (r) => r.name ?? '' },
    { key: 'phone10', label: 'Phone', render: (r) => phone(r.phone10), csv: (r) => r.phone10 },
    { key: 'place', label: 'City', render: (r) => place(r.place), csv: (r) => place(r.place) },
    { key: 'orders', label: 'Orders (lifetime)', num: true },
    { key: 'returns', label: 'Returns (lifetime)', num: true, heat: 'orange' },
    { key: 'return_pct', label: 'Return %', num: true, render: (r) => `${r.return_pct ?? 0}%`, csv: (r) => r.return_pct, sum: false },
    { key: 'orders_range', label: 'Orders (this period)', num: true },
    { key: 'returns_range', label: 'Returns (this period)', num: true },
    { key: 'last_date', label: 'Last order', render: (r) => fmtDate(r.last_date), csv: (r) => r.last_date, sum: false },
  ];

  return (
    <>
      <KpiGroups fit>
        <KpiGroup
          title="Customers (this period)"
          items={[
            { label: 'Customers', value: s.customers_range },
            { label: 'New', value: s.new_range, tone: 'prepaid', note: pct(s.new_range, s.customers_range) },
            { label: 'Repeat', value: s.repeat_range, tone: 'good', note: pct(s.repeat_range, s.customers_range) },
          ]}
        />
        <KpiGroup
          title="Coupons (this period)"
          tone="warn"
          items={[
            { label: 'Orders with a coupon', value: s.coupon_orders },
            { label: 'Customers', value: s.coupon_customers },
            { label: 'Codes used', value: s.coupon_codes },
          ]}
        />
        <KpiGroup
          title="Suspicious customers"
          tone="bad"
          items={[
            { label: 'Lifetime', value: s.suspicious_all, note: `of ${fmtNum(s.customers_all)} customers` },
            { label: 'Ordered this period', value: s.suspicious_range, tone: 'bad', note: pct(s.suspicious_range, s.suspicious_all) },
            { label: 'Returns this period', value: s.suspicious_returns_range, tone: 'warn' },
          ]}
        />
      </KpiGroups>

      {!rep.coupons_ready ? <p className="cp-note">Coupon codes are being read from Shopify for all past orders. This first load takes a few sync runs, then the coupon cards fill in.</p> : null}

      <div className="grid-2 cu-coupons">
        <DataTable
          title="Coupon codes"
          subtitle="Each code used on orders placed in this period: how many times, by how many customers."
          rows={rep.coupons as R<Coupon>[]}
          cols={couponCols}
          totals
          csvName={`coupons-${from}-to-${to}.csv`}
          clickHint="Click a code to see its orders below."
          onCellClick={(r) => setCode((c) => (c === r.code ? null : r.code))}
          selected={(r) => r.code === code}
          empty={rep.coupons_ready ? 'No coupon codes used in this period.' : 'Coupon codes are still loading from Shopify.'}
        />
        <DataTable
          title="Orders with a coupon"
          subtitle={code ? undefined : 'Every order in this period that used a coupon code. Click an order ID for the customer and order details.'}
          filterNote={code ? <span className="filter-note">Showing {code} <button onClick={() => setCode(null)} aria-label="Clear filter">Clear</button></span> : undefined}
          rows={couponOrders as R<CouponOrder>[]}
          cols={couponOrderCols}
          search
          pageSize={50}
          csvName={`coupon-orders-${from}-to-${to}.csv`}
          resetPageOn={code ?? ''}
          empty={rep.coupons_ready ? 'No orders with a coupon in this period.' : 'Coupon codes are still loading from Shopify.'}
        />
      </div>

      <DataTable
        title="Repeat customers"
        subtitle="Customers (same mobile number) who ordered in this period and have 2 or more orders in total. Click a name for their details and order history."
        rows={rep.repeat as R<Customer>[]}
        cols={repeatCols}
        search
        pageSize={50}
        csvName={`repeat-customers-${from}-to-${to}.csv`}
        empty="No repeat customers in this period."
      />

      <DataTable
        title="Suspicious customers (keep returning)"
        subtitle="From all order history: 2 or more returns, or 2 or more orders with a return. The period columns compare with the dates picked above."
        chips={
          <>
            <button className={`chip${!susRange ? ' on' : ''}`} onClick={() => setSusRange(false)}>Lifetime ({fmtNum(rep.suspicious.length)})</button>
            <button className={`chip${susRange ? ' on' : ''}`} onClick={() => setSusRange(true)}>Ordered this period ({fmtNum(s.suspicious_range)})</button>
          </>
        }
        rows={suspicious as R<Customer>[]}
        cols={susCols}
        search
        pageSize={50}
        csvName={`suspicious-customers-${from}-to-${to}.csv`}
        resetPageOn={String(susRange)}
        empty="No customers match."
      />
    </>
  );
}
