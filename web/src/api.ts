// Talks to the dashboard's server (one Supabase Edge Function). The browser holds no keys:
// only the signed-in person's own login token, kept in this browser.

const API = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/+$/, '') ?? '';
const TOKEN = 'od_token';

export const getToken = () => localStorage.getItem(TOKEN) ?? '';
export const setToken = (t: string) => (t ? localStorage.setItem(TOKEN, t) : localStorage.removeItem(TOKEN));

export class ApiError extends Error {
  constructor(message: string, public signIn = false) { super(message); }
}

type FileResult = { file: { name: string; type: string; text: string } };

export async function api<T = Record<string, unknown>>(action: string, body: Record<string, unknown> = {}): Promise<T> {
  if (!API) throw new ApiError('The dashboard is not connected to its server yet (VITE_API_URL is missing in the build).');
  let res: Response;
  try {
    res = await fetch(API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(getToken() ? { Authorization: `Bearer ${getToken()}` } : {}) },
      body: JSON.stringify({ action, ...body }),
    });
  } catch {
    throw new ApiError('Could not reach the server. Check your internet connection and try again.');
  }
  const data = await res.json().catch(() => ({ error: `Server error (${res.status}).` }));
  if (!res.ok) {
    if (data.signIn) setToken('');
    throw new ApiError(data.error ?? `Server error (${res.status}).`, !!data.signIn);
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
