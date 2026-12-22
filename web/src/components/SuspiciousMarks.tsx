import { useEffect, useState, useSyncExternalStore } from 'react';
import { db } from '../api';
import { Icon } from './Icon';
import { fmtPhone } from '../lib';

// Customers the team marked as suspicious by hand, by mobile number (last 10 digits).
// One shared list for the whole app, kept live, so every customer flag shows it.
export type Mark = { phone10: string; reason: string | null; added_at: string; added_by_name: string | null };

let marks = new Map<string, Mark>();
let version = 0;
let started = false;
const subs = new Set<() => void>();

function publish(next: Map<string, Mark>) {
  marks = next;
  version++;
  subs.forEach((f) => f());
}

async function load() {
  const { data, error } = await db().from('suspicious_customers').select('phone10,reason,added_at,added_by_name');
  // before the database update has run there is no such table: nobody is marked yet, ask again on the next page
  if (error) { started = false; return; }
  publish(new Map(((data ?? []) as Mark[]).map((m) => [m.phone10, m])));
}

function start() {
  if (started) return;
  started = true;
  load();
  const c = db();
  c.getChannels().filter((x) => x.topic === 'realtime:suspicious-customers').forEach((x) => c.removeChannel(x));
  c.channel('suspicious-customers').on('postgres_changes', { event: '*', schema: 'public', table: 'suspicious_customers' }, load).subscribe();
}

/** Re-renders when the list changes; returns its version for memo dependencies. */
export function useMarks(): number {
  useEffect(start, []);
  return useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => version);
}

export const markOf = (phone10: string | null | undefined): Mark | undefined => (phone10 ? marks.get(phone10) : undefined);

/** True for an order placed after its customer was added to the suspicious list. */
export function orderedAfterMark(phone10: string | null | undefined, placedAt: string | null | undefined): boolean {
  const m = markOf(phone10);
  return !!m && !!placedAt && new Date(placedAt).getTime() > new Date(m.added_at).getTime();
}

/** The last 10 digits of a phone number, or null when it is too short. */
export function toPhone10(raw: string | null | undefined): string | null {
  const d = String(raw ?? '').replace(/\D/g, '');
  return d.length >= 10 ? d.slice(-10) : null;
}

const friendly = (msg: string) =>
  /suspicious|schema cache/i.test(msg) ? 'The database update for this is still being applied (within about 10 minutes). Try again shortly.' : msg;

export async function saveMark(phone10: string, reason: string): Promise<string> {
  const { data, error } = await db().rpc('mark_suspicious', { p_phone: phone10, p_reason: reason });
  if (error) return friendly(error.message);
  publish(new Map(marks).set(phone10, data as Mark));
  return '';
}

export async function removeMark(phone10: string): Promise<string> {
  const { error } = await db().rpc('unmark_suspicious', { p_phone10: phone10 });
  if (error) return friendly(error.message);
  const next = new Map(marks);
  next.delete(phone10);
  publish(next);
  return '';
}

/** Reason box with Save and Cancel, for adding a customer or changing the reason. */
export function MarkForm({ phone10, onCancel, onSaved }: { phone10: string; onCancel: () => void; onSaved: () => void }) {
  const had = markOf(phone10);
  const [reason, setReason] = useState(had?.reason ?? '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  async function save() {
    setBusy(true);
    setErr('');
    const e = await saveMark(phone10, reason);
    setBusy(false);
    if (e) setErr(e); else onSaved();
  }
  return (
    <div className="sm-form">
      <textarea className="cp-text" rows={2} autoFocus value={reason} onChange={(e) => setReason(e.target.value)}
        placeholder="Why is this customer suspicious? (optional)" aria-label="Reason" />
      {err ? <p className="error">{err}</p> : null}
      <div className="sm-actions">
        <button type="button" onClick={onCancel}>Cancel</button>
        <button type="button" className="primary" disabled={busy} onClick={save}>{busy ? 'Saving…' : had ? 'Save reason' : 'Mark as suspicious'}</button>
      </div>
    </div>
  );
}

type Found = { phone10: string; name: string | null; place: string; order: string };
type OrderHit = { order_name: string; customer_name: string | null; phone10: string | null; city: string | null; state: string | null };

