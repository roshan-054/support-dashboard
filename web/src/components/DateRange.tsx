import { addDays, fmtDate, todayIso } from '../lib';

export type Range = { from: string; to: string };

export function presets(): { label: string; range: Range }[] {
  const t = todayIso();
  const monthStart = `${t.slice(0, 8)}01`;
  const lastMonthEnd = addDays(monthStart, -1);
  const lastMonthStart = `${lastMonthEnd.slice(0, 8)}01`;
  const monthEnd = addDays(`${addDays(monthStart, 32).slice(0, 8)}01`, -1);
  return [
    { label: 'Today', range: { from: t, to: t } },
    { label: 'Yesterday', range: { from: addDays(t, -1), to: addDays(t, -1) } },
    { label: 'Last 7 days', range: { from: addDays(t, -6), to: t } },
    { label: 'This month', range: { from: monthStart, to: monthEnd } },
    { label: 'Last month', range: { from: lastMonthStart, to: lastMonthEnd } },
    { label: 'Last 90 days', range: { from: addDays(t, -89), to: t } },
  ];
}

export function DateRange({ value, onChange }: { value: Range; onChange: (r: Range) => void }) {
  const list = presets();
  const active = list.find((p) => p.range.from === value.from && p.range.to === value.to)?.label;
  return (
    <div className="daterange" role="group" aria-label="Date range">
      <div className="presets">
        {list.map((p) => (
          <button key={p.label} className={active === p.label ? 'chip on' : 'chip'} onClick={() => onChange(p.range)}>
            {p.label}
          </button>
        ))}
      </div>
      <label>
        From
        <input type="date" value={value.from} max={value.to} onChange={(e) => e.target.value && onChange({ ...value, from: e.target.value })} />
      </label>
      <label>
        To
        <input type="date" value={value.to} min={value.from} onChange={(e) => e.target.value && onChange({ ...value, to: e.target.value })} />
      </label>
      <span className="range-label">{fmtDate(value.from)} – {fmtDate(value.to)}</span>
    </div>
  );
}
