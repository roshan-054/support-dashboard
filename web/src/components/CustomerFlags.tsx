import { useEffect, useSyncExternalStore } from 'react';
import { db } from '../api';
import { customerFlag, flagCount, type CustomerHistory } from './OrderPanel';
import { useMarks } from './SuspiciousMarks';

// Repeat / suspicious customer flag beside any order ID (same rule as Make calls, matched by mobile number).
// Every flag asks for its order; the asks are batched into customer_history calls.
const cache = new Map<string, CustomerHistory | null>();
const tagCache = new Map<string, string[]>(); // Shopify tags per order (for the Bad address filter)
const queue = new Set<string>();
const subs = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | null = null;
let version = 0;

type Raw = { order_key: string; phone10?: string | null; orders_total: number; returns_total: number; cancelled_total: number; delivered_total?: number; in_transit_total?: number };

async function flush() {
  timer = null;
  const keys = [...queue];
  queue.clear();
  for (let i = 0; i < keys.length; i += 300) {
    const part = keys.slice(i, i + 300);
    const [r, t] = await Promise.all([
      db().rpc('customer_history', { p_keys: part }),
      db().from('orders').select('order_key,tags,created_at').in('order_key', part),
    ]);
    const placed = new Map<string, string>();
    for (const x of (t.data ?? []) as { order_key: string; tags: string[] | null; created_at: string }[]) {
      tagCache.set(x.order_key, x.tags ?? []);
      placed.set(x.order_key, x.created_at);
    }
    const by = new Map<string, CustomerHistory>();
    for (const x of (r.data ?? []) as Raw[]) {
      by.set(x.order_key, { orders: x.orders_total, returns: x.returns_total, cancelled: x.cancelled_total, delivered: x.delivered_total, inTransit: x.in_transit_total, phone10: x.phone10, placedAt: placed.get(x.order_key) });
    }
    part.forEach((k) => cache.set(k, by.get(k) ?? null));
  }
  version++;
  subs.forEach((f) => f());
}

function want(key: string) {
  if (cache.has(key) || queue.has(key)) return;
  queue.add(key);
  if (!timer) timer = setTimeout(flush, 40);
}

/** Small chip: ↻ ×3 for a repeat customer, ⚠ 1/2 for a suspicious one, ⚠ New order when a customer on the suspicious list ordered again. Hover for the full history. */
export function CustomerFlagIcon({ orderKey }: { orderKey: string | null | undefined }) {
  useMarks();
  useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => version);
  useEffect(() => { if (orderKey) want(orderKey); }, [orderKey]);
  const h = orderKey ? cache.get(orderKey) ?? undefined : undefined;
  const f = customerFlag(h);
  if (!f || !h) return null;
  const bad = f.tone === 'bad';
  return (
    <span className={`tag tag-${bad ? 'bad' : 'info'} cf-icon${f.isNew ? ' cf-new' : ''}`} title={f.title} aria-label={f.title}>
      <span aria-hidden="true">{bad ? '⚠' : '↻'}</span>{f.isNew ? 'New order' : flagCount(h, f.tone)}
    </span>
  );
}

/** History and Shopify tags for a list of orders (for list filters). Loads what is missing, in batches. */
export function useOrderFacts(keys: string[]): { hist: (k: string) => CustomerHistory | undefined; tags: (k: string) => string[]; ready: boolean } {
  useMarks();
  useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => version);
  const sig = keys.join(',');
  useEffect(() => { for (const k of keys) want(k); }, [sig]); // eslint-disable-line react-hooks/exhaustive-deps
  return {
    hist: (k) => cache.get(k) ?? undefined,
    tags: (k) => tagCache.get(k) ?? [],
    ready: keys.every((k) => cache.has(k)),
  };
}
