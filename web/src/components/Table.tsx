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
  pin?: boolean;            // stays at the right edge while the table scrolls sideways (row buttons)
  sortValue?: (row: T) => unknown; // what a header click sorts by (default: the cell's value)
  sortable?: false;         // no sorting on this column
};

/** Compare two cell values for sorting: numbers and dates in order, text A→Z (numbers inside text too), blanks last. */
function cmp(a: unknown, b: unknown): number {
  const blank = (v: unknown) => v == null || v === '' || (typeof v === 'number' && Number.isNaN(v));
  if (blank(a) || blank(b)) return blank(a) && blank(b) ? 0 : blank(a) ? 1 : -1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (typeof a === 'boolean' && typeof b === 'boolean') return Number(a) - Number(b);
  const sa = String(a), sb = String(b);
  const na = Number(sa.replace(/[₹,%\s]/g, '')), nb = Number(sb.replace(/[₹,%\s]/g, ''));
  if (sa.trim() !== '' && sb.trim() !== '' && Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
  return sa.localeCompare(sb, 'en', { numeric: true, sensitivity: 'base' });
}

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
  /** Columns for the CSV and the search when a table cell combines several values (default: cols). */
  csvCols?: Col<T>[];
  empty?: string;
  search?: boolean;
  /** Click on a cell: lets a page filter other tables. */
  onCellClick?: (row: T, col: keyof T & string) => void;
  selected?: (row: T, col: keyof T & string) => boolean;
  clickHint?: string;
  filterNote?: ReactNode;
  /** Quick filter chips shown under the title. */
  chips?: ReactNode;
  /** Extra buttons before Search and Download CSV. */
  tools?: ReactNode;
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
  const dataCols = props.csvCols ?? cols;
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

  // Click a column header: sort by it (ascending, then descending, then back to the table's own order).
  const [sort, setSort] = useState<{ key: string; dir: 1 | -1 } | null>(null);
  const clickSort = (key: string) =>
    setSort((cur) => (!cur || cur.key !== key ? { key, dir: 1 } : cur.dir === 1 ? { key, dir: -1 } : null));

  const filtered = useMemo(() => {
    let out = rows;
    if (q.trim()) {
      const needle = q.trim().toLowerCase();
      out = out.filter((r) => dataCols.some((c) => String(r[c.key] ?? '').toLowerCase().includes(needle)));
    }
    const col = sort && cols.find((c) => c.key === sort.key);
    if (col) {
      const val = (r: T) => {
        const v = col.sortValue ? col.sortValue(r) : r[col.key];
        return v != null && typeof v === 'object' && col.csv ? col.csv(r) : v;
      };
      const blank = (v: unknown) => v == null || v === '';
      // blanks stay at the bottom both ways
      out = [...out].sort((a, b) => { const x = val(a), y = val(b); return blank(x) || blank(y) ? cmp(x, y) : cmp(x, y) * sort!.dir; });
    }
    return out;
  }, [rows, cols, q, sort]);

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
    <section className={full ? (cols.length <= 6 && !props.startFull ? 'card card-full card-fit' : 'card card-full') : 'card'} role={full ? 'dialog' : undefined} aria-modal={full || undefined} aria-label={full ? props.title : undefined}>
      <header className="card-head">
        <div>
          <h2>{props.title}</h2>
          {props.subtitle ? <p className="sub">{props.subtitle}</p> : null}
          {props.filterNote ? <div className="filter-note">{props.filterNote}</div> : clickable && props.clickHint ? <p className="sub hint">{props.clickHint}</p> : null}
          {props.chips && !props.chipsBelow ? <div className="table-chips">{props.chips}</div> : null}
        </div>
        <div className="card-tools">
          {props.tools}
          {props.search ? (
            <input className="search" placeholder="Search…" value={q} onChange={(e) => setQ(e.target.value)} aria-label={`Search ${props.title}`} />
          ) : null}
          {props.csvName && filtered.length ? (
            <button
              className="ghost"
              onClick={() =>
                downloadCsv(
                  props.csvName!,
                  filtered.map((r) => Object.fromEntries(dataCols.map((c) => [c.key, c.csv ? c.csv(r) : r[c.key]]))),
                  dataCols.map((c) => ({ key: c.key, label: c.label })),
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
        <table className={byDate ? (props.groupFirst ? 'by-date date-groups' : 'by-date') : undefined}>
          <thead>
            <tr>
              {cols.map((c) => {
                const on = sort?.key === c.key ? sort.dir : 0;
                const canSort = c.sortable !== false && rows.length > 1;
                return (
                  <th
                    key={c.key}
                    className={[c.num ? 'num' : '', c.fit ? 'fit' : '', c.pin ? 'pin' : '', canSort ? 'sortable' : '', on ? 'sorted' : ''].join(' ').trim() || undefined}
                    style={c.width ? { width: c.width } : undefined}
                    aria-sort={on === 1 ? 'ascending' : on === -1 ? 'descending' : undefined}
                  >
                    {canSort ? (
                      <button type="button" className="th-sort" onClick={() => clickSort(c.key)} title={on === 1 ? 'Sorted A→Z / low→high. Click for high→low' : on === -1 ? 'Sorted Z→A / high→low. Click to clear' : `Sort by ${c.label}`}>
                        {c.label}<span className="th-arrow" aria-hidden="true">{on === 1 ? '▲' : on === -1 ? '▼' : '↕'}</span>
                      </button>
                    ) : c.label}
                  </th>
                );
              })}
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
                // one tall first cell per group; its text stays in view while the group scrolls by
                let span = 1;
                if (props.groupFirst && !sameAsPrev) while (i + span < visible.length && visible[i + span][first] === r[first]) span++;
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
                      if (ci === 0 && sameAsPrev) return null;
                      const group = ci === 0 && !!props.groupFirst;
                      const style = {
                        ...(c.heat ? { ['--heat' as string]: `${Math.round(((Number(v) || 0) / max[c.key]) * 100)}%` } : {}),
                        ...(c.width ? { maxWidth: c.width } : {}),
                      } as React.CSSProperties;
                      const sel = props.selected?.(r, c.key);
                      return (
                        <td
                          key={c.key}
                          rowSpan={group ? span : undefined}
                          className={[group ? 'group-cell' : '', c.num ? 'num' : '', c.fit ? 'fit' : '', c.pin ? 'pin' : '', c.heat ? `heat heat-${c.heat}` : '', sel ? 'sel' : ''].join(' ').trim() || undefined}
                          onClick={clickable ? () => props.onCellClick!(r, c.key) : undefined}
                          style={style}
                          title={c.heat ? `${c.label}: ${fmtNum(Number(v))}` : typeof v === 'string' && v.length > 30 ? v : undefined}
                        >
                          {group ? <span className="group-label">{c.render ? c.render(r) : (v as ReactNode)}</span> : c.render ? c.render(r) : c.num ? fmtNum(Number(v)) : c.remark ? (v ? <span className="remark">{v as ReactNode}</span> : '') : (v as ReactNode) ?? ''}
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
