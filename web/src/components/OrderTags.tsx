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

/** A Shopify tag that says AiSensy confirmed the order ("AiSensy_COD_Confirmed"), not one that only says a
 *  confirmation was sent, is pending, failed or was refused. */
export function isAisensyConfirmedTag(t: string) {
  return /aisensy/i.test(t) && /confirmed/i.test(t) && !/not|unconfirm|cancel|fail|pending|reject|sent|declin/i.test(t);
}

/** The tags that matter for support: bad address and AiSensy confirmation. */
export function orderFlags(tags: string[] | undefined): { label: string; tone: 'bad' | 'good'; raw: string }[] {
  const out: { label: string; tone: 'bad' | 'good'; raw: string }[] = [];
  const bad = (tags ?? []).find((t) => /address/i.test(t));
  if (bad) out.push({ label: 'Bad address', tone: 'bad', raw: bad });
  const ai = (tags ?? []).find(isAisensyConfirmedTag);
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

/** The support team's remark on each order's latest call. `fresh` = the page's data object: a reload reads the remarks again. */
export function useSupportRemarks(keys: (string | null | undefined)[], fresh: unknown) {
  const [state, setState] = useState<{ remarks: Map<string, string>; failed: boolean }>({ remarks: new Map(), failed: false });
  const wanted = [...new Set(keys.filter((k): k is string => !!k))].sort().join(',');
  useEffect(() => {
    if (!wanted) { setState({ remarks: new Map(), failed: false }); return; }
    let alive = true;
    const list = wanted.split(',');
    const chunks: string[][] = [];
    for (let i = 0; i < list.length; i += 150) chunks.push(list.slice(i, i + 150));
    Promise.all(chunks.map((c) => db().from('v_call_latest').select('order_key,remarks').in('order_key', c)))
      .then((res) => {
        if (!alive) return;
        const m = new Map<string, string>();
        for (const r of res) {
          if (r.error) throw r.error;
          for (const x of r.data as { order_key: string; remarks: string | null }[]) if (x.remarks?.trim()) m.set(x.order_key, x.remarks.trim());
        }
        setState({ remarks: m, failed: false });
      })
      .catch(() => { if (alive) setState((s) => ({ ...s, failed: true })); });
    return () => { alive = false; };
  }, [wanted, fresh]);
  return state;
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

const normSku = (s: string | null | undefined) => (s ?? '').trim().toUpperCase();

/** SKU -> product name from the Master_UE sheet (any "More sheets" source whose name contains "master"). */
export function useMasterNames() {
  const [names, setNames] = useState<Map<string, string>>(new Map());
  useEffect(() => {
    let alive = true;
    db().from('sheet_rows').select('data').ilike('source', '%master%').limit(5000)
      .then(({ data }) => {
        if (!alive || !data?.length) return;
        const rows = (data as { data: Record<string, unknown> }[]).map((r) => r.data ?? {});
        const keys = Object.keys(rows[0]);
        const skuKey = keys.find((k) => /^\s*(product\s*)?sku\s*(code|id)?\s*$/i.test(k)) ?? keys.find((k) => /sku/i.test(k));
        const nameKey = keys.find((k) => /product\s*name|item\s*name|^\s*name\s*$|title/i.test(k)) ?? keys.find((k) => /product/i.test(k) && k !== skuKey);
        if (!skuKey || !nameKey) return;
        const m = new Map<string, string>();
        for (const r of rows) {
          const sku = normSku(String(r[skuKey] ?? ''));
          const name = String(r[nameKey] ?? '').trim();
          if (sku && name && !m.has(sku)) m.set(sku, name);
        }
        setNames(m);
      }, () => { /* no Master_UE sheet yet */ });
    return () => { alive = false; };
  }, []);
  return names;
}

/** Line-item SKUs from Shopify for the given orders. */
export function useOrderSkus(keys: (string | null | undefined)[]) {
  const [skus, setSkus] = useState<Map<string, string[]>>(new Map());
  const wanted = [...new Set(keys.filter((k): k is string => !!k))].sort().join(',');
  useEffect(() => {
    if (!wanted) { setSkus(new Map()); return; }
    let alive = true;
    const list = wanted.split(',');
    const chunks: string[][] = [];
    for (let i = 0; i < list.length; i += 150) chunks.push(list.slice(i, i + 150));
    Promise.all(chunks.map((c) => db().from('orders').select('order_key,skus').in('order_key', c)))
      .then((res) => {
        if (!alive) return;
        const m = new Map<string, string[]>();
        for (const r of res) for (const x of (r.data ?? []) as { order_key: string; skus: string[] | null }[]) if (x.skus?.length) m.set(x.order_key, x.skus);
        setSkus(m);
      })
      .catch(() => { /* column not there yet */ });
    return () => { alive = false; };
  }, [wanted]);
  return skus;
}

/** Product name: the return's SKU in Master_UE, else the order's Shopify SKUs in Master_UE, else the sheet's own name. */
export function productName(master: Map<string, string>, sku: string | null | undefined, orderSkus: string[] | undefined, fallback: string | null | undefined): string | null {
  const own = master.get(normSku(sku));
  if (own) return own;
  const fromOrder = [...new Set((orderSkus ?? []).map((s) => master.get(normSku(s))).filter((x): x is string => !!x))];
  if (fromOrder.length) return fromOrder.join(', ');
  return fallback ?? sku ?? null;
}
