import { useEffect, useState, type ReactNode } from 'react';
import { admin, db, defaultConfirmation, numberAttempts } from '../api';
import { Tag } from './Table';
import { Icon } from './Icon';
import { fmtDate, fmtPhone, fmtWhen, istDay } from '../lib';
import { isAisensyConfirmedTag, productName, useMasterNames } from './OrderTags';
import { OrderVideos, VideoButton } from './Videos';
import { MarkForm, markOf, orderedAfterMark, removeMark, toPhone10, useMarks } from './SuspiciousMarks';

type OrderRow = {
  order_key: string; order_name: string; order_date: string; payment_type: string; total: number | null; tags: string[] | null;
  financial_status: string | null; fulfillment_status: string | null; cancelled_at: string | null;
  customer_name?: string | null; phone?: string | null; address?: string | null; city?: string | null; state?: string | null;
  pincode?: string | null; skus?: string[] | null; email?: string | null; created_at?: string | null;
  address_is_billing?: boolean | null;
  items?: { sku: string | null; title: string | null; qty: number }[] | null;
};
type Details = Partial<Pick<OrderRow, 'address' | 'email' | 'city' | 'state' | 'pincode' | 'customer_name' | 'phone' | 'items' | 'tags' | 'address_is_billing'>> & { blocked?: string[]; url?: string | null };
type Outcome = 'delivered' | 'in_transit' | 'not_shipped' | 'returned' | 'cancelled';
type PastOrder = { order_key: string; order_name: string; order_date: string | null; total: number | null; payment_type: string; cancelled: boolean; returned: boolean; outcome?: Outcome };
const OUTCOME: Record<Outcome, [string, string]> = {
  delivered: ['Delivered', 'good'], in_transit: ['In transit', 'info'], not_shipped: ['Not shipped', 'none'],
  returned: ['Returned (RTO)', 'bad'], cancelled: ['Cancelled', 'warn'],
};
type Shipment = {
  name: string | null; status: string | null; display_status: string | null; created_at: string | null; updated_at: string | null;
  in_transit_at: string | null; delivered_at: string | null; estimated_at: string | null;
  tracking: { company: string | null; number: string | null; url: string | null }[];
  last_event: { status: string | null; at: string | null; message: string | null; place: string | null } | null;
};
type Payment = { kind: string | null; status: string | null; gateway: string | null; at: string | null; amount: number | null };
type Tracking = { financial_status: string | null; fulfillment_status: string | null; gateways: string[]; shipments: Shipment[]; payments: Payment[]; events: boolean };
/** Shopify shipment status words, in plain English, with a tone. */
const SHIP_STATUS: Record<string, [string, string]> = {
  DELIVERED: ['Delivered', 'good'], IN_TRANSIT: ['In transit', 'info'], OUT_FOR_DELIVERY: ['Out for delivery', 'info'],
  ATTEMPTED_DELIVERY: ['Delivery attempted', 'warn'], READY_FOR_PICKUP: ['Ready for pickup', 'info'], PICKED_UP: ['Picked up', 'good'],
  CONFIRMED: ['Shipped (no courier update yet)', 'idle'], FULFILLED: ['Shipped (no courier update yet)', 'idle'], SUBMITTED: ['Sent to courier', 'idle'],
  LABEL_PRINTED: ['Label printed', 'idle'], LABEL_PURCHASED: ['Label bought', 'idle'], LABEL_VOIDED: ['Label cancelled', 'warn'],
  MARKED_AS_FULFILLED: ['Marked fulfilled (no courier update yet)', 'idle'], NOT_DELIVERED: ['Not delivered', 'bad'],
  FAILURE: ['Delivery failed', 'bad'], CANCELED: ['Shipment cancelled', 'warn'], CARRIER_PICKED_UP: ['Picked up by courier', 'info'],
};
const words = (s: string | null | undefined) => (s ? s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, ' ') : '');
const fmtDay = (iso: string | null | undefined) => {
  if (!iso) return '';
  const d = new Date(iso);
  return `${fmtDate(new Date(d.getTime() + 330 * 60000).toISOString())}, ${d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })}`;
};

