const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "2026-12-09" -> "9 Dec 2026" */
export function fmtDate(iso: string | null | undefined): string {
  if (!iso) return '';
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
}

/** The India date of a timestamp, as YYYY-MM-DD. */
export const istDay = (iso: string) => new Date(new Date(iso).getTime() + 330 * 60000).toISOString().slice(0, 10);

export function fmtNum(n: number | null | undefined): string {
  return (n ?? 0).toLocaleString('en-IN');
}

export function pct(part: number, whole: number): string {
  if (!whole) return '0%';
  const p = (part / whole) * 100;
  return `${p < 10 && p > 0 ? p.toFixed(1) : Math.round(p)}%`;
}

export function fmtWhen(iso: string | null | undefined): string {
  if (!iso) return 'never';
  const d = new Date(iso);
  const mins = Math.round((Date.now() - d.getTime()) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  if (mins < 60 * 24) return `${Math.round(mins / 60)} h ago`;
  return d.toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
}

/** Today in India time as YYYY-MM-DD */
export function todayIso(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
}

export function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function downloadCsv(name: string, rows: Record<string, unknown>[], columns: { key: string; label: string }[]) {
  const esc = (v: unknown) => {
    const s = v == null ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [columns.map((c) => esc(c.label)).join(','), ...rows.map((r) => columns.map((c) => esc(r[c.key])).join(','))];
  const blob = new Blob(['﻿' + lines.join('\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/** Every date from..to (inclusive), capped at 400 days. */
export function daysBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to && out.length < 400; d = addDays(d, 1)) out.push(d);
  return out;
}

/** Sum a value per date, then return it for each date in `dates` (0 when missing). */
export function dailySeries<T extends { date: string }>(rows: T[], dates: string[], pick: (r: T) => number): number[] {
  const m = new Map<string, number>();
  for (const r of rows) m.set(r.date, (m.get(r.date) ?? 0) + pick(r));
  return dates.map((d) => m.get(d) ?? 0);
}

/** Indian mobile numbers in one format: "+91 98765 43210" (tel: "+919876543210"). Other numbers are left as they are. */
export function fmtPhone(raw: string | null | undefined): { text: string; tel: string } | null {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  let d = s.replace(/\D/g, '');
  if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
  else if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  else if (d.length === 13 && d.startsWith('091')) d = d.slice(3);
  if (d.length === 10) return { text: `+91 ${d.slice(0, 5)} ${d.slice(5)}`, tel: `+91${d}` };
  return { text: s, tel: s.replace(/[^\d+]/g, '') };
}

/**
 * A smooth curve through every point (monotone cubic). Between two days it never goes above or below their
 * values, so it cannot dip under 0 or show a peak that did not happen.
 */
export function smoothPath(p: [number, number][]): string {
  if (p.length < 2) return '';
  const slope = p.slice(1).map(([x1, y1], i) => (y1 - p[i][1]) / (x1 - p[i][0]));
  const tan = p.map((_, i) => {
    const a = slope[i - 1], b = slope[i];
    if (a === undefined || b === undefined || a * b <= 0) return 0; // ends, peaks and lows are flat
    return Math.sign(a) * Math.min(2 * Math.abs(a), 2 * Math.abs(b), Math.abs(a + b) / 2);
  });
  return p.slice(1).reduce((d, [x1, y1], i) => {
    const [x0, y0] = p[i];
    const h = (x1 - x0) / 3;
    return `${d}C${x0 + h},${y0 + h * tan[i]} ${x1 - h},${y1 - h * tan[i + 1]} ${x1},${y1}`;
  }, `M${p[0][0]},${p[0][1]}`);
}
