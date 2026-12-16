import { useEffect, useState } from 'react';
import { admin, db, defaultConfirmation, numberAttempts } from '../api';
import { Tag } from './Table';
import { Icon } from './Icon';
import { fmtDate, fmtPhone, fmtWhen } from '../lib';
import { isAisensyConfirmedTag, productName, useMasterNames } from './OrderTags';
import { OrderVideos, VideoButton } from './Videos';

type OrderRow = {
  order_key: string; order_name: string; order_date: string; payment_type: string; total: number | null; tags: string[] | null;
  financial_status: string | null; fulfillment_status: string | null; cancelled_at: string | null;
  customer_name?: string | null; phone?: string | null; address?: string | null; city?: string | null; state?: string | null;
  pincode?: string | null; skus?: string[] | null; email?: string | null;
};
type Outcome = 'delivered' | 'in_transit' | 'not_shipped' | 'returned' | 'cancelled';
type PastOrder = { order_key: string; order_name: string; order_date: string | null; total: number | null; payment_type: string; cancelled: boolean; returned: boolean; outcome?: Outcome };
const OUTCOME: Record<Outcome, [string, string]> = {
  delivered: ['Delivered', 'good'], in_transit: ['In transit', 'info'], not_shipped: ['Not shipped', 'none'],
  returned: ['Returned (RTO)', 'bad'], cancelled: ['Cancelled', 'warn'],
};
type Call = { when: string; by: string | null; action: string | null; response: string | null; attempt: string | null; remark: string | null; source: 'dashboard' | 'sheet'; undone?: boolean };

/** Small copy-to-clipboard button (shows a tick for a moment). */
export function CopyButton({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <button type="button" className="icon-btn copy-btn" title={done ? 'Copied' : label} aria-label={label}
      onClick={(e) => { e.stopPropagation(); navigator.clipboard?.writeText(text); setDone(true); setTimeout(() => setDone(false), 1400); }}>
      <Icon name={done ? 'check' : 'copy'} size={12} />
    </button>
  );
}

/** Customer flags from their order history (same mobile number). */
export type CustomerHistory = { orders: number; returns: number; cancelled: number; delivered?: number; inTransit?: number };

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
/** "3 orders: 1 delivered, 2 returned (RTO)" */
export function historyLine(h: CustomerHistory): string {
  const parts = [`${h.delivered ?? 0} delivered`];
  if (h.inTransit) parts.push(`${h.inTransit} in transit`);
  if (h.returns) parts.push(`${h.returns} returned (RTO)`);
  if (h.cancelled) parts.push(`${h.cancelled} cancelled`);
  const rest = h.orders - (h.delivered ?? 0) - (h.inTransit ?? 0) - h.returns - h.cancelled;
  if (rest > 0) parts.push(`${rest} not shipped`);
  return `${plural(h.orders, 'order')}: ${parts.join(', ')}`;
}
/** Why a customer is flagged suspicious. */
export function suspiciousReason(h: CustomerHistory): string {
  const shipped = (h.delivered ?? 0) + h.returns;
  const rate = shipped ? Math.round((h.returns / shipped) * 100) : 100;
  return `${h.returns} of ${plural(h.orders, 'order')} returned (RTO)${h.cancelled ? ` and ${h.cancelled} cancelled` : ''}, only ${h.delivered ?? 0} delivered. ` +
    `${rate}% of shipped orders came back.`;
}
export function customerFlag(h: CustomerHistory | undefined): { label: string; tone: 'bad' | 'info'; title: string } | null {
  if (!h) return null;
  if (h.returns >= 2 || (h.returns >= 1 && h.orders >= 2)) return { label: 'Suspicious', tone: 'bad', title: `Suspicious: ${suspiciousReason(h)}` };
  if (h.orders >= 2) return { label: 'Repeat customer', tone: 'info', title: `Repeat customer: ${historyLine(h)}` };
  return null;
}

export function CustomerFlag({ h, compact }: { h: CustomerHistory | undefined; compact?: boolean }) {
  const f = customerFlag(h);
  if (!f || !h) return null;
  if (compact) return (
    <span className={`tag tag-${f.tone === 'bad' ? 'bad' : 'info'} cf-icon`} title={f.title} aria-label={f.title}>
      <span aria-hidden="true">{f.tone === 'bad' ? '⚠' : '↻'}</span>{f.tone === 'bad' ? `${h.returns}/${h.orders}` : `×${h.orders}`}
    </span>
  );
  return (
    <span className={`tag tag-${f.tone === 'bad' ? 'bad' : 'info'} cd-flag`} title={f.title}>
      <span aria-hidden="true">{f.tone === 'bad' ? '⚠' : '↻'}</span>{f.label}
      <span className="cd-flag-n">{f.tone === 'bad' ? `${h.returns}/${h.orders}` : `×${h.orders}`}</span>
    </span>
  );
}

