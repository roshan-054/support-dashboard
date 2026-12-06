import { useContext, useEffect, useState } from 'react';
import { HashRouter, Link, Navigate, NavLink, Route, Routes, useLocation } from 'react-router-dom';
import { api, getToken, setToken } from './api';
import { AuthCtx, FlashBox, FlashCtx, type User } from './lib';
import Login from './pages/Login';
import Overview from './pages/Overview';
import Calls from './pages/Calls';
import Warehouse from './pages/Warehouse';
import Orders from './pages/Orders';
import Settings from './pages/Settings';
import Sheets from './pages/Sheets';
import SheetView from './pages/SheetView';
import SheetSetup from './pages/SheetSetup';
import Issues from './pages/Issues';

const PAGES: [string, string, string][] = [
  ['/', 'Overview', 'overview'], ['/calls', 'Call queue', 'calls_view'], ['/warehouse', 'Warehouse', 'warehouse_view'],
  ['/orders', 'Find order', 'orders'], ['/sheets', 'Sheets', 'sheets'], ['/issues', 'Data issues', 'sheets'], ['/settings', 'Settings', 'settings'],
];

function Shell({ user, perms, signOut }: { user: User; perms: string[]; signOut: () => void }) {
  const loc = useLocation();
  const { setFlash } = useContext(FlashCtx);
  useEffect(() => { setFlash({}); }, [loc.pathname, setFlash]);
  const links = PAGES.filter(([, , p]) => perms.includes(p));
  const home = links[0]?.[0];
  const allowed = (p: string) => perms.includes(p);
  const guard = (p: string, el: React.ReactElement) => (allowed(p) ? el : <Navigate to={home ?? '/no-access'} replace />);
  return (
    <>
      <div className="layout">
      <aside className="side">
        <div className="brand">Order Dashboard</div>
        <nav>
          {links.map(([to, label]) => <NavLink key={to} to={to} end={to === '/'} className={({ isActive }) => (isActive ? 'on' : '')}>{label}</NavLink>)}
        </nav>
        <div className="who">
          <div>{user.display_name}</div>
          <a href="#" onClick={(e) => { e.preventDefault(); signOut(); }}>Sign out</a>
        </div>
      </aside>
      <main className="content">
        <FlashBox />
        <Routes>
          <Route path="/" element={allowed('overview') ? <Overview /> : home && home !== '/' ? <Navigate to={home} replace /> : <NoAccess />} />
          <Route path="/calls" element={guard('calls_view', <Calls />)} />
          <Route path="/warehouse" element={guard('warehouse_view', <Warehouse />)} />
          <Route path="/orders" element={guard('orders', <Orders />)} />
          <Route path="/sheets" element={guard('sheets', <Sheets />)} />
          <Route path="/sheets/:id" element={guard('sheets', <SheetView />)} />
          <Route path="/sheets/:id/setup" element={guard('settings', <SheetSetup />)} />
          <Route path="/issues" element={guard('sheets', <Issues />)} />
          <Route path="/settings" element={guard('settings', <Settings />)} />
          <Route path="/no-access" element={<NoAccess />} />
          <Route path="*" element={<p className="sub">Page not found. <Link to="/">Go home</Link></p>} />
        </Routes>
      </main>
      </div>
    </>
  );
}

function NoAccess() {
  return <div className="card"><h1>No access yet</h1><p className="sub" style={{ margin: 0 }}>Your account has no pages switched on. Ask your admin to give you access in Settings.</p></div>;
}

export default function App() {
  const [auth, setAuthState] = useState<{ user: User | null; perms: string[] }>({ user: null, perms: [] });
  const [checking, setChecking] = useState(!!getToken());
  const [flash, setFlash] = useState<{ ok?: string; err?: string }>({});

  useEffect(() => {
    if (!getToken()) return;
    api<{ user: User; perms: string[] }>('me')
      .then((r) => setAuthState({ user: r.user, perms: r.perms }))
      .catch((e) => { setToken(''); setFlash({ err: e.message }); })
      .finally(() => setChecking(false));
  }, []);

  const signOut = () => { setToken(''); setAuthState({ user: null, perms: [] }); setFlash({}); };
  const setAuth = (a: { user: User | null; perms: string[] }) => { if (!a.user) setToken(''); setAuthState(a); };

  return (
    <AuthCtx.Provider value={{ ...auth, setAuth, signOut }}>
      <FlashCtx.Provider value={{ flash, setFlash }}>
        <HashRouter>
          {checking ? <p className="sub wrap">Loading…</p>
            : auth.user ? <Shell user={auth.user} perms={auth.perms} signOut={signOut} />
            : <main className="wrap"><FlashBox /><Login /></main>}
        </HashRouter>
      </FlashCtx.Provider>
    </AuthCtx.Provider>
  );
}
