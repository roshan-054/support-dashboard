import { useEffect, useRef, useState } from 'react';
import { fmtDate, fmtNum } from '../lib';

type Day = { date: string; cod: number; prepaid: number };

const SERIES = [
  { key: 'cod' as const, label: 'COD', cls: 'cod' },
  { key: 'prepaid' as const, label: 'Prepaid', cls: 'prepaid' },
];

/** Daily COD and Prepaid orders as two lines, with a crosshair tooltip. */
export function DailyChart({ title, days }: { title: string; days: Day[] }) {
  const [hover, setHover] = useState<number | null>(null);
  // draw at the card's real width so text and dots keep their size on a phone
  const wrap = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(1100);
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(280, Math.round(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const phone = width < 600;
  const W = width, H = phone ? 220 : 200, padL = 36, padR = phone ? 56 : 64, padB = 24, padT = 12;
  const max = Math.max(1, ...days.flatMap((d) => [d.cod, d.prepaid]));
  const step = Math.pow(10, Math.floor(Math.log10(max)));
  const nice = Math.ceil(max / step) * step;
  const ticks = [0, nice / 2, nice];
  const plotW = W - padL - padR;
  const x = (i: number) => padL + (days.length <= 1 ? plotW / 2 : (i / (days.length - 1)) * plotW);
  const y = (v: number) => H - padB - (v / nice) * (H - padB - padT);
  const total = days.reduce((s, d) => s + d.cod + d.prepaid, 0);
  const labelEvery = Math.ceil(days.length / Math.max(3, Math.floor(W / 110)));

  function onMove(e: React.MouseEvent<SVGSVGElement>) {
    const r = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * W;
    const i = days.length <= 1 ? 0 : Math.round(((px - padL) / plotW) * (days.length - 1));
    setHover(Math.max(0, Math.min(days.length - 1, i)));
  }

  // keep the end labels apart when the two lines finish close together
  const last = days.length - 1;
  const ends = SERIES.map((s) => ({ ...s, y: last >= 0 ? y(days[last][s.key]) : 0 })).sort((a, b) => a.y - b.y);
  if (ends.length === 2 && ends[1].y - ends[0].y < 14) ends[1].y = ends[0].y + 14;

  return (
    <section className="card chart-card">
      <header className="card-head">
        <div>
          <h2>{title}</h2>
          <p className="sub">{fmtNum(total)} orders · {days.length} days</p>
        </div>
        <div className="legend">
          {SERIES.map((s) => (
            <span key={s.key}><i className={`dot dot-${s.cls}`} />{s.label}</span>
          ))}
        </div>
      </header>
      {days.length === 0 ? (
        <p className="sub empty-chart">No orders in this date range.</p>
      ) : (
        <div className="chart-wrap" ref={wrap}>
          <svg viewBox={`0 0 ${W} ${H}`} className="chart" role="img" aria-label={`${title}: COD and Prepaid orders per day`} onMouseMove={onMove} onMouseLeave={() => setHover(null)}>
            {ticks.map((t) => (
              <g key={t}>
                <line x1={padL} x2={W - padR} y1={y(t)} y2={y(t)} className="grid" />
                <text x={padL - 8} y={y(t) + 4} className="axis" textAnchor="end">{fmtNum(t)}</text>
              </g>
            ))}
            {days.map((d, i) => (i % labelEvery === 0 ? (
              <text key={d.date} x={x(i)} y={H - 6} className="axis" textAnchor="middle">{fmtDate(d.date).replace(/ \d{4}$/, '')}</text>
            ) : null))}
            {hover !== null ? <line x1={x(hover)} x2={x(hover)} y1={padT} y2={H - padB} className="crosshair" /> : null}
            {SERIES.map((s) => (
              <g key={s.key}>
                <polyline className={`line line-${s.cls}`} points={days.map((d, i) => `${x(i)},${y(d[s.key])}`).join(' ')} />
                {/* a dot on every date, always visible; skipped when days are too many to tell apart */}
                {days.length <= 62
                  ? days.map((d, i) => <circle key={i} cx={x(i)} cy={y(d[s.key])} r={days.length > 31 ? 2.5 : 3.5} className={`marker point marker-${s.cls}`} />)
                  : null}
              </g>
            ))}
            {hover !== null
              ? SERIES.map((s) => <circle key={s.key} cx={x(hover)} cy={y(days[hover][s.key])} r={4.5} className={`marker marker-${s.cls}`} />)
              : null}
            {ends.map((s) => (
              <text key={s.key} x={x(last) + 8} y={s.y + 4} className="end-label">{s.label}</text>
            ))}
          </svg>
          {hover !== null && days[hover] ? (
            <div className="tip" style={{ left: `${(x(hover) / W) * 100}%` }}>
              <strong>{fmtDate(days[hover].date)}</strong>
              <span><i className="dot dot-cod" />COD {fmtNum(days[hover].cod)}</span>
              <span><i className="dot dot-prepaid" />Prepaid {fmtNum(days[hover].prepaid)}</span>
              <span>Total {fmtNum(days[hover].cod + days[hover].prepaid)}</span>
            </div>
          ) : null}
        </div>
      )}
    </section>
  );
}
