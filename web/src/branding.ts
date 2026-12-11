import { useEffect, useState } from 'react';
import { db } from './api';

export type Brand = { name: string; subtitle: string; logo: string | null; favicon: string | null };

export const DEFAULT_BRAND: Brand = { name: 'Order Status', subtitle: 'Support Dashboard', logo: null, favicon: null };
const KEY = 'dashboard.branding';
const EVENT = 'branding-changed';

export const defaultIcon = () => `${import.meta.env.BASE_URL}favicon.svg?v=2`;

function cached(): Brand {
  try { return { ...DEFAULT_BRAND, ...JSON.parse(localStorage.getItem(KEY) || '{}') }; } catch { return DEFAULT_BRAND; }
}

/** Put the name in the browser tab and the favicon in the tab icon. */
export function applyBrand(b: Brand) {
  document.title = b.subtitle ? `${b.name} · ${b.subtitle}` : b.name;
  const href = b.favicon || b.logo || defaultIcon();
  let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (!link) { link = document.createElement('link'); link.rel = 'icon'; document.head.appendChild(link); }
  link.removeAttribute('type');
  link.href = href;
}

export function setBrand(b: Brand) {
  try { localStorage.setItem(KEY, JSON.stringify(b)); } catch { /* too big or blocked: still applied for this visit */ }
  applyBrand(b);
  window.dispatchEvent(new CustomEvent(EVENT, { detail: b }));
}

export function fromRow(r: Partial<Brand> | null | undefined): Brand {
  return {
    name: r?.name || DEFAULT_BRAND.name,
    subtitle: r?.subtitle ?? DEFAULT_BRAND.subtitle,
    logo: r?.logo || null,
    favicon: r?.favicon || null,
  };
}

/** The current branding: shown at once from this browser's copy, then refreshed from the database. */
export function useBranding(canLoad = true): Brand {
  const [brand, setState] = useState<Brand>(cached);
  useEffect(() => {
    applyBrand(brand);
    const on = (e: Event) => setState((e as CustomEvent<Brand>).detail);
    window.addEventListener(EVENT, on);
    return () => window.removeEventListener(EVENT, on);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!canLoad) return;
    let alive = true;
    db().from('branding').select('name,subtitle,logo,favicon').eq('id', 1).maybeSingle().then(({ data, error }) => {
      if (!alive || error) return; // table not there yet: keep what we have
      setBrand(fromRow(data as Partial<Brand> | null));
    });
    return () => { alive = false; };
  }, [canLoad]);
  return brand;
}

/** Read an image file and shrink it to a small square PNG (SVGs under 100 KB are kept as they are). */
export async function imageToDataUrl(file: File, size: number): Promise<string> {
  if (!file.type.startsWith('image/')) throw new Error('Pick an image file (PNG, JPG, SVG or WebP).');
  const raw = await new Promise<string>((ok, bad) => {
    const r = new FileReader();
    r.onload = () => ok(String(r.result));
    r.onerror = () => bad(new Error('Could not read that file.'));
    r.readAsDataURL(file);
  });
  if (file.type === 'image/svg+xml' && raw.length < 100_000) return raw;
  const img = await new Promise<HTMLImageElement>((ok, bad) => {
    const i = new Image();
    i.onload = () => ok(i);
    i.onerror = () => bad(new Error('That image could not be opened.'));
    i.src = raw;
  });
  const scale = Math.min(1, size / Math.max(img.width, img.height));
  const w = Math.max(1, Math.round(img.width * scale)), h = Math.max(1, Math.round(img.height * scale));
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  c.getContext('2d')!.drawImage(img, 0, 0, w, h);
  return c.toDataURL('image/png');
}
