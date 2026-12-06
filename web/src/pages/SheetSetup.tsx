import { useContext } from 'react';
import { Link, useNavigate, useParams as useRouteParams } from 'react-router-dom';
import { ActionForm, ago, FlashCtx, Loading, useData } from '../lib';
import type { LinkedSheet, Mapping } from './types';

type Data = { sheet: LinkedSheet; firstSetup: boolean; mapping: Mapping; fields: [keyof Mapping, string, string][]; uniqueRules: [string, string][] };

export default function SheetSetup() {
  const { id } = useRouteParams();
  const nav = useNavigate();
  const { setFlash } = useContext(FlashCtx);
  const { data, error, loading } = useData<Data>('sheetSetup', { id: Number(id) });
  if (!data) return <><p className="sub"><Link to="/sheets">Sheets</Link></p><Loading error={error} loading={loading} /></>;
  const { sheet, mapping, firstSetup } = data;
  const h = sheet.headers;
  const v = sheet.view;
  const shown = v.columns?.length ? v.columns : h;
  const entryCols = v.entry_columns?.length ? v.entry_columns : h;
  const after = (to: string) => (r: Record<string, unknown>) => { nav(to); setTimeout(() => setFlash({ ok: String(r.message) }), 0); };

  return (
    <>
      <p className="sub" style={{ marginBottom: 4 }}><Link to="/sheets">Sheets</Link> › <Link to={`/sheets/${sheet.id}`}>{sheet.name}</Link></p>
      <h1>Set up “{sheet.name}”</h1>
      <p className="sub">Synced {ago(sheet.last_sync_at)} · {sheet.row_count.toLocaleString('en-IN')} rows · {h.length} columns</p>
      {sheet.last_error && <div className="err">Last sync problem: {sheet.last_error}</div>}

      <ActionForm action="sheetSave" extra={{ id: sheet.id }} onDone={after(`/sheets/${sheet.id}`)} className="grid">
        <div className="card">
          <h2>Sheet</h2>
          <div className="row-form">
            <label>Name in the dashboard<input name="name" defaultValue={sheet.name} /></label>
            <label style={{ gridColumn: 'span 2' }}>Google Sheet link<input name="url" defaultValue={sheet.url} /></label>
            <label>Tab name<input name="tab" defaultValue={sheet.tab} /></label>
            <label>Header row (empty = find it)<input name="header_row" type="number" min={1} max={50} defaultValue={sheet.header_row ?? ''} /></label>
            <label><span><input type="checkbox" name="active" defaultChecked={sheet.active} /> Sync this sheet</span></label>
          </div>
        </div>

        {!h.length ? (
          <div className="card"><p className="sub" style={{ margin: 0 }}>No columns yet. The sync script reads this sheet within a few minutes of adding it; reload this page then. If it stays empty, check that the Google account running the script can open the sheet and that the tab name is right.</p></div>
        ) : (
          <>
            <div className="card">
              <h2>What each column means</h2>
              <p className="sub">{firstSetup ? 'These are guesses from the column names. Check them and save.' : 'Mapped columns are cleaned and used for filters, charts and duplicate checks.'}</p>
              <div className="row-form">
                {data.fields.map(([f, label, help]) => (
                  <label key={f} title={help}>{label}
                    <select name={`map_${f}`} defaultValue={mapping[f] ?? ''}>
                      <option value="">Not in this sheet</option>
                      {h.map((c) => <option key={c} value={c}>{c}</option>)}
                    </select>
                  </label>
                ))}
              </div>
              <div className="row-form" style={{ marginTop: 12 }}>
                <label>Duplicate rule
                  <select name="unique_by" defaultValue={v.unique_by ?? (mapping.order_no ? 'order_no' : 'none')}>
                    {data.uniqueRules.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                  </select>
                </label>
                <label>Extra chart: rows per value of
                  <select name="group_by" defaultValue={v.group_by ?? ''}>
                    <option value="">No extra chart</option>
                    {h.map((c) => <option key={c} value={c}>{c}</option>)}
                  </select>
                </label>
                <label><span><input type="checkbox" name="entry" defaultChecked={!!v.entry} /> Allow adding rows from the dashboard</span></label>
              </div>
              <p className="sub" style={{ marginTop: 8, marginBottom: 0 }}>The duplicate rule blocks a new entry when the same value is already in the sheet, and lists existing repeats on the sheet page.</p>
            </div>

            <div className="card scroll">
              <h2>Columns</h2>
              <p className="sub">Choose which columns the table shows and which ones the entry form asks for. Drop-down choices (one per line or separated by commas) replace free typing, so the sheet gets the same words every time.</p>
              <table>
                <thead><tr><th>Column</th><th>Show in table</th><th>In entry form</th><th>Required</th><th>Drop-down choices</th></tr></thead>
                <tbody>
                  {h.map((c) => (
                    <tr key={c}>
                      <td>{c}{Object.entries(mapping).filter(([, col]) => col === c).map(([f]) => <span key={f} className="tag info" style={{ marginLeft: 6 }}>{data.fields.find((x) => x[0] === f)?.[1]}</span>)}</td>
                      <td><input type="checkbox" name={`show_${c}`} defaultChecked={shown.includes(c)} /></td>
                      <td><input type="checkbox" name={`entry_${c}`} defaultChecked={entryCols.includes(c)} /></td>
                      <td><input type="checkbox" name={`req_${c}`} defaultChecked={v.required?.includes(c)} /></td>
                      <td style={{ minWidth: 240 }}><textarea name={`choices_${c}`} defaultValue={(v.choices?.[c] ?? []).join('\n')} style={{ minHeight: 34 }} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
        <div><button type="submit">Save</button></div>
      </ActionForm>

      <div className="card" style={{ marginTop: 12 }}>
        <h2>Remove from dashboard</h2>
        <p className="sub">Deletes the dashboard copy of this sheet. The Google Sheet itself is not changed.</p>
        <ActionForm action="sheetDelete" extra={{ id: sheet.id }} onDone={after('/sheets')} className="row-form">
          <label>Type “remove” to confirm<input name="confirm" /></label>
          <div><button type="submit" className="ghost">Remove</button></div>
        </ActionForm>
      </div>
    </>
  );
}
