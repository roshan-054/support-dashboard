import Tag from '../components/Tag';
import { ActionForm, Loading, OrderLink, RangeFilter, useCan, useData, useParams, Updating, type Range } from '../lib';

type Row = { order_no: string; created_at: string; customer_name: string | null; phone: string | null; city: string | null; state: string | null; total: number | null; call_stage: string; call_count: number; last_call_agent: string | null; last_call_response: string | null };
type Data = { range: Range; tab: string; tabs: string[]; rows: Row[]; count: number; actions: string[]; responses: string[] };

export default function Calls() {
  const can = useCan();
  const [params, set] = useParams();
  const { data, error, loading, reload } = useData<Data>('calls', { params }, 60);
  if (!data) return <><h1>COD call queue</h1><Loading error={error} loading={loading} /></>;
  const { rows } = data;

  return (
    <>
      <h1>COD call queue <Updating loading={loading} /></h1>
      <p className="sub">{data.count} COD orders waiting, oldest first. A call logged here is saved first, then added to the call sheet automatically.</p>
      <RangeFilter r={data.range} showPayment={false} />
      <div className="tabs">
        {data.tabs.map((t) => <a key={t} href="#" onClick={(e) => { e.preventDefault(); set({ tab: t }); }} className={t === data.tab ? 'on' : ''}>{t}</a>)}
      </div>
      <div className="card scroll">
        <table>
          <thead><tr><th>Order</th><th>Placed</th><th>Customer</th><th>Phone</th><th>City</th><th className="n">Amount</th><th>Status</th><th>Last call</th><th></th></tr></thead>
          <tbody>
            {rows.map((o) => (
              <tr key={o.order_no}>
                <td><OrderLink no={o.order_no} /></td>
                <td>{new Date(o.created_at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' })}</td>
                <td>{o.customer_name}</td>
                <td>{o.phone && <a href={`tel:${o.phone}`}>{o.phone}</a>}</td>
                <td>{[o.city, o.state].filter(Boolean).join(', ')}</td>
                <td className="n">₹{Math.round(o.total ?? 0).toLocaleString('en-IN')}</td>
                <td><Tag v={o.call_stage} />{o.call_count > 0 && <div className="sub" style={{ margin: 0 }}>{o.call_count} call{o.call_count > 1 ? 's' : ''}</div>}</td>
                <td style={{ maxWidth: 220 }}>{o.last_call_agent && <><b>{o.last_call_agent}</b>: </>}{o.last_call_response}</td>
                <td style={{ minWidth: 260 }}>
                  {can('calls_edit') && <details>
                    <summary>Log call</summary>
                    <ActionForm action="logCall" extra={{ order_no: o.order_no }} onDone={reload} className="grid" style={{ marginTop: 8 }}>
                      <select name="outcome" required defaultValue="">
                        <option value="" disabled>Outcome…</option>
                        {data.actions.map((a) => <option key={a} value={a}>{a === 'CANCEL' ? 'Cancel' : a}</option>)}
                      </select>
                      <select name="attempt" defaultValue={String(Math.min(o.call_count + 1, 5))}>
                        {[1, 2, 3, 4, 5].map((a) => <option key={a} value={a}>Call attempt {a}</option>)}
                      </select>
                      <select name="response_type" required defaultValue="">
                        <option value="" disabled>What the customer said…</option>
                        {data.responses.map((x) => <option key={x} value={x}>{x}</option>)}
                      </select>
                      <input name="response" placeholder="Details (optional; needed for Other)" />
                      <input name="remarks" placeholder="Remarks (optional)" />
                      <label className="sub" style={{ margin: 0 }}><input type="checkbox" name="override" /> Log anyway if already confirmed or cancelled</label>
                      <button type="submit">Save</button>
                    </ActionForm>
                  </details>}
                </td>
              </tr>
            ))}
            {!rows.length && <tr><td colSpan={9} className="sub">Nothing waiting in this period. 🎉</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}
