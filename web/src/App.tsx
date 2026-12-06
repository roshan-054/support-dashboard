import { useContext, useEffect, useState } from 'react';
import { HashRouter, Link, Navigate, NavLink, Route, Routes, useLocation } from 'react-router-dom';
import { api, getToken, setToken } from './api';
import { AlertTriangle, LayoutDashboard, LogOut, Package, PhoneCall, Search, Settings as SettingsIcon, Sheet, type LucideIcon } from 'lucide-react';
import { api as apiCall } from './api';
import BrandMark from './components/BrandMark';
import { applyBrand, BrandCtx, clearCache, initials, savedBrand, useBrand, AuthCtx, FlashBox, FlashCtx, type Brand, type User } from './lib';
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

const PAGES: [string, string, string, LucideIcon][] = [
  ['/', 'Overview', 'overview', LayoutDashboard], ['/calls', 'Call queue', 'calls_view', PhoneCall], ['/warehouse', 'Warehouse', 'warehouse_view', Package],
  ['/orders', 'Find order', 'orders', Search], ['/sheets', 'Sheets', 'sheets', Sheet], ['/issues', 'Data issues', 'sheets', AlertTriangle],
  ['/settings', 'Settings', 'settings', SettingsIcon],
];


function Shell({ user, perms, signOut }: { user: User; perms: string[]; signOut: () => void }) {
  const loc = useLocation();
  const { setFlash } = useContext(FlashCtx);
  useEffect(() => { setFlash({}); }, [loc.pathname, setFlash]);
  const links = PAGES.filter(([, , p]) => perms.includes(p));
  const brandName = useBrand().brand.name;
  const home = links[0]?.[0];
  const allowed = (p: string) => perms.includes(p);
  const guard = (p: string, el: React.ReactElement) => (allowed(p) ? el : <Navigate to={home ?? '/no-access'} replace />);
  return (
    <>
      <div className="layout">
      <aside className="side">
        <div className="brand"><BrandMark /><span>{brandName}</span></div>
        <nav>
          {links.map(([to, label, , Icon]) => (
            <NavLink key={to} to={to} end={to === '/'} className={({ isActive }) => (isActive ? 'on' : '')}><Icon size={18} strokeWidth={2} /><span>{label}</span></NavLink>
          ))}
        </nav>
        <div className="who">
          <span className="avatar">{initials(user.display_name)}</span>
          <div className="whoname"><b>{user.display_name}</b><span>{user.role === 'admin' ? 'Admin' : user.role}</span></div>
          <button className="iconbtn" title="Sign out" aria-label="Sign out" onClick={signOut}><LogOut size={18} /></button>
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
  const [brand, setBrandState] = useState<Brand>(savedBrand);
  const setBrand = (b: Brand) => { applyBrand(b); setBrandState(b); };
  useEffect(() => {
    applyBrand(brand);
    apiCall<Brand>('branding').then(setBrand).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!getToken()) return;
    api<{ user: User; perms: string[] }>('me')
      .then((r) => setAuthState({ user: r.user, perms: r.perms }))
      .catch((e) => { setToken(''); setFlash({ err: e.message }); })
      .finally(() => setChecking(false));
  }, []);

  const signOut = () => { setToken(''); clearCache(); setAuthState({ user: null, perms: [] }); setFlash({}); };
  const setAuth = (a: { user: User | null; perms: string[] }) => { if (!a.user) setToken(''); setAuthState(a); };

  return (
    <BrandCtx.Provider value={{ brand, setBrand }}>
    <AuthCtx.Provider value={{ ...auth, setAuth, signOut }}>
      <FlashCtx.Provider value={{ flash, setFlash }}>
        <HashRouter>
          {checking ? <p className="sub wrap"><span className="spin" /> Loading…</p>
            : auth.user ? <Shell user={auth.user} perms={auth.perms} signOut={signOut} />
            : <main className="wrap"><FlashBox /><Login /></main>}
        </HashRouter>
      </FlashCtx.Provider>
    </AuthCtx.Provider>
    </BrandCtx.Provider>
  );
}
