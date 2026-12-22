import { useEffect, useRef, useState } from 'react';
import { addDays, downloadCsv, fmtDate, fmtNum, todayIso } from '../lib';

type Day = { date: string; calls: number; orders: number };

/** Round axis steps (1, 2, 5, 10, 20, 50…) giving about four grid lines. */
function axis(max: number): number[] {
  const raw = Math.max(1, max / 4);
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 5, 10].map((m) => m * p).find((s) => s >= raw)!;
  return Array.from({ length: Math.ceil(Math.max(1, max) / step) + 1 }, (_, i) => i * step);
}

/** One point per date. The database leaves out days without calls; on a line they must show as 0. */
function fillDays(rows: Day[], from: string, to: string): Day[] {
  if (!rows.length) return [];
  const byDate = new Map(rows.map((r) => [r.date, r]));
  const dates = rows.map((r) => r.date).sort();
  // a long range (All time) starts at the first call, not years before it
  const start = from > addDays(dates[0], -31) && from < dates[0] ? from : dates[0];
  const last = dates[dates.length - 1];
  const today = todayIso();
  const rangeEnd = to < today ? to : today;
  const end = rangeEnd > last ? rangeEnd : last;
  const out: Day[] = [];
  for (let d = start; d <= end; d = addDays(d, 1)) out.push(byDate.get(d) ?? { date: d, calls: 0, orders: 0 });
  return out;
}

