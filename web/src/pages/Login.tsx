import { useContext, useEffect, useState, type FormEvent } from 'react';
import { api, formObject, setToken } from '../api';
import { AuthCtx, FlashCtx, useBrand, type User } from '../lib';
import BrandMark from '../components/BrandMark';

export default function Login() {
  const { setAuth } = useContext(AuthCtx);
  const { setFlash } = useContext(FlashCtx);
  const { brand } = useBrand();
  const [first, setFirst] = useState<boolean | null>(null);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<{ firstRun: boolean }>('status')
      .then((r) => setFirst(r.firstRun))
      .catch((e) => setProblem(e.message));
  }, []);

  async function submit(e: FormEvent<HTMLFormElement>, action: 'login') {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await api<{ token: string; user: User; perms: string[] }>(action, formObject(e.currentTarget));
      setToken(r.token);
      setFlash({});
      setAuth({ user: r.user, perms: r.perms });
    } catch (err) {
      setFlash({ err: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }
  const field = { width: '100%' };

  return (
    <div style={{ maxWidth: 380, margin: '8vh auto' }} className="card">
      <div className="loginbrand"><BrandMark size={44} /><h1>{brand.name}</h1></div>
      {problem && <div className="err">{problem}</div>}
      {first !== null && (
        <>
          <p className="sub">{first ? 'No accounts yet: the email and password you enter now become the admin account.' : 'Sign in with your email and password.'}</p>
          <form onSubmit={(e) => submit(e, 'login')} className="grid">
            <label>Email<br /><input name="email" type="email" required autoComplete="username" style={field} /></label>
            <label>Password{first && ' (8+ characters)'}<br /><input name="password" type="password" required minLength={first ? 8 : undefined} autoComplete={first ? 'new-password' : 'current-password'} style={field} /></label>
            <button type="submit" disabled={busy}>{busy ? 'Signing in…' : first ? 'Create admin and sign in' : 'Sign in'}</button>
          </form>
        </>
      )}
      {first === null && !problem && <p className="sub">Loading…</p>}
    </div>
  );
}
