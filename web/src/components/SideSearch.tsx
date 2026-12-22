import { useEffect, useRef, useState } from 'react';
import { searchOrders, type Hit } from '../findOrders';
import { fmtDate } from '../lib';
import { Icon } from './Icon';
import { openOrder } from './OrderPop';

/** Side menu: find any order by ID, phone or email and open its details, from every page. */
export function SideSearch({ onPick }: { onPick: () => void }) {
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<Hit[] | null>(null);
  const [err, setErr] = useState('');
  const box = useRef<HTMLDivElement>(null);
  const text = q.trim();

  useEffect(() => {
    setHits(null);
    setErr('');
    if (text.length < 3) return;
    let alive = true;
    const timer = setTimeout(() => {
      searchOrders(text).then(
        (r) => { if (alive) { setErr(r.error); setHits(r.hits); } },
        (e: Error) => { if (alive) { setErr(e.message); setHits([]); } },
      );
    }, 300);
    return () => { alive = false; clearTimeout(timer); };
  }, [text]);

  useEffect(() => {
    if (!q) return;
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setQ(''); };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, [q]);

  const pick = (h: Hit) => { setQ(''); onPick(); openOrder(h.order_key); };

  return (
    <div className="side-find" ref={box} onKeyDown={(e) => { if (e.key === 'Escape') setQ(''); }}>
      <label className="side-search">
        <Icon name="search" size={16} />
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && hits?.length) pick(hits[0]); }}
          placeholder="Find an order"
          aria-label="Find an order by ID, phone or email"
        />
      </label>
      {text.length >= 3 ? (
        <div className="side-hits">
          {!hits ? <p>Searching…</p> : err ? <p>{err}</p> : !hits.length ? <p>No order matches “{text}”.</p> : hits.map((h) => (
            <button type="button" key={h.order_key} onClick={() => pick(h)}>
              <b>{h.order_name}</b>
              <span className={`cd-pay ${h.payment_type === 'COD' ? 'cod' : 'pre'}`}>{h.payment_type}</span>
              <small>{h.customer_name || 'Unknown customer'}, {fmtDate(h.order_date)}</small>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
