import { useState } from 'react';
import { db } from '../api';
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

export function Login({ brand = DEFAULT_BRAND }: { brand?: Brand }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    const { error } = await db().auth.signInWithPassword({ email: email.trim(), password });
    setBusy(false);
    if (error) setError(error.message === 'Invalid login credentials' ? 'Wrong email or password.' : error.message);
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
          <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        </label>
        {error ? <p className="error">{error}</p> : null}
        <button className="primary" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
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
