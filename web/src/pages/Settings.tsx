import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Brush, Copy, Database, Plus, RefreshCw, Server, Sheet, Users } from 'lucide-react';
import { getServer, setServer } from '../api';
import { ActionForm, ago, Loading, shrinkImage, useAuth, useBrand, useData, useFlash, Updating, type Brand, type User } from '../lib';
import type { LinkedSheet } from './types';

type SheetLink = { url: string; tab: string };
type Data = {
  sheets: Record<'orders' | 'calls' | 'warehouse', SheetLink>;
  users: User[]; roles: Record<string, string>; permissions: [string, string][]; dataSheetUrl: string;
  backend: { sha: string; version: string; updatedAt: string; updatedBy: string; checkedAt: string; error: string; autoUpdate: boolean; loader?: boolean };
  dataAt?: string; syncRun?: { startedAt: string; finishedAt: string; running: boolean }; sync: { on: boolean; minutes: number }; syncMinutes: number[];
  syncStatus: Record<string, { at: string; rows: number; error: string }>;
};

const SHEETS: ['orders' | 'calls' | 'warehouse', string, string][] = [
  ['orders', 'Master sheet (Shopify orders)', 'Tab with the Shopify orders'],
  ['calls', 'Call sheet (Support call 2026)', 'Tab with the calls'],
  ['warehouse', 'Warehouse sheet (Orders Packed by details)', 'Tab with packed orders'],
];
const isSheetLink = (u: string) => /\/spreadsheets\/d\/[a-zA-Z0-9_-]{20,}/.test(u) || /^[a-zA-Z0-9_-]{20,}$/.test(u.trim());

