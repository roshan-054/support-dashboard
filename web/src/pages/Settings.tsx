import { ActionForm, ago, Loading, useAuth, useData, type User } from '../lib';

type SheetLink = { url: string; tab: string };
type Data = {
  sheets: Record<'orders' | 'calls' | 'warehouse', SheetLink>; syncStatus: Record<string, { at: string; detail: string }>;
  users: User[]; syncKey: string; dashboardUrl: string; roles: Record<string, string>; permissions: [string, string][];
  script: { version?: string; at?: string; error?: string; updated?: boolean; message?: string };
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
  const st = data.syncStatus;
  const lastPush = Object.entries(st).filter(([k]) => k.startsWith('push_')).map(([, v]) => v.at).sort().pop();

  return (
    <>
      <h1>Settings</h1>
      <p className="sub">Only admins can see this page.</p>

      <div className="card" style={{ marginBottom: 12 }}>
        <h2>Google Sheets sync (Apps Script)</h2>
        <p className="sub">The first time only: in the sync script run <b>setDashboardUrl</b> and <b>setSyncKey</b> with these two values (see the README). After that the script updates itself.</p>
        <div className="row-form">
          <label style={{ gridColumn: 'span 2' }}>Dashboard URL<input readOnly value={data.dashboardUrl} /></label>
          <label style={{ gridColumn: 'span 2' }}>Sync key (keep private)<input readOnly value={data.syncKey || 'Click "Create sync key"'} style={{ fontFamily: 'monospace' }} /></label>
        </div>
        <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <ActionForm action="createSyncKey" onDone={reload}>
            <button type="submit" className={data.syncKey ? 'ghost' : ''}>{data.syncKey ? 'Replace sync key' : 'Create sync key'}</button>
          </ActionForm>
          <ActionForm action="requestScriptUpdate" onDone={reload}><button type="submit" className="ghost">Update sync script now</button></ActionForm>
        </div>
        <table style={{ marginTop: 12 }}><tbody>
          <tr><th>Sync script version</th><td>{data.script.version ?? 'not reported yet'} {data.script.at && <span className="sub">· checked {ago(data.script.at)}</span>}{data.script.error && <div className="err" style={{ margin: '6px 0 0' }}>{data.script.error}</div>}{data.script.message && !data.script.error && <div className="sub" style={{ margin: 0 }}>{data.script.message}</div>}</td></tr>
          <tr><th>Sheet rows sent to the dashboard</th><td>{ago(lastPush)}</td></tr>
          <tr><th>Dashboard changes written to the sheets</th><td>{ago(st.pull?.at)} {st.pull?.detail && `(${st.pull.detail})`}</td></tr>
        </tbody></table>
      </div>

      <div className="card" style={{ marginBottom: 12 }}>
        <h2>Main Google Sheets</h2>
        <p className="sub">Paste the link of each sheet. The sync reads these links, so you can change them here any time. To add any other sheet and choose how it is shown, use <a href="#/sheets">Sheets</a>.</p>
        <ActionForm action="saveSheets" onDone={reload} className="grid">
          {SHEETS.map(([k, label, tabLabel]) => {
            const s = data.sheets[k];
            return (
              <div key={k} className="row-form">
                <label style={{ gridColumn: 'span 2' }}>{label}
                  <input name={`${k}_url`} defaultValue={s.url} placeholder="https://docs.google.com/spreadsheets/d/…/edit" />
                  <span>{s.url ? (isSheetLink(s.url) ? <>✓ Sheet found · last sync {ago(st[`push_${k}`]?.at)} {st[`push_${k}`]?.detail && `(${st[`push_${k}`].detail})`}</> : '✗ Not a Google Sheets link') : 'Not set'}</span>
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
          <thead><tr><th>Name</th><th>Username</th><th>Role</th><th>Access</th><th>Last login</th><th></th></tr></thead>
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
          <label>Username<input name="username" required pattern="[a-zA-Z0-9._\-]{3,30}" placeholder="bhoomi" /></label>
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
