import { fmtNum } from '../lib';

export type Tone = 'neutral' | 'prepaid' | 'cod' | 'good' | 'warn' | 'bad';

/** Mini bar chart of a daily series (last 14 points), coloured by the tile's tone. */
function Sparkbars({ series }: { series: number[] }) {
  const pts = series.slice(-14);
  if (pts.length < 2) return null;
  const max = Math.max(1, ...pts);
  const w = 5, gap = 3, h = 34;
  return (
    <svg className="spark" width={pts.length * (w + gap) - gap} height={h} aria-hidden="true">
      {pts.map((v, i) => {
        const bh = Math.max(2, Math.round((v / max) * h));
        return <rect key={i} x={i * (w + gap)} y={h - bh} width={w} height={bh} rx={1.5} />;
      })}
    </svg>
  );
}

export function Kpi(props: { label: string; value: number; tone?: Tone; note?: string; series?: number[]; title?: string }) {
  const { label, value, tone = 'neutral', note, series } = props;
  return (
    <div className={`kpi kpi-${tone}`} title={props.title}>
      <div className="kpi-label">{label}</div>
      <div className="kpi-main">
        <div className="kpi-value">{fmtNum(value)}</div>
        {series ? <Sparkbars series={series} /> : null}
      </div>
      {note ? <div className="kpi-note">{note}</div> : null}
    </div>
  );
}

export function KpiRow({ children }: { children: React.ReactNode }) {
  return <div className="kpis">{children}</div>;
}
