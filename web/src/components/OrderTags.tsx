import { useEffect, useState } from 'react';
import { db } from '../api';

/** Shopify order tags for the given orders (read from the orders table the Shopify sync fills). */
export function useOrderTags(keys: (string | null | undefined)[]) {
  const [tags, setTags] = useState<Map<string, string[]>>(new Map());
  const wanted = [...new Set(keys.filter((k): k is string => !!k))].sort().join(',');
  useEffect(() => {
    if (!wanted) { setTags(new Map()); return; }
    let alive = true;
    const list = wanted.split(',');
    const chunks: string[][] = [];
    for (let i = 0; i < list.length; i += 150) chunks.push(list.slice(i, i + 150));
    Promise.all(chunks.map((c) => db().from('orders').select('order_key,tags').in('order_key', c)))
      .then((res) => {
        if (!alive) return;
        const m = new Map<string, string[]>();
        for (const r of res) for (const row of (r.data ?? []) as { order_key: string; tags: string[] | null }[]) m.set(row.order_key, row.tags ?? []);
        setTags(m);
      })
      .catch(() => { /* tags are extra; the table still works without them */ });
    return () => { alive = false; };
  }, [wanted]);
  return tags;
}

/** The tags that matter for support: bad address and AiSensy confirmation. */
export function orderFlags(tags: string[] | undefined): { label: string; tone: 'bad' | 'good'; raw: string }[] {
  const out: { label: string; tone: 'bad' | 'good'; raw: string }[] = [];
  const bad = (tags ?? []).find((t) => /address/i.test(t));
  if (bad) out.push({ label: 'Bad address', tone: 'bad', raw: bad });
  const ai = (tags ?? []).find((t) => /aisensy/i.test(t) && /confirm/i.test(t));
  if (ai) out.push({ label: 'AiSensy confirmed', tone: 'good', raw: ai });
  return out;
}

export function OrderFlags({ tags }: { tags: string[] | undefined }) {
  const f = orderFlags(tags);
  if (!f.length) return null;
  return (
    <span className="order-flags">
      {f.map((x) => (
        <span key={x.label} className={`tag tag-${x.tone}`} title={`Shopify tag: ${x.raw}`}>
          <span aria-hidden="true">{x.tone === 'bad' ? '!' : '✓'}</span>{x.label}
        </span>
      ))}
    </span>
  );
}

export const flagsCsv = (tags: string[] | undefined) => orderFlags(tags).map((x) => x.label).join(', ');

export type CallInfo = { action: string | null; date: string | null; by: string | null };

/** Latest customer-support call (Order_confirmation_call sheet) for the given orders. */
export function useCallDone(keys: (string | null | undefined)[]) {
  const [calls, setCalls] = useState<Map<string, CallInfo>>(new Map());
  const wanted = [...new Set(keys.filter((k): k is string => !!k))].sort().join(',');
  useEffect(() => {
    if (!wanted) { setCalls(new Map()); return; }
    let alive = true;
    const list = wanted.split(',');
    const chunks: string[][] = [];
    for (let i = 0; i < list.length; i += 150) chunks.push(list.slice(i, i + 150));
    Promise.all(chunks.map((c) => db().from('cs_calls').select('order_key,row_num,action,calling_date,call_done_by').in('order_key', c)))
      .then((res) => {
        if (!alive) return;
        const best = new Map<string, { row: number } & CallInfo>();
        for (const r of res) for (const x of (r.data ?? []) as { order_key: string; row_num: number; action: string | null; calling_date: string | null; call_done_by: string | null }[]) {
          const cur = best.get(x.order_key);
          if (!cur || x.row_num > cur.row) best.set(x.order_key, { row: x.row_num, action: x.action, date: x.calling_date, by: x.call_done_by });
        }
        setCalls(new Map([...best].map(([k, v]) => [k, { action: v.action, date: v.date, by: v.by }])));
      })
      .catch(() => { /* extra info only */ });
    return () => { alive = false; };
  }, [wanted]);
  return calls;
}

export function CallDoneTag({ call }: { call: CallInfo }) {
  const t = ['Customer support call', call.date, call.action, call.by].filter(Boolean).join(' · ');
  return <span className="tag tag-info" title={t}><span aria-hidden="true">☎</span>Call done</span>;
}

export type OrderAddr = { city: string | null; state: string | null; pincode: string | null };

/** Shipping city, state and pincode from Shopify (empty until the Shopify sync has stored them). */
export function useOrderAddr(keys: (string | null | undefined)[]) {
  const [addr, setAddr] = useState<Map<string, OrderAddr>>(new Map());
  const wanted = [...new Set(keys.filter((k): k is string => !!k))].sort().join(',');
  useEffect(() => {
    if (!wanted) { setAddr(new Map()); return; }
    let alive = true;
    const list = wanted.split(',');
    const chunks: string[][] = [];
    for (let i = 0; i < list.length; i += 150) chunks.push(list.slice(i, i + 150));
    Promise.all(chunks.map((c) => db().from('orders').select('order_key,city,state,pincode').in('order_key', c)))
      .then((res) => {
        if (!alive) return;
        const m = new Map<string, OrderAddr>();
        for (const r of res) for (const x of (r.data ?? []) as ({ order_key: string } & OrderAddr)[]) m.set(x.order_key, { city: x.city, state: x.state, pincode: x.pincode });
        setAddr(m);
      })
      .catch(() => { /* extra info only */ });
    return () => { alive = false; };
  }, [wanted]);
  return addr;
}
