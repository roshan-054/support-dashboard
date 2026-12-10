import { useCallback, useEffect, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import { connect, db, loadDashboard, type DashboardData, type Staff } from './api';
import { loadConnection } from './config';
import { DateRange, presets, type Range } from './components/DateRange';
import { Login, NotConnected } from './pages/Login';
import { Processing } from './pages/Processing';
import { Calls } from './pages/Calls';
import { Logistics } from './pages/Logistics';
import { Settings } from './pages/Settings';
import { fmtWhen } from './lib';

const conn = loadConnection();
if (conn) connect(conn);

const PAGES = [
  { id: 'processing', label: 'Order processing' },
  { id: 'calls', label: 'Calls' },
  { id: 'logistics', label: 'Logistics' },
  { id: 'settings', label: 'Settings', admin: true },
] as const;
type PageId = (typeof PAGES)[number]['id'];

function pageFromHash(): PageId {
  const id = location.hash.replace(/^#\/?/, '');
  return (PAGES.find((p) => p.id === id)?.id ?? 'processing') as PageId;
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
  const [page, setPage] = useState<PageId>(pageFromHash());
  const [range, setRange] = useState<Range>(initialRange);
  const [data, setData] = useState<DashboardData | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [me, setMe] = useState<Staff | null>(null);

  useEffect(() => {
    const on = () => setPage(pageFromHash());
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
  const lastSync = data
    ? Object.values(data.sync).map((s) => s.at).sort().pop()
    : undefined;

  return (
    <div className="app">
      <header className="top">
        <div className="brand">
          <img src={`${import.meta.env.BASE_URL}favicon.svg`} alt="" width={24} height={24} />
          <span>Order Status Dashboard</span>
        </div>
        <nav>
          {PAGES.filter((p) => !('admin' in p) || isAdmin).map((p) => (
            <a key={p.id} href={`#/${p.id}`} className={page === p.id ? 'on' : ''}>{p.label}</a>
          ))}
        </nav>
        <div className="me">
          <span className="sub">{session.user.email}</span>
          <button className="ghost small" onClick={() => db().auth.signOut()}>Sign out</button>
        </div>
      </header>

      {page !== 'settings' ? (
        <div className="filterbar">
          <DateRange value={range} onChange={setRange} />
          <div className="sync-note">
            {loading ? 'Loading…' : `Data synced ${fmtWhen(lastSync)}`}
            <button className="ghost small" onClick={load} disabled={loading}>Refresh</button>
          </div>
        </div>
      ) : null}

      <main>
        {error ? <p className="error">{error}</p> : null}
        {page === 'settings' ? (
          isAdmin ? <Settings sync={data?.sync ?? {}} onChanged={load} /> : <p className="sub">Only admins can open Settings.</p>
        ) : data ? (
          <div className={loading ? 'dim' : ''}>
            {page === 'processing' && <Processing data={data} />}
            {page === 'calls' && <Calls data={data} />}
            {page === 'logistics' && <Logistics data={data} />}
          </div>
        ) : !error ? (
          <p className="sub">Loading…</p>
        ) : null}
      </main>
    </div>
  );
}
