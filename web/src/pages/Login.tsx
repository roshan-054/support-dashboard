import { useState } from 'react';
import { db } from '../api';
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
  return (
    <div className="center">
      <div className="card login">
        <BrandHead brand={brand} />
        <p>Open this dashboard with the team link from your admin (it ends with <code>#connect=…</code>).</p>
        <p className="sub">Admins: the link is printed when you run <code>setup</code> or <code>showDashboardLink</code> in Apps Script.</p>
      </div>
    </div>
  );
}
