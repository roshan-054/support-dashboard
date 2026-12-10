import { useState } from 'react';
import { fmtDate, fmtNum } from '../lib';

type Day = { date: string; cod: number; prepaid: number };

/** Stacked daily bars: COD (bottom) + Prepaid (top), with a hover tooltip and a legend. */
export function DailyChart({ title, days }: { title: string; days: Day[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const W = 1100, H = 240, padL = 36, padB = 24, padT = 10;
  const max = Math.max(1, ...days.map((d) => d.cod + d.prepaid));
  const step = Math.pow(10, Math.floor(Math.log10(max)));
  const nice = Math.ceil(max / step) * step;
  const ticks = [0, nice / 2, nice];
  const slot = (W - padL) / Math.max(1, days.length);
  const bw = Math.max(3, Math.min(26, slot * 0.6));
  const y = (v: number) => H - padB - (v / nice) * (H - padB - padT);
  const total = days.reduce((s, d) => s + d.cod + d.prepaid, 0);

  return (
    <section className="card chart-card">
      <header className="card-head">
        <div>
          <h2>{title}</h2>
          <p className="sub">{fmtNum(total)} orders · {days.length} days</p>
        </div>
        <div className="legend">
          <span><i className="dot dot-cod" />COD</span>
          <span><i className="dot dot-prepaid" />Prepaid</span>
        </div>
      </header>
      {days.length === 0 ? (
        <p className="sub empty-chart">No orders in this date range.</p>
      ) : (
        <div className="chart-wrap">
          <svg viewBox={`0 0 ${W} ${H}`} className="chart" role="img" aria-label={`${title}, ${days.length} days`} onMouseLeave={() => setHover(null)}>
            {ticks.map((t) => (
              <g key={t}>
                <line x1={padL} x2={W} y1={y(t)} y2={y(t)} className="grid" />
                <text x={padL - 6} y={y(t) + 4} className="axis" textAnchor="end">{fmtNum(t)}</text>
              </g>
            ))}
            {days.map((d, i) => {
              const x = padL + i * slot + (slot - bw) / 2;
              const codTop = y(d.cod);
              const allTop = y(d.cod + d.prepaid);
              const labelEvery = Math.ceil(days.length / 10);
              return (
                <g key={d.date} onMouseEnter={() => setHover(i)}>
                  <rect x={padL + i * slot} y={padT} width={slot} height={H - padB - padT} className="hit" />
                  {d.cod > 0 && <rect x={x} y={codTop} width={bw} height={y(0) - codTop} rx={3} className="bar-cod" />}
                  {d.prepaid > 0 && <rect x={x} y={allTop} width={bw} height={Math.max(0, codTop - allTop - 2)} rx={3} className="bar-prepaid" />}
                  {i % labelEvery === 0 && (
                    <text x={x + bw / 2} y={H - 6} className="axis" textAnchor="middle">{fmtDate(d.date).replace(/ \d{4}$/, '')}</text>
                  )}
                </g>
              );
            })}
          </svg>
          {hover !== null && days[hover] ? (
            <div className="tip" style={{ left: `${((padL + hover * slot + slot / 2) / W) * 100}%` }}>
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
