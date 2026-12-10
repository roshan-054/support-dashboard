import { useMemo, useState, type ReactNode } from 'react';
import { downloadCsv, fmtNum } from '../lib';

export type Col<T> = {
  key: keyof T & string;
  label: string;
  num?: boolean;           // right-aligned number
  heat?: 'blue' | 'orange'; // shade the cell by its value (column max = darkest)
  render?: (row: T) => ReactNode;
  csv?: (row: T) => unknown;
  width?: string;
  sum?: false;              // leave out of the totals row
};

/** A table with optional heat shading, totals row, row grouping (first column), paging and CSV download. */
export function DataTable<T extends Record<string, unknown>>(props: {
  title: string;
  subtitle?: string;
  rows: T[];
  cols: Col<T>[];
  totals?: boolean;
  groupFirst?: boolean;
  pageSize?: number;
  csvName?: string;
  empty?: string;
  search?: boolean;
}) {
  const { rows, cols, pageSize = 0 } = props;
  const [shown, setShown] = useState(pageSize || Infinity);
  const [q, setQ] = useState('');

  const filtered = useMemo(() => {
    if (!q.trim()) return rows;
    const needle = q.trim().toLowerCase();
    return rows.filter((r) => cols.some((c) => String(r[c.key] ?? '').toLowerCase().includes(needle)));
  }, [rows, cols, q]);

  const max = useMemo(() => {
    const m: Record<string, number> = {};
    for (const c of cols) if (c.heat) m[c.key] = Math.max(1, ...filtered.map((r) => Number(r[c.key]) || 0));
    return m;
  }, [filtered, cols]);

  const visible = filtered.slice(0, shown);

  return (
    <section className="card">
      <header className="card-head">
        <div>
          <h2>{props.title}</h2>
          {props.subtitle ? <p className="sub">{props.subtitle}</p> : null}
        </div>
        <div className="card-tools">
          {props.search ? (
            <input className="search" placeholder="Search…" value={q} onChange={(e) => setQ(e.target.value)} aria-label={`Search ${props.title}`} />
          ) : null}
          {props.csvName && filtered.length ? (
            <button
              className="ghost"
              onClick={() =>
                downloadCsv(
                  props.csvName!,
                  filtered.map((r) => Object.fromEntries(cols.map((c) => [c.key, c.csv ? c.csv(r) : r[c.key]]))),
                  cols.map((c) => ({ key: c.key, label: c.label })),
                )
              }
            >
              Download CSV
            </button>
          ) : null}
        </div>
      </header>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              {cols.map((c) => (
                <th key={c.key} className={c.num ? 'num' : ''} style={c.width ? { width: c.width } : undefined}>
                  {c.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visible.length === 0 ? (
              <tr>
                <td colSpan={cols.length} className="empty">{props.empty ?? 'Nothing in this date range.'}</td>
              </tr>
            ) : (
              visible.map((r, i) => {
                const first = cols[0].key;
                const sameAsPrev = props.groupFirst && i > 0 && visible[i - 1][first] === r[first];
                return (
                  <tr key={i} className={props.groupFirst && !sameAsPrev && i > 0 ? 'group-start' : ''}>
                    {cols.map((c, ci) => {
                      const v = r[c.key];
                      const hidden = ci === 0 && sameAsPrev;
                      const style = {
                        ...(c.heat ? { ['--heat' as string]: `${Math.round(((Number(v) || 0) / max[c.key]) * 100)}%` } : {}),
                        ...(c.width ? { maxWidth: c.width } : {}),
                      } as React.CSSProperties;
                      return (
                        <td
                          key={c.key}
                          className={[c.num ? 'num' : '', c.heat ? `heat heat-${c.heat}` : ''].join(' ').trim() || undefined}
                          style={style}
                          title={c.heat ? `${c.label}: ${fmtNum(Number(v))}` : typeof v === 'string' && v.length > 30 ? v : undefined}
                        >
                          {hidden ? '' : c.render ? c.render(r) : c.num ? fmtNum(Number(v)) : (v as ReactNode) ?? ''}
                        </td>
                      );
                    })}
                  </tr>
                );
              })
            )}
          </tbody>
          {props.totals && filtered.length ? (
            <tfoot>
              <tr>
                {cols.map((c, ci) => (
                  <td key={c.key} className={c.num ? 'num' : ''}>
                    {ci === 0 ? 'Grand total' : c.num && c.sum !== false ? fmtNum(filtered.reduce((s, r) => s + (Number(r[c.key]) || 0), 0)) : ''}
                  </td>
                ))}
              </tr>
            </tfoot>
          ) : null}
        </table>
      </div>
      {filtered.length > visible.length ? (
        <div className="more">
          Showing {fmtNum(visible.length)} of {fmtNum(filtered.length)}
          <button className="ghost" onClick={() => setShown((s) => s + (pageSize || 50))}>Show more</button>
          <button className="ghost" onClick={() => setShown(Infinity)}>Show all</button>
        </div>
      ) : null}
    </section>
  );
}

export function Tag({ value }: { value: string | null | undefined }) {
  if (!value) return <span className="tag tag-none">—</span>;
  const v = value.toLowerCase();
  const tone = v.includes('cancel') ? 'bad' : v.includes('review') ? 'warn' : v.includes('process') ? 'good' : 'none';
  const icon = tone === 'bad' ? '✕' : tone === 'warn' ? '!' : tone === 'good' ? '✓' : '';
  return (
    <span className={`tag tag-${tone}`}>
      {icon ? <span aria-hidden="true">{icon}</span> : null}
      {value}
    </span>
  );
}
