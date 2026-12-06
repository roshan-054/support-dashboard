import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Brush, Copy, Database, KeyRound, Plus, RefreshCw, Sheet, Users } from 'lucide-react';
import loaderTemplate from '../../../apps-script/Code.gs?raw';
import { ActionForm, ago, Loading, shrinkImage, useAuth, useBrand, useData, useFlash, Updating, type Brand, type User } from '../lib';
import type { LinkedSheet } from './types';

type SheetLink = { url: string; tab: string };
type Data = {
  sheets: Record<'orders' | 'calls' | 'warehouse', SheetLink>;
  users: User[]; roles: Record<string, string>; permissions: [string, string][];
  syncKey: string; dashboardUrl: string;
  script: { version?: string; at?: string; loaded_at?: string; error?: string; message?: string };
  syncRequestedAt: string; sync: { on: boolean; minutes: number }; syncMinutes: number[];
  syncStatus: Record<string, { at: string; rows: number; error: string }>;
};

const SHEETS: ['orders' | 'calls' | 'warehouse', string, string][] = [
  ['orders', 'Master sheet (Shopify orders)', 'Tab with the Shopify orders'],
  ['calls', 'Call sheet (Support call 2026)', 'Tab with the calls'],
  ['warehouse', 'Warehouse sheet (Orders Packed by details)', 'Tab with packed orders'],
];
/** The loader with this dashboard's link and sync key filled in, ready to paste into Apps Script. */
const filledLoader = (url: string, key: string) => loaderTemplate
  .replace(/DASHBOARD_URL: '[^']*'/, `DASHBOARD_URL: '${url}'`)
  .replace(/SYNC_KEY: '[^']*'/, `SYNC_KEY: '${key}'`);
const isSheetLink = (u: string) => /\/spreadsheets\/d\/[a-zA-Z0-9_-]{20,}/.test(u) || /^[a-zA-Z0-9_-]{20,}$/.test(u.trim());

