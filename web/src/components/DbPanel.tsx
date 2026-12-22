import { useCallback, useEffect, useState } from 'react';
import { admin, connection, db } from '../api';
import { fmtWhen } from '../lib';
import { Icon } from './Icon';

export type CompareItem = { key: string; label: string; sheet: number | null; db: number; error?: string };
export type CompareResult = { at: string; sources: CompareItem[] };
type SyncInfo = Record<string, { at: string; rows: number | null; message: string | null }>;

type DbStatus = {
  checked_at: string;
  rows: Record<string, number>;
  extra_rows: Record<string, number>;
  db_bytes: number;
  app_bytes: number;
  tables: { name: string; bytes: number }[];
  first_copy: string | null;
  last_sheet_sync: string | null;
  migrations: number;
};

const PLANS = [
  { label: 'Free plan · 500 MB', bytes: 500 * 1024 * 1024 },
  { label: 'Pro plan · 8 GB', bytes: 8 * 1024 * 1024 * 1024 },
];
const PLAN_KEY = 'dashboard.dbPlan';
const TABLE_NAMES: Record<string, string> = {
  cs_calls: 'Call sheet rows', wh_orders: 'Warehouse rows', rto_calls: 'RTO call rows', orders: 'Shopify orders',
  sheet_rows: 'More sheets', order_events: 'Order history', sync_state: 'Sync status', admin_log: 'Admin log',
  app_settings: 'Settings', staff: 'Users', suspicious_customers: 'Suspicious customers', schema_migrations: 'Database updates',
};

