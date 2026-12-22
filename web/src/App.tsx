import { OrderPopHost } from './components/OrderPop';
import { VideoPopHost } from './components/Videos';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import { connect, db, drillAt, forgetReports, heldDashboard, loadDashboard, loadDeskCustomers, loadDrillCached, loadSync, type DashboardData, type Part, type Staff } from './api';
import { loadConnection } from './config';
import { DateRange, presets, type Range } from './components/DateRange';
import { NO_FILTER, StatusFilter, type OrderFilter } from './components/StatusFilter';
import { Icon } from './components/Icon';
import { SideSearch } from './components/SideSearch';
import { MyPassword } from './components/MyPassword';
import { Login, NotConnected, SetNewPassword } from './pages/Login';
import { defaultIcon, useBranding, type Brand } from './branding';
import { Processing } from './pages/Processing';
import type { SettingsSection } from './pages/Settings';
import { fmtWhen } from './lib';

// Pages load on first use, so the first screen downloads only what it shows.
const Calls = lazy(() => import('./pages/Calls').then((m) => ({ default: m.Calls })));
const CallDesk = lazy(() => import('./pages/CallDesk').then((m) => ({ default: m.CallDesk })));
const Logistics = lazy(() => import('./pages/Logistics').then((m) => ({ default: m.Logistics })));
const Complaints = lazy(() => import('./pages/Complaints').then((m) => ({ default: m.Complaints })));
const Customers = lazy(() => import('./pages/Customers').then((m) => ({ default: m.Customers })));
const Settings = lazy(() => import('./pages/Settings').then((m) => ({ default: m.Settings })));
const Skeleton = () => (
  <div className="skeleton" aria-label="Loading">
    <div className="sk sk-row" /><div className="sk sk-row" /><div className="sk sk-big" />
  </div>
);
import { isDarkNow, useTheme } from './theme';

