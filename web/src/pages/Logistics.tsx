import type { DashboardData } from '../api';
import { DataTable } from '../components/Table';
import { Kpi, KpiRow } from '../components/Kpi';
import { pct } from '../lib';

export function Logistics({ data }: { data: DashboardData }) {
  const rows = data.logistics.map((r) => ({ ...r, rto_pct: pct(r.rto, r.processed) }));
  const processed = data.logistics.reduce((n, r) => n + r.processed, 0);
  const rto = data.logistics.reduce((n, r) => n + r.rto, 0);
  return (
    <div className="narrow">
      <KpiRow>
        <Kpi label="Orders processed" value={processed} tone="good" note={`${data.logistics.length} logistic partners`} />
        <Kpi label="RTO" value={rto} tone="bad" note={`${pct(rto, processed)} of processed`} />
      </KpiRow>
      <DataTable
        title="Logistic partner record"
        subtitle="Orders the warehouse processed in this range (by processed date). RTO = order is on the RTO Calls tab with an RTO status."
        rows={rows}
        totals
        csvName="logistic-partners.csv"
        cols={[
          { key: 'partner', label: 'Logistic partner' },
          { key: 'processed', label: 'Orders processed', num: true, heat: 'orange' },
          { key: 'rto', label: 'RTO', num: true, heat: 'blue' },
          { key: 'rto_pct', label: 'RTO %', num: true, sum: false, render: (r) => r.rto_pct },
        ]}
      />
    </div>
  );
}
