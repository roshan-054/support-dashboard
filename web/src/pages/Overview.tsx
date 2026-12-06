import DailyChart from '../components/DailyChart';
import Progress from '../components/Progress';
import { ActionForm, ago, DownloadButton, Loading, n, pct, RangeFilter, rs, useCan, useData, useParams, type Range } from '../lib';

type Summary = {
  kpis: Record<string, number>;
  daily: { day: string; cod: number; prepaid: number; packed: number; remaining: number }[];
  stages: { stage: string; n: number }[];
  agents: { agent: string; calls: number; orders: number; confirmed: number; cancelled: number; under_review: number }[];
  packers: { packed_by: string; packed: number }[];
  couriers: { courier: string; n: number; cod: number }[];
  hold_reasons: { reason: string; n: number }[];
  states: { state: string; n: number; cod: number; cancelled: number }[];
  products: { product: string; qty: number; orders: number }[];
};

export default function Overview() {
  const can = useCan();
  const [params] = useParams();
  const { data, error, loading, reload } = useData<{ range: Range; summary: Summary; dataAt?: string }>('overview', { params }, 60);
  if (!data) return <><h1>Overview</h1><Loading error={error} loading={loading} /></>;
  const { range: r, summary: s } = data;
  const k = s.kpis;
  const codRemaining = k.cod_not_called + k.cod_under_review;

  return (
    <>
      <h1>Overview</h1>
      <div className="sub" style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <span>{r.from === r.to ? r.from : `${r.from} to ${r.to}`} · data from your sheets {ago(data.dataAt)}, refreshed every 10 minutes</span>
        <ActionForm action="refreshData" onDone={reload}><button type="submit" className="ghost">Refresh now</button></ActionForm>
      </div>
      <RangeFilter r={r}>{can('export') && <DownloadButton action="exportOverview" body={{ params }} label="Download report (CSV)" />}</RangeFilter>
      {error && <div className="err">{error}</div>}

      <div className="grid kpis">
        <div className="card kpi"><div className="label">Total orders</div><div className="value">{n(k.total_orders)}</div><div className="note">{rs(k.total_value)}</div></div>
        <div className="card kpi"><div className="label"><span className="dot" style={{ background: 'var(--cod)' }} />COD</div><div className="value">{n(k.cod)}</div><div className="note">{pct(k.cod, k.total_orders)} · {rs(k.cod_value)}</div></div>
        <div className="card kpi"><div className="label"><span className="dot" style={{ background: 'var(--prepaid)' }} />Prepaid</div><div className="value">{n(k.prepaid)}</div><div className="note">{pct(k.prepaid, k.total_orders)} · {rs(k.prepaid_value)}</div></div>
        <div className="card kpi"><div className="label">Packed</div><div className="value">{n(k.packed)}</div><div className="note">{pct(k.packed, k.total_orders - k.cancelled)} of live orders</div></div>
        <div className="card kpi"><div className="label">COD to call</div><div className="value">{n(codRemaining)}</div><div className="note">{n(k.cod_not_called)} not called · {n(k.cod_under_review)} under review</div></div>
        <div className="card kpi"><div className="label">Ready to pack</div><div className="value">{n(k.ready_to_pack)}</div><div className="note">{n(k.on_hold)} on hold</div></div>
        <div className="card kpi"><div className="label">Cancelled</div><div className="value">{n(k.cancelled)}</div><div className="note">{pct(k.cancelled, k.total_orders)} of orders</div></div>
      </div>

      <div className="grid two">
        <div className="card">
          <h2>COD orders: calling progress</h2>
          <Progress total={k.cod} segs={[
            { label: 'Confirmed', n: k.cod_confirmed, color: 'var(--good)' },
            { label: 'Under Review', n: k.cod_under_review, color: 'var(--warn)' },
            { label: 'Not called yet', n: k.cod_not_called, color: 'var(--accent)' },
            { label: 'Cancelled', n: k.cod_cancelled, color: 'var(--muted)' },
          ]} />
          <p className="sub" style={{ marginTop: 10 }}>Confirmation rate: <b>{pct(k.cod_confirmed, k.cod_confirmed + k.cod_cancelled)}</b> of COD orders that got an answer.</p>
        </div>
        <div className="card">
          <h2>Warehouse progress</h2>
          <Progress total={0} segs={[
            { label: 'Packed', n: k.packed, color: 'var(--good)' },
            { label: 'Ready to pack', n: k.ready_to_pack, color: 'var(--accent)' },
            { label: 'On hold', n: k.on_hold, color: 'var(--bad)' },
          ]} />
          <p className="sub" style={{ marginTop: 10 }}>Packed: {n(k.packed_cod)} COD · {n(k.packed_prepaid)} prepaid.</p>
        </div>
      </div>

      <div className="card" style={{ marginBottom: 12 }}>
        <h2>Orders per day</h2>
        <DailyChart data={s.daily} />
      </div>

      <div className="grid two">
        <div className="card scroll">
          <h2>Calls by executive</h2>
          <table>
            <thead><tr><th>Executive</th><th className="n">Calls</th><th className="n">Orders</th><th className="n">Confirmed</th><th className="n">Cancelled</th><th className="n">Review</th><th className="n">Confirm %</th></tr></thead>
            <tbody>{s.agents.map((a) => (
              <tr key={a.agent}><td>{a.agent}</td><td className="n">{n(a.calls)}</td><td className="n">{n(a.orders)}</td><td className="n">{n(a.confirmed)}</td><td className="n">{n(a.cancelled)}</td><td className="n">{n(a.under_review)}</td><td className="n">{pct(a.confirmed, a.confirmed + a.cancelled)}</td></tr>
            ))}</tbody>
          </table>
        </div>
        <div className="card scroll">
          <h2>Packed by courier</h2>
          <table>
            <thead><tr><th>Courier</th><th className="n">Orders</th><th className="n">COD</th><th className="n">Share</th></tr></thead>
            <tbody>{s.couriers.map((c) => (
              <tr key={c.courier}><td>{c.courier}</td><td className="n">{n(c.n)}</td><td className="n">{n(c.cod)}</td><td className="n">{pct(c.n, k.packed)}</td></tr>
            ))}</tbody>
          </table>
        </div>
        <div className="card scroll">
          <h2>On hold: reasons</h2>
          {s.hold_reasons.length ? (
            <table><thead><tr><th>Reason</th><th className="n">Orders</th></tr></thead>
              <tbody>{s.hold_reasons.map((h) => <tr key={h.reason}><td>{h.reason}</td><td className="n">{n(h.n)}</td></tr>)}</tbody></table>
          ) : <p className="sub">Nothing on hold.</p>}
          <h2 style={{ marginTop: 16 }}>Packed by person</h2>
          <table><thead><tr><th>Packer</th><th className="n">Orders</th></tr></thead>
            <tbody>{s.packers.map((p) => <tr key={p.packed_by}><td>{p.packed_by}</td><td className="n">{n(p.packed)}</td></tr>)}</tbody></table>
        </div>
        <div className="card scroll">
          <h2>Top states</h2>
          <table>
            <thead><tr><th>State</th><th className="n">Orders</th><th className="n">COD %</th><th className="n">Cancelled</th></tr></thead>
            <tbody>{s.states.map((x) => (
              <tr key={x.state}><td>{x.state}</td><td className="n">{n(x.n)}</td><td className="n">{pct(x.cod, x.n)}</td><td className="n">{n(x.cancelled)}</td></tr>
            ))}</tbody>
          </table>
        </div>
        <div className="card scroll">
          <h2>Top products</h2>
          <table>
            <thead><tr><th>Product</th><th className="n">Qty</th><th className="n">Orders</th></tr></thead>
            <tbody>{s.products.map((p) => <tr key={p.product}><td>{p.product}</td><td className="n">{n(p.qty)}</td><td className="n">{n(p.orders)}</td></tr>)}</tbody>
          </table>
        </div>
      </div>
    </>
  );
}