// A "forgot password" email link lands here with #access_token=…&type=recovery (or #error=… when it expired).
const authHash = new URLSearchParams(location.hash.replace(/^#/, ''));
let recovering = authHash.get('type') === 'recovery';
const recoveryError = authHash.get('error_description') || (authHash.get('error') ? 'That reset link is no longer valid.' : '');
if (recoveryError) history.replaceState(null, '', location.pathname + location.search);

const conn = loadConnection();
const LIVE_GAP = 120000; // live reloads: at most one every 2 minutes per open page
if (conn) connect(conn);

type Tint = 'lav' | 'blue' | 'yel' | 'grn' | 'pch' | 'pnk' | 'gry';
/** nav: the heading it sits under in the side menu. tint: colour of the icon tile in the page header. */
type Page = { id: string; label: string; icon: string; group: 'Reports' | 'Settings'; section?: SettingsSection; title?: string; nav?: string; tint?: Tint; sub?: string };

const PAGES: Page[] = [
  { id: 'processing', label: 'Order processing', icon: 'box', group: 'Reports', nav: 'Orders', tint: 'lav', sub: 'What came in, what the warehouse has processed and what is still waiting.' },
  { id: 'calldesk', label: 'Make calls', icon: 'phone', group: 'Reports', title: 'Make calls', nav: 'Calls', tint: 'blue', sub: 'Confirm orders by phone. Each call is saved here and added to the call sheet.' },
  { id: 'calls', label: 'Call reports', icon: 'chart', group: 'Reports', title: 'Call reports', nav: 'Calls', tint: 'grn', sub: 'Calls made each day and what customers said.' },
  { id: 'logistics', label: 'Returns', icon: 'truck', group: 'Reports', title: 'Returns', nav: 'Orders', tint: 'pch', sub: 'Returned orders by courier, tag and area.' },
  { id: 'complaints', label: 'Complaints', icon: 'alert', group: 'Reports', title: 'Customer complaints', nav: 'Customers', tint: 'pnk', sub: 'What customers reported, by product and issue, until it is resolved.' },
  { id: 'customers', label: 'Customers', icon: 'users', group: 'Reports', title: 'Customers', nav: 'Customers', tint: 'yel', sub: 'Repeat buyers, coupons and customers to watch.' },
  { id: 'sync', label: 'Data sync', icon: 'refresh', group: 'Settings', section: 'sync' },
  { id: 'shopify', label: 'Shopify', icon: 'bag', group: 'Settings', section: 'shopify' },
  { id: 'sheets', label: 'Google Sheets', icon: 'sheet', group: 'Settings', section: 'sheets' },
  { id: 'users', label: 'Users', icon: 'users', group: 'Settings', section: 'users' },
  { id: 'database', label: 'Database', icon: 'db', group: 'Settings', section: 'database' },
  { id: 'callsettings', label: 'Make calls', icon: 'phone', group: 'Settings', section: 'calls' },
  { id: 'complaintsettings', label: 'Complaints', icon: 'alert', group: 'Settings', section: 'complaints' },
  { id: 'branding', label: 'Branding', icon: 'brush', group: 'Settings', section: 'branding' },
  { id: 'connection', label: 'Team link', icon: 'link', group: 'Settings', section: 'connection' },
];

const REPORTS = PAGES.filter((p) => p.group === 'Reports');
const TAB_LABEL: Record<string, string> = { processing: 'Orders', calldesk: 'Calls' };

/** The report requests each page shows. Pages not listed read their own rows, so they never wait for a report. */
const PARTS: Record<string, Part[]> = { processing: ['main'], calls: ['main', 'extra'], logistics: ['main', 'returns'] };

function pageFromHash(): Page {
  const id = location.hash.replace(/^#\/?/, '').replace(/^settings$/, 'sync');
  return PAGES.find((p) => p.id === id) ?? PAGES[0];
}

// Old saved copy of the numbers: no longer shown (it showed stale, incomplete figures on load), so remove it.
try { localStorage.removeItem('dashboard.lastData'); } catch { /* blocked */ }

function useOnline() {
  const [online, setOnline] = useState(navigator.onLine);
  useEffect(() => {
    const on = () => setOnline(navigator.onLine);
    window.addEventListener('online', on);
    window.addEventListener('offline', on);
    return () => { window.removeEventListener('online', on); window.removeEventListener('offline', on); };
  }, []);
  return online;
}

// Every page opens on This month after a reload; each page keeps its own range while you move between them.
function initialRange(): Range {
  return presets().find((p) => p.label === 'This month')!.range;
}

export function App() {
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [recovery, setRecovery] = useState(recovering);
  const brand = useBranding(!!conn);

  useEffect(() => {
    if (!conn) return;
    db().auth.getSession().then(({ data }) => setSession(data.session));
    const { data } = db().auth.onAuthStateChange((e, s) => {
      if (e === 'PASSWORD_RECOVERY') setRecovery(true);
      setSession(s);
    });
    return () => data.subscription.unsubscribe();
  }, []);

  if (!conn) return <NotConnected brand={brand} />;
  if (session === undefined) return <div className="center sub">Loading…</div>;
  if (!session) return <Login brand={brand} notice={recoveryError ? `${recoveryError} Ask your admin below instead.` : ''} onRecovery={(on) => { recovering = on; setRecovery(on); }} />;
  if (recovery) return <SetNewPassword brand={brand} email={session.user.email ?? ''} onDone={() => { recovering = false; setRecovery(false); history.replaceState(null, '', location.pathname + location.search); }} />;
  return <Dashboard session={session} brand={brand} />;
}

/** Admins: how many "forgot password" requests are waiting (Settings > Users). */
function usePwRequestCount(isAdmin: boolean) {
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!isAdmin) return;
    let alive = true;
    const load = () => db().from('password_requests').select('id', { count: 'exact', head: true }).is('handled_at', null)
      .then(({ count, error }) => { if (alive) setN(error ? 0 : count ?? 0); });
    load();
    const ch = db().channel('pw-requests').on('postgres_changes', { event: '*', schema: 'public', table: 'password_requests' }, load).subscribe();
    window.addEventListener('pw-requests-changed', load);
    return () => { alive = false; db().removeChannel(ch); window.removeEventListener('pw-requests-changed', load); };
  }, [isAdmin]);
  return n;
}

