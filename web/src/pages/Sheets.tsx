import { useContext } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ActionForm, ago, FlashCtx, Loading, useCan, useData } from '../lib';
import type { LinkedSheet } from './types';

export default function Sheets() {
  const can = useCan();
  const nav = useNavigate();
  const { setFlash } = useContext(FlashCtx);
  const { data, error, loading } = useData<{ sheets: LinkedSheet[]; fields: [string, string, string][] }>('sheets', {});

  return (
    <>
      <h1>Connected sheets</h1>
      <p className="sub">Any Google Sheet can be added by its link. Its rows are copied into the dashboard database, cleaned, checked for duplicates and shown the way you set up. Rows added here are saved first and then written into the sheet.</p>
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

      {can('settings') && (
        <div className="card" style={{ marginTop: 12 }}>
          <h2>Connect a sheet</h2>
          <p className="sub">Share the sheet with the Google account that owns the dashboard Apps Script (Viewer is enough to read it; Editor to add rows from here). No passwords or keys are needed.</p>
          <ActionForm action="sheetAdd" className="row-form" onDone={(r) => { nav(`/sheets/${r.id}/setup`); setTimeout(() => setFlash({ ok: String(r.message) }), 0); }}>
            <label style={{ gridColumn: 'span 2' }}>Google Sheet link<input name="url" required placeholder="https://docs.google.com/spreadsheets/d/…/edit" /></label>
            <label>Tab name<input name="tab" required placeholder="e.g. Sheet1" /></label>
            <label>Name in the dashboard<input name="name" placeholder="e.g. Returns 2026" /></label>
            <div><button type="submit">Connect</button></div>
          </ActionForm>
        </div>
      )}
    </>
  );
}
