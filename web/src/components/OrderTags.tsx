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
