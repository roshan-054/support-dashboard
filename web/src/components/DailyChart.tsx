import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';

type Day = { day: string; cod: number; prepaid: number };

const fmt = (d: string) => new Date(d + 'T00:00:00Z').toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' });

/** Orders per day, COD and prepaid stacked. */
export default function DailyChart({ data }: { data: Day[] }) {
  if (!data.length) return <p className="sub">No orders in this period.</p>;
  return (
    <div style={{ width: '100%', height: 260 }}>
      <ResponsiveContainer>
        <BarChart data={data} margin={{ top: 8, right: 8, left: -12, bottom: 0 }} barCategoryGap="20%">
          <CartesianGrid vertical={false} stroke="var(--border)" />
          <XAxis dataKey="day" tickFormatter={fmt} tick={{ fill: 'var(--text-2)', fontSize: 12 }} axisLine={false} tickLine={false} minTickGap={16} />
          <YAxis allowDecimals={false} tick={{ fill: 'var(--text-2)', fontSize: 12 }} axisLine={false} tickLine={false} />
          <Tooltip
            labelFormatter={(d) => fmt(String(d))}
            cursor={{ fill: 'var(--surface-2)' }}
            contentStyle={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, color: 'var(--text)' }}
          />
          <Legend wrapperStyle={{ fontSize: 13, color: 'var(--text-2)' }} />
          <Bar dataKey="cod" name="COD" stackId="a" fill="var(--cod)" stroke="var(--surface)" strokeWidth={1} />
          <Bar dataKey="prepaid" name="Prepaid" stackId="a" fill="var(--prepaid)" stroke="var(--surface)" strokeWidth={1} radius={[4, 4, 0, 0]} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
