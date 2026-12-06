import { Link, useParams as useRouteParams } from 'react-router-dom';
import BarList from '../components/BarList';
import TrendChart from '../components/TrendChart';
import { ActionForm, ago, DownloadButton, Loading, n, orderLink, rs, useCan, useData, useParams, Updating } from '../lib';
import { formObject } from '../api';
import type { LinkedSheet, Mapping } from './types';

type Row = { id: number; row_no: number | null; data: Record<string, string>; order_no: string | null; dup_key: string | null; sheet_dirty: boolean; created_by: string | null };
type KN = { k: string; n: number; amount: number };
type Summary = { total: number; orders: number; people: number; amount: number; dup_keys: number; dup_rows: number; no_order: number; by_status: KN[]; by_category: KN[]; by_group: KN[]; daily: { day: string; n: number; amount: number }[] };
type Data = { sheet: LinkedSheet; page: number; pageSize: number; summary: Summary; rows: Row[]; count: number; fields: [keyof Mapping, string, string][] };

export default function SheetView() {
  const { id } = useRouteParams();
  const can = useCan();
  const [params, set] = useParams();
  const { data, error, loading, reload } = useData<Data>('sheet', { id: Number(id), params });
  if (!data) return <><p className="sub"><Link to="/sheets">Sheets</Link></p><Loading error={error} loading={loading} /></>;
  const { sheet, summary: s, rows, count, page, pageSize } = data;
  const m = sheet.mapping;
  const v = sheet.view;
  const repeats = params.tab === 'repeats';
  const label = (k: string) => data.fields.find((x) => x[0] === k)?.[1] ?? k;
  const cols = (v.columns?.length ? v.columns : sheet.headers).filter((c) => sheet.headers.includes(c));
  const entryCols = (v.entry_columns?.length ? v.entry_columns : sheet.headers).filter((c) => sheet.headers.includes(c));
  const hasRule = !!v.unique_by && v.unique_by !== 'none';

  return (
    <>
      <p className="sub" style={{ marginBottom: 4 }}><Link to="/sheets">Sheets</Link> › {sheet.name}</p>
      <h1>{sheet.name} <Updating loading={loading} /></h1>
      <p className="sub">
        Tab “{sheet.tab}” · read {ago(sheet.last_sync_at)} · <a href={sheet.url} target="_blank" rel="noreferrer">open Google Sheet ↗</a>
        {can('settings') && <> · <Link to={`/sheets/${sheet.id}/setup`}>set up columns and view</Link></>}
      </p>
      {sheet.last_error && <div className="err">Problem reading the sheet: {sheet.last_error}</div>}
      {!Object.keys(m).length && <div className="warnbox">The columns of this sheet are not mapped yet, so filters, charts and duplicate checks are limited.{can('settings') && <> <Link to={`/sheets/${sheet.id}/setup`}>Map them now</Link>.</>}</div>}

      <form className="filters" onSubmit={(e) => { e.preventDefault(); const f = formObject(e.currentTarget); set({ from: f.from ?? null, to: f.to ?? null, q: f.q ?? null, status: f.status ?? null, category: f.category ?? null, page: null }); }}>
        {m.date && <label>From<input type="date" name="from" defaultValue={params.from ?? ''} /></label>}
        {m.date && <label>To<input type="date" name="to" defaultValue={params.to ?? ''} /></label>}
        <label>Search<input name="q" defaultValue={params.q ?? ''} placeholder="Order, phone, name, anything" /></label>
        {m.status && <label>{m.status}
          <select name="status" defaultValue={params.status ?? ''}>
            <option value="">All</option>
            {s.by_status.map((x) => <option key={x.k} value={x.k}>{x.k}</option>)}
          </select></label>}
        {m.category && <label>{m.category}
          <select name="category" defaultValue={params.category ?? ''}>
            <option value="">All</option>
            {s.by_category.map((x) => <option key={x.k} value={x.k}>{x.k}</option>)}
          </select></label>}
        <button type="submit">Apply</button>
        <button type="button" className="ghost" onClick={() => set({ from: null, to: null, q: null, status: null, category: null, page: null, tab: null })}>Clear</button>
        {can('export') && <DownloadButton action="sheetExport" body={{ id: sheet.id, params }} label="Download (CSV)" />}
      </form>
      {loading && <p className="sub">Loading…</p>}

      <div className="grid kpis">
        <div className="card kpi"><div className="label">Rows</div><div className="value">{n(s.total)}</div><div className="note">with these filters</div></div>
        {m.order_no && <div className="card kpi"><div className="label">Orders</div><div className="value">{n(s.orders)}</div><div className="note">{n(s.no_order)} rows without an order ID</div></div>}
        {m.phone && <div className="card kpi"><div className="label">Customers</div><div className="value">{n(s.people)}</div><div className="note">by phone number</div></div>}
        {m.amount && <div className="card kpi"><div className="label">{m.amount}</div><div className="value">{rs(s.amount)}</div><div className="note">total</div></div>}
        {hasRule && <div className="card kpi"><div className="label">Repeats</div><div className="value" style={{ color: s.dup_keys ? 'var(--bad)' : undefined }}>{n(s.dup_keys)}</div><div className="note">{n(s.dup_rows)} rows share a {v.unique_by === 'phone' ? 'phone' : 'order ID'}</div></div>}
      </div>

      {(m.date || m.status || m.category || v.group_by) && (
        <div className="grid two">
          {m.date && <div className="card"><h2>Rows per day ({m.date})</h2><TrendChart data={s.daily} /></div>}
          {m.status && <div className="card scroll"><h2>By {m.status}</h2><BarList rows={s.by_status} money={!!m.amount} onPick={(k) => set({ status: k, page: null })} /></div>}
          {m.category && <div className="card scroll"><h2>By {m.category}</h2><BarList rows={s.by_category} money={!!m.amount} onPick={(k) => set({ category: k, page: null })} /></div>}
          {v.group_by && <div className="card scroll"><h2>By {v.group_by}</h2><BarList rows={s.by_group} money={!!m.amount} /></div>}
        </div>
      )}

      {v.entry && can('sheets_entry') && (
        <details className="card" style={{ marginBottom: 12 }}>
          <summary><b>Add a row</b> (saved in the dashboard, then written to the sheet within a minute)</summary>
          <ActionForm action="sheetAddRow" extra={{ id: sheet.id }} onDone={reload} className="row-form" style={{ marginTop: 10 }}>
            {entryCols.map((c) => {
              const req = v.required?.includes(c);
              const name = `f_${c}`;
              const ch = v.choices?.[c] ?? [];
              const tag = Object.entries(m).find(([, col]) => col === c)?.[0];
              return (
                <label key={c}>{c}{req && ' *'}{tag && <span className="sub" style={{ margin: 0 }}> · {label(tag)}</span>}
                  {ch.length ? (
                    <select name={name} required={req} defaultValue="">
                      <option value="">{req ? 'Choose…' : '—'}</option>
                      {ch.map((x) => <option key={x} value={x}>{x}</option>)}
                    </select>
                  ) : c === m.date ? <input type="date" name={name} required={req} />
                    : c === m.amount ? <input type="number" step="0.01" name={name} required={req} />
                    : c === m.phone ? <input type="tel" name={name} required={req} placeholder="10-digit mobile" />
                    : <input name={name} required={req} />}
                </label>
              );
            })}
            <div><button type="submit">Add row</button></div>
          </ActionForm>
          {hasRule && <p className="sub" style={{ marginTop: 8, marginBottom: 0 }}>A row is refused if its {v.unique_by === 'phone' ? 'phone number' : v.unique_by === 'order_phone' ? 'order ID and phone' : 'order ID'} is already in this sheet.</p>}
        </details>
      )}

      <div className="tabs">
        <a href="#" onClick={(e) => { e.preventDefault(); set({ tab: null, page: null }); }} className={!repeats ? 'on' : ''}>All rows</a>
        {hasRule && <a href="#" onClick={(e) => { e.preventDefault(); set({ tab: 'repeats', page: null }); }} className={repeats ? 'on' : ''}>Repeats ({n(s.dup_keys)})</a>}
      </div>

      <div className="card scroll">
        <p className="sub" style={{ marginBottom: 8 }}>{n(count)} rows{repeats ? ' that share a value with another row (grouped together)' : ''}. Newest first (the bottom of the sheet is at the top here).</p>
        <table>
          <thead><tr><th>Row</th>{cols.map((c) => <th key={c}>{c}</th>)}</tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} style={repeats ? { borderLeft: '3px solid var(--bad)' } : undefined}>
                <td>{r.row_no ?? <span className="tag warn" title={`Added by ${r.created_by ?? ''}`}>Sending…</span>}</td>
                {cols.map((c) => <td key={c}>{c === m.order_no && r.order_no && can('orders') ? <Link to={orderLink(r.order_no)}>{r.data[c]}</Link> : r.data[c]}</td>)}
              </tr>
            ))}
            {!rows.length && <tr><td colSpan={cols.length + 1} className="sub">No rows match.</td></tr>}
          </tbody>
        </table>
        {count > pageSize && (
          <div className="pager">
            {page > 1 && <button className="ghost" onClick={() => set({ page: String(page - 1) })}>← Previous</button>}
            <span className="sub" style={{ margin: 0 }}>Page {page} of {Math.ceil(count / pageSize)}</span>
            {page * pageSize < count && <button className="ghost" onClick={() => set({ page: String(page + 1) })}>Next →</button>}
          </div>
        )}
      </div>
    </>
  );
}