function mb(bytes: number) {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
  const v = bytes / 1024 / 1024;
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} MB`;
}

function fullWhen(iso: string) {
  return new Date(iso).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
}

function useRealtimeState() {
  const [state, setState] = useState('connecting');
  useEffect(() => {
    const ch = db().channel('db-panel-ping').subscribe((s) => setState(s));
    return () => { db().removeChannel(ch); };
  }, []);
  return state;
}

export function DbPanel({ sync, compare, queued, scriptVersion, onChanged, onCompared }: {
  sync: SyncInfo; compare: CompareResult | null; queued: boolean; scriptVersion?: string;
  onChanged: () => void; onCompared: (c: CompareResult) => void;
}) {
  const [st, setSt] = useState<DbStatus | null>(null);
  const [err, setErr] = useState('');
  const [checking, setChecking] = useState(false);
  const [ms, setMs] = useState<number | null>(null);
  const [plan, setPlan] = useState(() => Number(localStorage.getItem(PLAN_KEY)) || PLANS[0].bytes);
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const live = useRealtimeState();
  const conn = connection();

  const check = useCallback(async () => {
    setChecking(true);
    const t = performance.now();
    const { data, error } = await db().rpc('db_status');
    setMs(Math.round(performance.now() - t));
    if (error) setErr(/db_status/.test(error.message) ? 'The database update for this panel is not applied yet. It is applied by itself within about 10 minutes.' : error.message);
    else { setErr(''); setSt(data as DbStatus); }
    setChecking(false);
  }, []);
  useEffect(() => { check(); }, [check]);
  // refresh the numbers whenever a sync lands
  const lastSync = Object.entries(sync).filter(([k]) => k !== 'heartbeat').map(([, v]) => v.at).sort().pop();
  useEffect(() => { if (lastSync) check(); }, [lastSync, check]);

  async function act(name: string, fn: () => Promise<unknown>, ok: (r: unknown) => string) {
    setBusy(name); setMsg(null);
    try { const r = await fn(); setMsg({ ok: true, text: ok(r) }); onChanged(); check(); }
    catch (e) { setMsg({ ok: false, text: (e as Error).message }); }
    finally { setBusy(''); }
  }

  const total = st ? Object.values(st.rows).reduce((a, b) => a + Number(b), 0) : null;
  const errors = Object.entries(sync).filter(([k, v]) => (k.startsWith('sheet:') || k.startsWith('extra:')) && v.message?.startsWith('Error'));
  // rows the sheets had at the last compare that Supabase did not, unless a sync has landed since
  const compareFresh = compare && (!st?.last_sheet_sync || compare.at > st.last_sheet_sync);
  const waiting = compareFresh ? compare!.sources.reduce((a, s) => a + (s.sheet != null ? Math.abs(s.sheet - s.db) : 0), 0) : 0;
  const used = st?.db_bytes ?? 0;
  const pct = Math.min(100, (used / plan) * 100);
  const top = (st?.tables ?? []).slice(0, 5);
  const others = st ? st.app_bytes - top.reduce((a, t) => a + Number(t.bytes), 0) : 0;
  const connected = !!st && !err;
  const ref = conn.supabaseUrl.match(/https:\/\/([^.]+)\./)?.[1] ?? '';

  return (
    <section className="card dbpanel">
      <header className="card-head">
        <div className="dbp-title">
          <Icon name="db" />
          <h2>Supabase database</h2>
          <span className={`badge ${connected ? 'badge-good' : err ? 'badge-bad' : 'badge-idle'}`}>{connected ? 'Connected' : err ? 'Problem' : 'Checking…'}</span>
        </div>
        <button className="ghost" onClick={check} disabled={checking}><span className={checking ? 'spin' : ''}><Icon name="refresh" size={15} /></span> Check</button>
      </header>
      <p className="sub">
        The dashboard reads everything from Supabase. The Google Sheets stay exactly as they are: an edit there reaches Supabase within seconds,
        and a catch-up sync runs on the timer in Data sync.
      </p>
      {err ? <p className="error">{err}</p> : null}

      <div className="dbp-stats">
        <div className="dbp-stat"><span>Rows in Supabase</span><b>{total != null ? total.toLocaleString('en-IN') : '…'}</b></div>
        <div className="dbp-stat">
          <span>Waiting to sync</span>
          <b className={waiting || errors.length ? 'warn' : ''}>{errors.length ? 'Error' : queued ? 'Queued' : waiting.toLocaleString('en-IN')}</b>
          {errors.length ? <small className="error">{errors.length} sheet{errors.length > 1 ? 's' : ''} failed, see Data sync</small> : compareFresh ? <small>from the compare {fmtWhen(compare!.at)}</small> : null}
        </div>
        <div className="dbp-stat"><span>Sheets last synced</span><b className="small">{st?.last_sheet_sync ? fullWhen(st.last_sheet_sync) : '…'}</b>{st?.last_sheet_sync ? <small>{fmtWhen(st.last_sheet_sync)}</small> : null}</div>
        <div className="dbp-stat"><span>First copy</span><b className="small">{st?.first_copy ? fullWhen(st.first_copy) : '…'}</b></div>
      </div>

      <div className="dbp-storage">
        <div className="dbp-row">
          <span className="dbp-label"><Icon name="db" size={15} /> Storage used</span>
          <select value={plan} onChange={(e) => { setPlan(Number(e.target.value)); localStorage.setItem(PLAN_KEY, e.target.value); }}>
            {PLANS.map((p) => <option key={p.bytes} value={p.bytes}>{p.label}</option>)}
          </select>
        </div>
        <div className="dbp-row">
          <span><b className="dbp-big">{st ? mb(used) : '…'}</b> <span className="sub">of {mb(plan)}</span></span>
          <b className={pct > 80 ? 'error' : 'good'}>{st ? `${pct < 1 ? pct.toFixed(1) : Math.round(pct)}%` : ''}</b>
        </div>
        <div className="meter" role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}>
          <div style={{ width: `${Math.max(pct, st ? 0.5 : 0)}%` }} className={pct > 80 ? 'bad' : ''} />
        </div>
        {st ? (
          <>
            <p className="sub">Dashboard data and its indexes take <b>{mb(st.app_bytes)}</b>; the rest is Supabase's own system tables.</p>
            <div className="chips">
              {top.map((t) => <span key={t.name} className="dbp-chip" title={t.name}>{TABLE_NAMES[t.name] ?? t.name} <b>{mb(Number(t.bytes))}</b></span>)}
              {others > 0 ? <span className="sub">others {mb(others)}</span> : null}
            </div>
          </>
        ) : null}
      </div>

      <details className="dbp-details">
        <summary>Connection details</summary>
        <table className="plain">
          <tbody>
            <tr><td>Project</td><td><code>{ref || conn.supabaseUrl}</code> {ref ? <a href={`https://supabase.com/dashboard/project/${ref}`} target="_blank" rel="noreferrer">Open in Supabase</a> : null}</td></tr>
            <tr><td>API address</td><td><code>{conn.supabaseUrl}</code></td></tr>
            <tr><td>Public key</td><td><code>{conn.publishableKey ? `${conn.publishableKey.slice(0, 14)}…` : 'not set'}</code> (safe to share: every read needs a sign-in)</td></tr>
            <tr><td>Response time</td><td>{ms != null ? `${ms} ms` : '…'}</td></tr>
            <tr><td>Live updates</td><td>{live === 'SUBSCRIBED' ? 'On (changes appear without refreshing)' : live === 'connecting' ? 'Connecting…' : `Off (${live.toLowerCase()}); the page still refreshes on the timer`}</td></tr>
            <tr><td>Rows by table</td><td>{st ? Object.entries(st.rows).map(([k, v]) => `${TABLE_NAMES[k] ?? k} ${Number(v).toLocaleString('en-IN')}`).join(' · ') : '…'}</td></tr>
            <tr><td>Database updates</td><td>{st ? `${st.migrations} applied` : '…'}</td></tr>
            <tr><td>Apps Script</td><td>{conn.webAppUrl ? <>connected{scriptVersion ? `, code version ${scriptVersion}` : ''}</> : 'web app link not set'}</td></tr>
          </tbody>
        </table>
      </details>

      <div className="row">
        <button className="ghost" disabled={!!busy || !conn.webAppUrl}
          onClick={() => act('copy', () => admin<{ compare?: CompareResult }>('resyncSheets').then((r) => { if (r.compare) onCompared(r.compare); return r; }), () => 'All sheet rows copied to Supabase again.')}>
          <Icon name="sheet" size={15} /> {busy === 'copy' ? 'Copying… (up to a few minutes)' : 'Copy sheet data to Supabase'}
        </button>
        <button className="ghost" disabled={!!busy || !conn.webAppUrl}
          onClick={() => act('sync', () => admin('syncNow'), () => 'Sync finished.')}>
          <Icon name="refresh" size={15} /> {busy === 'sync' ? 'Syncing…' : 'Sync changes now'}
        </button>
        <button className="ghost" disabled={!!busy || !conn.webAppUrl}
          onClick={() => act('compare', () => admin<CompareResult>('compare').then((r) => { onCompared(r); return r; }), (r) => {
            const off = (r as CompareResult).sources.filter((s) => s.sheet != null && s.sheet !== s.db).length;
            return off ? `${off} sheet${off > 1 ? 's differ' : ' differs'} from Supabase. "Sync changes now" brings them in line.` : 'Every sheet matches Supabase.';
          })}>
          <Icon name="link" size={15} /> {busy === 'compare' ? 'Comparing…' : 'Compare sheet and Supabase'}
        </button>
      </div>
      {msg ? <p className={msg.ok ? 'okmsg' : 'error'}>{msg.text}</p> : null}

      {compare ? (
        <div className="dbp-compare-wrap">
        <table className="plain dbp-compare">
          <thead><tr><th>Sheet</th><th className="num">Rows in sheet</th><th className="num">Rows in Supabase</th><th /></tr></thead>
          <tbody>
            {compare.sources.map((s) => (
              <tr key={s.key}>
                <td>{s.label}</td>
                <td className="num">{s.sheet != null ? s.sheet.toLocaleString('en-IN') : '—'}</td>
                <td className="num">{s.db.toLocaleString('en-IN')}</td>
                <td className={s.error ? 'error' : s.sheet === s.db ? 'good' : 'warn'}>{s.error ? s.error : s.sheet === s.db ? 'Match' : `${Math.abs((s.sheet ?? 0) - s.db)} off`}</td>
              </tr>
            ))}
          </tbody>
          <tfoot><tr><td colSpan={4} className="sub">Compared {fmtWhen(compare.at)}. Rows with no order ID or date are not copied, so they are not counted.</td></tr></tfoot>
        </table>
        </div>
      ) : null}
      <p className="dbp-foot sub"><b>This computer:</b> {live === 'SUBSCRIBED' ? 'live updates on' : 'live updates off'}, last checked {st ? fmtWhen(st.checked_at) : '…'}{ms != null ? ` (${ms} ms)` : ''}.</p>
    </section>
  );
}