export default function Settings() {
  const { user: me } = useAuth();
  const { data, error, loading, reload } = useData<Data>('settings', {}, 30);
  const sheets = useData<{ sheets: LinkedSheet[] }>('sheets', {});
  const nav = useNavigate();
  const { setFlash } = useFlash();
  if (!data) return <><h1>Settings</h1><Loading error={error} loading={loading} /></>;
  const be = data.backend;
  const teamLink = `${location.origin}${location.pathname}?server=${encodeURIComponent(getServer())}`;

  return (
    <>
      <h1>Settings <Updating loading={loading} /></h1>
      <p className="sub">Only admins can see this page.</p>

      <LookCard />

      <div className="card" style={{ marginBottom: 12 }}>
        <h2 className="withicon"><Server size={18} />Server (Apps Script web app)</h2>
        <p className="sub">The server loads the latest version from GitHub by itself, within about 10 minutes of a change. Use the button to load it right away.</p>
        <table><tbody>
          <tr><th>Running version</th><td>{be.loader ? <>{be.sha}{be.updatedAt && <span className="sub"> · changed {ago(be.updatedAt)}</span>}{be.checkedAt && <span className="sub"> · checked GitHub {ago(be.checkedAt)}</span>}</> : 'Old version that cannot update itself'}</td></tr>
          <tr><th>Automatic updates</th><td>{be.loader ? 'On: within about 10 minutes of a change on GitHub' : 'Off until the new Code.gs is pasted once (steps below)'}{be.error && <div className="err" style={{ margin: '6px 0 0' }}>Last download failed, so the last good copy is running: {be.error}</div>}</td></tr>
          <tr><th>Dashboard data sheet</th><td><a href={data.dataSheetUrl} target="_blank" rel="noreferrer">Open</a> <span className="sub">(users, settings, change history, connected sheets)</span></td></tr>
          <tr><th>Web app link</th><td>
            <form style={{ display: 'flex', gap: 8 }} onSubmit={(e) => {
              e.preventDefault();
              try { setServer(String(new FormData(e.currentTarget).get('server') ?? '')); setFlash({ ok: 'Web app link saved in this browser.' }); reload(); }
              catch (err) { setFlash({ err: (err as Error).message }); }
            }}>
              <input name="server" defaultValue={getServer()} style={{ flex: 1 }} placeholder="https://script.google.com/macros/s/…/exec" />
              <button type="submit" className="ghost">Save link</button>
            </form>
            <span className="sub">The /exec link from Apps Script (Deploy &gt; Manage deployments). Change it only if you made a new deployment.</span>
          </td></tr>
          <tr><th>Link for your team</th><td>
            <div style={{ display: 'flex', gap: 8 }}>
              <input readOnly value={teamLink} onFocus={(e) => e.currentTarget.select()} style={{ flex: 1 }} />
              <button type="button" className="ghost" onClick={() => navigator.clipboard.writeText(teamLink).then(() => setFlash({ ok: 'Link copied. Send it to your team with their email and password.' }))}><Copy size={15} />Copy</button>
            </div>
            <span className="sub">Read-only on purpose: it's made from the web app link above. Opening it once connects a team member's browser to the server. They still need their own login.</span>
          </td></tr>
        </tbody></table>
        <div style={{ marginTop: 8 }}>
          <ActionForm action="updateBackend" onDone={reload}><button type="submit" className="ghost"><RefreshCw size={15} />Update backend now</button></ActionForm>
          {!be.loader && (
            <div className="warnbox" style={{ marginTop: 10, marginBottom: 0 }}>
              <b>One last paste, then updates are automatic for good.</b> The new Code.gs is a small loader that fetches the latest version from GitHub by itself, so Google's Apps Script API block no longer matters.
              <ol style={{ margin: '6px 0 0', paddingLeft: 20 }}>
                <li>Open <a href="https://raw.githubusercontent.com/roshan-054/support-dashboard/main/apps-script/Code.gs" target="_blank" rel="noreferrer">the new Code.gs</a>, select all and copy.</li>
                <li>In the Apps Script editor, paste it over Code.gs and press Ctrl+S.</li>
                <li>Deploy &gt; Manage deployments &gt; pencil icon &gt; Version: New version &gt; Deploy.</li>
              </ol>
            </div>
          )}
        </div>
      </div>

      <div className="card" style={{ marginBottom: 12 }}>
        <h2 className="withicon"><Database size={18} />Automatic sync to the dashboard database</h2>
        <p className="sub">Copies all your data (orders, calls, warehouse and every connected sheet) from the Google Sheets into the dashboard data sheet, cleaned, one "(live copy)" tab each. Pages read this copy, so they open fast. Calls and warehouse updates made in the dashboard show at once.</p>
        <ActionForm action="saveSync" onDone={reload} className="row-form">
          <label className="check"><input type="checkbox" name="on" defaultChecked={data.sync.on} /> Sync automatically</label>
          <label>Every
            <select name="minutes" defaultValue={String(data.sync.minutes)}>
              {data.syncMinutes.map((m) => <option key={m} value={m}>{m} minute{m > 1 ? 's' : ''}</option>)}
            </select>
          </label>
          <div style={{ alignSelf: 'end' }}><button type="submit">Save</button></div>
        </ActionForm>
        <p className="sub" style={{ marginTop: 8 }}>Each sync reads about 10,000 rows, so 1 minute is the fastest. On a free Gmail account Google allows about 90 minutes of automatic runs a day, so 5 or 10 minutes is safer there.</p>
        <table style={{ marginTop: 8 }}>
          <thead><tr><th>Data</th><th>Rows copied</th><th>Last sync</th><th></th></tr></thead>
          <tbody>
            {data.syncRun?.running && <tr><td colSpan={4}><span className="spin" /> Sync running now (started {ago(data.syncRun.startedAt)}). This table fills in when it finishes, usually within 2 minutes.</td></tr>}
            {Object.keys(data.syncStatus).length === 0 && !data.syncRun?.running && <tr><td colSpan={4} className="sub">Not synced yet. Click Sync now, or wait for the next automatic sync.</td></tr>}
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
        <p className="sub">Paste the link of each sheet and share each sheet with the Google account that owns the Apps Script. You can change these any time. To add any other sheet and choose how it is shown, use <a href="#/sheets">Sheets</a>.</p>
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
        <p className="sub">Add any other Google Sheet by its link and choose how it is shown. Share it with the Google account that owns the Apps Script (Viewer to read it, Editor to add rows from the dashboard). The sheets then appear on the Sheets page.</p>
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