function Dashboard({ session, brand }: { session: Session; brand: Brand }) {
  const [page, setPage] = useState<Page>(pageFromHash());
  const [ranges, setRanges] = useState<Record<string, Range>>({});
  const [pwOpen, setPwOpen] = useState(false);
  const range = useMemo(() => ranges[page.id] ?? initialRange(), [ranges, page.id]);
  const setRange = useCallback((r: Range) => setRanges((m) => ({ ...m, [page.id]: r })), [page.id]);
  const [orderFilter, setOrderFilter] = useState<OrderFilter>(NO_FILTER);
  const thisMonth = initialRange();
  // "Clear filters": back to This month, dropdowns to All, and any clicked selection on the page dropped (remount)
  const [resetKey, setResetKey] = useState({ n: 0, dirty: false });
  const clearAll = useCallback(() => {
    setRanges((m) => { const next = { ...m }; delete next[page.id]; return next; });
    if (page.id === 'processing') setOrderFilter(NO_FILTER);
    setResetKey((k) => ({ n: k.n + 1, dirty: false }));
  }, [page.id]);
  const [sync, setSync] = useState<DashboardData['sync'] | null>(null);
  const online = useOnline();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [me, setMe] = useState<Staff | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [sideHidden, setSideHidden] = useState(() => localStorage.getItem('dashboard.sideHidden') === '1');
  const toggleSide = () => setSideHidden((v) => { localStorage.setItem('dashboard.sideHidden', v ? '0' : '1'); return !v; });
  const [theme, setTheme] = useTheme();
  
  useEffect(() => {
    const on = () => { const p = pageFromHash(); setPage(p); setMenuOpen(false); };
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);

  useEffect(() => {
    // Who is signed in (name, role). Shown at once from the last good copy; a failed read is retried and never
    // turns an admin into a non-admin (that hid Settings when one request timed out).
    const key = `dashboard.me.${session.user.id}`;
    try { const saved = localStorage.getItem(key); if (saved) setMe(JSON.parse(saved) as Staff); } catch { /* ignore */ }
    let alive = true, timer = 0;
    const loadMe = (tries = 0) => {
      db().from('staff').select('user_id,email,name,role,active').eq('user_id', session.user.id).maybeSingle()
        .then(({ data, error }) => {
          if (!alive) return;
          if (error) {
            if (tries < 5) timer = window.setTimeout(() => loadMe(tries + 1), 2000 * (tries + 1));
            return;
          }
          setMe((data as Staff) ?? null);
          try { if (data) localStorage.setItem(key, JSON.stringify(data)); else localStorage.removeItem(key); } catch { /* ignore */ }
        }, () => { if (alive && tries < 5) timer = window.setTimeout(() => loadMe(tries + 1), 2000 * (tries + 1)); });
    };
    loadMe();
    const again = () => loadMe();
    window.addEventListener('staff-changed', again);
    return () => { alive = false; clearTimeout(timer); window.removeEventListener('staff-changed', again); };
  }, [session.user.id]);

  const parts = PARTS[page.id];
  const viewKey = `${page.id}|${range.from}|${range.to}`;
  const [stamp, setStamp] = useState(0); // a report arrived
  const [version, setVersion] = useState(0); // new data asked for: pages that read their own rows load again
  // The report this page shows, taken from what is already loaded. While a reload runs the last one stays on screen,
  // but never another page's or another range's.
  const lastShown = useRef<{ key: string; data: DashboardData } | null>(null);
  const data = useMemo(() => {
    const got = parts ? heldDashboard(range.from, range.to, parts)?.data : null;
    if (got) lastShown.current = { key: viewKey, data: got };
    return lastShown.current?.key === viewKey ? lastShown.current.data : null;
  }, [viewKey, stamp]); // eslint-disable-line react-hooks/exhaustive-deps
  const own = useMemo(() => ({ range: { from: range.from, to: range.to } }), [range.from, range.to, version]); // eslint-disable-line react-hooks/exhaustive-deps

  const inFlight = useRef(false);
  const seq = useRef(0);
  const lastLoadAt = useRef(0);
  const hiddenChange = useRef(false); // live data changed while the tab was hidden
  /** Load what this page shows. fresh: ask the database again for everything; otherwise only for what is missing. */
  const load = useCallback(async (quiet = false, fresh = true) => {
    // a quiet (live) reload never stacks on one still running: piled-up reports were what slowed the database
    if (quiet && fresh && inFlight.current) return;
    const mine = ++seq.current;
    inFlight.current = true;
    lastLoadAt.current = Date.now();
    if (!quiet) setLoading(true);
    setError('');
    if (fresh) {
      forgetReports();
      setVersion((n) => n + 1);
      loadSync().then((s) => { if (s) setSync(s); }, () => {});
    }
    try {
      // the order rows load at the same time as the report; the pages show their own message if they fail
      const drill = page.id === 'processing' || page.id === 'calldesk' ? loadDrillCached(range.from, range.to).catch(() => {}) : null;
      if (page.id === 'calldesk') loadDeskCustomers(range.from, range.to).catch(() => {});
      if (parts) await loadDashboard(range.from, range.to, parts);
      else await drill;
      if (mine === seq.current) setStamp((n) => n + 1);
    } catch (e) {
      if (mine === seq.current) setError((e as Error).message);
    } finally {
      if (mine === seq.current) { inFlight.current = false; setLoading(false); }
    }
  }, [page.id, range.from, range.to, parts]);

  // Live: Apps Script writes sync_state when new data lands; reload the numbers (quietly) when it does.
  const [live, setLive] = useState(false);
  const loadRef = useRef(load);
  loadRef.current = load;
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ch = db()
      .channel('sync-state')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'sync_state' }, (msg) => {
        const row = msg.new as { source?: string; synced_at?: string; rows?: number | null; message?: string | null } | undefined;
        if (!row?.source) return;
        const { source } = row;
        setSync((s) => ({ ...s, [source]: { at: row.synced_at ?? new Date().toISOString(), rows: row.rows ?? null, message: row.message ?? null } }));
        if (source === 'heartbeat') return; // nothing new, only "still syncing": no reload
        // extra sheets that feed no figures (e.g. the packing video log) and Shopify housekeeping don't need a reload
        if (/^extra:/.test(row.source) && !/aisensy|return|master|complaint/i.test(row.source)) return;
        if (/^shopify:(returns|coupons|backfill)/.test(row.source)) return;
        // at most one live reload every 2 minutes per open page, and none while the tab is hidden
        // (it reloads when shown again): every open page reloading on every sheet edit overloaded the database
        if (timer) return;
        const wait = Math.max(4000, LIVE_GAP - (Date.now() - lastLoadAt.current));
        timer = setTimeout(() => {
          timer = undefined;
          if (document.visibilityState === 'visible') loadRef.current(true);
          else hiddenChange.current = true;
        }, wait);
      })
      .subscribe((st) => setLive(st === 'SUBSCRIBED'));
    return () => { clearTimeout(timer); db().removeChannel(ch); };
  }, []);

  // Backup for the live channel (browsers pause it in background tabs): read the last sync times every
  // minute, keep "x min ago" current, and reload quietly when the tab is shown again.
  const [, setTick] = useState(0);
  useEffect(() => {
    const beat = () => loadSync().then((s) => { if (s) setSync(s); setTick((n) => n + 1); }, () => {});
    beat();
    const iv = setInterval(beat, 60000);
    const onShow = () => {
      if (document.visibilityState !== 'visible') return;
      beat();
      // reload only if something changed while hidden, or the numbers are over 2 minutes old
      if (hiddenChange.current || Date.now() - lastLoadAt.current > LIVE_GAP) { hiddenChange.current = false; loadRef.current(true); }
    };
    document.addEventListener('visibilitychange', onShow);
    return () => { clearInterval(iv); document.removeEventListener('visibilitychange', onShow); };
  }, []);

  useEffect(() => {
    // Opening a page: show what is already loaded, ask only for what is missing, and renew what is over 2 minutes old.
    const at = parts ? heldDashboard(range.from, range.to, parts)?.at ?? 0 : page.id === 'calldesk' ? drillAt(range.from, range.to) : Date.now();
    inFlight.current = false; // the page that was loading is no longer on screen
    if (!at) load(false, false);
    else if (Date.now() - at > LIVE_GAP) load(true);
    else { seq.current++; setLoading(false); setError(''); }
  }, [load]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => forgetReports(), []); // signed out

  const isAdmin = me?.role === 'admin';
  const pwRequests = usePwRequestCount(isAdmin);
  // Shopify syncs inside Supabase, on its own: only the sheets and their timer tell whether Apps Script is running
  const lastSync = sync ? Object.entries(sync).filter(([k]) => !k.startsWith('shopify:')).map(([, s]) => s.at).sort().pop() : undefined;
  const isReport = page.group === 'Reports';
  const inSettings = page.group === 'Settings' && isAdmin;
  const name = me?.name || session.user.email || '';
  const syncList = Object.values(sync ?? {});
  const syncError = syncList.some((x) => x.message?.startsWith('Error'));
  const minsAgo = lastSync ? (Date.now() - new Date(lastSync).getTime()) / 60000 : Infinity;
  const syncTone = !online || syncError ? 'bad' : minsAgo <= 30 ? 'good' : 'warn';
  const syncText = !online ? 'Offline' : syncError ? 'Sync error' : minsAgo <= 30 ? 'Cloud synced' : lastSync ? 'Sheet sync delayed' : 'Not synced yet';

  return (
    <div className={['layout', menuOpen ? 'menu-open' : '', sideHidden ? 'side-hidden' : ''].join(' ').trim()}>
      <aside className="sidebar">
        {sideHidden ? (
          <div className="rail">
            <img className="rail-logo" src={brand.logo || defaultIcon()} alt="" width={32} height={32} />
            <button className="side-toggle" onClick={toggleSide} title="Show sidebar" aria-label="Show sidebar"><Icon name="sidebarOpen" size={18} /></button>
            {REPORTS.map((p) => (
              <a key={p.id} href={`#/${p.id}`} className={page.id === p.id ? 'on' : ''} title={p.label} aria-label={p.label}><Icon name={p.icon} size={18} /></a>
            ))}
            <span className="rail-gap" />
            {isAdmin ? <a href="#/sync" className={inSettings ? 'on' : ''} title="Settings" aria-label="Settings"><Icon name="gear" size={18} /></a> : null}
          </div>
        ) : null}
        <div className="side-main">
          <div className="brand">
            <img src={brand.logo || defaultIcon()} alt="" width={32} height={32} />
            <div className="brand-text">
              <div className="brand-name">{brand.name}</div>
              {brand.subtitle ? <div className="brand-sub">{brand.subtitle}</div> : null}
            </div>
            <button className="side-toggle" onClick={toggleSide} title="Hide sidebar" aria-label="Hide sidebar"><Icon name="sidebarClose" size={18} /></button>
          </div>
          <SideSearch onPick={() => setMenuOpen(false)} />
          <nav>
            {['Orders', 'Calls', 'Customers'].map((g) => (
              <div key={g} className="nav-group">
                <div className="nav-title">{g}</div>
                {REPORTS.filter((p) => p.nav === g).map((p) => (
                  <a key={p.id} href={`#/${p.id}`} className={page.id === p.id ? 'on' : ''} aria-current={page.id === p.id ? 'page' : undefined}>
                    <Icon name={p.icon} size={17} />
                    {p.label}
                  </a>
                ))}
              </div>
            ))}
            {isAdmin ? (
              <div className="nav-group">
                <div className="nav-title">Admin</div>
                <a href="#/sync" className={inSettings ? 'on' : ''} aria-current={inSettings ? 'page' : undefined}>
                  <Icon name="gear" size={17} />
                  Settings
                  {pwRequests ? <span className="nav-badge" title="Password reset requests">{pwRequests}</span> : null}
                </a>
              </div>
            ) : null}
          </nav>
          <div className="sidebar-foot">
            <div className={`sync-card sync-${syncTone}`} title={lastSync ? `Last sync ${new Date(lastSync).toLocaleString('en-IN')}` : undefined}>
              <b><span className={`sdot sdot-${syncTone}`} aria-hidden="true" />{syncText}</b>
              <span>{!online ? 'Numbers update when you are back online' : lastSync ? `${live ? 'Live, updated' : 'Updated'} ${fmtWhen(lastSync)}` : 'Waiting for the first sync'}</span>
            </div>
            <div className="foot-row">
              <span className="avatar" aria-hidden="true">{(name.trim()[0] || '?').toUpperCase()}</span>
              <div className="who">
                <div className="who-name" title={session.user.email ?? ''}>{name}</div>
                <div className="who-role">{me?.role === 'admin' ? 'Admin' : me?.role === 'cs' ? 'Customer support' : me?.role ?? ''}</div>
              </div>
              <button className="icon-btn" title="Change my password" aria-label="Change my password" onClick={() => setPwOpen((v) => !v)}>
                <Icon name="key" size={16} />
              </button>
              <button className="icon-btn" title="Sign out" aria-label="Sign out" onClick={() => db().auth.signOut()}>
                <Icon name="logout" size={16} />
              </button>
            </div>
            {pwOpen ? <MyPassword onDone={() => setPwOpen(false)} /> : null}
            <div className="version">Version {__APP_VERSION__}</div>
          </div>
        </div>
      </aside>
      <div className="scrim" onClick={() => setMenuOpen(false)} />

      <div className="content">
        <header className="topbar">
          <span className={`page-ic tint-${isReport ? page.tint : 'gry'}`} aria-hidden="true"><Icon name={isReport ? page.icon : 'gear'} size={22} /></span>
          <div className="page-title">
            <h1>{isReport ? page.title ?? page.label : 'Settings'}</h1>
            <p>{isReport ? page.sub : 'Changes apply to everyone on the team. Only admins see this page.'}</p>
          </div>
          <div className="top-right">
            <span className="stat-chip">
              <span className={`sq sync-${syncTone}`}><Icon name="refresh" size={15} /></span>
              <span><small>{syncText}</small><b>{lastSync ? fmtWhen(lastSync) : 'Not yet'}</b></span>
            </span>
            <button
              className="icon-btn theme-quick"
              aria-label={isDarkNow(theme) ? 'Switch to light mode' : 'Switch to dark mode'}
              title={isDarkNow(theme) ? 'Light mode' : 'Dark mode'}
              onClick={() => setTheme(isDarkNow(theme) ? 'light' : 'dark')}
            >
              <Icon name={isDarkNow(theme) ? 'sun' : 'moon'} size={18} />
            </button>
            {isReport ? (
              <button className="primary refresh-btn" onClick={() => load()} disabled={loading} title="Load the latest numbers">
                <span className={loading ? 'spin' : ''}><Icon name="refresh" size={16} /></span>
                <span className="refresh-t">{loading ? 'Updating…' : 'Refresh'}</span>
              </button>
            ) : null}
          </div>
        </header>
        {inSettings ? (
          <nav className="page-tabs" aria-label="Settings">
            {PAGES.filter((p) => p.group === 'Settings').map((p) => (
              <a key={p.id} href={`#/${p.id}`} className={page.id === p.id ? 'on' : ''} aria-current={page.id === p.id ? 'page' : undefined}>
                <Icon name={p.icon} size={15} />
                {p.label}
                {p.id === 'users' && pwRequests ? <span className="nav-badge" title="Password reset requests">{pwRequests}</span> : null}
              </a>
            ))}
          </nav>
        ) : null}

        {isReport ? (
          <div className="filterbar">
            <DateRange value={range} onChange={setRange}>
              {page.id === 'processing' ? <StatusFilter value={orderFilter} onChange={setOrderFilter} /> : null}
              {range.from !== thisMonth.from || range.to !== thisMonth.to || (page.id === 'processing' && orderFilter !== NO_FILTER) || resetKey.dirty ? (
                <button className="link-btn clear-all" onClick={clearAll} title="Back to This month, all filters off">
                  <Icon name="x" size={12} /> Clear filters
                </button>
              ) : null}
            </DateRange>
          </div>
        ) : null}

        <main>
          {error ? <p className="error">{error}</p> : null}
          <Suspense fallback={<Skeleton />}>
          {page.section ? (
            isAdmin ? <Settings key={page.section} section={page.section} sync={sync ?? {}} onChanged={() => load()} /> : <p className="sub">Only admins can open Settings.</p>
          ) : data || !parts ? (
            <div className={loading ? 'dim' : ''} key={`${page.id}-${resetKey.n}`} onClickCapture={(e) => { if ((e.target as HTMLElement).closest('td, .table-chips button')) setResetKey((k) => (k.dirty ? k : { ...k, dirty: true })); }}>
              {data && page.id === 'processing' && <Processing data={data} filter={orderFilter} />}
              {data && page.id === 'calls' && <Calls data={data} />}
              {/* these read their own rows, so they open at once instead of waiting for the reports */}
              {page.id === 'calldesk' && <CallDesk data={own} me={me} />}
              {data && page.id === 'logistics' && <Logistics data={data} />}
              {/* reads its own rows, so it stays open (same list, same filters) while a new date range loads */}
              {page.id === 'complaints' && <Complaints range={range} onRange={setRange} />}
              {page.id === 'customers' && <Customers data={own} />}
            </div>
          ) : !error ? <Skeleton /> : null}
          </Suspense>
        </main>
        <OrderPopHost />
        <VideoPopHost />
      </div>
      {/* phone: the pages used most, one tap away; More opens the full menu */}
      <nav className="mobile-tabs" aria-label="Pages">
        {REPORTS.filter((p) => p.id !== 'calls' && p.id !== 'customers').map((p) => (
          <a key={p.id} href={`#/${p.id}`} className={page.id === p.id ? 'on' : ''} aria-current={page.id === p.id ? 'page' : undefined}><Icon name={p.icon} size={20} />{TAB_LABEL[p.id] ?? p.label}</a>
        ))}
        <button type="button" className={menuOpen || page.id === 'calls' || page.id === 'customers' || !isReport ? 'on' : ''} onClick={() => setMenuOpen((v) => !v)} aria-expanded={menuOpen}><Icon name="menu" size={20} />More</button>
      </nav>
    </div>
  );
}
