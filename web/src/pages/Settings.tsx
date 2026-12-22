import { useCallback, useEffect, useState } from 'react';
import { CALL_OPTION_LABELS, COMPLAINT_OPTION_LABELS, DEFAULT_CALL_OPTIONS, loadCallOptions, withDefaults, type CallOptions } from '../callOptions';
import { admin, connection, db, setWebAppUrl, type Role, type Staff } from '../api';
import { isWebAppUrl, saveConnection, teamLink } from '../config';
import { fmtWhen } from '../lib';
import { DbPanel, type CompareResult } from '../components/DbPanel';
import { DEFAULT_BRAND, defaultIcon, fromRow, imageToDataUrl, setBrand, useBranding, type Brand } from '../branding';

type ExtraSource = { name: string; label: string; sheetId: string; tab: string; headerRow: number; includePersonal?: boolean; columns?: string[] };

type Status = {
  home?: 'supabase' | 'apps-script';
  google?: { email: string | null };
  sheets: { calls: string; warehouse: string; extra?: ExtraSource[] };
  shopify: { store: string; mode: '' | 'token' | 'client'; token: string; clientId: string; includeCustomer: boolean };
  database: { index?: string[]; applied?: string[]; pending?: string[]; error?: string } | null;
  schedule?: { everyMinutes: number; options: number[]; active: boolean; live?: number };
  lastRun: { at: string; result: unknown } | null;
  queue?: { pending: boolean };
  compare?: CompareResult | null;
  script: { version: string; loadedAt: string };
  budget?: { used: number; limit: number; level: number; pausedAt: string };
};

type SyncInfo = Record<string, { at: string; rows: number | null; message: string | null }>;

const SOURCE_NAMES: Record<string, string> = {
  'sheet:cs_calls': 'Call sheet (Order_confirmation_call)',
  'sheet:wh_orders': 'Warehouse sheet (Website)',
  'sheet:rto_calls': 'Call sheet (RTO Calls)',
  'sheet:write': 'Dashboard calls, remarks and complaints written to the sheet',
  'shopify:orders': 'Shopify orders',
  'shopify:returns': 'Shopify address + SKU (returned orders)',
  'shopify:backfill': 'Shopify address + SKU (last 120 days)',
  'shopify:backfill3': 'Shopify street address (last 60 days)',
  'shopify:backfill4': 'Shopify customer email (last 60 days)',
  'shopify:coupons': 'Shopify coupon codes (all orders)',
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
        Catch-up sync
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
        {status?.schedule?.live
          ? `Live sync is on for ${status.schedule.live} sheet${status.schedule.live > 1 ? 's' : ''}: an edit reaches the dashboard within seconds. This timer is only the catch-up for changes made by other tools (imports, scripts).`
          : 'Live sync (edits reach the dashboard within seconds) switches on at the next sync run.'}{' '}
        Google only allows these steps; 10 minutes is a good catch-up.
      </p>
      <Msg msg={act.msg} />
    </div>
  );
}

// Settings show the last answer from Apps Script straight away and refresh it in the background,
// so the page never sits on a loading screen. Only masked tokens are in it.
const STATUS_KEY = 'dashboard.settingsStatus';
function cachedStatus(): Status | null {
  try { return JSON.parse(localStorage.getItem(STATUS_KEY) || 'null'); } catch { return null; }
}
function cacheStatus(s: Status) {
  try { localStorage.setItem(STATUS_KEY, JSON.stringify(s)); } catch { /* storage full or blocked */ }
}

export type SettingsSection = 'sync' | 'connection' | 'sheets' | 'shopify' | 'users' | 'database' | 'branding' | 'calls' | 'complaints';

