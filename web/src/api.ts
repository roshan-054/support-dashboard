// Talks to the dashboard's server: a Google Apps Script web app (its /exec link). The browser holds no keys,
// only the signed-in person's own login token, kept in this browser.
// The /exec link comes from the build (VITE_API_URL) or is pasted once on the sign-in page (saved in this browser).
// A link like  …/support-dashboard/?server=<exec link>  also saves it, handy for sharing with the team.

const TOKEN = 'od_token';
const SERVER = 'od_server';
const isExec = (u: string) => /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(u);

(() => {
  const q = new URLSearchParams(location.search).get('server');
  if (q && isExec(q.trim())) {
    localStorage.setItem(SERVER, q.trim());
    history.replaceState(null, '', location.pathname + location.hash);
  }
})();

// The shared link for everyone lives in web/public/config.json (not a secret: every request still needs a login).
let shared = '';
const sharedReady: Promise<void> = fetch(`${import.meta.env.BASE_URL}config.json`, { cache: 'no-store' })
  .then((r) => (r.ok ? r.json() : {}))
  .then((c: { server?: string }) => { if (c.server && isExec(c.server.trim())) shared = c.server.trim(); })
  .catch(() => {});
export const getServer = () => localStorage.getItem(SERVER) || shared || ((import.meta.env.VITE_API_URL as string | undefined) ?? '').trim();
export function setServer(u: string) {
  const v = u.trim();
  if (!isExec(v)) throw new ApiError('That is not a web app link. It looks like https://script.google.com/macros/s/…/exec');
  localStorage.setItem(SERVER, v);
}
export const getToken = () => localStorage.getItem(TOKEN) ?? '';
export const setToken = (t: string) => (t ? localStorage.setItem(TOKEN, t) : localStorage.removeItem(TOKEN));

export class ApiError extends Error {
  constructor(message: string, public signIn = false, public noServer = false) { super(message); }
}

type FileResult = { file: { name: string; type: string; text: string } };

export async function api<T = Record<string, unknown>>(action: string, body: Record<string, unknown> = {}): Promise<T> {
  await sharedReady;
  const server = getServer();
  if (!server) throw new ApiError('The dashboard is not connected to its server yet. Paste the web app link below.', false, true);
  let res: Response;
  try {
    // text/plain keeps this a "simple" request, which Apps Script answers without a CORS preflight.
    res = await fetch(server, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ ...body, action, token: getToken() }),
      redirect: 'follow',
    });
  } catch {
    throw new ApiError('Could not reach the server. Check your internet connection, and that the web app is deployed with access "Anyone".', false, action === 'status');
  }
  const data = await res.json().catch(() => ({ error: `The server did not answer properly (${res.status}). Check the web app link.` }));
  if (data.error) {
    if (data.signIn) setToken('');
    throw new ApiError(data.error, !!data.signIn);
  }
  return data as T;
}

/** Runs an export action and saves the CSV it returns. */
export async function download(action: string, body: Record<string, unknown> = {}) {
  const { file } = await api<FileResult>(action, body);
  const url = URL.createObjectURL(new Blob([file.text], { type: file.type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: file.name });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

/** Form fields as an object; unticked checkboxes are left out, like a normal form post. */
export function formObject(form: HTMLFormElement): Record<string, string> {
  const out: Record<string, string> = {};
  new FormData(form).forEach((v, k) => { out[k] = String(v); });
  return out;
}
