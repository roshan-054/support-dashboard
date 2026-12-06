import { todayIST } from './normalize.ts';

export type Range = { from: string; to: string; preset: string; payment: string | null };

const addDays = (day: string, n: number) => {
  const d = new Date(day + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

export const PRESETS: [string, string][] = [
  ['today', 'Today'], ['yesterday', 'Yesterday'], ['7d', 'Last 7 days'], ['30d', 'Last 30 days'],
  ['month', 'This month'], ['lastmonth', 'Last month'], ['all', 'All time'], ['custom', 'Custom'],
];

/** Reads ?range=7d&from=&to=&payment= into concrete dates (India time). */
export function readRange(sp: Record<string, string | string[] | undefined>): Range {
  const get = (k: string) => (typeof sp[k] === 'string' ? (sp[k] as string) : '');
  const t = todayIST();
  const preset = get('range') || '30d';
  let from = addDays(t, -29), to = t;
  if (preset === 'today') from = t;
  else if (preset === 'yesterday') from = to = addDays(t, -1);
  else if (preset === '7d') from = addDays(t, -6);
  else if (preset === 'month') from = t.slice(0, 8) + '01';
  else if (preset === 'lastmonth') {
    to = addDays(t.slice(0, 8) + '01', -1);
    from = to.slice(0, 8) + '01';
  } else if (preset === 'all') from = '2020-01-01';
  else if (preset === 'custom') {
    const ok = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s);
    if (ok(get('from'))) from = get('from');
    if (ok(get('to'))) to = get('to');
  }
  const p = get('payment');
  return { from, to, preset, payment: p === 'COD' || p === 'Prepaid' ? p : null };
}

export function rangeQuery(r: Range): string {
  const q: [string, string][] = [['range', r.preset]];
  if (r.preset === 'custom') q.push(['from', r.from], ['to', r.to]);
  if (r.payment) q.push(['payment', r.payment]);
  return q.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
}