/** Calls per day as a line. Hover (or arrow keys) reads a day; a click (or Enter) opens that day's calls. */
export function CallsChart({ rows, from, to, onPick }: { rows: Day[]; from: string; to: string; onPick: (date: string) => void }) {
  const [active, setActive] = useState<number | null>(null);
  const wrap = useRef<HTMLDivElement>(null);
  // drawn at the card's real size, so it ends level with the table beside it
  const [size, setSize] = useState({ w: 640, h: 320 });
  const days = fillDays(rows, from, to);
  const n = days.length;
  const hasDays = n > 0;
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setSize({ w: Math.max(260, Math.round(e.contentRect.width)), h: Math.max(200, Math.round(e.contentRect.height)) }));
    ro.observe(el);
    return () => ro.disconnect();
  }, [hasDays]);

  const { w: W, h: H } = size;
  const padL = 36, padR = 18, padT = 26, padB = 26;
  const plotW = W - padL - padR;
  const total = days.reduce((s, d) => s + d.calls, 0);
  const max = Math.max(0, ...days.map((d) => d.calls));
  const ticks = axis(max);
  const top = ticks[ticks.length - 1];
  const x = (i: number) => padL + (n <= 1 ? plotW / 2 : (i / (n - 1)) * plotW);
  const y = (v: number) => H - padB - (v / top) * (H - padB - padT);
  const labelEvery = Math.max(1, Math.ceil(n / Math.max(3, Math.floor(plotW / 72))));
  const peak = days.findIndex((d) => d.calls === max);
  const cur = active !== null && active < n ? active : null;
  const day = cur !== null ? days[cur] : null;
  const line = days.map((d, i) => `${x(i)},${y(d.calls)}`).join(' ');

  const at = (e: React.MouseEvent<SVGSVGElement>) => {
    const px = e.clientX - e.currentTarget.getBoundingClientRect().left;
    return n <= 1 ? 0 : Math.max(0, Math.min(n - 1, Math.round(((px - padL) / plotW) * (n - 1))));
  };
  const pick = (i: number) => { if (days[i]?.calls) onPick(days[i].date); };
  const onKey = (e: React.KeyboardEvent) => {
    const i = cur ?? n - 1;
    const next = { ArrowLeft: i - 1, ArrowDown: i - 1, ArrowRight: i + 1, ArrowUp: i + 1, Home: 0, End: n - 1 }[e.key];
    if (next !== undefined) setActive(Math.max(0, Math.min(n - 1, next)));
    else if (e.key === 'Enter' || e.key === ' ') pick(i);
    else return;
    e.preventDefault();
  };

  return (
    <section className="card calls-chart">
      <header className="card-head">
        <div>
          <h2>Daily calls by calling date</h2>
          <p className="sub">{fmtNum(total)} calls the support team made in this range.</p>
          <p className="sub hint">Click a day to see its order IDs and download them.</p>
        </div>
        {hasDays ? (
          <div className="card-tools">
            <button className="ghost" onClick={() => downloadCsv('daily-calls.csv', days, [{ key: 'date', label: 'Calling date' }, { key: 'calls', label: 'Calls' }, { key: 'orders', label: 'Orders called' }])}>
              Download CSV
            </button>
          </div>
        ) : null}
      </header>
      {!hasDays ? (
        <p className="sub empty-chart">No calls in this date range.</p>
      ) : (
        <div className="calls-plot" ref={wrap}>
          <svg
            width={W} height={H} viewBox={`0 0 ${W} ${H}`}
            className={day?.calls ? 'can-open' : undefined}
            role="slider" tabIndex={0}
            aria-label="Calls per day. Arrow keys move between days, Enter opens the calls of that day."
            aria-valuemin={0} aria-valuemax={n - 1} aria-valuenow={cur ?? n - 1}
            aria-valuetext={`${fmtDate(days[cur ?? n - 1].date)}: ${fmtNum(days[cur ?? n - 1].calls)} calls`}
            onMouseMove={(e) => setActive(at(e))}
            onMouseLeave={() => setActive(null)}
            onClick={(e) => pick(at(e))}
            onFocus={(e) => { if (e.currentTarget.matches(':focus-visible')) setActive((a) => a ?? n - 1); }}
            onBlur={() => setActive(null)}
            onKeyDown={onKey}
          >
            {ticks.map((t) => (
              <g key={t}>
                <line x1={padL} x2={W - padR} y1={y(t)} y2={y(t)} className="cc-grid" />
                <text x={padL - 10} y={y(t) + 4} className="cc-axis" textAnchor="end">{fmtNum(t)}</text>
              </g>
            ))}
            {/* counted back from the latest day, so that day always has its label */}
            {days.map((d, i) => ((n - 1 - i) % labelEvery === 0 ? (
              <text key={d.date} x={x(i)} y={H - 6} className="cc-axis" textAnchor={n > 1 && i === n - 1 ? 'end' : 'middle'}>{fmtDate(d.date).replace(/ \d{4}$/, '')}</text>
            ) : null))}
            {n > 1 ? <polygon className="cc-area" points={`${x(0)},${y(0)} ${line} ${x(n - 1)},${y(0)}`} /> : null}
            {cur !== null ? <line x1={x(cur)} x2={x(cur)} y1={padT} y2={H - padB} className="cc-cross" /> : null}
            <polyline className="cc-line" points={line} />
            {n <= 62 ? days.map((d, i) => <circle key={d.date} cx={x(i)} cy={y(d.calls)} r={4} className="cc-dot" />) : null}
            {cur === null && max > 0 ? <text x={Math.min(x(peak), W - padR - 8)} y={y(max) - 10} className="cc-peak" textAnchor="middle">{fmtNum(max)}</text> : null}
            {day && cur !== null ? <circle cx={x(cur)} cy={y(day.calls)} r={6} className="cc-dot" /> : null}
          </svg>
          {day && cur !== null ? (
            <div className="tip cc-tip" style={{ left: Math.max(78, Math.min(W - 78, x(cur))), ...(y(day.calls) > 110 ? { top: y(day.calls) - 14, transform: 'translate(-50%, -100%)' } : { top: y(day.calls) + 16 }) }}>
              <strong>{fmtNum(day.calls)} {day.calls === 1 ? 'call' : 'calls'}</strong>
              <span>{fmtDate(day.date)}</span>
              {day.calls ? <span>{fmtNum(day.orders)} {day.orders === 1 ? 'order' : 'orders'} · click to open</span> : null}
            </div>
          ) : null}
        </div>
      )}
    </section>
  );
}
