import { Link } from 'react-router-dom';
import { ago, Loading, Updating, useCan, useData } from '../lib';
import type { LinkedSheet } from './types';

export default function Sheets() {
  const can = useCan();
  const { data, error, loading } = useData<{ sheets: LinkedSheet[]; fields: [string, string, string][] }>('sheets', {});

  return (
    <>
      <h1>Connected sheets <Updating loading={loading} /></h1>
      <p className="sub">Any Google Sheet can be added by its link. Its rows are cleaned, checked for duplicates and shown the way you set up, and copied into the dashboard database by the automatic sync.</p>
      {!data ? <Loading error={error} loading={loading} /> : (
        <div className="grid two">
          {data.sheets.map((l) => {
            const mapped = data.fields.filter(([f]) => l.mapping[f as keyof typeof l.mapping]).map(([, label]) => label);
            return (
              <div key={l.id} className="card">
                <h2 style={{ marginBottom: 4 }}><Link to={`/sheets/${l.id}`}>{l.name}</Link>{!l.active && <span className="tag muted" style={{ marginLeft: 8 }}>Paused</span>}</h2>
                <p className="sub" style={{ marginBottom: 8 }}>Tab “{l.tab}” · {l.row_count.toLocaleString('en-IN')} rows · read {ago(l.last_sync_at)}</p>
                {l.last_error && <div className="err" style={{ marginBottom: 8 }}>{l.last_error}</div>}
                <p className="sub" style={{ marginBottom: 8 }}>{mapped.length ? <>Mapped: {mapped.join(', ')}</> : 'Columns not mapped yet.'}</p>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <Link className="btn" to={`/sheets/${l.id}`}>Open</Link>
                  {can('settings') && <Link className="btn ghost" to={`/sheets/${l.id}/setup`}>Set up</Link>}
                  <a className="btn ghost" href={l.url} target="_blank" rel="noreferrer">Google Sheet ↗</a>
                </div>
              </div>
            );
          })}
          {!data.sheets.length && <div className="card"><p className="sub" style={{ margin: 0 }}>No sheets connected yet.</p></div>}
        </div>
      )}

      {can('settings') && <p className="sub" style={{ marginTop: 12 }}>To add a sheet, go to <Link to="/settings">Settings &gt; Connected sheets</Link>.</p>}
    </>
  );
}