export default function Settings() {
  const { user: me } = useAuth();
  const { data, error, loading, reload } = useData<Data>('settings', {}, 30);
  const sheets = useData<{ sheets: LinkedSheet[] }>('sheets', {});
  const nav = useNavigate();
  const { setFlash } = useFlash();
  if (!data) return <><h1>Settings</h1><Loading error={error} loading={loading} /></>;
  const copyScript = () => navigator.clipboard.writeText(filledLoader(data.dashboardUrl, data.syncKey))
    .then(() => setFlash({ ok: 'Sync script copied. Paste it into Code.gs in Apps Script (steps below).' }))
    .catch(() => setFlash({ err: 'Could not copy. Allow clipboard access for this page and try again.' }));

  return (
    <>
      <h1>Settings <Updating loading={loading} /></h1>
      <p className="sub">Only admins can see this page.</p>

      <LookCard />

      <div className="card" style={{ marginBottom: 12 }}>
        <h2 className="withicon"><KeyRound size={18} />Sheet sync (Google Apps Script)</h2>
        <p className="sub">A small script in your Google account copies the Google Sheets into the dashboard database every few minutes, and writes entries made in the dashboard back into the sheets. It runs in its own Apps Script project, so it never touches the Shopify scripts in your master sheet.</p>
        <table><tbody>
          <tr><th>Sync key</th><td>{data.syncKey ? <><code>{data.syncKey.slice(0, 6)}…</code> <span className="sub">(kept private: it is only inside the copied script)</span></> : <span className="sub">Not created yet</span>}</td></tr>
          <tr><th>Sync script</th><td>{data.script.at ? <>Running version {data.script.version || '?'} <span className="sub">· reported {ago(data.script.at)}</span></> : <span className="sub">Not connected yet. Follow the steps below.</span>}{data.script.error && <div className="err" style={{ margin: '6px 0 0' }}>{data.script.error}</div>}</td></tr>
        </tbody></table>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
          <ActionForm action="createSyncKey" onDone={reload}>
            <button type="submit" className={data.syncKey ? 'ghost' : ''}><KeyRound size={15} />{data.syncKey ? 'Replace sync key' : 'Create sync key'}</button>
          </ActionForm>
          <button type="button" disabled={!data.syncKey} onClick={copyScript}><Copy size={15} />Copy sync script</button>
          <ActionForm action="updateBackend" onDone={reload}><button type="submit" className="ghost"><RefreshCw size={15} />Update sync script now</button></ActionForm>
        </div>
        <details style={{ marginTop: 10 }} open={!data.script.at}>
          <summary>Set it up (once, about 3 minutes)</summary>
          <ol style={{ margin: '6px 0 0', paddingLeft: 20 }}>
            <li>Click <b>Create sync key</b> (if you have none), then <b>Copy sync script</b>.</li>
            <li>Open <a href="https://script.google.com/home/projects/create" target="_blank" rel="noreferrer">script.google.com &gt; New project</a> with the Google account that can open your sheets. Name it "Dashboard sync".</li>
            <li>Select everything in Code.gs, paste, and press Ctrl+S.</li>
            <li>At the top, pick <b>setupDashboardSync</b> in the function list and click <b>Run</b>. Allow access when Google asks (Advanced &gt; Go to Dashboard sync).</li>
            <li>Come back here: the version shows above within a minute, and the table below fills in after the first sync.</li>
          </ol>
          <p className="sub" style={{ marginTop: 6 }}>The script loads its code from this dashboard's GitHub repository, so fixes arrive by themselves within about 10 minutes. That code runs as your Google account, so only trusted people should have push access to the repository. If you replace the sync key, copy and paste the script again.</p>
        </details>
      </div>

      <div className="card" style={{ marginBottom: 12 }}>
        <h2 className="withicon"><Database size={18} />Automatic sync to the dashboard database</h2>
        <p className="sub">Copies all your data (orders, calls, warehouse and every connected sheet) from the Google Sheets into the dashboard database (Supabase), cleaned and without duplicates. Every page reads only the database, so it opens fast. Entries made in the dashboard are saved in the database first, then written into the sheet within a minute.</p>
        <ActionForm action="saveSync" onDone={reload} className="row-form">
          <label className="check"><input type="checkbox" name="on" defaultChecked={data.sync.on} /> Sync automatically</label>
          <label>Every
            <select name="minutes" defaultValue={String(data.sync.minutes)}>
              {data.syncMinutes.map((m) => <option key={m} value={m}>{m} minute{m > 1 ? 's' : ''}</option>)}
            </select>
          </label>
          <div style={{ alignSelf: 'end' }}><button type="submit">Save</button></div>
        </ActionForm>
        <p className="sub" style={{ marginTop: 8 }}>Only changed rows are sent. On a free Gmail account Google allows about 90 minutes of script runs a day, so 5 or 10 minutes is safer there; Google Workspace accounts can use 1 minute.</p>
        <table style={{ marginTop: 8 }}>
          <thead><tr><th>Data</th><th>Rows copied</th><th>Last sync</th><th></th></tr></thead>
          <tbody>
            {data.syncRequestedAt && <tr><td colSpan={4}><span className="spin" /> Full sync requested {ago(data.syncRequestedAt)}. The sync script picks it up within a minute; the table updates when it is done.</td></tr>}
            {Object.keys(data.syncStatus).length === 0 && !data.syncRequestedAt && <tr><td colSpan={4} className="sub">Not synced yet. Click Sync now, or wait for the next automatic sync.</td></tr>}
            {Object.entries(data.syncStatus).map(([k, v]) => (
              <tr key={k}><td>{k}</td><td>{v.rows.toLocaleString('en-IN')}</td><td>{ago(v.at)}</td><td>{v.error ? <span className="err" style={{ margin: 0, padding: '2px 6px' }}>{v.error}</span> : '✓'}</td></tr>
            ))}
          </tbody>
        </table>
        <div style={{ marginTop: 8 }}>
          <ActionForm action="syncNow" onDone={reload}><button type="submit" className="ghost"><RefreshCw size={15} />Sync now</button></ActionForm>
        </div>
      </div>

      <div className="card" style={{ marginBottom: 12 }}>
        <h2 className="withicon"><Sheet size={18} />Main Google Sheets</h2>
        <p className="sub">Paste the link of each sheet. The Google account that runs the sync script must be able to open each one. You can change these any time. To add any other sheet, use Connected sheets below.</p>
        <ActionForm action="saveSheets" onDone={reload} className="grid">
          {SHEETS.map(([k, label, tabLabel]) => {
            const s = data.sheets[k];
            return (
              <div key={k} className="row-form">
                <label style={{ gridColumn: 'span 2' }}>{label}
                  <input name={`${k}_url`} defaultValue={s.url} placeholder="https://docs.google.com/spreadsheets/d/…/edit" />
                  <span>{s.url ? (isSheetLink(s.url) ? '✓ Google Sheets link' : '✗ Not a Google Sheets link') : 'Not set'}</span>
                </label>
                <label>{tabLabel}<input name={`${k}_tab`} defaultValue={s.tab} placeholder="Tab name at the bottom of the sheet" /></label>
              </div>
            );
          })}
          <div><button type="submit">Save sheet links</button></div>
        </ActionForm>
      </div>

      <div className="card" style={{ marginBottom: 12 }}>
        <h2 className="withicon"><Plus size={18} />Connected sheets</h2>
        <p className="sub">Add any other Google Sheet by its link and choose how it is shown. Share it with the Google account that runs the sync script (Viewer to read it, Editor to add rows from the dashboard). The sheets then appear on the Sheets page.</p>
        {sheets.data && sheets.data.sheets.length > 0 && (
          <table style={{ marginBottom: 12 }}>
            <thead><tr><th>Name</th><th>Tab</th><th>Rows</th><th></th></tr></thead>
            <tbody>{sheets.data.sheets.map((l) => (
              <tr key={l.id}><td><Link to={`/sheets/${l.id}`}>{l.name}</Link>{!l.active && <span className="tag muted" style={{ marginLeft: 6 }}>Paused</span>}</td><td>{l.tab}</td><td>{l.row_count.toLocaleString('en-IN')}</td>
                <td><Link to={`/sheets/${l.id}/setup`}>Set up</Link> · <a href={l.url} target="_blank" rel="noreferrer">Google Sheet ↗</a></td></tr>
            ))}</tbody>
          </table>
        )}
        <ActionForm action="sheetAdd" className="row-form" onDone={(r) => { nav(`/sheets/${r.id}/setup`); setTimeout(() => setFlash({ ok: String(r.message) }), 0); }}>
          <label style={{ gridColumn: 'span 2' }}>Google Sheet link<input name="url" required placeholder="https://docs.google.com/spreadsheets/d/…/edit" /></label>
          <label>Tab name<input name="tab" required placeholder="e.g. Sheet1" /></label>
          <label>Name in the dashboard<input name="name" placeholder="e.g. Returns 2026" /></label>
          <div><button type="submit"><Plus size={15} />Connect</button></div>
        </ActionForm>
      </div>

      <div className="card scroll" style={{ marginBottom: 12 }}>
        <h2 className="withicon"><Users size={18} />Users and permissions</h2>
        <p className="sub">Each person gets their own login. Their name is written into the sheets when they log a call or update an order. Changing a password or switching someone off signs them out at once.</p>
        <table>
          <thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Access</th><th>Last login</th><th></th></tr></thead>
          <tbody>
            {data.users.map((u) => (
              <tr key={u.id} style={{ opacity: u.active ? 1 : 0.55 }}>
                <td>{u.display_name}{u.id === me?.id && ' (you)'}</td>
                <td>{u.username}</td>
                <td>{data.roles[u.role] ?? u.role}{!u.active && <> · <span className="tag muted">Off</span></>}</td>
                <td style={{ maxWidth: 280 }}>{u.role === 'admin' ? 'Everything' : data.permissions.filter(([p]) => u.permissions.includes(p)).map(([, l]) => l).join(', ') || 'Nothing'}</td>
                <td>{ago(u.last_login_at)}</td>
                <td style={{ minWidth: 300 }}>
                  <details>
                    <summary>Edit</summary>
                    <ActionForm action="updateUser" extra={{ id: u.id }} onDone={reload} className="grid" style={{ marginTop: 8 }}>
                      <label>Name<input name="name" defaultValue={u.display_name} /></label>
                      <label>Role
                        <select name="role" defaultValue={u.role}>
                          {Object.entries(data.roles).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                        </select>
                      </label>
                      <fieldset style={{ border: '1px solid var(--border)', borderRadius: 6 }}>
                        <legend className="sub" style={{ margin: 0 }}>Access (admins always have everything)</legend>
                        {data.permissions.filter(([p]) => p !== 'settings').map(([p, l]) => (
                          <label key={p} style={{ display: 'block' }}><input type="checkbox" name={`perm_${p}`} defaultChecked={u.role === 'admin' || u.permissions.includes(p)} /> {l}</label>
                        ))}
                      </fieldset>
                      <label>New password (leave empty to keep)<input name="password" type="password" minLength={8} autoComplete="new-password" /></label>
                      <label><input type="checkbox" name="active" defaultChecked={u.active} /> Account on</label>
                      <label><input type="checkbox" name="logout" /> Sign out of all devices</label>
                      <button type="submit">Save</button>
                    </ActionForm>
                  </details>
                </td>
              </tr>
            ))}
          </tbody>
        </table>

        <h2 style={{ marginTop: 20 }}>Add a user</h2>
        <ActionForm action="addUser" onDone={reload} className="row-form">
          <label>Name<input name="name" required placeholder="Full name" autoComplete="off" /></label>
          <label>Email<input name="email" type="email" required placeholder="name@company.com" autoComplete="off" /></label>
          <label>Password (8+)<input name="password" type="password" required minLength={8} autoComplete="new-password" /></label>
          <label>Role
            <select name="role" defaultValue="manager">
              {Object.entries(data.roles).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
          </label>
          <div><button type="submit">Add user</button></div>
        </ActionForm>
        <p className="sub" style={{ marginTop: 10 }}>
          Roles: <b>Team member</b> sees and uses every page and filter, everything except Settings · <b>Support / calling</b> logs calls and adds rows to connected sheets · <b>Warehouse</b> updates the warehouse queue · <b>View only</b> sees the overview and sheets · <b>Admin</b> also manages Settings.
        </p>
      </div>
    </>
  );
}

/** App name, logo and favicon. Pictures are shrunk in the browser before saving. */
function LookCard() {
  const { brand, setBrand } = useBrand();
  const [name, setName] = useState(brand.name);
  const [logo, setLogo] = useState('');
  const [fav, setFav] = useState('');
  const { setFlash } = useFlash();
  const pick = (size: number, set: (v: string) => void) => async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (!f) return;
    try { set(await shrinkImage(f, size)); } catch (err) { setFlash({ err: (err as Error).message }); }
  };
  const shownLogo = logo || brand.logo;
  return (
    <div className="card" style={{ marginBottom: 12 }}>
      <h2 className="withicon"><Brush size={18} />App name, logo and favicon</h2>
      <ActionForm action="saveBranding" extra={{ logo, favicon: fav }} keepOpen onDone={(r) => { setBrand(r.branding as Brand); setLogo(''); setFav(''); }} className="grid">
        <div className="row-form">
          <label>App name<input name="name" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} /></label>
          <label>Logo (PNG or JPG)<input type="file" accept="image/*" onChange={pick(256, setLogo)} /></label>
          <label>Favicon (browser tab icon)<input type="file" accept="image/*" onChange={pick(64, setFav)} /></label>
        </div>
        <div className="brandprev">
          {shownLogo ? <img src={shownLogo} alt="" style={{ height: 40, maxWidth: 160, objectFit: 'contain' }} /> : <span className="sub" style={{ margin: 0 }}>No logo</span>}
          <b style={{ fontSize: 16 }}>{name || 'Order Dashboard'}</b>
          <span style={{ flex: 1 }} />
          {(fav || brand.favicon) && <><span className="sub" style={{ margin: 0 }}>Tab icon</span><img src={fav || brand.favicon} alt="" style={{ width: 24, height: 24 }} /></>}
        </div>
        <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', alignItems: 'center' }}>
          {brand.logo && <label className="check"><input type="checkbox" name="clear_logo" /> Remove logo</label>}
          {brand.favicon && <label className="check"><input type="checkbox" name="clear_favicon" /> Remove favicon</label>}
          <button type="submit">Save look</button>
        </div>
      </ActionForm>
    </div>
  );
}
