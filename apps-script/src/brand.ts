// App name, logo and favicon (Settings > Look). Small images only: the page shrinks them before upload,
// and each is kept in one cell of the Settings tab.
import { fail, getSetting, s, setSetting, on, type Body } from './gas.ts';
import { need, type User } from './auth.ts';

const DEFAULT_NAME = 'Order Dashboard';
const IMG = /^data:image\/(png|jpeg|webp|gif|x-icon|vnd\.microsoft\.icon);base64,[A-Za-z0-9+/=]+$/;
const MAX = 45000; // a cell holds 50,000 characters

export function branding() {
  return {
    name: getSetting<{ v: string }>('brand_name', { v: '' }).v || DEFAULT_NAME,
    logo: getSetting<{ v: string }>('brand_logo', { v: '' }).v,
    favicon: getSetting<{ v: string }>('brand_favicon', { v: '' }).v,
  };
}

export function saveBranding(u: User, b: Body) {
  need(u, 'settings');
  const name = s(b, 'name').slice(0, 40);
  setSetting('brand_name', { v: name }, u.display_name);
  for (const k of ['logo', 'favicon'] as const) {
    if (on(b, `clear_${k}`)) { setSetting(`brand_${k}`, { v: '' }, u.display_name); continue; }
    const img = s(b, k);
    if (!img) continue;
    if (!IMG.test(img)) fail(`The ${k} must be a PNG, JPG, WEBP, GIF or ICO picture.`);
    if (img.length > MAX) fail(`The ${k} picture is too big. Use a smaller picture.`);
    setSetting(`brand_${k}`, { v: img }, u.display_name);
  }
  return { message: 'Saved. Everyone sees the new name and pictures the next time a page loads.', branding: branding() };
}
