import { useState } from 'react';
import { db } from '../api';
import { PasswordInput } from './PasswordInput';

/** Lets any signed-in user change their own password. */
export function MyPassword({ onDone }: { onDone: () => void }) {
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (pw.length < 8) return setMsg({ ok: false, text: 'Use at least 8 characters.' });
    if (pw !== pw2) return setMsg({ ok: false, text: 'The two passwords don’t match.' });
    setBusy(true);
    const { error } = await db().auth.updateUser({ password: pw });
    setBusy(false);
    if (error) return setMsg({ ok: false, text: error.message });
    setPw(''); setPw2('');
    setMsg({ ok: true, text: 'Password changed. Use it next time you sign in.' });
    setTimeout(onDone, 1800);
  }

  return (
    <form className="my-password" onSubmit={save}>
      <div className="my-password-title">Change my password</div>
      <PasswordInput autoComplete="new-password" placeholder="New password" value={pw} onChange={(e) => setPw(e.target.value)} />
      <PasswordInput autoComplete="new-password" placeholder="Type it again" value={pw2} onChange={(e) => setPw2(e.target.value)} />
      {msg ? <p className={msg.ok ? 'okmsg small-msg' : 'error small-msg'}>{msg.text}</p> : null}
      <div className="row">
        <button className="primary small" disabled={busy || !pw}>{busy ? 'Saving…' : 'Save'}</button>
        <button type="button" className="ghost small" onClick={onDone}>Cancel</button>
      </div>
    </form>
  );
}