/** Pop-up: find a customer, then write the reason. With `edit` it opens on that customer's reason. */
export function MarkDialog({ edit, onClose, onSaved }: { edit?: { phone10: string; name: string | null }; onClose: () => void; onSaved: (who: string) => void }) {
  useMarks();
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<Found[] | null>(null);
  const [err, setErr] = useState('');
  const [pick, setPick] = useState<{ phone10: string; name: string | null } | null>(edit ?? null);

  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [onClose]);

  useEffect(() => {
    const t = q.trim();
    setErr('');
    if (t.length < 3) { setHits(null); return; }
    let alive = true;
    const timer = setTimeout(async () => {
      const digits = t.replace(/\D/g, '');
      const safe = t.replace(/[(),*%"\\]/g, '');
      const ors: string[] = [];
      if (t.includes('@')) ors.push(`email.ilike.*${safe.toLowerCase()}*`);
      else {
        ors.push(`order_name.ilike.*${safe}*`);
        if (/[a-z]/i.test(safe)) ors.push(`customer_name.ilike.*${safe}*`);
        else if (digits.length >= 6) ors.push(`phone10.like.*${digits.slice(-10)}*`);
      }
      const r = await db().from('orders').select('order_name,customer_name,phone10,city,state').or(ors.join(','))
        .not('phone10', 'is', null).order('order_date', { ascending: false }).limit(60);
      if (!alive) return;
      if (r.error) { setErr(r.error.message); setHits(null); return; }
      const by = new Map<string, Found>(); // one line per customer, from the newest matching order
      for (const o of (r.data ?? []) as OrderHit[]) {
        if (o.phone10 && !by.has(o.phone10)) by.set(o.phone10, { phone10: o.phone10, name: o.customer_name, place: [o.city, o.state].filter(Boolean).join(', '), order: o.order_name });
      }
      setHits([...by.values()].slice(0, 12));
    }, 300);
    return () => { alive = false; clearTimeout(timer); };
  }, [q]);

  // a full mobile number that has no order here can still be added
  const typed = /^[+\d\s-]+$/.test(q.trim()) ? toPhone10(q) : null;
  const phoneText = (p: string) => fmtPhone(p)?.text ?? p;

  return (
    <>
      <div className="card-backdrop light" onClick={onClose} />
      <section className="card order-panel cp-dialog sm-dialog" role="dialog" aria-modal="true" aria-label="Suspicious customer">
        <header className="op-head">
          <div>
            <div className="op-id">{edit ? 'Change the reason' : 'Add a suspicious customer'}</div>
            <div className="op-sub">{pick ? <><b>{pick.name || 'Customer'}</b> · {phoneText(pick.phone10)}</> : 'All orders from the same mobile number get the ⚠ flag.'}</div>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close"><Icon name="x" size={14} /></button>
        </header>
        <div className="op-body">
          {pick ? (
            <MarkForm key={pick.phone10} phone10={pick.phone10} onCancel={edit ? onClose : () => setPick(null)} onSaved={() => onSaved(pick.name || phoneText(pick.phone10))} />
          ) : (
            <>
              <input className="cp-input" autoFocus value={q} onChange={(e) => setQ(e.target.value)}
                placeholder="Phone number, order ID, name or email" aria-label="Find a customer" />
              {err ? <p className="error">{err}</p> : null}
              {hits ? (
                <ul className="sm-hits">
                  {hits.map((h) => (
                    <li key={h.phone10}>
                      <span className="sm-who"><b>{h.name || 'Customer'}</b><span className="muted">{[phoneText(h.phone10), h.place, h.order].filter(Boolean).join(' · ')}</span></span>
                      {markOf(h.phone10) ? <span className="tag tag-bad">⚠ Already added</span> : <button type="button" className="cd-log" onClick={() => setPick(h)}>Select</button>}
                    </li>
                  ))}
                  {!hits.length && typed ? (
                    <li>
                      <span className="sm-who"><b>{phoneText(typed)}</b><span className="muted">No order from this number yet</span></span>
                      {markOf(typed) ? <span className="tag tag-bad">⚠ Already added</span> : <button type="button" className="cd-log" onClick={() => setPick({ phone10: typed, name: null })}>Select</button>}
                    </li>
                  ) : !hits.length ? <li className="muted">No customer matches “{q.trim()}”.</li> : null}
                </ul>
              ) : null}
            </>
          )}
        </div>
      </section>
    </>
  );
}
