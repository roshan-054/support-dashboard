import { createContext, useCallback, useContext, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, ApiError, download, formObject } from './api';

// ------------------------------------------------------------------ signed-in user

export type User = { id: number; username: string; display_name: string; role: string; permissions: string[]; active: boolean; session_version: number; last_login_at: string | null };
type Auth = { user: User | null; perms: string[]; setAuth: (a: { user: User | null; perms: string[] }) => void; signOut: () => void };
export const AuthCtx = createContext<Auth>({ user: null, perms: [], setAuth: () => {}, signOut: () => {} });
export const useAuth = () => useContext(AuthCtx);
export const useCan = () => { const { perms } = useAuth(); return (p: string) => perms.includes(p); };

// ------------------------------------------------------------------ messages

type Flash = { ok?: string; err?: string };
export const FlashCtx = createContext<{ flash: Flash; setFlash: (f: Flash) => void }>({ flash: {}, setFlash: () => {} });
export const useFlash = () => useContext(FlashCtx);
export function FlashBox() {
  const { flash, setFlash } = useContext(FlashCtx);
  if (!flash.ok && !flash.err) return null;
  return (
    <div className={flash.err ? 'err' : 'ok'} style={{ display: 'flex', gap: 8 }}>
      <span style={{ flex: 1 }}>{flash.err ?? flash.ok}</span>
      <button className="ghost" style={{ padding: '0 8px' }} onClick={() => setFlash({})} aria-label="Close">×</button>
    </div>
  );
}

// ------------------------------------------------------------------ loading data

// Pages show the last answer saved in this browser at once, then refresh it in the background,
// so nobody waits on a blank "Loading…" when moving between pages.
const CACHE = 'od_cache:';
function readCache<T>(key: string): T | null {
  try { const v = localStorage.getItem(CACHE + key); return v ? (JSON.parse(v) as T) : null; } catch { return null; }
}
function writeCache(key: string, data: unknown) {
  const text = JSON.stringify(data);
  if (text.length > 1_500_000) return;
  try { localStorage.setItem(CACHE + key, text); } catch {
    clearCache(); // browser storage full: start over
    try { localStorage.setItem(CACHE + key, text); } catch { /* skip */ }
  }
}
export function clearCache() {
  Object.keys(localStorage).filter((k) => k.startsWith(CACHE)).forEach((k) => localStorage.removeItem(k));
}

/** Loads data for a page; reloads when deps change, on reload(), and every `every` seconds if set. */
export function useData<T>(action: string, body: Record<string, unknown>, every = 0) {
  const key = action + JSON.stringify(body);
  const [data, setData] = useState<T | null>(() => readCache<T>(key));
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const { setAuth } = useAuth();
  const keyRef = useRef(key);
  if (keyRef.current !== key) { keyRef.current = key; }
  useEffect(() => { setData(readCache<T>(key)); setError(''); }, [key]);
  const load = useCallback(async () => {
    setLoading(true);
    try {
      const d = await api<T>(action, body);
      if (keyRef.current === key) { setData(d); setError(''); writeCache(key, d); }
    } catch (e) {
      if (e instanceof ApiError && e.signIn) setAuth({ user: null, perms: [] });
      if (keyRef.current === key) setError((e as Error).message);
    } finally {
      if (keyRef.current === key) setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (!every) return;
    const t = setInterval(() => { if (document.visibilityState === 'visible') load(); }, every * 1000);
    return () => clearInterval(t);
  }, [load, every]);
  return { data, error, loading, reload: load };
}

/** Small "Updating…" note shown while fresh data loads over the saved copy. */
export function Updating({ loading }: { loading: boolean }) {
  return loading ? <span className="updating"><span className="spin" /> Updating</span> : null;
}

// ------------------------------------------------------------------ app name, logo, favicon

export type Brand = { name: string; logo: string; favicon: string };
const BRAND = 'od_brand';
export const DEFAULT_BRAND: Brand = { name: 'Order Dashboard', logo: '', favicon: '' };
export const savedBrand = (): Brand => { try { return { ...DEFAULT_BRAND, ...JSON.parse(localStorage.getItem(BRAND) ?? '{}') }; } catch { return DEFAULT_BRAND; } };
export function applyBrand(b: Brand) {
  localStorage.setItem(BRAND, JSON.stringify(b));
  document.title = b.name;
  let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (!link) { link = document.createElement('link'); link.rel = 'icon'; document.head.appendChild(link); }
  link.href = b.favicon || `${import.meta.env.BASE_URL}favicon.svg`;
}
export const BrandCtx = createContext<{ brand: Brand; setBrand: (b: Brand) => void }>({ brand: DEFAULT_BRAND, setBrand: () => {} });
export const useBrand = () => useContext(BrandCtx);

/** Shrinks a picked picture to fit `size` pixels and returns it as a PNG data link (small enough to save). */
export function shrinkImage(file: File, size: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, size / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(img.width * scale));
      c.height = Math.max(1, Math.round(img.height * scale));
      c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(img.src);
      resolve(c.toDataURL('image/png'));
    };
    img.onerror = () => reject(new Error('That file is not a picture.'));
    img.src = URL.createObjectURL(file);
  });
}

