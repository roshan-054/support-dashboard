import { useCallback, useEffect, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import { connect, db, loadDashboard, type DashboardData, type Staff } from './api';
import { loadConnection } from './config';
import { DateRange, presets, type Range } from './components/DateRange';
import { Icon } from './components/Icon';
import { Login, NotConnected } from './pages/Login';
import { Processing } from './pages/Processing';
import { Calls } from './pages/Calls';
import { Logistics } from './pages/Logistics';
import { Settings, type SettingsSection } from './pages/Settings';
import { fmtWhen } from './lib';
import { isDarkNow, useTheme, type ThemeChoice } from './theme';

const conn = loadConnection();
if (conn) connect(conn);

type Page = { id: string; label: string; icon: string; group: 'Reports' | 'Settings'; section?: SettingsSection; title?: string };

const PAGES: Page[] = [
  { id: 'processing', label: 'Order processing', icon: 'box', group: 'Reports' },
  { id: 'calls', label: 'Calls', icon: 'phone', group: 'Reports', title: 'Customer support calls' },
  { id: 'logistics', label: 'Logistics', icon: 'truck', group: 'Reports', title: 'Logistic partners' },
  { id: 'sync', label: 'Data sync', icon: 'refresh', group: 'Settings', section: 'sync' },
  { id: 'shopify', label: 'Shopify', icon: 'bag', group: 'Settings', section: 'shopify' },
  { id: 'sheets', label: 'Google Sheets', icon: 'sheet', group: 'Settings', section: 'sheets' },
  { id: 'users', label: 'Users', icon: 'users', group: 'Settings', section: 'users' },
  { id: 'database', label: 'Database', icon: 'db', group: 'Settings', section: 'database' },
  { id: 'connection', label: 'Team link', icon: 'link', group: 'Settings', section: 'connection' },
];

function pageFromHash(): Page {
  const id = location.hash.replace(/^#\/?/, '').replace(/^settings$/, 'sync');
  return PAGES.find((p) => p.id === id) ?? PAGES[0];
}

function initialRange(): Range {
  try {
    const r = JSON.parse(sessionStorage.getItem('dashboard.range') || 'null');
    if (r?.from && r?.to) return r;
  } catch { /* ignore */ }
  return presets().find((p) => p.label === 'This month')!.range;
}

export function App() {
  const [session, setSession] = useState<Session | null | undefined>(undefined);

  useEffect(() => {
    if (!conn) return;
    db().auth.getSession().then(({ data }) => setSession(data.session));
    const { data } = db().auth.onAuthStateChange((_e, s) => setSession(s));
    return () => data.subscription.unsubscribe();
  }, []);

  if (!conn) return <NotConnected />;
  if (session === undefined) return <div className="center sub">Loading…</div>;
  if (!session) return <Login />;
  return <Dashboard session={session} />;
}

function Dashboard({ session }: { session: Session }) {
  const [page, setPage] = useState<Page>(pageFromHash());
  const [range, setRange] = useState<Range>(initialRange);
  const [data, setData] = useState<DashboardData | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [me, setMe] = useState<Staff | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [theme, setTheme] = useTheme();
  const [settingsOpen, setSettingsOpen] = useState(pageFromHash().group === 'Settings');

  useEffect(() => {
    const on = () => { const p = pageFromHash(); setPage(p); setMenuOpen(false); if (p.group === 'Settings') setSettingsOpen(true); };
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);

  useEffect(() => {
    db().from('staff').select('user_id,email,name,role,active').eq('user_id', session.user.id).maybeSingle()
      .then(({ data }) => setMe((data as Staff) ?? null));
  }, [session.user.id]);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setData(await loadDashboard(range.from, range.to));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [range]);

  useEffect(() => {
    sessionStorage.setItem('dashboard.range', JSON.stringify(range));
    load();
  }, [range, load]);

  const isAdmin = me?.role === 'admin';
  const lastSync = data ? Object.values(data.sync).map((s) => s.at).sort().pop() : undefined;
  const isReport = page.group === 'Reports';
  const name = me?.name || session.user.email || '';

  return (
    <div className={menuOpen ? 'layout menu-open' : 'layout'}>
      <aside className="sidebar">
        <div className="brand">
          <img src={`${import.meta.env.BASE_URL}favicon.svg`} alt="" width={28} height={28} />
          <span>Order Status</span>
        </div>
        <nav>
          <div className="nav-group">
            <div className="nav-title">Reports</div>
            {PAGES.filter((p) => p.group === 'Reports').map((p) => (
              <a key={p.id} href={`#/${p.id}`} className={page.id === p.id ? 'on' : ''} aria-current={page.id === p.id ? 'page' : undefined}>
                <Icon name={p.icon} />
                {p.label}
              </a>
            ))}
          </div>
          {isAdmin ? (
            <div className="nav-group">
              <div className="nav-title">Admin</div>
              <button
                className={`nav-parent${page.group === 'Settings' ? ' active' : ''}`}
                aria-expanded={settingsOpen}
                onClick={() => setSettingsOpen((v) => !v)}
              >
                <Icon name="gear" />
                Settings
                <span className={settingsOpen ? 'chev open' : 'chev'}><Icon name="chevron" size={16} /></span>
              </button>
              {settingsOpen ? (
                <div className="nav-sub">
                  {PAGES.filter((p) => p.group === 'Settings').map((p) => (
                    <a key={p.id} href={`#/${p.id}`} className={page.id === p.id ? 'on' : ''} aria-current={page.id === p.id ? 'page' : undefined}>
                      {p.label}
                    </a>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}
        </nav>
        <div className="theme-switch" role="radiogroup" aria-label="Theme">
          {([['light', 'sun', 'Light'], ['dark', 'moon', 'Dark'], ['auto', 'auto', 'Auto']] as [ThemeChoice, string, string][]).map(([v, icon, label]) => (
            <button key={v} role="radio" aria-checked={theme === v} className={theme === v ? 'on' : ''} onClick={() => setTheme(v)} title={v === 'auto' ? 'Follow this device' : `${label} mode`}>
              <Icon name={icon} size={15} />
              {label}
            </button>
          ))}
        </div>
        <div className="sidebar-foot">
          <div className="avatar" aria-hidden="true">{name.slice(0, 1).toUpperCase()}</div>
          <div className="who">
            <div className="who-name">{name}</div>
            <div className="who-role">{me?.role ?? ''}</div>
          </div>
          <button className="icon-btn" title="Sign out" aria-label="Sign out" onClick={() => db().auth.signOut()}>
            <Icon name="logout" />
          </button>
        </div>
      </aside>
      <div className="scrim" onClick={() => setMenuOpen(false)} />

      <div className="content">
        <header className="topbar">
          <button className="icon-btn menu-btn" aria-label="Menu" onClick={() => setMenuOpen((v) => !v)}>
            <Icon name="menu" />
          </button>
          <div>
            <h1>{page.title ?? page.label}</h1>
            <p className="sub">
              {loading ? 'Loading…' : `Data synced ${fmtWhen(lastSync)}`}
              {isReport ? <button className="link-btn" onClick={load} disabled={loading}>Refresh</button> : null}
            </p>
          </div>
          <button
            className="icon-btn theme-quick"
            aria-label={isDarkNow(theme) ? 'Switch to light mode' : 'Switch to dark mode'}
            title={isDarkNow(theme) ? 'Light mode' : 'Dark mode'}
            onClick={() => setTheme(isDarkNow(theme) ? 'light' : 'dark')}
          >
            <Icon name={isDarkNow(theme) ? 'sun' : 'moon'} size={20} />
          </button>
        </header>

        {isReport ? (
          <div className="filterbar">
            <DateRange value={range} onChange={setRange} />
          </div>
        ) : null}

        <main>
          {error ? <p className="error">{error}</p> : null}
          {page.section ? (
            isAdmin ? <Settings key={page.section} section={page.section} sync={data?.sync ?? {}} onChanged={load} /> : <p className="sub">Only admins can open Settings.</p>
          ) : data ? (
            <div className={loading ? 'dim' : ''}>
              {page.id === 'processing' && <Processing data={data} />}
              {page.id === 'calls' && <Calls data={data} />}
              {page.id === 'logistics' && <Logistics data={data} />}
            </div>
          ) : !error ? (
            <p className="sub">Loading…</p>
          ) : null}
        </main>
      </div>
    </div>
  );
}
