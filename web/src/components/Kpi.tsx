import { fmtNum } from '../lib';

export type Tone = 'neutral' | 'muted' | 'prepaid' | 'cod' | 'good' | 'warn' | 'bad';

export function Kpi({ label, value, tone = 'neutral', hint }: { label: string; value: number; tone?: Tone; hint?: string }) {
  return (
    <div className={`kpi kpi-${tone}`} title={hint}>
      <div className="kpi-label">{label}</div>
      <div className="kpi-value">{fmtNum(value)}</div>
      {hint ? <div className="kpi-hint">{hint}</div> : null}
    </div>
  );
}

export function KpiRow({ children }: { children: React.ReactNode }) {
  return <div className="kpis">{children}</div>;
}