export function initials(name: string) {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '?';
}

export function Loading({ error, loading }: { error: string; loading: boolean }) {
  const [sec, setSec] = useState(0);
  useEffect(() => {
    if (!loading) return;
    setSec(0);
    const t = setInterval(() => setSec((x) => x + 1), 1000);
    return () => clearInterval(t);
  }, [loading]);
  if (error) return <div className="err">{error}</div>;
  if (!loading) return null;
  return <p className="sub loadingline"><span className="spin" /> Loading… {sec >= 3 && `${sec} s`}{sec >= 15 && '. The first time after connecting the sheets takes longer; after that pages open from the synced copy.'}</p>;
}

/** URL search params as a plain object (the filters live in the address, so links can be shared). */
export function useParams(): [Record<string, string>, (p: Record<string, string | null>) => void] {
  const [sp, setSp] = useSearchParams();
  const obj = Object.fromEntries(sp.entries());
  const set = (p: Record<string, string | null>) => {
    const next = new URLSearchParams(sp);
    for (const [k, v] of Object.entries(p)) { if (v === null || v === '') next.delete(k); else next.set(k, v); }
    setSp(next);
  };
  return [obj, set];
}

// ------------------------------------------------------------------ forms

/** A form that sends its fields to a server action and shows the answer. */
export function ActionForm({ action, extra = {}, onDone, className, style, children, keepOpen }: {
  action: string; extra?: Record<string, unknown>; onDone?: (res: Record<string, unknown>) => void;
  className?: string; style?: React.CSSProperties; children: ReactNode; keepOpen?: boolean;
}) {
  const { setFlash } = useContext(FlashCtx);
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    setBusy(true);
    try {
      const res = await api<Record<string, unknown>>(action, { ...formObject(form), ...extra });
      setFlash({ ok: String(res.message ?? 'Saved.') });
      if (!keepOpen) form.closest('details')?.removeAttribute('open');
      onDone?.(res);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) {
      setFlash({ err: (err as Error).message });
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } finally {
      setBusy(false);
    }
  }
  return <form onSubmit={submit} className={className} style={style}><fieldset disabled={busy} style={{ border: 0, padding: 0, margin: 0, display: 'contents' }}>{children}</fieldset></form>;
}

export function DownloadButton({ action, body = {}, label }: { action: string; body?: Record<string, unknown>; label: string }) {
  const { setFlash } = useContext(FlashCtx);
  const [busy, setBusy] = useState(false);
  return (
    <button type="button" className="ghost" disabled={busy} onClick={async () => {
      setBusy(true);
      try { await download(action, body); } catch (e) { setFlash({ err: (e as Error).message }); } finally { setBusy(false); }
    }}>{busy ? 'Preparing…' : `⬇ ${label}`}</button>
  );
}

// ------------------------------------------------------------------ date range filter

export const PRESETS: [string, string][] = [
  ['today', 'Today'], ['yesterday', 'Yesterday'], ['7d', 'Last 7 days'], ['30d', 'Last 30 days'],
  ['month', 'This month'], ['lastmonth', 'Last month'], ['all', 'All time'], ['custom', 'Custom'],
];
export type Range = { from: string; to: string; preset: string; payment: string | null };

export function RangeFilter({ r, showPayment = true, children }: { r: Range; showPayment?: boolean; children?: ReactNode }) {
  const [, set] = useParams();
  return (
    <form className="filters" onSubmit={(e) => {
      e.preventDefault();
      const f = formObject(e.currentTarget);
      set({ range: f.range, from: f.range === 'custom' ? f.from : null, to: f.range === 'custom' ? f.to : null, payment: f.payment ?? null });
    }}>
      <label>Period
        <select name="range" defaultValue={r.preset} key={r.preset}>
          {PRESETS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
      </label>
      <label>From (custom)<input type="date" name="from" defaultValue={r.from} key={'f' + r.from} /></label>
      <label>To (custom)<input type="date" name="to" defaultValue={r.to} key={'t' + r.to} /></label>
      {showPayment && (
        <label>Payment
          <select name="payment" defaultValue={r.payment ?? ''} key={'p' + r.payment}>
            <option value="">COD + Prepaid</option>
            <option value="COD">COD only</option>
            <option value="Prepaid">Prepaid only</option>
          </select>
        </label>
      )}
      <button type="submit">Apply</button>
      {children}
    </form>
  );
}

// ------------------------------------------------------------------ formatting

export const n = (v: number | null | undefined) => (v ?? 0).toLocaleString('en-IN');
export const rs = (v: number | null | undefined) => '₹' + Math.round(v ?? 0).toLocaleString('en-IN');
export const pct = (a: number, b: number) => (b ? Math.round((a / b) * 100) + '%' : '–');
export const ago = (iso?: string | null) => {
  if (!iso) return 'never';
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
};
export const orderLink = (no: string) => `/orders?q=${encodeURIComponent(no)}`;
export function OrderLink({ no }: { no: string }) {
  const can = useCan();
  return can('orders') ? <Link to={orderLink(no)}>{no}</Link> : <>{no}</>;
}
