import { useCallback, useEffect, useState } from 'react';
import { admin, connection, db, setWebAppUrl, type Role, type Staff } from '../api';
import { isWebAppUrl, saveConnection, teamLink } from '../config';
import { fmtWhen } from '../lib';

type Status = {
  sheets: { calls: string; warehouse: string };
  shopify: { store: string; mode: '' | 'token' | 'client'; token: string; clientId: string; includeCustomer: boolean };
  database: { index?: string[]; applied?: string[]; pending?: string[]; error?: string };
  schedule?: { everyMinutes: number; options: number[]; active: boolean };
  lastRun: { at: string; result: unknown } | null;
  script: { version: string; loadedAt: string };
};

type SyncInfo = Record<string, { at: string; rows: number | null; message: string | null }>;

const SOURCE_NAMES: Record<string, string> = {
  'sheet:cs_calls': 'Call sheet (Order_confirmation_call)',
  'sheet:wh_orders': 'Warehouse sheet (Website)',
  'sheet:rto_calls': 'Call sheet (RTO Calls)',
  'shopify:orders': 'Shopify orders',
};

function useAction() {
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const run = useCallback(async <T,>(name: string, fn: () => Promise<T>, okText?: (r: T) => string) => {
    setBusy(name);
    setMsg(null);
    try {
      const r = await fn();
      if (okText) setMsg({ ok: true, text: okText(r) });
      return r;
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
      return undefined;
    } finally {
      setBusy('');
    }
  }, []);
  return { busy, msg, run, setMsg };
}

function Msg({ msg }: { msg: { ok: boolean; text: string } | null }) {
  if (!msg) return null;
  return <p className={msg.ok ? 'okmsg' : 'error'}>{msg.text}</p>;
}

function everyLabel(m: number) {
  if (m < 60) return m === 1 ? 'Every minute' : `Every ${m} minutes`;
  return m === 60 ? 'Every hour' : `Every ${m / 60} hours`;
}

function SyncSchedule({ status, onSaved }: { status: Status | null; onSaved: (s: Status) => void }) {
  const act = useAction();
  const current = status?.schedule?.everyMinutes ?? 10;
  const [pick, setPick] = useState(current);
  useEffect(() => setPick(current), [current]);
  if (status && !status.schedule) {
    return <p className="sub">Runs by itself every 10 minutes. The option to change this appears once Apps Script picks up the latest code (within about 10 minutes).</p>;
  }
  const options = status?.schedule?.options ?? [1, 5, 10, 15, 30, 60, 120, 240, 360, 480, 720];
  return (
    <div className="schedule">
      <label className="inline">
        Sync automatically
        <select value={pick} onChange={(e) => setPick(Number(e.target.value))} disabled={!status || !!act.busy}>
          {options.map((m) => <option key={m} value={m}>{everyLabel(m)}</option>)}
        </select>
      </label>
      <button
        className="ghost"
        disabled={!status || !!act.busy || (pick === current && !!status?.schedule?.active)}
        onClick={() => act.run('save', () => admin<Status>('setSyncEvery', { minutes: pick }), () => `Saved. ${everyLabel(pick)}.`).then((s) => s && onSaved(s))}
      >
        {act.busy ? 'Saving…' : 'Save'}
      </button>
      {status?.schedule && !status.schedule.active ? <span className="error">The automatic sync is off. Press Save to turn it on.</span> : null}
      <p className="sub">
        Google only allows these steps. Faster syncs use more of the daily Apps Script run time that Google allows, so 5 or 10 minutes is a good balance.
      </p>
      <Msg msg={act.msg} />
    </div>
  );
}

export type SettingsSection = 'sync' | 'connection' | 'sheets' | 'shopify' | 'users' | 'database';

