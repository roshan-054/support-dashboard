import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Icon } from './Icon';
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
  remark?: boolean;         // show the text as a highlighted note
  fit?: boolean;            // only as wide as its content; the other columns share the spare width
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
  /** Click on a cell: lets a page filter other tables. */
  onCellClick?: (row: T, col: keyof T & string) => void;
  selected?: (row: T, col: keyof T & string) => boolean;
  clickHint?: string;
  filterNote?: ReactNode;
  /** Quick filter chips shown under the title. */
  chips?: ReactNode;
  /** Put the chips on their own full-width line under the title and tools (for wider filter bars). */
  chipsBelow?: boolean;
  rowClass?: (row: T) => string | undefined;
  footNote?: ReactNode;
  /** Open straight in full screen (drill-down lists); onClose runs when it is closed. */
  startFull?: boolean;
  onClose?: () => void;
  /** Go back to the first page only when this changes (default: when the number of rows changes). */
  resetPageOn?: string;
}) {
  const { rows, cols, pageSize = 0 } = props;
  const [shown, setShown] = useState(pageSize || Infinity);
  const [q, setQ] = useState('');
  const [full, setFullRaw] = useState(!!props.startFull);
  const setFull = (v: boolean | ((x: boolean) => boolean)) => {
    const next = typeof v === 'function' ? v(full) : v;
    if (!next && props.onClose) props.onClose();
    setFullRaw(next);
  };

  useEffect(() => {
    if (!full) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setFull(false);
    window.addEventListener('keydown', onKey);
    document.body.classList.add('no-scroll');
    return () => { window.removeEventListener('keydown', onKey); document.body.classList.remove('no-scroll'); };
  }, [full]);

  // Live refreshes hand in new row arrays every minute: keep "Show more" unless the list itself changed.
  const pageKey = props.resetPageOn ?? String(rows.length);
  useEffect(() => setShown(pageSize || Infinity), [pageKey, pageSize]);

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

  const visible = full ? filtered : filtered.slice(0, shown);

  // Group bands: rows that share the first column alternate between two shades.
  const bands = useMemo(() => {
    const out: number[] = [];
    let b = 0;
    visible.forEach((r, i) => {
      if (i > 0 && visible[i - 1][cols[0].key] !== r[cols[0].key]) b ^= 1;
      out.push(b);
    });
    return out;
  }, [visible, cols]);

  const clickable = !!props.onCellClick;

  // Date tables list the oldest day first: open them scrolled to the end so the latest day is fully in view.
  const wrapRef = useRef<HTMLDivElement>(null);
  const scrolledOnce = useRef(false);
  const byDate = !!props.totals && /date|day/i.test(String(cols[0]?.key ?? ''));
  // Date tables open at the latest day. Small overflows just show every row; otherwise the list stays pinned
  // to the bottom while the page settles (fonts, card heights), until the person scrolls it themselves.
  useEffect(() => {
    const el = wrapRef.current;
    if (!el || !byDate || scrolledOnce.current || !visible.length) return;
    scrolledOnce.current = true;
    let pinned = true;
    const pin = () => {
      if (!pinned) return;
      const extra = el.scrollHeight - el.clientHeight;
      if (extra > 0 && extra <= 72) el.style.maxHeight = 'none';
      else el.scrollTop = el.scrollHeight;
    };
    const stop = () => { pinned = false; };
    pin();
    const ro = new ResizeObserver(pin);
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    el.addEventListener('wheel', stop, { passive: true });
    el.addEventListener('touchstart', stop, { passive: true });
    el.addEventListener('keydown', stop);
    el.addEventListener('mousedown', stop);
    const t = setTimeout(() => { stop(); ro.disconnect(); }, 4000);
    return () => { clearTimeout(t); ro.disconnect(); el.removeEventListener('wheel', stop); el.removeEventListener('touchstart', stop); el.removeEventListener('keydown', stop); el.removeEventListener('mousedown', stop); };
  }, [byDate, visible.length]);

  const table = (
    <section className={full ? 'card card-full' : 'card'} role={full ? 'dialog' : undefined} aria-modal={full || undefined} aria-label={full ? props.title : undefined}>
      <header className="card-head">
        <div>
          <h2>{props.title}</h2>
          {props.subtitle ? <p className="sub">{props.subtitle}</p> : null}
          {props.filterNote ? <div className="filter-note">{props.filterNote}</div> : clickable && props.clickHint ? <p className="sub hint">{props.clickHint}</p> : null}
          {props.chips && !props.chipsBelow ? <div className="table-chips">{props.chips}</div> : null}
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
          <button className="ghost icon-btn" onClick={() => setFull((v) => !v)} title={full ? 'Close full screen (Esc)' : 'Full screen'} aria-label={full ? 'Close full screen' : 'Open full screen'}>
            <Icon name={full ? 'shrink' : 'expand'} size={16} />
          </button>
        </div>
        {props.chips && props.chipsBelow ? <div className="table-chips table-chips-row">{props.chips}</div> : null}
      </header>
      <div className="table-wrap" ref={wrapRef}>
        <table>
          <thead>
            <tr>
              {cols.map((c) => (
                <th key={c.key} className={[c.num ? 'num' : '', c.fit ? 'fit' : ''].join(' ').trim() || undefined} style={c.width ? { width: c.width } : undefined}>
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
                  <tr
                    key={i}
                    className={[
                      props.groupFirst && !sameAsPrev && i > 0 ? 'group-start' : '',
                      props.groupFirst && bands[i] ? 'band' : '',
                      clickable ? 'clickable' : '',
                      props.rowClass?.(r) ?? '',
                    ].join(' ').trim() || undefined}
                  >
                    {cols.map((c, ci) => {
                      const v = r[c.key];
                      const hidden = ci === 0 && sameAsPrev;
                      const style = {
                        ...(c.heat ? { ['--heat' as string]: `${Math.round(((Number(v) || 0) / max[c.key]) * 100)}%` } : {}),
                        ...(c.width ? { maxWidth: c.width } : {}),
                      } as React.CSSProperties;
                      const sel = !hidden && props.selected?.(r, c.key);
                      return (
                        <td
                          key={c.key}
                          className={[c.num ? 'num' : '', c.fit ? 'fit' : '', c.heat ? `heat heat-${c.heat}` : '', sel ? 'sel' : ''].join(' ').trim() || undefined}
                          onClick={clickable ? () => props.onCellClick!(r, c.key) : undefined}
                          style={style}
                          title={c.heat ? `${c.label}: ${fmtNum(Number(v))}` : typeof v === 'string' && v.length > 30 ? v : undefined}
                        >
                          {hidden ? '' : c.render ? c.render(r) : c.num ? fmtNum(Number(v)) : c.remark ? (v ? <span className="remark">{v as ReactNode}</span> : '') : (v as ReactNode) ?? ''}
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
      {!full && pageSize && filtered.length && (filtered.length > visible.length || props.footNote) ? (
        <div className="more">
          {props.footNote}
          <span className="grow" />
          Showing {fmtNum(visible.length)} of {fmtNum(filtered.length)}
          {filtered.length > visible.length ? (
            <>
              <button className="ghost" onClick={() => setShown((s) => s + (pageSize || 50))}>Show more</button>
              <button className="ghost" onClick={() => setShown(Infinity)}>Show all</button>
            </>
          ) : null}
        </div>
      ) : null}
    </section>
  );

  return full ? (
    <>
      <div className="card-backdrop" onClick={() => setFull(false)} />
      {table}
    </>
  ) : table;
}

export const NOT_ATTEMPTED = 'Not attempted';
/** CS writes "Processed" in the call sheet when the customer confirms. That is not warehouse processing, so show it as "Confirmed by CS". */
export const CS_CONFIRMED = 'Confirmed by CS';
export const csText = (v: string | null | undefined) => (!v ? NOT_ATTEMPTED : /^\s*processed\s*$/i.test(v) ? CS_CONFIRMED : v);

export function Tag({ value }: { value: string | null | undefined }) {
  if (!value) return <span className="tag tag-idle">{NOT_ATTEMPTED}</span>;
  value = csText(value);
  const v = value.toLowerCase();
  const tone = v.includes('cancel') ? 'bad' : v.includes('review') ? 'warn' : v.includes('process') || v.includes('confirm') ? 'good' : 'none';
  const icon = tone === 'bad' ? '✕' : tone === 'warn' ? '!' : tone === 'good' ? '✓' : '';
  return (
    <span className={`tag tag-${tone}`}>
      {icon ? <span aria-hidden="true">{icon}</span> : null}
      {value}
    </span>
  );
}
