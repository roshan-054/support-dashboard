import Tag from '../components/Tag';
import { ActionForm, Loading, OrderLink, RangeFilter, useCan, useData, useParams, Updating, type Range } from '../lib';

type Row = { order_no: string; created_at: string; customer_name: string | null; city: string | null; state: string | null; pincode: string | null; payment_type: string; total: number | null; stage: string; courier: string | null; processed_by: string | null; packed_by: string | null; issue_reason: string | null; warehouse_remark: string | null };
type Data = { range: Range; tab: string; tabs: string[]; rows: Row[]; count: number; couriers: string[]; holdReasons: string[] };

export default function Warehouse() {
  const can = useCan();
  const [params, set] = useParams();
  const { data, error, loading, reload } = useData<Data>('warehouse', { params }, 60);
  if (!data) return <><h1>Warehouse</h1><Loading error={error} loading={loading} /></>;
  const tab = data.tab;

  return (
    <>
      <h1>Warehouse <Updating loading={loading} /></h1>
      <p className="sub">{data.count} orders. Prepaid orders and confirmed COD orders show up under Ready to pack. Changes here are saved first, then written to the warehouse sheet automatically.</p>
      <RangeFilter r={data.range} />
      <div className="tabs">
        {data.tabs.map((t) => <a key={t} href="#" onClick={(e) => { e.preventDefault(); set({ tab: t }); }} className={t === tab ? 'on' : ''}>{t}</a>)}
      </div>
      <div className="card scroll">
        <table>
          <thead><tr><th>Order</th><th>Placed</th><th>Customer</th><th>Pincode</th><th>Payment</th><th className="n">Amount</th><th>Status</th><th>Courier / people</th><th></th></tr></thead>
          <tbody>
            {data.rows.map((o) => (
              <tr key={o.order_no}>
                <td><OrderLink no={o.order_no} /></td>
                <td>{new Date(o.created_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' })}</td>
                <td>{o.customer_name}<div className="sub" style={{ margin: 0 }}>{[o.city, o.state].filter(Boolean).join(', ')}</div></td>
                <td>{o.pincode}</td>
                <td><Tag v={o.payment_type} /></td>
                <td className="n">₹{Math.round(o.total ?? 0).toLocaleString('en-IN')}</td>
                <td><Tag v={o.stage} />{o.issue_reason && <div>{o.issue_reason}</div>}{o.warehouse_remark && <div className="sub" style={{ margin: 0 }}>{o.warehouse_remark}</div>}</td>
                <td>{o.courier}{(o.processed_by || o.packed_by) && <div className="sub" style={{ margin: 0 }}>{[o.processed_by, o.packed_by].filter(Boolean).join(' / ')}</div>}</td>
                <td style={{ minWidth: 280 }}>
                  {can('warehouse_edit') && <details>
                    <summary>Update</summary>
                    <ActionForm action="updateWarehouse" extra={{ order_no: o.order_no }} onDone={reload} className="grid" style={{ marginTop: 8 }}>
                      <select name="status" defaultValue={tab === 'Ready to pack' ? 'Packed' : tab}>
                        <option>Packed</option><option>On Hold</option><option>Pending</option><option>Cancelled</option>
                      </select>
                      <select name="courier" defaultValue={o.courier ?? ''}>
                        <option value="">Courier…</option>
                        {data.couriers.map((c) => <option key={c}>{c}</option>)}
                      </select>
                      <input name="processed_by" placeholder="Processed by (booked)" defaultValue={o.processed_by ?? ''} />
                      <input name="packed_by" placeholder="Packed by" defaultValue={o.packed_by ?? ''} />
                      <select name="issue_reason" defaultValue={o.issue_reason ?? ''}>
                        <option value="">Hold reason (if on hold)…</option>
                        {data.holdReasons.map((h) => <option key={h}>{h}</option>)}
                      </select>
                      <input name="remark" placeholder="Remark" defaultValue={o.warehouse_remark ?? ''} />
                      <input name="shipping_charge" type="number" step="0.01" placeholder="Shipping charge ₹" />
                      <button type="submit">Save</button>
                    </ActionForm>
                  </details>}
                </td>
              </tr>
            ))}
            {!data.rows.length && <tr><td colSpan={9} className="sub">No orders here for this period.</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}