/** Where the history status comes from, on hover. */
const OUTCOME_HINT: Partial<Record<Outcome, string>> = {
  in_transit: 'From the courier\'s status in Shopify. If the courier sends no updates: packed less than 10 days ago and not returned.',
  delivered: 'From the courier\'s status in Shopify. If the courier sends no updates: packed 10+ days ago and not returned.',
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
export type CustomerHistory = { orders: number; returns: number; cancelled: number; delivered?: number; inTransit?: number; phone10?: string | null; /** when this order was placed */ placedAt?: string | null };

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
/** The automatic rule: this customer keeps returning orders. */
const returnsTooMuch = (h: CustomerHistory) => h.returns >= 2 || (h.returns >= 1 && h.orders >= 2);
/** Suspicious = marked by the team, or by the automatic rule. Components that call this also call useMarks(). */
export function customerFlag(h: CustomerHistory | undefined): { label: string; tone: 'bad' | 'info'; title: string; isNew?: boolean } | null {
  if (!h) return null;
  const m = markOf(h.phone10);
  const isNew = orderedAfterMark(h.phone10, h.placedAt);
  if (m) return { label: 'Suspicious', tone: 'bad', isNew, title: `${isNew ? 'New order, placed after this customer was marked. ' : ''}Marked suspicious${m.added_by_name ? ` by ${m.added_by_name}` : ''}${m.reason ? `: ${m.reason}` : ''}. ${historyLine(h)}` };
  if (returnsTooMuch(h)) return { label: 'Suspicious', tone: 'bad', title: `Suspicious: ${suspiciousReason(h)}` };
  if (h.orders >= 2) return { label: 'Repeat customer', tone: 'info', title: `Repeat customer: ${historyLine(h)}` };
  return null;
}

/** The figure in the chip: returns/orders for a suspicious customer ("Marked" when nothing came back), ×orders for a repeat one. */
export const flagCount = (h: CustomerHistory, tone: 'bad' | 'info') => (tone === 'info' ? `×${h.orders}` : h.returns ? `${h.returns}/${h.orders}` : 'Marked');

export function CustomerFlag({ h, compact }: { h: CustomerHistory | undefined; compact?: boolean }) {
  useMarks();
  const f = customerFlag(h);
  if (!f || !h) return null;
  if (compact) return (
    <span className={`tag tag-${f.tone === 'bad' ? 'bad' : 'info'} cf-icon${f.isNew ? ' cf-new' : ''}`} title={f.title} aria-label={f.title}>
      <span aria-hidden="true">{f.tone === 'bad' ? '⚠' : '↻'}</span>{f.isNew ? 'New order' : flagCount(h, f.tone)}
    </span>
  );
  return (
    <span className={`tag tag-${f.tone === 'bad' ? 'bad' : 'info'} cd-flag${f.isNew ? ' cf-new' : ''}`} title={f.title}>
      <span aria-hidden="true">{f.tone === 'bad' ? '⚠' : '↻'}</span>{f.isNew ? 'Suspicious: new order' : f.label}
      <span className="cd-flag-n">{flagCount(h, f.tone)}</span>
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
  const [fetching, setFetching] = useState<'' | 'busy' | 'done' | 'error'>('');
  const [live, setLive] = useState<Details | null>(null); // this order as Shopify has it now
  const [blocked, setBlocked] = useState<string[]>([]);
  const [track, setTrack] = useState<Tracking | null | 'busy' | 'error'>(null);
  const [marking, setMarking] = useState(false);
  const [markErr, setMarkErr] = useState('');
  const master = useMasterNames();
  useMarks();

  useEffect(() => {
    let alive = true;
    setMarking(false); setMarkErr('');
    setO(undefined); setPast(null); setCalls(null); setReturned(null); setWh(undefined); setTrack(null);
    setFetching(''); setLive(null); setBlocked([]);
    db().from('wh_orders').select('processed,process_status,logistic_partner,processed_date').eq('order_key', orderKey)
      .order('processed', { ascending: false }).order('row_num', { ascending: false }).limit(1)
      .then(({ data }) => alive && setWh((data?.[0] as never) ?? null), () => alive && setWh(null));
    (async () => {
      let r = await db().from('orders').select('*').eq('order_key', orderKey).maybeSingle();
      if (r.error) r = await db().from('orders').select('order_key,order_name,order_date,payment_type,total,tags,financial_status,fulfillment_status,cancelled_at').eq('order_key', orderKey).maybeSingle();
      if (!alive) return;
      const row = (r.data as OrderRow) ?? null;
      setO(row);
      // shipments and payment entries, straight from Shopify (skipped for orders that never shipped and aren't marked paid)
      if (row && !row.cancelled_at && !(row.fulfillment_status === 'UNFULFILLED' && row.financial_status !== 'PAID')) {
        setTrack('busy');
        admin<Tracking>('orderTracking', { orderKey }, 60000).then((t) => {
          if (!alive) return;
          setTrack(t);
          // the courier status was just saved: reload the history so this order's status follows it
          db().rpc('customer_orders', { p_key: orderKey }).then(({ data, error }) => alive && !error && data && setPast(data as PastOrder[]));
          setO((cur) => (cur ? { ...cur, financial_status: t.financial_status ?? cur.financial_status, fulfillment_status: t.fulfillment_status ?? cur.fulfillment_status } : cur));
        }, () => alive && setTrack('error'));
      }
      // something not stored yet: ask Shopify for this one order now
      if (row && (!row.address || !row.email || !row.phone || !(row.skus?.length || row.items?.length))) {
        setFetching('busy');
        admin<Details>('orderDetails', { orderKey }, 60000)
          .then((d) => {
            if (!alive) return;
            setO((cur) => (cur ? { ...cur, address: cur.address || d.address, address_is_billing: cur.address_is_billing || (!cur.address && d.address_is_billing), email: cur.email || d.email, city: cur.city || d.city, state: cur.state || d.state, pincode: cur.pincode || d.pincode, customer_name: cur.customer_name || d.customer_name, phone: cur.phone || d.phone, items: cur.items?.length ? cur.items : d.items, tags: d.tags?.length ? d.tags : cur.tags } : cur));
            setLive(d);
            setBlocked(d.blocked ?? []);
            setFetching('done');
          }, () => alive && setFetching('error'));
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
    ? { orders: past.length, returns: count('returned'), cancelled: count('cancelled'), delivered: count('delivered'), inTransit: count('in_transit'), phone10: toPhone10(o?.phone), placedAt: o?.created_at }
    : undefined;
  const p10 = toPhone10(o?.phone);
  const mark = markOf(p10);
  // A COD order shows PAID once someone (or a shipping app) marks it paid in Shopify; say when, so it isn't read as prepaid.
  const paidNote = (() => {
    if (!o || o.payment_type !== 'COD' || o.financial_status !== 'PAID') return '';
    const t = track && typeof track === 'object' ? track : null;
    const pay = t?.payments.filter((x) => x.status === 'SUCCESS' && (x.kind === 'SALE' || x.kind === 'CAPTURE')).pop();
    if (!pay?.at) return 'COD order marked paid in Shopify (cash not collected online)';
    const shipped = t?.shipments.map((f) => f.created_at).filter(Boolean).sort()[0];
    const sameDay = shipped && Math.abs(new Date(shipped).getTime() - new Date(pay.at).getTime()) < 36e5 * 2;
    return `COD marked paid ${fmtDay(pay.at)}${pay.gateway ? ` via ${pay.gateway}` : ''}${sameDay ? ', when it was shipped' : ''}`;
  })();
  const products = o ? [...new Set((o.skus ?? []).map((s) => productName(master, s, undefined, s) ?? s))] : [];
  if (o && !products.length) products.push(...new Set((o.items ?? []).map((i) => i.title ?? i.sku ?? '').filter(Boolean))); // a product without a SKU
  const place = o ? [o.city, o.state, o.pincode].filter(Boolean).join(', ') : '';

  const cell = (label: string, value: ReactNode, note?: ReactNode) => (
    <div className="od-cell"><span className="od-l">{label}</span><div className="od-v">{value}</div>{note ? <div className="od-n">{note}</div> : null}</div>
  );
  /** Shopify's own word in plain English; the exact one shows on hover. */
  const shopWord = (raw: string | null) => (raw ? <span title={`Shopify: ${raw}`}>{words(raw.replace('FULFILLMENT_NOT_REQUIRED', 'NOT_REQUIRED'))}</span> : '—');

  // where the order stands, one glance
  const status = o ? (
    <div className="od-status">
      {cell('Confirmation', calls === null ? <span className="muted">…</span> : <Tag value={calls.find((c) => !c.undone && c.action)?.action ?? defaultConfirmation({ payment_type: o.payment_type, aisensy: (o.tags ?? []).some(isAisensyConfirmedTag) })} />)}
      {cell('Warehouse', wh === undefined ? <span className="muted">…</span> : wh?.processed
        ? <span className="tag tag-good">✓ Processed</span> : <span className="tag tag-idle">{wh?.process_status || 'Not processed'}</span>,
        wh?.processed ? [wh.processed_date ? fmtDate(wh.processed_date) : '', wh.logistic_partner].filter(Boolean).join(' · ') : null)}
      {cell('Payment', shopWord(o.financial_status), paidNote)}
      {cell('Fulfilment', shopWord(o.fulfillment_status))}
      {returned ? cell('Returned', <span className="tag tag-bad">{fmtDate(returned.return_date)}</span>, [returned.status, returned.remark].filter(Boolean).join(' · ')) : null}
    </div>
  ) : null;

  const flagged = !!mark || (!!hist && returnsTooMuch(hist));
  const markActions = p10 ? (
    <div className="od-mark">
      {marking ? <MarkForm phone10={p10} onCancel={() => setMarking(false)} onSaved={() => setMarking(false)} /> : (
        <span className="cd-acts">
          <button type="button" className="cd-undo" onClick={() => setMarking(true)}><Icon name={mark ? 'edit' : 'alert'} size={12} /> {mark ? 'Change reason' : 'Mark as suspicious'}</button>
          {mark ? <button type="button" className="cd-undo" onClick={async () => setMarkErr(await removeMark(p10))}><Icon name="x" size={12} /> Remove mark</button> : null}
        </span>
      )}
      {markErr ? <p className="error">{markErr}</p> : null}
    </div>
  ) : null;
  // everything about the suspicious flag in one place: who marked it, why, what the orders say, and the buttons
  const flag = o && flagged ? (
    <section className="od-card od-flag">
      <h3><Icon name="alert" size={14} /> Why suspicious</h3>
      {mark ? <p>{mark.reason || 'No reason written'}<span className="od-by">Marked{mark.added_by_name ? ` by ${mark.added_by_name}` : ''} on {fmtDate(istDay(mark.added_at))}</span></p> : null}
      {hist && returnsTooMuch(hist) ? <p>{suspiciousReason(hist)}</p> : null}
      {markActions}
    </section>
  ) : null;

  const customer = o ? (
    <section className="od-card">
      <h3>Customer</h3>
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
              ) : <div className="muted">{live ? 'Shopify has no phone number for this order' : 'No phone number'}</div>}
      {o.email ? <div className="op-email"><Icon name="mail" size={14} /> <a href={`mailto:${o.email}`}>{o.email}</a></div> : null}
      <div className="op-addr">
        <Icon name="pin" size={14} />
        <span>{o.address ? <>{o.address}<br /></> : null}{place || <span className="muted">{live ? 'Shopify has no address for this order' : 'Address not synced yet'}</span>}{o.address_is_billing ? <span className="muted"> (billing address, no delivery address given)</span> : null}</span>
      </div>
      {fetching === 'busy' ? <div className="muted op-note">Getting the missing details from Shopify…</div> : null}
      {fetching === 'error' ? <div className="op-note warn">Shopify did not answer. Close this window and open the order again.</div> : null}
      {live?.url && !phone ? <a className="op-note" href={live.url} target="_blank" rel="noreferrer">Open this order in Shopify</a> : null}
      {blocked.length ? (
                <div className="op-note warn">
                  Shopify does not let this app read the customer's {blocked.includes('address') ? 'street address and email' : 'email'}. Turn on
                  “protected customer data” ({blocked.includes('address') ? 'Name, Address, Email' : 'Email'}) for the dashboard's app in Shopify admin › Apps › Develop apps › your app › API access.
                </div>
              ) : null}
      {flagged ? null : markActions}
    </section>
  ) : null;

  const order = o ? (
    <section className="od-card">
      <h3>Products{products.length > 1 ? <span className="od-count">{products.length}</span> : null}</h3>
      {products.length ? <ul className="op-list">{products.map((p) => <li key={p}>{p}</li>)}</ul> : <div className="muted">{live ? 'Shopify lists no products for this order' : 'No products synced'}</div>}
      <h3 className="od-sub">Shopify tags</h3>
      <div className="op-tags">
        {(o.tags ?? []).length ? (o.tags ?? []).map((t) => <span key={t} className={`op-tag${/address/i.test(t) ? ' bad' : isAisensyConfirmedTag(t) ? ' good' : ''}`}>{/address/i.test(t) ? '! ' : isAisensyConfirmedTag(t) ? '✓ ' : ''}{t}</span>) : <span className="muted">No tags</span>}
      </div>
      <OrderVideos orderKey={orderKey} />
    </section>
  ) : null;

  const tracking = track ? (
    <section className="od-card">
      <h3>Tracking</h3>
      {track === 'busy' ? <div className="muted">Getting tracking from Shopify…</div>
                  : track === 'error' ? <div className="muted">Couldn't get tracking from Shopify just now. Close and open the order to try again.</div>
                  : !track.shipments.length ? <div className="muted">Not shipped yet: Shopify has no shipment for this order.</div>
                  : track.shipments.map((f, i) => {
                    const t = f.tracking[0];
                    const [label, tone] = SHIP_STATUS[f.display_status ?? ''] ?? [words(f.display_status) || 'Shipped', 'idle'];
                    const ev = f.last_event;
                    return (
                      <div key={f.name ?? i} className="op-track">
                        <div className="op-track-head">
                          <span className={`tag tag-${tone}`}>{label}</span>
                          {t?.url ? <a className="btn-sm" href={t.url} target="_blank" rel="noreferrer"><Icon name="truck" size={12} /> Track</a> : null}
                        </div>
                        <div className="op-kv">
                          <span>Courier</span><b>{t?.company || <span className="muted">Not set in Shopify</span>}</b>
                          <span>AWB</span><b>{t?.number ? <span className="op-awb">{t.number}<CopyButton text={t.number} label="Copy AWB" /></span> : <span className="muted">No tracking number in Shopify</span>}</b>
                          <span>Shipped</span><b>{fmtDay(f.created_at)}</b>
                          {f.in_transit_at ? <><span>In transit</span><b>{fmtDay(f.in_transit_at)}</b></> : null}
                          {f.delivered_at ? <><span>Delivered</span><b className="good">{fmtDay(f.delivered_at)}</b></> : f.estimated_at ? <><span>Expected</span><b>{fmtDate(f.estimated_at)}</b></> : null}
                          {ev ? <><span>Last update</span><b>{words(ev.status)}{ev.place ? ` · ${ev.place}` : ''}{ev.at ? ` · ${fmtDay(ev.at)}` : ''}{ev.message ? <span className="muted"> · {ev.message}</span> : null}</b></> : null}
                        </div>
                        {!ev && !f.in_transit_at && !f.delivered_at ? (
                          <div className="muted op-note">The courier hasn't sent any updates to Shopify, so the live status is only on the courier's site{t?.url ? ' (Track button)' : ''}.</div>
                        ) : null}
                      </div>
                    );
                  })}
    </section>
  ) : null;

  const shippedN = hist ? (hist.delivered ?? 0) + hist.returns : 0;
  const history = o ? (
    <section className="od-card">
      <h3>Customer history{hist && hist.orders > 1 && shippedN ? <span className="od-aside">{Math.round(((hist.delivered ?? 0) / shippedN) * 100)}% of shipped orders delivered</span> : null}</h3>
      {hist && hist.orders > 1 ? (
        <div className="od-counts">
          {([['Orders', hist.orders, ''], ['Delivered', hist.delivered ?? 0, 'good'], ['In transit', hist.inTransit ?? 0, 'info'],
            ['Returned', hist.returns, 'bad'], ['Cancelled', hist.cancelled, 'warn']] as [string, number, string][]).map(([l, n, tone]) => (
            <div key={l} className={`op-stat ${tone}${n ? '' : ' zero'}`}><b>{n}</b><span>{l}</span></div>
          ))}
        </div>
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
                      {(() => { const [label, tone] = OUTCOME[outcomeOf(p)]; return <span className={`tag tag-${tone}`} title={OUTCOME_HINT[outcomeOf(p)]}>{label}</span>; })()}
                    </li>
                  ))}
                </ul>
              )}
    </section>
  ) : null;

  const callList = o ? (
    <section className="od-card">
      <h3>Calls for this order{calls?.length ? <span className="od-count">{calls.length}</span> : null}</h3>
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
  ) : null;

  return (
    <>
      <div className="card-backdrop light" onClick={onClose} />
      <aside className="card order-panel od" role="dialog" aria-modal="true" aria-label={`Order ${o?.order_name ?? orderKey}`}>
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
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close"><Icon name="x" size={14} /></button>
        </header>

        {o ? (
          <div className="op-body">
            {status}
            <div className="od-grid">
              {/* products move to the right when there is no tracking, so both columns stay about the same height */}
              <div className="od-col">{customer}{flag}{tracking ? order : null}</div>
              <div className="od-col">{tracking ?? order}{history}{callList}</div>
            </div>
          </div>
        ) : null}
        {onLogCall ? <footer className="op-foot"><button className="cd-log" onClick={onLogCall}><Icon name="phone" size={13} /> Log call</button></footer> : null}
      </aside>
    </>
  );
}
