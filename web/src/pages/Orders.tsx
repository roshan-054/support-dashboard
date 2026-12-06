import { Link } from 'react-router-dom';
import Tag from '../components/Tag';
import { Loading, orderLink, useData, useParams } from '../lib';

/* eslint-disable @typescript-eslint/no-explicit-any */
const dt = (v: string | null) => (v ? new Date(v).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' }) : '');
type Data = { matches: Record<string, any>[]; items?: any[]; calls?: any[]; log?: any[] };

export default function Orders() {
  const [params, set] = useParams();
  const q = (params.q ?? '').trim();
  const { data, error, loading } = useData<Data>('findOrder', { q });
  const matches = data?.matches ?? [];
  const one = matches.length === 1 ? matches[0] : null;
  const items = data?.items ?? [], calls = data?.calls ?? [], log = data?.log ?? [];

  return (
    <>
      <h1>Find an order</h1>
      <form className="filters" onSubmit={(e) => { e.preventDefault(); set({ q: new FormData(e.currentTarget).get('q') as string }); }}>
        <input name="q" defaultValue={q} key={q} placeholder="Order no, phone or customer name" style={{ minWidth: 280 }} autoFocus />
        <button type="submit">Search</button>
      </form>
      <Loading error={error} loading={loading && !!q} />
      {q && data && !matches.length && <p className="sub">No order found for “{q}”.</p>}
      {matches.length > 1 && (
        <div className="card scroll">
          <table>
            <thead><tr><th>Order</th><th>Placed</th><th>Customer</th><th>Phone</th><th>Payment</th><th>Stage</th></tr></thead>
            <tbody>{matches.map((o) => (
              <tr key={o.order_no}><td><Link to={orderLink(o.order_no)}>{o.order_no}</Link></td><td>{dt(o.created_at)}</td><td>{o.customer_name}</td><td>{o.phone}</td><td><Tag v={o.payment_type} /></td><td><Tag v={o.stage} /></td></tr>
            ))}</tbody>
          </table>
        </div>
      )}
      {one && (
        <div className="grid two">
          <div className="card">
            <h2>{one.order_no} <Tag v={one.payment_type} /> <Tag v={one.stage} /></h2>
            <table><tbody>
              <tr><th>Placed</th><td>{dt(one.created_at)}</td></tr>
              <tr><th>Customer</th><td>{one.customer_name}</td></tr>
              <tr><th>Phone</th><td>{one.phone && <a href={`tel:${one.phone}`}>{one.phone}</a>}</td></tr>
              <tr><th>Address</th><td>{[one.city, one.state, one.pincode].filter(Boolean).join(', ')}</td></tr>
              <tr><th>Amount</th><td>₹{Math.round(one.total ?? 0).toLocaleString('en-IN')} ({one.financial_status})</td></tr>
              <tr><th>Call stage</th><td><Tag v={one.call_stage} /></td></tr>
              <tr><th>Warehouse</th><td>{one.warehouse_status ?? 'Not started'} {one.courier && `· ${one.courier}`} {one.pack_date && `· packed ${one.pack_date}`}</td></tr>
              {one.issue_reason && <tr><th>Hold reason</th><td>{one.issue_reason} {one.warehouse_remark}</td></tr>}
            </tbody></table>
            <h2 style={{ marginTop: 16 }}>Products</h2>
            <table><tbody>{items.map((i) => <tr key={i.id}><td>{i.name}</td><td>{i.sku}</td><td className="n">× {i.quantity}</td><td className="n">₹{i.price}</td></tr>)}</tbody></table>
          </div>
          <div className="card scroll">
            <h2>Calls</h2>
            {calls.length ? (
              <table><thead><tr><th>Date</th><th>By</th><th>Attempt</th><th>Outcome</th><th>Response</th></tr></thead>
                <tbody>{calls.map((c) => <tr key={c.id}><td>{c.call_date}</td><td>{c.agent}</td><td>{c.attempt}</td><td>{c.action}</td><td>{c.customer_response}{c.remarks && <div className="sub" style={{ margin: 0 }}>{c.remarks}</div>}</td></tr>)}</tbody></table>
            ) : <p className="sub">No calls logged.</p>}
            <h2 style={{ marginTop: 16 }}>History (dashboard changes)</h2>
            {log.length ? (
              <table><tbody>{log.map((l) => <tr key={l.id}><td>{dt(l.changed_at)}</td><td>{l.stage}</td><td>{l.old_value ?? '–'} → {l.new_value}</td><td>{l.changed_by}</td></tr>)}</tbody></table>
            ) : <p className="sub">No changes made in the dashboard yet.</p>}
          </div>
        </div>
      )}
    </>
  );
}
