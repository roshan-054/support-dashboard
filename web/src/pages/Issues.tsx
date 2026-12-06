import { Link } from 'react-router-dom';
import { DownloadButton, Loading, n, OrderLink, useCan, useData, useParams, Updating } from '../lib';
import { fmtCell, type IssueList } from '../../../supabase/functions/_shared/issues.ts';

type Issue = { key: string; title: string; why: string; fix: string; cols: [string, string][] };
type Data = { issues: Issue[]; data: Record<string, IssueList>; repeats: { id: number; name: string; rule: string }[] };

export default function Issues() {
  const can = useCan();
  const [params, set] = useParams();
  const { data, error, loading } = useData<Data>('issues', {});
  const show = params.show;

  return (
    <>
      <h1>Data issues <Updating loading={loading} /></h1>
      <p className="sub">Problems found in the orders, calls and warehouse data, with where to fix them. Checked live each time you open this page.</p>
      {!data ? <Loading error={error} loading={loading} /> : (
        <>
          <div className="grid kpis">
            {data.issues.map((i) => (
              <a key={i.key} href="#" onClick={(e) => { e.preventDefault(); set({ show: i.key }); setTimeout(() => document.getElementById(i.key)?.scrollIntoView({ behavior: 'smooth' }), 50); }} className="card kpi" style={{ color: 'inherit', textDecoration: 'none' }}>
                <div className="label">{i.title}</div>
                <div className="value" style={{ color: data.data[i.key]?.n ? 'var(--bad)' : 'var(--good)' }}>{n(data.data[i.key]?.n)}</div>
              </a>
            ))}
          </div>

          {data.issues.map((i) => {
            const list = data.data[i.key] ?? { n: 0, rows: [] };
            const open = show === i.key;
            return (
              <details key={i.key} id={i.key} className="card" style={{ marginBottom: 12 }} open={open}>
                <summary><b>{i.title}</b> · {n(list.n)}</summary>
                <p className="sub" style={{ marginTop: 8 }}>{i.why} <b>Fix:</b> {i.fix}</p>
                {list.n > 0 && (
                  <>
                    {can('export') && <p><DownloadButton action="issuesExport" body={{ list: i.key }} label={`Download all ${n(list.n)} (CSV)`} /></p>}
                    <div className="scroll">
                      <table>
                        <thead><tr>{i.cols.map(([, l]) => <th key={l}>{l}</th>)}</tr></thead>
                        <tbody>
                          {list.rows.slice(0, open ? 500 : 20).map((r, idx) => (
                            <tr key={idx}>{i.cols.map(([k]) => <td key={k}>{k === 'order_no' && r[k] ? <OrderLink no={String(r[k])} /> : fmtCell(k, r[k])}</td>)}</tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    {!open && list.n > 20 && <p className="sub" style={{ marginTop: 8 }}><a href="#" onClick={(e) => { e.preventDefault(); set({ show: i.key }); }}>Show up to 500</a></p>}
                  </>
                )}
              </details>
            );
          })}

          {data.repeats.length > 0 && (
            <div className="card">
              <h2>Repeats in connected sheets</h2>
              <table>
                <thead><tr><th>Sheet</th><th>Duplicate rule</th><th></th></tr></thead>
                <tbody>{data.repeats.map((l) => (
                  <tr key={l.id}><td>{l.name}</td><td>{l.rule}</td><td><Link to={`/sheets/${l.id}?tab=repeats`}>See repeats</Link></td></tr>
                ))}</tbody>
              </table>
            </div>
          )}
        </>
      )}
    </>
  );
}