export function Settings({ section, sync, onChanged }: { section: SettingsSection; sync: SyncInfo; onChanged: () => void }) {
  const conn = connection();
  const [webApp, setWebApp] = useState(conn.webAppUrl);
  const [status, setStatus] = useState<Status | null>(null);
  const [statusError, setStatusError] = useState('');
  const top = useAction();

  const loadStatus = useCallback(async () => {
    setStatusError('');
    try {
      setStatus(await admin<Status>('status'));
    } catch (e) {
      setStatusError((e as Error).message);
    }
  }, []);

  const needsStatus = section !== 'connection' && section !== 'users';
  useEffect(() => {
    if (conn.webAppUrl && needsStatus) loadStatus();
  }, [conn.webAppUrl, loadStatus, needsStatus]);

  function saveWebApp() {
    const url = webApp.trim();
    if (!isWebAppUrl(url)) {
      setStatusError(
        url.endsWith('/dev')
          ? 'That is the /dev test link, which only works inside the Apps Script editor. Use Deploy > Manage deployments > Web app URL (ends with /exec).'
          : 'Paste the Web app URL from Apps Script (Deploy > Manage deployments). It ends with /exec.',
      );
      return;
    }
    const next = { ...conn, webAppUrl: url };
    saveConnection(next);
    setWebAppUrl(url);
    // let the Apps Script remember it too, so showDashboardLink gives the full team link
    admin('setWebAppUrl', { url }).catch(() => undefined);
    loadStatus();
  }

  return (
    <div className="settings">
      {section === 'sync' ? (
      <section className="card">
        <header className="card-head"><h2>Data sync</h2></header>
        <table className="plain">
          <tbody>
            {Object.keys(SOURCE_NAMES).map((k) => (
              <tr key={k}>
                <td>{SOURCE_NAMES[k]}</td>
                <td>{sync[k] ? fmtWhen(sync[k].at) : 'not synced yet'}</td>
                <td className="num">{sync[k]?.rows != null ? `${sync[k].rows} rows` : ''}</td>
                <td className={sync[k]?.message?.startsWith('Error') ? 'error' : 'sub'}>{sync[k]?.message ?? ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <SyncSchedule status={status} onSaved={setStatus} />
        <div className="row">
          <button
            className="primary"
            disabled={!!top.busy}
            onClick={() => top.run('sync', () => admin('syncNow'), () => 'Sync finished.').then(() => onChanged())}
          >
            {top.busy === 'sync' ? 'Syncing… (up to a few minutes)' : 'Sync now'}
          </button>
          <button
            className="ghost"
            disabled={!!top.busy}
            onClick={() => top.run('resync', () => admin('resyncSheets'), () => 'All sheet rows sent again.').then(() => onChanged())}
          >
            Send all sheet rows again
          </button>
        </div>
        <Msg msg={top.msg} />
        {status ? (
          <p className="sub">
            Apps Script code version {status.script.version || '?'}, loaded {fmtWhen(status.script.loadedAt)}. Last run {fmtWhen(status.lastRun?.at)}.
          </p>
        ) : null}
      </section>
      ) : null}

      {section === 'connection' || !conn.webAppUrl ? (
      <section className="card">
        <header className="card-head"><h2>Team link</h2></header>
        <p className="sub">Share this link with your team once. It holds no passwords or secret keys; everyone still signs in.</p>
        <div className="row">
          <input readOnly value={teamLink(conn)} onFocus={(e) => e.target.select()} className="grow" />
          <button className="ghost" onClick={() => navigator.clipboard.writeText(teamLink(conn))}>Copy</button>
        </div>
        <label>
          Apps Script web app URL
          <div className="row">
            <input className="grow" value={webApp} onChange={(e) => setWebApp(e.target.value)} placeholder="https://script.google.com/macros/s/…/exec" />
            <button className="ghost" onClick={saveWebApp}>Save</button>
          </div>
        </label>
      </section>
      ) : null}

      {statusError ? <p className="error">{statusError}</p> : null}
      {section === 'users' ? <Users /> : null}
      {status ? (
        <>
          {section === 'sheets' ? <Sheets status={status} onSaved={setStatus} /> : null}
          {section === 'shopify' ? <Shopify status={status} onSaved={setStatus} /> : null}
          {section === 'database' ? <Database status={status} reload={loadStatus} /> : null}
        </>
      ) : needsStatus && conn.webAppUrl && !statusError ? (
        <p className="sub">Loading settings…</p>
      ) : null}
    </div>
  );
}

function Sheets({ status, onSaved }: { status: Status; onSaved: (s: Status) => void }) {
  const [calls, setCalls] = useState('');
  const [warehouse, setWarehouse] = useState('');
  const a = useAction();
  const link = (id: string) => (id ? `https://docs.google.com/spreadsheets/d/${id}/edit` : '');
  return (
    <section className="card">
      <header className="card-head"><h2>Google Sheets</h2></header>
      <p className="sub">The Google account that runs the Apps Script must be able to open both sheets.</p>
      <label>
        Customer support sheet (tabs Order_confirmation_call and RTO Calls)
        <input value={calls} onChange={(e) => setCalls(e.target.value)} placeholder={link(status.sheets.calls) || 'Paste the sheet link'} />
      </label>
      <label>
        Warehouse sheet (tab Website)
        <input value={warehouse} onChange={(e) => setWarehouse(e.target.value)} placeholder={link(status.sheets.warehouse) || 'Paste the sheet link'} />
      </label>
      <button
        className="primary"
        disabled={!!a.busy || (!calls && !warehouse)}
        onClick={() =>
          a.run('save', () => admin<Status>('saveSheets', { ...(calls ? { calls } : {}), ...(warehouse ? { warehouse } : {}) }), () => 'Saved. They sync on the next run.').then((s) => {
            if (s) { onSaved(s); setCalls(''); setWarehouse(''); }
          })
        }
      >
        Save sheet links
      </button>
      <Msg msg={a.msg} />
    </section>
  );
}

function Shopify({ status, onSaved }: { status: Status; onSaved: (s: Status) => void }) {
  const s = status.shopify;
  const [store, setStore] = useState(s.store);
  const [mode, setMode] = useState<'token' | 'client'>(s.mode === 'client' ? 'client' : 'token');
  const [token, setToken] = useState('');
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [includeCustomer, setIncludeCustomer] = useState(s.includeCustomer);
  const a = useAction();

  const saved = s.mode === 'token' ? `Access token saved (${s.token})` : s.mode === 'client' ? `App credentials saved (client ID ${s.clientId})` : 'Not set up yet';

  function save() {
    const p: Record<string, unknown> = { store, includeCustomer };
    if (mode === 'token' && token) p.token = token;
    if (mode === 'client' && clientId && clientSecret) { p.clientId = clientId; p.clientSecret = clientSecret; }
    a.run('save', () => admin<Status>('saveShopify', p), () => 'Saved and tested: Shopify answered. Orders sync on the next run.').then((r) => {
      if (r) { onSaved(r); setToken(''); setClientSecret(''); setClientId(''); }
    });
  }

  return (
    <section className="card">
      <header className="card-head"><h2>Shopify</h2></header>
      <p className="sub">
        {saved}. Kept only in your Apps Script (Script properties), never in the website or GitHub. The app needs the <code>read_orders</code> access scope.
      </p>
      <label>
        Store address
        <input value={store} onChange={(e) => setStore(e.target.value)} placeholder="your-store.myshopify.com" />
      </label>
      <div className="row">
        <label className="radio"><input type="radio" checked={mode === 'token'} onChange={() => setMode('token')} /> Admin API access token (shpat_…)</label>
        <label className="radio"><input type="radio" checked={mode === 'client'} onChange={() => setMode('client')} /> Dev Dashboard app (client ID + secret)</label>
      </div>
      {mode === 'token' ? (
        <label>
          Access token {s.mode === 'token' ? '(leave empty to keep the saved one)' : ''}
          <input type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} placeholder="shpat_…" />
        </label>
      ) : (
        <div className="grid-2 tight">
          <label>
            Client ID
            <input autoComplete="off" value={clientId} onChange={(e) => setClientId(e.target.value)} />
          </label>
          <label>
            Client secret
            <input type="password" autoComplete="off" value={clientSecret} onChange={(e) => setClientSecret(e.target.value)} />
          </label>
        </div>
      )}
      <label className="check">
        <input type="checkbox" checked={includeCustomer} onChange={(e) => setIncludeCustomer(e.target.checked)} />
        Also copy customer name, phone and city (needed later for calling from the dashboard; the app also needs customer data access)
      </label>
      <div className="row">
        <button className="primary" disabled={!!a.busy || !store} onClick={save}>{a.busy === 'save' ? 'Testing…' : 'Save and test'}</button>
        <button
          className="ghost"
          disabled={!!a.busy || !s.mode}
          onClick={() => confirm('Fetch all orders again from 1 Jan 2026 on the next runs?') && a.run('reset', () => admin<Status>('resetShopifySync'), () => 'Done. All orders are fetched again on the next runs.')}
        >
          Fetch all orders again
        </button>
      </div>
      <Msg msg={a.msg} />
    </section>
  );
}

function Users() {
  const [staff, setStaff] = useState<Staff[]>([]);
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [role, setRole] = useState<Role>('viewer');
  const a = useAction();

  const load = useCallback(async () => {
    const { data } = await db().from('staff').select('user_id,email,name,role,active').order('email');
    setStaff((data as Staff[]) ?? []);
  }, []);
  useEffect(() => { load(); }, [load]);

  async function add() {
    const r = await a.run('add', () => admin<{ email: string; password: string }>('addUser', { email, name, role }), (r) => `Login ready. Email: ${r.email}  Password: ${r.password}  (send it privately; it is not shown again)`);
    if (r) { setEmail(''); setName(''); load(); }
  }

  return (
    <section className="card">
      <header className="card-head"><h2>Users</h2></header>
      <table className="plain">
        <thead>
          <tr><th>Email</th><th>Name</th><th>Role</th><th>Active</th><th /></tr>
        </thead>
        <tbody>
          {staff.map((u) => (
            <tr key={u.user_id}>
              <td>{u.email}</td>
              <td>{u.name}</td>
              <td>
                <select value={u.role} onChange={(e) => a.run('role', () => admin('updateUser', { userId: u.user_id, role: e.target.value })).then(load)}>
                  <option value="admin">Admin</option>
                  <option value="cs">Customer support</option>
                  <option value="warehouse">Warehouse</option>
                  <option value="viewer">Viewer</option>
                </select>
              </td>
              <td>
                <input type="checkbox" checked={u.active} onChange={(e) => a.run('active', () => admin('updateUser', { userId: u.user_id, active: e.target.checked })).then(load)} aria-label="Active" />
              </td>
              <td>
                <button
                  className="ghost small"
                  onClick={() => confirm(`Make a new password for ${u.email}?`) && a.run('pw', () => admin<{ password: string }>('resetPassword', { userId: u.user_id }), (r) => `New password for ${u.email}: ${r.password}`)}
                >
                  New password
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="row add-user">
        <input className="grow" type="email" placeholder="email@company.com" value={email} onChange={(e) => setEmail(e.target.value)} />
        <input placeholder="Name" value={name} onChange={(e) => setName(e.target.value)} />
        <select value={role} onChange={(e) => setRole(e.target.value as Role)}>
          <option value="viewer">Viewer</option>
          <option value="cs">Customer support</option>
          <option value="warehouse">Warehouse</option>
          <option value="admin">Admin</option>
        </select>
        <button className="primary" disabled={!email || !!a.busy} onClick={add}>Add user</button>
      </div>
      <Msg msg={a.msg} />
    </section>
  );
}

type LogRow = { at: string; email: string; action: string; detail: string; ok: boolean };

function Database({ status, reload }: { status: Status; reload: () => void }) {
  const d = status.database;
  const [sql, setSql] = useState('');
  const [result, setResult] = useState<{ rows: Record<string, unknown>[] | unknown; count: number | null } | null>(null);
  const [log, setLog] = useState<LogRow[]>([]);
  const a = useAction();

  const loadLog = useCallback(async () => {
    const { data } = await db().from('admin_log').select('at,email,action,detail,ok').order('at', { ascending: false }).limit(15);
    setLog((data as LogRow[]) ?? []);
  }, []);
  useEffect(() => { loadLog(); }, [loadLog]);

  async function run() {
    const looksDangerous = /\b(drop|truncate|delete|alter|update)\b/i.test(sql);
    if (looksDangerous && !confirm('This SQL changes or deletes data. Run it?')) return;
    const r = await a.run('sql', () => admin<{ rows: Record<string, unknown>[]; count: number | null }>('runSql', { sql }), (r) => (r.count != null ? `Done. ${r.count} rows.` : 'Done.'));
    if (r) setResult(r);
    loadLog();
  }

  const rows = result && Array.isArray(result.rows) ? (result.rows as Record<string, unknown>[]) : [];
  const cols = rows.length ? Object.keys(rows[0]) : [];

  return (
    <section className="card">
      <header className="card-head"><h2>Database</h2></header>
      {d.error ? (
        <p className="error">{d.error}</p>
      ) : (
        <p className="sub">
          {d.applied?.length ?? 0} of {d.index?.length ?? 0} database updates applied.
          {d.pending?.length ? ` Waiting: ${d.pending.join(', ')}.` : ' Up to date.'} New updates from GitHub are applied by themselves every 10 minutes.
        </p>
      )}
      <button className="ghost" disabled={!!a.busy} onClick={() => a.run('apply', () => admin<{ applied: string[] }>('applyUpdates'), (r) => (r.applied.length ? `Applied: ${r.applied.join(', ')}` : 'Already up to date.')).then(reload)}>
        Apply database updates now
      </button>

      <label>
        Run SQL (admins only; every run is logged)
        <textarea rows={6} value={sql} onChange={(e) => setSql(e.target.value)} placeholder="select count(*) from orders;" spellCheck={false} />
      </label>
      <button className="primary" disabled={!sql.trim() || !!a.busy} onClick={run}>{a.busy === 'sql' ? 'Running…' : 'Run SQL'}</button>
      <Msg msg={a.msg} />
      {cols.length ? (
        <div className="table-wrap result">
          <table>
            <thead><tr>{cols.map((c) => <th key={c}>{c}</th>)}</tr></thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i}>{cols.map((c) => <td key={c}>{typeof r[c] === 'object' && r[c] !== null ? JSON.stringify(r[c]) : String(r[c] ?? '')}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      {log.length ? (
        <>
          <h3>Recent admin actions</h3>
          <table className="plain log">
            <tbody>
              {log.map((l, i) => (
                <tr key={i}>
                  <td>{fmtWhen(l.at)}</td>
                  <td>{l.email}</td>
                  <td>{l.action}</td>
                  <td className={l.ok ? '' : 'error'}><code>{(l.detail || '').slice(0, 140)}</code></td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      ) : null}
    </section>
  );
}
