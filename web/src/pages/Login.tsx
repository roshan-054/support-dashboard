import { useContext, useEffect, useState, type FormEvent } from 'react';
import { api, ApiError, formObject, getServer, setServer, setToken } from '../api';
import { AuthCtx, FlashCtx, type User } from '../lib';

export default function Login() {
  const { setAuth } = useContext(AuthCtx);
  const { setFlash } = useContext(FlashCtx);
  const [first, setFirst] = useState<boolean | null>(null);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const [needServer, setNeedServer] = useState(false);
  const [tries, setTries] = useState(0);

  useEffect(() => {
    setProblem('');
    api<{ firstRun: boolean }>('status')
      .then((r) => { setFirst(r.firstRun); setNeedServer(false); })
      .catch((e) => { setProblem(e.message); setNeedServer(e instanceof ApiError && e.noServer); });
  }, [tries]);

  function connect(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    try { setServer(String(new FormData(e.currentTarget).get('server') ?? '')); setTries((n) => n + 1); }
    catch (err) { setProblem((err as Error).message); }
  }

  async function submit(e: FormEvent<HTMLFormElement>, action: 'login' | 'setup') {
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
      <h1>Order Dashboard</h1>
      {problem && <div className="err">{problem}</div>}
      {needServer && (
        <form onSubmit={connect} className="grid">
          <label>Web app link (from Apps Script: Deploy &gt; Manage deployments)<br />
            <input name="server" required defaultValue={getServer()} placeholder="https://script.google.com/macros/s/…/exec" style={field} />
          </label>
          <button type="submit">Connect</button>
          <p className="sub">This is saved in this browser only. It is not a password.</p>
        </form>
      )}
      {first === true && (
        <>
          <p className="sub">First time here: create the admin account. You'll add your team from Settings afterwards.</p>
          <form onSubmit={(e) => submit(e, 'setup')} className="grid">
            <label>Your name<br /><input name="name" required style={field} /></label>
            <label>Username (for logging in)<br /><input name="username" required pattern="[a-zA-Z0-9._\-]{3,30}" style={field} /></label>
            <label>Password (8+ characters)<br /><input name="password" type="password" required minLength={8} style={field} /></label>
            <label>Setup code (shown in the Apps Script log after running setup)<br /><input name="code" required autoComplete="off" style={field} /></label>
            <button type="submit" disabled={busy}>Create admin account</button>
          </form>
        </>
      )}
      {first === false && (
        <>
          <p className="sub">Sign in with the username and password your admin gave you.</p>
          <form onSubmit={(e) => submit(e, 'login')} className="grid">
            <label>Username<br /><input name="username" required autoComplete="username" style={field} /></label>
            <label>Password<br /><input name="password" type="password" required autoComplete="current-password" style={field} /></label>
            <button type="submit" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
          </form>
        </>
      )}
      {first === null && !problem && <p className="sub">Loading…</p>}
    </div>
  );
}
