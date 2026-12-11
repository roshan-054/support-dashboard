import { useState } from 'react';
import { db } from '../api';
import { PasswordInput } from '../components/PasswordInput';
import { connectFromLink } from '../config';
import { DEFAULT_BRAND, defaultIcon, type Brand } from '../branding';

function BrandHead({ brand }: { brand: Brand }) {
  return (
    <div className="login-brand">
      <img src={brand.logo || defaultIcon()} alt="" width={44} height={44} />
      <div>
        <h1>{brand.name}</h1>
        {brand.subtitle ? <div className="sub">{brand.subtitle}</div> : null}
      </div>
    </div>
  );
}

export function Login({ brand = DEFAULT_BRAND, notice = '', onRecovery }: { brand?: Brand; notice?: string; onRecovery?: (on: boolean) => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState(notice);
  const [busy, setBusy] = useState(false);
  const [forgot, setForgot] = useState(!!notice);
  const [asked, setAsked] = useState('');

  async function askAdmin() {
    const e = email.trim();
    if (!e) { setError('Enter your login email first.'); return; }
    setBusy(true);
    setError('');
    const { error } = await db().rpc('request_password_reset', { p_email: e });
    setBusy(false);
    if (error) setError(/function/i.test(error.message) ? 'This option is being set up. Try again in a few minutes.' : error.message);
    else setAsked(e);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    const { error } = await db().auth.signInWithPassword({ email: email.trim(), password });
    setBusy(false);
    if (error) setError(error.message === 'Invalid login credentials' ? 'Wrong email or password.' : error.message);
  }





  if (forgot) {
    return (
      <div className="center">
        <form className="card login" onSubmit={(e) => { e.preventDefault(); askAdmin(); }}>
          <BrandHead brand={brand} />
          <p className="sub">Enter your login email and we'll ask your admin to set a new password for you.</p>
          <label>
            Email
            <input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required />
          </label>
          {error ? <p className="error">{error}</p> : null}
          {asked ? <p className="okmsg">Request sent. Your admin will set a new password for {asked} and tell you what it is.</p> : null}
          <button className="primary" disabled={busy || !!asked}>{busy ? 'Sending…' : 'Ask my admin to reset it'}</button>
          <button type="button" className="link-btn" onClick={() => { setForgot(false); setError(''); setAsked(''); }}>Back to sign in</button>
        </form>
      </div>
    );
  }

  return (
    <div className="center">
      <form className="card login" onSubmit={submit}>
        <BrandHead brand={brand} />
        <p className="sub">Sign in with the login your admin gave you.</p>
        <label>
          Email
          <input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required />
        </label>
        <label>
          Password
          <PasswordInput autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        </label>
        {error ? <p className="error">{error}</p> : null}
        <button className="primary" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
        <button type="button" className="link-btn" onClick={() => { setForgot(true); setError(''); }}>Forgot password?</button>
      </form>
    </div>
  );
}

/** Shown after opening a reset link: the user is signed in for this one step and picks a new password. */
export function SetNewPassword({ brand = DEFAULT_BRAND, email, onDone }: { brand?: Brand; email: string; onDone: () => void }) {
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (pw.length < 8) return setError('Use at least 8 characters.');
    if (pw !== pw2) return setError('The two passwords don’t match.');
    setBusy(true);
    setError('');
    const { error } = await db().auth.updateUser({ password: pw });
    setBusy(false);
    if (error) setError(error.message);
    else onDone();
  }

  return (
    <div className="center">
      <form className="card login" onSubmit={save}>
        <BrandHead brand={brand} />
        <p className="sub">Set a new password for {email}.</p>
        <label>
          New password
          <PasswordInput autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} required />
        </label>
        <label>
          Type it again
          <PasswordInput autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} required />
        </label>
        {error ? <p className="error">{error}</p> : null}
        <button className="primary" disabled={busy}>{busy ? 'Saving…' : 'Save and open dashboard'}</button>
      </form>
    </div>
  );
}

export function NotConnected({ brand = DEFAULT_BRAND }: { brand?: Brand }) {
  const [link, setLink] = useState('');
  const [error, setError] = useState('');
  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (connectFromLink(link)) location.reload();
    else setError('That is not a team link. It ends with #connect=…');
  }
  return (
    <div className="center">
      <form className="card login" onSubmit={submit}>
        <BrandHead brand={brand} />
        <p>Paste the team link from your admin once. This browser remembers it.</p>
        <label>
          Team link
          <input value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://…#connect=…" required />
        </label>
        {error ? <p className="error">{error}</p> : null}
        <button className="primary">Connect</button>
        <p className="sub">Admins: the link is in Settings › Team link, or run <code>showDashboardLink</code> in Apps Script.</p>
      </form>
    </div>
  );
}
