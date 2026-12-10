import { useCallback, useState } from 'react';
import { loadDrillCached, type DrillCall, type DrillOrder } from '../api';
import { downloadCsv, fmtDate } from '../lib';
import { DataTable, NOT_ATTEMPTED, Tag, type Col } from './Table';

type Row = Record<string, unknown>;
export type DrillSpec =
  | { kind: 'orders'; title: string; filter: (o: DrillOrder) => boolean }
  | { kind: 'calls'; title: string; filter: (c: DrillCall) => boolean };

const yesNo = (v: unknown) => (v ? 'Yes' : 'No');

export const ORDER_COLS: Col<DrillOrder & Row>[] = [
  { key: 'order_date', label: 'Order date', render: (r) => fmtDate(r.order_date), csv: (r) => r.order_date },
  { key: 'order_name', label: 'Order ID' },
  { key: 'payment_type', label: 'Type' },
  { key: 'cs_action', label: 'Confirmation status', render: (r) => <Tag value={r.cs_action} />, csv: (r) => r.cs_action || NOT_ATTEMPTED },
  { key: 'calls', label: 'Calls', num: true, sum: false },
  { key: 'call_attempt', label: 'Last attempt' },
  { key: 'call_done_by', label: 'Call done by' },
  { key: 'calling_date', label: 'Calling date', render: (r) => fmtDate(r.calling_date), csv: (r) => r.calling_date },
  { key: 'customer_response', label: 'Customer response' },
  { key: 'cs_remark', label: 'Call remark' },
  { key: 'aisensy', label: 'AiSensy', render: (r) => (r.aisensy ? <span className="tag tag-good">✓ Confirmed</span> : ''), csv: (r) => yesNo(r.aisensy) },
  { key: 'wh_processed', label: 'Warehouse', render: (r) => (r.wh_processed ? <Tag value="Processed" /> : <span className="sub">Not processed</span>), csv: (r) => yesNo(r.wh_processed) },
  { key: 'wh_status', label: 'Warehouse status' },
  { key: 'logistic_partner', label: 'Courier' },
  { key: 'processed_date', label: 'Processed on', render: (r) => fmtDate(r.processed_date), csv: (r) => r.processed_date },
  { key: 'wh_remark', label: 'Warehouse remark', remark: true },
];

const CALL_COLS: Col<DrillCall & Row>[] = [
  { key: 'calling_date', label: 'Calling date', render: (r) => fmtDate(r.calling_date), csv: (r) => r.calling_date },
  { key: 'order_name', label: 'Order ID' },
  { key: 'order_date', label: 'Order date', render: (r) => fmtDate(r.order_date), csv: (r) => r.order_date },
  { key: 'payment_type', label: 'Type' },
  { key: 'reason', label: 'Reason to call' },
  { key: 'action', label: 'Call status', render: (r) => <Tag value={r.action === '(blank)' ? null : r.action} /> },
  { key: 'call_attempt', label: 'Attempt' },
  { key: 'call_done_by', label: 'Call done by' },
  { key: 'customer_response', label: 'Customer response' },
  { key: 'cs_remark', label: 'Call remark' },
  { key: 'wh_remark', label: 'Warehouse remark', remark: true },
];

/** Click a count, see the orders (or calls) behind it in a full-screen list. */
export function useDrill(from: string, to: string) {
  const [spec, setSpec] = useState<DrillSpec | null>(null);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState('');

  const open = useCallback(
    (s: DrillSpec) => {
      setSpec(s);
      setRows(null);
      setError('');
      loadDrillCached(from, to)
        .then((d) => setRows((s.kind === 'orders' ? d.orders.filter(s.filter) : d.calls.filter(s.filter)) as unknown as Row[]))
        .catch((e: Error) => setError(e.message));
    },
    [from, to],
  );

  const close = () => setSpec(null);

  const modal = spec ? (
    error || !rows ? (
      <>
        <div className="card-backdrop" onClick={close} />
        <section className="card card-full drill-wait" role="dialog" aria-modal="true" aria-label={spec.title}>
          <header className="card-head">
            <h2>{spec.title}</h2>
            <button className="ghost" onClick={close}>Close</button>
          </header>
          {error ? <p className="error">{error}</p> : <p className="sub">Getting the orders…</p>}
        </section>
      </>
    ) : (
      <DataTable
        key={spec.title}
        title={spec.title}
        subtitle={`${rows.length} ${spec.kind === 'orders' ? 'orders' : 'calls'}. Search, sort by scrolling, or download as CSV.`}
        rows={rows}
        cols={(spec.kind === 'orders' ? ORDER_COLS : CALL_COLS) as Col<Row>[]}
        search
        startFull
        onClose={close}
        rowClass={(r) => (r.wh_remark ? 'has-remark' : undefined)}
        csvName={`${spec.title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.csv`}
        empty="No orders here."
      />
    )
  ) : null;

  return { open, modal };
}

/** Download orders as a CSV with the same columns as the order list. */
export function downloadOrders(name: string, orders: DrillOrder[]) {
  const rows = orders.map((o) => {
    const r: Row = {};
    for (const c of ORDER_COLS) r[c.key] = c.csv ? c.csv(o as DrillOrder & Row) : (o as unknown as Row)[c.key];
    return r;
  });
  downloadCsv(name, rows, ORDER_COLS.map((c) => ({ key: c.key, label: c.label })));
}