/** Slide-in panel with everything about one order: customer, phone, address, Shopify tags, products, the customer's
 *  other orders and every call for this order. */
export function OrderPanel({ orderKey, onClose, onLogCall, onOpenOrder }: { orderKey: string; onClose: () => void; onLogCall?: () => void; onOpenOrder?: (key: string) => void }) {
  const [o, setO] = useState<OrderRow | null | undefined>(undefined);
  const [past, setPast] = useState<PastOrder[] | null>(null);
  const [calls, setCalls] = useState<Call[] | null>(null);
  const [wh, setWh] = useState<{ processed: boolean; process_status: string | null; logistic_partner: string | null; processed_date: string | null } | null | undefined>(undefined);
  const [returned, setReturned] = useState<{ return_date: string | null; status: string | null; remark: string | null } | null>(null);
  const [copied, setCopied] = useState(false);
  const [fetching, setFetching] = useState<'' | 'busy' | 'done'>('');
  const [blocked, setBlocked] = useState<string[]>([]);
  const master = useMasterNames();

  useEffect(() => {
    let alive = true;
    setO(undefined); setPast(null); setCalls(null); setReturned(null); setWh(undefined);
    db().from('wh_orders').select('processed,process_status,logistic_partner,processed_date').eq('order_key', orderKey)
      .order('processed', { ascending: false }).order('row_num', { ascending: false }).limit(1)
      .then(({ data }) => alive && setWh((data?.[0] as never) ?? null), () => alive && setWh(null));
    (async () => {
      let r = await db().from('orders').select('*').eq('order_key', orderKey).maybeSingle();
      if (r.error) r = await db().from('orders').select('order_key,order_name,order_date,payment_type,total,tags,financial_status,fulfillment_status,cancelled_at').eq('order_key', orderKey).maybeSingle();
      if (!alive) return;
      const row = (r.data as OrderRow) ?? null;
      setO(row);
      // street address or email not stored yet: ask Shopify for this one order now
      if (row && (!row.address || !row.email)) {
        setFetching('busy');
        admin<{ address: string | null; email: string | null; city: string | null; state: string | null; pincode: string | null; customer_name: string | null; phone: string | null; blocked: string[] }>('orderDetails', { orderKey }, 60000)
          .then((d) => {
            if (!alive) return;
            setO((cur) => (cur ? { ...cur, address: cur.address || d.address, email: cur.email || d.email, city: cur.city || d.city, state: cur.state || d.state, pincode: cur.pincode || d.pincode, customer_name: cur.customer_name || d.customer_name, phone: cur.phone || d.phone } : cur));
            setBlocked(d.blocked ?? []);
            setFetching('done');
          }, () => alive && setFetching('done'));
      }
    })();
    db().rpc('customer_orders', { p_key: orderKey }).then(({ data, error }) => alive && setPast(error ? [] : (data as PastOrder[]) ?? []));
    db().from('returns').select('return_date,status,remark').eq('order_key', orderKey).limit(1).then(({ data }) => alive && setReturned((data?.[0] as never) ?? null));
    Promise.all([
      db().from('call_entries').select('*').eq('order_key', orderKey).order('id', { ascending: false }),
      db().from('cs_calls').select('row_num,calling_date,call_done_by,action,customer_response,call_attempt,remarks').eq('order_key', orderKey).order('row_num', { ascending: false }),
    ]).then(([a, b]) => {
      if (!alive) return;
      const mine: Call[] = ((a.data ?? []) as { created_at: string; call_done_by: string | null; action: string | null; customer_response: string | null; call_attempt: string | null; remarks: string | null; undone_at?: string | null; sheet_row: number | null }[])
        .map((e) => ({ when: e.created_at, by: e.call_done_by, action: e.action, response: e.customer_response, attempt: e.call_attempt, remark: e.remarks, source: 'dashboard', undone: !!e.undone_at }));
      // sheet rows that the dashboard wrote are already in the list above
      const sheet: Call[] = ((b.data ?? []) as { calling_date: string | null; call_done_by: string | null; action: string | null; customer_response: string | null; call_attempt: string | null; remarks: string | null }[])
        .filter((c) => !mine.some((m) => !m.undone && m.action === c.action && m.by === c.call_done_by && m.when.slice(0, 10) === c.calling_date))
        .map((c) => ({ when: c.calling_date ?? '', by: c.call_done_by, action: c.action, response: c.customer_response, attempt: c.call_attempt, remark: c.remarks, source: 'sheet' }));
      const all = [...mine, ...sheet].sort((x, y) => (y.when > x.when ? 1 : y.when < x.when ? -1 : 0));
      // number the calls that stand (undone ones keep their own label) by date, so no attempt repeats
      const numbered = numberAttempts(all.filter((c) => !c.undone).reverse()).reverse();
      let i = 0;
      setCalls(all.map((c) => (c.undone ? c : numbered[i++])));
    }, () => alive && setCalls([]));
    return () => { alive = false; };
  }, [orderKey]);

  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [onClose]);

  const phone = fmtPhone(o?.phone);
  const others = (past ?? []).filter((p) => p.order_key !== orderKey);
  const outcomeOf = (p: PastOrder): Outcome => p.outcome ?? (p.returned ? 'returned' : p.cancelled ? 'cancelled' : 'not_shipped');
  const count = (k: Outcome) => (past ?? []).filter((p) => outcomeOf(p) === k).length;
  const hist: CustomerHistory | undefined = past && past.length
    ? { orders: past.length, returns: count('returned'), cancelled: count('cancelled'), delivered: count('delivered'), inTransit: count('in_transit') }
    : undefined;
  const flag = customerFlag(hist);
  const products = o ? [...new Set((o.skus ?? []).map((s) => productName(master, s, undefined, s) ?? s))] : [];
  const place = o ? [o.city, o.state, o.pincode].filter(Boolean).join(', ') : '';

  return (
    <>
      <div className="card-backdrop light" onClick={onClose} />
      <aside className="card order-panel" role="dialog" aria-modal="true" aria-label={`Order ${o?.order_name ?? orderKey}`}>
        <header className="op-head">
          <div>
            <div className="op-id">{o?.order_name ?? `#${orderKey}`}
              <CopyButton text={o?.order_name ?? orderKey} label="Copy order ID" />
              <VideoButton orderKey={orderKey} name={o?.order_name} />
              {o ? <span className={`cd-pay ${o.payment_type === 'COD' ? 'cod' : 'pre'}`}>{o.payment_type}</span> : null}
            </div>
            <div className="op-sub">
              {o ? <>Ordered {fmtDate(o.order_date)}{o.total != null ? <> · <b>₹{Math.round(o.total).toLocaleString('en-IN')}</b></> : null}{o.cancelled_at ? <> · <span className="tag tag-bad">Cancelled</span></> : null}</> : o === null ? 'Not found in Shopify data' : 'Loading…'}
            </div>
            {o ? (
              <div className="op-status">
                <span className="op-st-l">Confirmation</span>
                {calls === null ? <span className="muted">…</span> : <Tag value={calls.find((c) => !c.undone && c.action)?.action ?? defaultConfirmation({ payment_type: o.payment_type, aisensy: (o.tags ?? []).some(isAisensyConfirmedTag) })} />}
                <span className="op-st-l">Warehouse</span>
                {wh === undefined ? <span className="muted">…</span> : wh?.processed
                  ? <span className="tag tag-good">✓ Processed{wh.processed_date ? ` · ${fmtDate(wh.processed_date)}` : ''}{wh.logistic_partner ? ` · ${wh.logistic_partner}` : ''}</span>
                  : <span className="tag tag-idle">{wh?.process_status || 'Not processed'}</span>}
              </div>
            ) : null}
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close"><Icon name="x" size={14} /></button>
        </header>

        {o ? (
          <div className="op-body">
            <section className="op-sec">
              <div className="op-cust">
                <span className="op-name">{o.customer_name || 'Customer name not synced'}</span>
                <CustomerFlag h={hist} />
              </div>
              {phone ? (
                <div className="op-phone">
                  <a href={`tel:${phone.tel}`} className="op-call"><Icon name="phone" size={13} /> {phone.text}</a>
                  <button className="icon-btn" title="Copy number" onClick={() => { navigator.clipboard?.writeText(phone.text); setCopied(true); setTimeout(() => setCopied(false), 1500); }}>
                    <Icon name={copied ? 'check' : 'copy'} size={13} />
                  </button>
                  <a className="op-wa" href={`https://wa.me/${phone.tel.replace('+', '')}`} target="_blank" rel="noreferrer">WhatsApp</a>
                </div>
              ) : <div className="muted">No phone number</div>}
              {o.email ? <div className="op-email"><span aria-hidden="true">✉</span> <a href={`mailto:${o.email}`}>{o.email}</a></div> : null}
              <div className="op-addr">
                <Icon name="pin" size={14} />
                <span>{o.address ? <>{o.address}<br /></> : null}{place || <span className="muted">Address not synced yet</span>}</span>
              </div>
              {fetching === 'busy' ? <div className="muted op-note">Getting the full address and email from Shopify…</div> : null}
              {blocked.length ? (
                <div className="op-note warn">
                  Shopify does not let this app read the customer's {blocked.includes('address') ? 'street address and email' : 'email'}. Turn on
                  “protected customer data” ({blocked.includes('address') ? 'Name, Address, Email' : 'Email'}) for the dashboard's app in Shopify admin › Apps › Develop apps › your app › API access.
                </div>
              ) : null}
            </section>

            <section className="op-sec">
              <h3>Shopify tags</h3>
              <div className="op-tags">
                {(o.tags ?? []).length ? (o.tags ?? []).map((t) => <span key={t} className={`op-tag${/address/i.test(t) ? ' bad' : isAisensyConfirmedTag(t) ? ' good' : ''}`}>{/address/i.test(t) ? '! ' : isAisensyConfirmedTag(t) ? '✓ ' : ''}{t}</span>) : <span className="muted">No tags</span>}
              </div>
              <div className="op-kv">
                <span>Payment</span><b>{o.financial_status ?? '—'}</b>
                <span>Fulfilment</span><b>{o.fulfillment_status ?? '—'}</b>
                {returned ? <><span>Returned</span><b className="bad">{fmtDate(returned.return_date)}{returned.status ? ` · ${returned.status}` : ''}</b></> : null}
              </div>
            </section>

            <OrderVideos orderKey={orderKey} />

            {products.length ? (
              <section className="op-sec">
                <h3>Products</h3>
                <ul className="op-list">{products.map((p) => <li key={p}>{p}</li>)}</ul>
              </section>
            ) : null}

            <section className="op-sec">
              <h3>Customer history</h3>
              {hist && hist.orders > 1 ? (
                <>
                  <div className="op-stats">
                    {([['Orders', hist.orders, ''], ['Delivered', hist.delivered ?? 0, 'good'], ['In transit', hist.inTransit ?? 0, 'info'],
                      ['Returned', hist.returns, 'bad'], ['Cancelled', hist.cancelled, 'warn']] as [string, number, string][]).map(([l, n, tone]) => (
                      <div key={l} className={`op-stat ${tone}${n ? '' : ' zero'}`}><b>{n}</b><span>{l}</span></div>
                    ))}
                  </div>
                  {flag?.tone === 'bad' ? (
                    <div className="op-reason bad"><b>⚠ Why suspicious:</b> {suspiciousReason(hist)}</div>
                  ) : (
                    <div className="op-reason info"><b>↻ Repeat customer:</b> {historyLine(hist)}{hist.orders - hist.cancelled > 0 ? ` (${Math.round(((hist.delivered ?? 0) / Math.max(1, (hist.delivered ?? 0) + hist.returns)) * 100)}% of shipped orders delivered)` : ''}.</div>
                  )}
                </>
              ) : null}
              {past === null ? <div className="muted">Loading…</div> : !others.length ? <div className="muted">{o.phone ? 'First order from this number.' : 'Needs the phone number to match orders.'}</div> : (
                <ul className="op-orders">
                  <li className="head" aria-hidden="true"><span>Order ID</span><span>Order date</span><span>Payment</span><span>Amount</span><span>Status</span></li>
                  {(past ?? []).slice(0, 15).map((p) => (
                    <li key={p.order_key} className={p.order_key === orderKey ? 'this' : undefined}>
                      <span>{p.order_key === orderKey || !onOpenOrder ? p.order_name : (
                        <button className="cd-oid" title="Open this order" onClick={() => { onOpenOrder(p.order_key); document.querySelector('.order-panel .op-body')?.scrollTo({ top: 0 }); }}>{p.order_name}</button>
                      )}{p.order_key === orderKey ? <span className="op-this">This order</span> : null}</span>
                      <span className="muted">{fmtDate(p.order_date)}</span>
                      <span className="muted">{p.payment_type}</span>
                      <span>{p.total != null ? `₹${Math.round(p.total).toLocaleString('en-IN')}` : ''}</span>
                      {(() => { const [label, tone] = OUTCOME[outcomeOf(p)]; return <span className={`tag tag-${tone}`}>{label}</span>; })()}
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className="op-sec">
              <h3>Calls for this order</h3>
              {calls === null ? <div className="muted">Loading…</div> : !calls.length ? <div className="muted">No calls yet.</div> : (
                <ol className="op-calls">
                  {calls.map((c, i) => (
                    <li key={i} className={c.undone ? 'undone' : ''}>
                      <div>{c.action ? <Tag value={c.action} /> : <b>Call</b>}{c.undone ? <span className="tag tag-warn">Undone</span> : null}<span className="muted"> · {c.source === 'dashboard' ? fmtWhen(c.when) : fmtDate(c.when)}{c.by ? ` · ${c.by}` : ''}</span></div>
                      {c.response || c.remark || c.attempt ? <div className="muted">{[c.attempt, c.response, c.remark].filter(Boolean).join(' · ')}</div> : null}
                    </li>
                  ))}
                </ol>
              )}
            </section>
          </div>
        ) : null}
        {onLogCall ? <footer className="op-foot"><button className="cd-log" onClick={onLogCall}><Icon name="phone" size={13} /> Log call</button></footer> : null}
      </aside>
    </>
  );
}