export function Settings({ section, sync, onChanged }: { section: SettingsSection; sync: SyncInfo; onChanged: () => void }) {
  const conn = connection();
  const [webApp, setWebApp] = useState(conn.webAppUrl);
  const [status, setStatusRaw] = useState<Status | null>(cachedStatus);
  const [statusError, setStatusError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const top = useAction();

  const setStatus = useCallback((s: Status) => {
    setStatusRaw((prev) => {
      // a quick ("lite") answer has no database part: keep the one we had
      const next = { ...s, database: s.database ?? prev?.database ?? null };
      cacheStatus(next);
      return next;
    });
  }, []);

  const loadStatus = useCallback(async () => {
    setStatusError('');
    setRefreshing(true);
    try {
      setStatus(await admin<Status>('status', { lite: section !== 'database' }, 60000));
    } catch (e) {
      setStatusError((e as Error).message);
    } finally {
      setRefreshing(false);
    }
  }, [section, setStatus]);

  const inSupabase = status?.home === 'supabase';
  const needsStatus = section !== 'connection' && section !== 'users' && section !== 'branding' && section !== 'calls' && section !== 'complaints';
  // Settings come straight from the database (Apps Script copies them there after every sync and change).
  // Apps Script is asked only when the database has no copy yet (first run after this update).
  useEffect(() => {
    if (!needsStatus) return;
    let alive = true;
    db().from('app_settings').select('data').eq('id', 1).maybeSingle().then(({ data, error }) => {
      if (!alive) return;
      if (!error && data?.data) setStatus(data.data as Status);
      else if (conn.webAppUrl) loadStatus();
    });
    const ch = db()
      .channel('app-settings')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'app_settings' }, (msg) => {
        const row = msg.new as { data?: Status } | undefined;
        if (row?.data) setStatus(row.data);
      })
      .subscribe();
    return () => { alive = false; db().removeChannel(ch); };
  }, [conn.webAppUrl, loadStatus, needsStatus, setStatus]);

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
        <table className="plain stack">
          <tbody>
            {[
              // one-time Shopify passes only show once they have run
              ...Object.entries(SOURCE_NAMES).filter(([k]) => !/^(shopify:backfill\d?|shopify:coupons|sheet:write)$/.test(k) || sync[k]),
              ...(status?.sheets.extra ?? []).map((x) => [`extra:${x.name}`, `${x.label} (${x.tab})`] as [string, string]),
            ].map(([k, label]) => (
              <tr key={k}>
                <td>{label}</td>
                <td>{sync[k] ? fmtWhen(sync[k].at) : 'not synced yet'}</td>
                <td className="num">{sync[k]?.rows != null ? `${sync[k].rows} rows` : ''}</td>
                <td className={sync[k]?.message?.startsWith('Error') ? 'error' : 'sub'}>{sync[k]?.message ?? ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {inSupabase ? (
          <p className="sub">The sync runs inside Supabase: sheets and Shopify every minute, More sheets every 5 minutes, and dashboard calls reach the sheet within seconds. The times above show when data last changed.</p>
        ) : <SyncSchedule status={status} onSaved={setStatus} />}
        <div className="row">
          <button
            className="primary"
            disabled={!!top.busy}
            onClick={() => top.run('sync', () => admin('syncNow'), () => (inSupabase ? 'New data arrives within a minute.' : 'Sync finished.')).then(() => onChanged())}
          >
            {top.busy === 'sync' ? 'Syncing… (up to a few minutes)' : 'Sync now'}
          </button>
          <button
            className="ghost"
            disabled={!!top.busy}
            onClick={() => top.run('resync', () => admin('resyncSheets'), () => (inSupabase ? 'All sheets are read again within a minute.' : 'All sheet rows sent again.')).then(() => onChanged())}
          >
            Send all sheet rows again
          </button>
        </div>
        <Msg msg={top.msg} />
        {status && inSupabase ? <p className="sub">Last read {fmtWhen(status.lastRun?.at)}. Database version {status.script.version || '?'}.</p> : null}
        {status && !inSupabase ? (
          <p className="sub">
            Apps Script code version {status.script.version || '?'}, loaded {fmtWhen(status.script.loadedAt)}. Last run {fmtWhen(status.lastRun?.at)}.
            {status.budget ? (
              <> Google web requests in the last 24 h: {status.budget.used.toLocaleString('en-IN')} of {status.budget.limit.toLocaleString('en-IN')}
                {status.budget.pausedAt && Date.now() - Number(status.budget.pausedAt) < 30 * 60000 ? ' (Google limit reached: paused, trying again shortly).'
                  : status.budget.level === 2 ? ' (nearly used: only the essentials run, sheets every 5 min, Shopify every 15 min).'
                  : status.budget.level === 1 ? ' (over half used: optional jobs paused, Shopify every 5 min).' : '.'}</>
            ) : null}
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
        {inSupabase ? null : <label>
          Apps Script web app URL
          <div className="row">
            <input className="grow" value={webApp} onChange={(e) => setWebApp(e.target.value)} placeholder="https://script.google.com/macros/s/…/exec" />
            <button className="ghost" onClick={saveWebApp}>Save</button>
          </div>
        </label>}
      </section>
      ) : null}

      {needsStatus && conn.webAppUrl && (refreshing || statusError) ? (
        <p className={statusError ? 'error status-line' : 'sub status-line'}>
          {statusError ? <>{statusError} <button className="link-btn" onClick={loadStatus}>Try again</button></> : status ? 'Checking for the latest settings…' : 'Fetching settings (first time only)…'}
        </p>
      ) : null}
      {section === 'database' ? (
        <DbPanel
          sync={sync}
          compare={status?.compare ?? null}
          queued={!!status?.queue?.pending}
          scriptVersion={status?.script.version}
          onChanged={onChanged}
          onCompared={(c) => status && setStatus({ ...status, compare: c })}
        />
      ) : null}
      {section === 'users' ? <Users /> : null}
      {section === 'branding' ? <Branding /> : null}
      {section === 'calls' ? <CallSettings /> : null}
      {section === 'complaints' ? (
        <CallSettings
          key="complaints"
          labels={COMPLAINT_OPTION_LABELS}
          title="Complaints"
          sub="The choices in the Add complaint form. One per line: add a line to add a choice, delete it to remove, edit it to rename. An empty list goes back to the default list. Past complaints keep the tag they were saved with until you edit them."
          done="Saved. The complaint form uses the new lists the next time it opens."
        />
      ) : null}
      {section === 'sheets' ? <Sheets status={status} onSaved={setStatus} sync={sync} /> : null}
      {status ? (
        <>
          {section === 'shopify' ? <Shopify status={status} onSaved={setStatus} /> : null}
          {section === 'database' ? <Database status={status} reload={loadStatus} /> : null}
        </>
      ) : null}
    </div>
  );
}

function Sheets({ status, onSaved, sync }: { status: Status | null; onSaved: (s: Status) => void; sync: SyncInfo }) {
  const [calls, setCalls] = useState('');
  const [warehouse, setWarehouse] = useState('');
  const a = useAction();
  const link = (id: string) => (id ? `https://docs.google.com/spreadsheets/d/${id}/edit` : '');
  const robot = status?.google?.email;
  return (
    <>
      <GoogleKey status={status} onSaved={onSaved} />
      <section className="card">
        <header className="card-head"><h2>Main sheets</h2></header>
        <p className="sub">{robot ? <>Share both sheets with <code>{robot}</code> as Editor.</> : 'The Google account that runs the sync must be able to open both sheets.'}</p>
        <label>
          Customer support sheet (tabs Order_confirmation_call and RTO Calls)
          <input value={calls} onChange={(e) => setCalls(e.target.value)} placeholder={status ? link(status.sheets.calls) || 'Paste the sheet link' : 'Paste the sheet link'} />
        </label>
        <label>
          Warehouse sheet (tab Website)
          <input value={warehouse} onChange={(e) => setWarehouse(e.target.value)} placeholder={status ? link(status.sheets.warehouse) || 'Paste the sheet link' : 'Paste the sheet link'} />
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
      <ExtraSheets status={status} onSaved={onSaved} sync={sync} />
    </>
  );
}

const SETUP_SQL = `create extension if not exists http with schema extensions;
do $$ begin
  execute (select content from extensions.http_get('https://raw.githubusercontent.com/roshan-054/support-dashboard/main/supabase/setup.sql'));
end $$;
select count(*) as timers_running from cron.job where active;`;

type SheetCheck = { label: string; id: string; error: string | null };

/** Connects Supabase to Google Sheets: the one-time SQL, then the service account's key file. The key goes straight to
 *  Supabase Vault; the page keeps no copy and nothing shows it again. */
function GoogleKey({ status, onSaved }: { status: Status | null; onSaved: (s: Status) => void }) {
  const a = useAction();
  const [checks, setChecks] = useState<SheetCheck[] | null>(null);
  const [copied, setCopied] = useState(false);
  const on = status?.home === 'supabase';
  const robot = status?.google?.email;
  const ref = connection().supabaseUrl.match(/https:\/\/([^.]+)\./)?.[1] ?? '_';

  async function save(file?: File) {
    setChecks(null);
    const r = await a.run('google', async () => {
      let p: Record<string, unknown> = {};
      if (file) {
        let key: { client_email?: string; private_key?: string } = {};
        try { key = JSON.parse(await file.text()); } catch { /* reported below */ }
        if (!key.client_email || !key.private_key) throw new Error('That is not the key file. Choose the .json file Google downloaded.');
        p = { email: key.client_email, key: key.private_key };
      }
      return admin<{ checks: SheetCheck[]; on: boolean; status: Status }>('saveGoogle', p);
    }, (x) => (x.on ? 'Connected. Supabase now runs the sync; new data arrives within a minute.' : 'The key works, but not every main sheet opens yet. Share the sheets marked below, then press Check again.'));
    if (r) { setChecks(r.checks); onSaved(r.status); }
  }

  return (
    <section className="card">
      <header className="card-head">
        <h2>Google connection</h2>
        <span className={`badge ${on ? 'badge-good' : 'badge-idle'}`}>{on ? 'Connected' : 'Not connected yet'}</span>
      </header>
      <p className="sub">
        {on ? <>Supabase reads and writes the sheets as <code>{robot}</code>. Share every new sheet with it as Editor.</>
          : 'Supabase can sync the sheets by itself, without Apps Script. Do these two steps once.'}
      </p>
      {on ? null : (
        <div className="row">
          <span><b>1.</b> Copy the setup, paste it in the Supabase SQL Editor and press Run.</span>
          <button className="ghost" onClick={() => navigator.clipboard.writeText(SETUP_SQL).then(() => setCopied(true))}>{copied ? 'Copied' : 'Copy setup'}</button>
          <a href={`https://supabase.com/dashboard/project/${ref}/sql/new`} target="_blank" rel="noreferrer">Open SQL Editor</a>
        </div>
      )}
      <label>
        {on ? 'Replace the key file' : <span><b>2.</b> Choose the key file (.json) from Google Cloud. It is kept in Supabase Vault and never shown again.</span>}
        <input type="file" accept=".json,application/json" disabled={!!a.busy} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) save(f); }} />
      </label>
      {robot ? <div className="row"><button className="ghost" disabled={!!a.busy} onClick={() => save()}>{a.busy ? 'Checking…' : 'Check again'}</button></div> : a.busy ? <p className="sub">Checking…</p> : null}
      <Msg msg={a.msg} />
      {checks ? (
        <table className="plain">
          <tbody>
            {checks.map((c) => (
              <tr key={c.id}><td>{c.label}</td><td className={c.error ? 'error' : 'good'}>{c.error ?? 'Opens'}</td>
                <td><a href={`https://docs.google.com/spreadsheets/d/${c.id}/edit`} target="_blank" rel="noreferrer">Open sheet</a></td></tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </section>
  );
}

function ExtraSheets({ status, onSaved, sync }: { status: Status | null; onSaved: (s: Status) => void; sync: SyncInfo }) {
  const list = status?.sheets.extra;
  const [name, setName] = useState('');
  const [sheetLink, setSheetLink] = useState('');
  const [tabs, setTabs] = useState<string[] | null>(null);
  const [title, setTitle] = useState('');
  const [tab, setTab] = useState('');
  const [headerRow, setHeaderRow] = useState(1);
  const [personal, setPersonal] = useState(false);
  const a = useAction();
  const old = status && !status.sheets.extra; // Apps Script still runs the previous code

  const findTabs = () =>
    a.run('tabs', () => admin<{ title: string; tabs: string[] }>('listTabs', { link: sheetLink }, 90000)).then((r) => {
      if (r) { setTabs(r.tabs); setTitle(r.title); setTab(r.tabs[0] ?? ''); if (!name) setName(r.title); }
    });

  const add = () =>
    a.run(
      'add',
      () => admin<{ result: string; status: Status }>('addSource', { name, link: sheetLink, tab, headerRow, includePersonal: personal }),
      (r) => `Added: ${r.result}.`,
    ).then((r) => {
      if (r) { onSaved(r.status); setName(''); setSheetLink(''); setTabs(null); setTab(''); setHeaderRow(1); setPersonal(false); }
    });

  const remove = (x: ExtraSource) => {
    if (!window.confirm(`Stop syncing "${x.label}" and delete its copied rows from the database? The Google Sheet itself is not touched.`)) return;
    a.run('remove', () => admin<Status>('removeSource', { name: x.name }), () => `Removed ${x.label}.`).then((s) => s && onSaved(s));
  };

  return (
    <section className="card">
      <header className="card-head">
        <div>
          <h2>More sheets for analysis</h2>
          <p className="sub">Add any Google Sheet tab. It syncs with the others, and each row is kept with its own column names, so new reports can be built on it later.</p>
        </div>
      </header>
      {old ? <p className="sub">This option appears once Apps Script picks up the latest code (within about 10 minutes).</p> : null}
      {list && list.length ? (
        <table className="plain stack sources">
          <colgroup><col className="c-name" /><col className="c-tab" /><col /><col className="c-sync" /><col className="c-act" /></colgroup>
          <thead><tr><th>Name</th><th>Sheet and tab</th><th>Columns</th><th>Last sync</th><th /></tr></thead>
          <tbody>
            {list.map((x) => {
              const st = sync[`extra:${x.name}`];
              return (
                <tr key={x.name}>
                  <td><b>{x.label}</b><div className="sub mono">{x.name}</div></td>
                  <td><a href={`https://docs.google.com/spreadsheets/d/${x.sheetId}/edit`} target="_blank" rel="noreferrer">Open sheet</a> · {x.tab}{x.headerRow > 1 ? ` (header row ${x.headerRow})` : ''}</td>
                  <td className="cols" title={(x.columns ?? []).join(', ')}><span className="clamp2">{(x.columns ?? []).join(', ')}</span>{x.columns?.length ? <div className="sub">{x.columns.length} columns</div> : null}</td>
                  <td>{st ? `${fmtWhen(st.at)}${st.rows != null ? ` · ${st.rows} rows` : ''}` : 'not synced yet'}{st?.message?.startsWith('Error') ? <div className="error">{st.message}</div> : null}</td>
                  <td className="num"><button className="ghost" disabled={!!a.busy} onClick={() => remove(x)}>Remove</button></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : list ? <p className="sub">No extra sheets yet.</p> : null}

      {!old ? (
        <div className="add-source">
          <h3>Add a sheet</h3>
          <div className="row">
            <input className="grow" value={sheetLink} onChange={(e) => { setSheetLink(e.target.value); setTabs(null); }} placeholder="Paste the Google Sheet link" />
            <button className="ghost" disabled={!sheetLink || !!a.busy} onClick={findTabs}>{a.busy === 'tabs' ? 'Opening…' : 'Find tabs'}</button>
          </div>
          {tabs ? (
            <>
              <p className="sub">{title}</p>
              <div className="row">
                <label className="inline">Tab
                  <select value={tab} onChange={(e) => setTab(e.target.value)}>{tabs.map((t) => <option key={t}>{t}</option>)}</select>
                </label>
                <label className="inline">Column names are in row
                  <input type="number" min={1} max={20} value={headerRow} onChange={(e) => setHeaderRow(Math.max(1, Number(e.target.value) || 1))} style={{ width: 70 }} />
                </label>
                <label className="inline">Name
                  <input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. AiSensy" />
                </label>
              </div>
              <label className="check">
                <input type="checkbox" checked={personal} onChange={(e) => setPersonal(e.target.checked)} />
                Also copy customer names, phone numbers, emails and addresses (left out by default)
              </label>
              <button className="primary" disabled={!tab || !name.trim() || !!a.busy} onClick={add}>
                {a.busy === 'add' ? 'Adding and syncing…' : 'Add and sync'}
              </button>
            </>
          ) : (
            <p className="sub">{status?.google?.email ? <>Share the sheet with <code>{status.google.email}</code> first.</> : 'Share the sheet with the Google account that runs the sync first.'}</p>
          )}
        </div>
      ) : null}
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
        {saved}. Kept privately in {status.home === 'supabase' ? 'Supabase Vault' : 'your sync settings'}, never in the website or GitHub. The app needs the <code>read_orders</code> access scope.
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

type PwRequest = { id: number; email: string; user_id: string; created_at: string };

function Users() {
  const [staff, setStaff] = useState<Staff[]>([]);
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [role, setRole] = useState<Role>('viewer');
  const [password, setPassword] = useState('');
  const [pwFor, setPwFor] = useState<string | null>(null);
  const [newPw, setNewPw] = useState('');
  const a = useAction();

  async function setUserPassword(u: Staff, custom: string) {
    if (custom.trim() && custom.trim().length < 8) { a.setMsg({ ok: false, text: 'Use at least 8 characters, or leave it blank for a random password.' }); return; }
    const r = await a.run('pw', () => admin<{ password: string }>('resetPassword', { userId: u.user_id, password: custom.trim() || undefined }),
      (r) => custom ? `Password changed for ${u.email}.` : `New password for ${u.email}: ${r.password}  (send it privately; it is not shown again)`);
    if (r) { setPwFor(null); setNewPw(''); closeRequests(u.user_id, 'password set'); }
  }

  const [requests, setRequests] = useState<PwRequest[]>([]);
  const load = useCallback(async () => {
    const { data } = await db().from('staff').select('user_id,email,name,role,active').order('email');
    setStaff((data as Staff[]) ?? []);
    const r = await db().from('password_requests').select('id,email,user_id,created_at').is('handled_at', null).order('created_at');
    setRequests(r.error ? [] : ((r.data as PwRequest[]) ?? []));
  }, []);
  async function closeRequests(userId: string, how: string) {
    const mine = requests.filter((r) => r.user_id === userId).map((r) => r.id);
    if (!mine.length) return;
    await db().from('password_requests').update({ handled_at: new Date().toISOString(), handled_by: how }).in('id', mine);
    window.dispatchEvent(new Event('pw-requests-changed'));
    load();
  }
  useEffect(() => { load(); }, [load]);

  async function add() {
    const r = await a.run('add', () => admin<{ email: string; password: string }>('addUser', { email: email.trim(), name, role, password: password.trim() || undefined }), (r) => `Login ready. Email: ${r.email}  Password: ${r.password}  (send it privately; it is not shown again)`);
    if (r) { setEmail(''); setName(''); setPassword(''); load(); }
  }

  return (
    <section className="card">
      <header className="card-head"><h2>Users</h2></header>
      {requests.length ? (
        <div className="pw-requests">
          <div className="pw-requests-title">Password reset requests</div>
          {requests.map((r) => {
            const u = staff.find((s) => s.user_id === r.user_id);
            return (
              <div key={r.id} className="pw-request">
                <span><strong>{u?.name || r.email}</strong> asked for a new password · {fmtWhen(r.created_at)}</span>
                <span className="row">
                  {u ? <button className="primary small" onClick={() => { setPwFor(u.user_id); setNewPw(''); }}>Set password</button> : null}
                  <button className="ghost small" onClick={() => closeRequests(r.user_id, 'dismissed')}>Dismiss</button>
                </span>
              </div>
            );
          })}
        </div>
      ) : null}
      <table className="plain stack">
        <thead>
          <tr><th>Email</th><th>Name</th><th>Role</th><th>Active</th><th /></tr>
        </thead>
        <tbody>
          {staff.map((u) => (
            <tr key={u.user_id}>
              <td>{u.email}</td>
              <td>
                <input
                  className="name-input"
                  defaultValue={u.name ?? ''}
                  placeholder="Add a name"
                  aria-label={`Name for ${u.email}`}
                  onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
                  onBlur={(e) => {
                    const v = e.target.value.trim();
                    if (v === (u.name ?? '')) return;
                    a.run('name', () => admin('updateUser', { userId: u.user_id, name: v }), () => `Saved the name for ${u.email}.`).then(() => {
                      load();
                      window.dispatchEvent(new Event('staff-changed'));
                    });
                  }}
                />
              </td>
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
                {pwFor === u.user_id ? (
                  <form className="row set-pw" onSubmit={(e) => { e.preventDefault(); setUserPassword(u, newPw); }}>
                    <input type="text" autoComplete="off" autoFocus placeholder="New password (blank = random)" value={newPw} onChange={(e) => setNewPw(e.target.value)} aria-label={`New password for ${u.email}`} />
                    <button className="primary small" disabled={!!a.busy}>Save</button>
                    <button type="button" className="ghost small" onClick={() => { setPwFor(null); setNewPw(''); }}>Cancel</button>
                  </form>
                ) : (
                  <button className="ghost small" onClick={() => { setPwFor(u.user_id); setNewPw(''); }}>Change password</button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="row add-user">
        <input className="grow" type="email" placeholder="email@company.com" value={email} onChange={(e) => setEmail(e.target.value)} />
        <input placeholder="Name" value={name} onChange={(e) => setName(e.target.value)} />
        <input type="text" autoComplete="off" placeholder="Password (blank = random)" value={password} onChange={(e) => setPassword(e.target.value)} aria-label="Password for the new user" />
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
  const d = status.database ?? {};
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
      <header className="card-head"><h2>Database updates and SQL</h2></header>
      {d.error ? (
        <p className="error">{d.error}</p>
      ) : (
        <p className="sub">
          {status.home === 'supabase' ? `${d.applied?.length ?? 0} database updates applied.` : `${d.applied?.length ?? 0} of ${d.index?.length ?? 0} database updates applied.`}
          {d.pending?.length ? ` Waiting: ${d.pending.join(', ')}.` : ' Up to date.'} New updates from GitHub are applied by themselves within about 10 minutes.
        </p>
      )}
      <button className="ghost" disabled={!!a.busy} onClick={() => a.run('apply', () => admin<{ applied: string[] }>('applyUpdates'), (r) => (r.applied?.length ? `Applied: ${r.applied.join(', ')}` : 'Already up to date.')).then(reload)}>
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

function Branding() {
  const current = useBranding();
  const [draft, setDraft] = useState<Brand>(current);
  const [loaded, setLoaded] = useState(false);
  const a = useAction();
  useEffect(() => {
    // start from the database copy, not just this browser's
    db().from('branding').select('name,subtitle,logo,favicon').eq('id', 1).maybeSingle().then(({ data }) => {
      setDraft(fromRow(data as Partial<Brand> | null));
      setLoaded(true);
    });
  }, []);
  const changed = JSON.stringify(draft) !== JSON.stringify(current);

  async function pick(kind: 'logo' | 'favicon', file: File | undefined) {
    if (!file) return;
    try {
      const url = await imageToDataUrl(file, kind === 'logo' ? 256 : 64);
      setDraft((d) => ({ ...d, [kind]: url }));
      a.setMsg(null);
    } catch (e) {
      a.setMsg({ ok: false, text: (e as Error).message });
    }
  }

  async function save(next: Brand) {
    const name = next.name.trim();
    if (!name) { a.setMsg({ ok: false, text: 'Give the app a name.' }); return; }
    const row = { id: 1, name, subtitle: next.subtitle.trim(), logo: next.logo, favicon: next.favicon, updated_at: new Date().toISOString() };
    await a.run('save', async () => {
      const { error } = await db().from('branding').upsert(row);
      if (error) {
        if (/branding/.test(error.message) && /does not exist|schema cache/.test(error.message)) throw new Error('The database update for branding is not applied yet. It is applied by itself within about 10 minutes.');
        throw new Error(error.message);
      }
      const b = fromRow(row);
      setBrand(b);
      setDraft(b);
    }, () => 'Saved. Everyone sees the new branding the next time the page loads.');
  }

  return (
    <section className="card branding">
      <header className="card-head">
        <div>
          <h2>Branding</h2>
          <p className="sub">The name, logo and browser icon shown in the sidebar, on the sign-in page and in the browser tab.</p>
        </div>
      </header>
      <div className="brand-form">
        <div className="brand-fields">
          <label>
            App name
            <input value={draft.name} maxLength={60} onChange={(e) => setDraft({ ...draft, name: e.target.value })} disabled={!loaded} />
          </label>
          <label>
            Subtitle (optional)
            <input value={draft.subtitle} maxLength={80} onChange={(e) => setDraft({ ...draft, subtitle: e.target.value })} disabled={!loaded} />
          </label>
          <div className="brand-images">
            <div className="brand-image">
              <span className="label">Logo</span>
              <img src={draft.logo || defaultIcon()} alt="Logo" width={56} height={56} />
              <div className="row">
                <label className="file-btn ghost">Upload<input type="file" accept="image/*" onChange={(e) => pick('logo', e.target.files?.[0])} /></label>
                {draft.logo ? <button className="link-btn" onClick={() => setDraft({ ...draft, logo: null })}>Remove</button> : null}
              </div>
              <span className="sub">Square works best. Resized to 256 px.</span>
            </div>
            <div className="brand-image">
              <span className="label">Favicon (browser tab icon)</span>
              <img src={draft.favicon || draft.logo || defaultIcon()} alt="Favicon" width={32} height={32} />
              <div className="row">
                <label className="file-btn ghost">Upload<input type="file" accept="image/*" onChange={(e) => pick('favicon', e.target.files?.[0])} /></label>
                {draft.favicon ? <button className="link-btn" onClick={() => setDraft({ ...draft, favicon: null })}>Remove</button> : null}
              </div>
              <span className="sub">{draft.favicon ? 'Resized to 64 px.' : 'Uses the logo when not set.'}</span>
            </div>
          </div>
        </div>
        <div className="brand-preview" aria-label="Preview">
          <span className="label">Preview</span>
          <div className="preview-side">
            <img src={draft.logo || defaultIcon()} alt="" width={34} height={34} />
            <div>
              <div className="brand-name">{draft.name || 'App name'}</div>
              {draft.subtitle ? <div className="brand-sub">{draft.subtitle}</div> : null}
            </div>
          </div>
          <div className="preview-tab">
            <img src={draft.favicon || draft.logo || defaultIcon()} alt="" width={16} height={16} />
            <span>{draft.subtitle ? `${draft.name} · ${draft.subtitle}` : draft.name}</span>
          </div>
        </div>
      </div>
      <div className="row">
        <button className="primary" disabled={!loaded || !changed || !!a.busy} onClick={() => save(draft)}>{a.busy ? 'Saving…' : 'Save branding'}</button>
        <button className="ghost" disabled={!loaded || !!a.busy} onClick={() => { if (window.confirm('Go back to the default name and icon?')) save(DEFAULT_BRAND); }}>Reset to default</button>
      </div>
      <Msg msg={a.msg} />
    </section>
  );
}

/** Settings > Make calls: the lists in the Log call form, one item per line. */
function CallSettings({ labels = CALL_OPTION_LABELS, title = 'Make calls', done = 'Saved. The Log call form uses the new lists the next time it opens.',
  sub = "The choices in the Log call form. One per line: add a line to add a choice, delete it to remove, edit it to rename. An empty list goes back to the call sheet's own list. Past calls keep the name they were saved with." }: {
  labels?: [keyof CallOptions, string, string][]; title?: string; sub?: string; done?: string;
}) {
  const [draft, setDraft] = useState<Record<keyof CallOptions, string> | null>(null);
  const [saved, setSaved] = useState('');
  const a = useAction();
  const toText = (o: CallOptions) => Object.fromEntries(labels.map(([k]) => [k, o[k].join('\n')])) as Record<keyof CallOptions, string>;
  useEffect(() => {
    loadCallOptions().then((r) => { const t = toText(r.options); setDraft(t); setSaved(JSON.stringify(t)); }, () => setDraft(toText(DEFAULT_CALL_OPTIONS)));
  }, []);
  async function save() {
    if (!draft) return;
    const mine = Object.fromEntries(labels.map(([k]) => [k, draft[k].split('\n').map((x) => x.trim()).filter(Boolean)]));
    await a.run('save', async () => {
      // keep the other lists saved in the same row (Make calls and Complaints share it)
      const cur = await db().from('call_settings').select('data').eq('id', 1).maybeSingle();
      if (cur.error) throw new Error(cur.error.message);
      const data = { ...((cur.data as { data?: Record<string, unknown> } | null)?.data ?? {}), ...mine };
      const { error } = await db().from('call_settings').upsert({ id: 1, data, updated_at: new Date().toISOString() });
      if (error) {
        if (/call_settings/.test(error.message) && /does not exist|schema cache/.test(error.message)) throw new Error('The database update for these lists is not applied yet. It is applied by itself within about 10 minutes.');
        throw new Error(error.message);
      }
      const t = toText(withDefaults(data as Partial<CallOptions>));
      setDraft(t);
      setSaved(JSON.stringify(t));
    }, () => done);
  }
  return (
    <section className="card">
      <header className="card-head">
        <div>
          <h2>{title}</h2>
          <p className="sub">{sub}</p>
        </div>
      </header>
      {draft ? (
        <div className="call-lists">
          {labels.map(([k, label, hint]) => (
            <label key={k}>
              {label}
              <textarea rows={Math.min(12, Math.max(4, draft[k].split('\n').length + 1))} value={draft[k]} onChange={(e) => setDraft({ ...draft, [k]: e.target.value })} />
              {hint ? <span className="sub">{hint}</span> : null}
            </label>
          ))}
        </div>
      ) : <p className="sub">Loading…</p>}
      <div className="form-actions">
        <button onClick={() => draft && setDraft(JSON.parse(saved))} disabled={!draft || JSON.stringify(draft) === saved || a.busy !== ''}>Undo changes</button>
        <button className="primary" onClick={save} disabled={!draft || JSON.stringify(draft) === saved || a.busy !== ''}>{a.busy === 'save' ? 'Saving…' : 'Save lists'}</button>
      </div>
      {a.msg ? <p className={a.msg.ok ? 'ok' : 'error'}>{a.msg.text}</p> : null}
    </section>
  );
}
