import { getServer } from '../api';
import { ActionForm, ago, Loading, useAuth, useData, type User } from '../lib';

type SheetLink = { url: string; tab: string };
type Data = {
  sheets: Record<'orders' | 'calls' | 'warehouse', SheetLink>;
  users: User[]; roles: Record<string, string>; permissions: [string, string][]; dataSheetUrl: string;
  backend: { sha: string; version: string; updatedAt: string; updatedBy: string; checkedAt: string; error: string; autoUpdate: boolean; dataRefresh?: boolean };
  dataAt?: string;
};

const SHEETS: ['orders' | 'calls' | 'warehouse', string, string][] = [
  ['orders', 'Master sheet (Shopify orders)', 'Tab with the Shopify orders'],
  ['calls', 'Call sheet (Support call 2026)', 'Tab with the calls'],
  ['warehouse', 'Warehouse sheet (Orders Packed by details)', 'Tab with packed orders'],
];
const isSheetLink = (u: string) => /\/spreadsheets\/d\/[a-zA-Z0-9_-]{20,}/.test(u) || /^[a-zA-Z0-9_-]{20,}$/.test(u.trim());

export default function Settings() {
  const { user: me } = useAuth();
  const { data, error, loading, reload } = useData<Data>('settings', {});
  if (!data) return <><h1>Settings</h1><Loading error={error} loading={loading} /></>;
  const be = data.backend;
  const teamLink = `${location.origin}${location.pathname}?server=${encodeURIComponent(getServer())}`;

  return (
    <>
      <h1>Settings</h1>
      <p className="sub">Only admins can see this page.</p>

      <div className="card" style={{ marginBottom: 12 }}>
        <h2>Server (Apps Script web app)</h2>
        <p className="sub">The server updates itself from GitHub every hour, like VMS. Use the button to update right away.</p>
        <table><tbody>
          <tr><th>Running version</th><td>{be.version ? `Version ${be.version}` : 'Installed by hand'}{be.sha && <span className="sub"> · {be.sha}</span>}{be.updatedAt && <span className="sub"> · updated {ago(be.updatedAt)}{be.updatedBy && ` by ${be.updatedBy}`}</span>}</td></tr>
          <tr><th>Automatic updates</th><td>{be.autoUpdate ? 'On, every hour' : 'Off: run setup again in the Apps Script editor'}{be.checkedAt && <span className="sub"> · last check {ago(be.checkedAt)}</span>}{be.error && <div className="err" style={{ margin: '6px 0 0' }}>{be.error}</div>}</td></tr>
          <tr><th>Copy of your sheets</th><td>Last read {ago(data.dataAt)} · {be.dataRefresh ? 'refreshed every 10 minutes' : 'automatic refresh is being switched on'}<div className="sub" style={{ margin: 0 }}>Pages read this copy, kept in the dashboard data sheet ("Orders (live copy)" tab), so they open fast. Calls and warehouse updates made here show at once.</div></td></tr>
          <tr><th>Dashboard data sheet</th><td><a href={data.dataSheetUrl} target="_blank" rel="noreferrer">Open</a> <span className="sub">(users, settings, change history, connected sheets)</span></td></tr>
          <tr><th>Link for your team</th><td><input readOnly value={teamLink} onFocus={(e) => e.currentTarget.select()} style={{ width: '100%' }} /><span className="sub">Opening this once connects their browser to the server. They still need their own login.</span></td></tr>
        </tbody></table>
        <div style={{ marginTop: 8 }}>
          <ActionForm action="updateBackend" onDone={reload}><button type="submit" className="ghost">Update backend now</button></ActionForm>
        </div>
      </div>

      <div className="card" style={{ marginBottom: 12 }}>
        <h2>Main Google Sheets</h2>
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

      <div className="card scroll" style={{ marginBottom: 12 }}>
        <h2>Users and permissions</h2>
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
          <label>Name<input name="name" required placeholder="Bhoomi" /></label>
          <label>Email<input name="email" type="email" required placeholder="bhoomi@gmail.com" /></label>
          <label>Password (8+)<input name="password" type="password" required minLength={8} autoComplete="new-password" /></label>
          <label>Role
            <select name="role" defaultValue="caller">
              {Object.entries(data.roles).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
          </label>
          <div><button type="submit">Add user</button></div>
        </ActionForm>
        <p className="sub" style={{ marginTop: 10 }}>
          Roles: <b>Support / calling</b> logs calls and adds rows to connected sheets · <b>Warehouse</b> updates the warehouse queue · <b>Manager</b> sees and edits everything except Settings · <b>View only</b> sees the overview and sheets · <b>Admin</b> also manages Settings.
        </p>
      </div>
    </>
  );
}
