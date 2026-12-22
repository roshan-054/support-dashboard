import { useEffect, useRef, useState } from 'react';
import type { DrillOrder } from '../api';
import { Icon } from './Icon';

export type OrderFilter = {
  pay: 'all' | 'COD' | 'Prepaid';
  wh: 'all' | 'processed' | 'not';
  /** Confirmation statuses to show; empty = all. */
  cs: CsValue[];
};
export type CsValue = 'Processed' | 'Cancel' | 'Under Review' | 'AiSensy confirmed' | 'none' | 'other';
export const NO_FILTER: OrderFilter = { pay: 'all', wh: 'all', cs: [] };

export const isFiltered = (f: OrderFilter) => f.pay !== 'all' || f.wh !== 'all' || f.cs.length > 0;

const CS_OPTIONS: [CsValue, string][] = [
  ['Processed', 'Confirmed by CS'], ['Cancel', 'Cancel'], ['Under Review', 'Under review'], ['AiSensy confirmed', 'AiSensy confirmed'],
  ['none', 'Not attempted'], ['other', 'Other status'],
];
const csLabel = (v: CsValue) => CS_OPTIONS.find((x) => x[0] === v)?.[1] ?? v;

const CS_KNOWN = ['Processed', 'Cancel', 'Under Review', 'AiSensy confirmed'];

export function matchOrder(o: Pick<DrillOrder, 'payment_type' | 'wh_processed' | 'cs_action'>, f: OrderFilter) {
  if (f.pay !== 'all' && o.payment_type !== f.pay) return false;
  if (f.wh === 'processed' && !o.wh_processed) return false;
  if (f.wh === 'not' && o.wh_processed) return false;
  if (f.cs.length) {
    const kind: CsValue = !o.cs_action ? 'none' : CS_KNOWN.includes(o.cs_action) ? (o.cs_action as CsValue) : 'other';
    if (!f.cs.includes(kind)) return false;
  }
  return true;
}

export function describe(f: OrderFilter) {
  const parts: string[] = [];
  if (f.pay !== 'all') parts.push(f.pay);
  if (f.wh !== 'all') parts.push(f.wh === 'processed' ? 'Warehouse processed' : 'Warehouse not processed');
  if (f.cs.length) parts.push(`Confirmation: ${f.cs.map(csLabel).join(' or ')}`);
  return parts.join(' · ') || 'All orders';
}

/** Order status filter shown next to the date range. */
export function StatusFilter({ value, onChange }: { value: OrderFilter; onChange: (f: OrderFilter) => void }) {
  const [open, setOpen] = useState(false);
  const n = (value.pay !== 'all' ? 1 : 0) + (value.wh !== 'all' ? 1 : 0) + (value.cs.length ? 1 : 0);
  return (
    <div className={`status-filter${open ? ' open' : ''}`} role="group" aria-label="Order status filter">
      {/* on a phone the three dropdowns fold behind this button */}
      <button className="ghost sf-toggle" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        Filters{n ? ` (${n})` : ''} <span aria-hidden="true">{open ? '▴' : '▾'}</span>
      </button>
      <label>
        <span>Payment</span>
        <select value={value.pay} onChange={(e) => onChange({ ...value, pay: e.target.value as OrderFilter['pay'] })}>
          <option value="all">All payments</option>
          <option value="COD">COD</option>
          <option value="Prepaid">Prepaid</option>
        </select>
      </label>
      <label>
        <span>Warehouse</span>
        <select value={value.wh} onChange={(e) => onChange({ ...value, wh: e.target.value as OrderFilter['wh'] })}>
          <option value="all">All warehouse</option>
          <option value="processed">Processed</option>
          <option value="not">Not processed</option>
        </select>
      </label>
      <ConfFilter value={value.cs} onChange={(cs) => onChange({ ...value, cs })} />
    </div>
  );
}

/** Confirmation: tick one or more statuses. */
function ConfFilter({ value, onChange }: { value: CsValue[]; onChange: (v: CsValue[]) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', away);
    window.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', away); window.removeEventListener('keydown', esc); };
  }, [open]);
  const toggle = (v: CsValue) => onChange(value.includes(v) ? value.filter((x) => x !== v) : CS_OPTIONS.map((x) => x[0]).filter((x) => x === v || value.includes(x)));
  const text = !value.length ? 'All confirmations' : value.length <= 2 ? value.map(csLabel).join(', ') : `${value.length} statuses`;
  return (
    <div className="label multi-filter" ref={ref}>
      <span>Confirmation</span>
      <button type="button" className={`mf-btn${value.length ? ' on' : ''}`} onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-haspopup="listbox">
        <span className="mf-text">{text}</span><Icon name="chevron" size={12} />
      </button>
      {open ? (
        <div className="mf-menu" role="listbox" aria-multiselectable="true">
          <button type="button" className={`mf-opt${!value.length ? ' on' : ''}`} onClick={() => onChange([])}>
            <span className="mf-box">{!value.length ? <Icon name="check" size={11} /> : null}</span>All
          </button>
          <div className="mf-sep" />
          {CS_OPTIONS.map(([v, label]) => (
            <button type="button" key={v} role="option" aria-selected={value.includes(v)} className={`mf-opt${value.includes(v) ? ' on' : ''}`} onClick={() => toggle(v)}>
              <span className="mf-box">{value.includes(v) ? <Icon name="check" size={11} /> : null}</span>{label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
