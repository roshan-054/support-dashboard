import { useState } from 'react';
import type { DrillOrder } from '../api';
import { Icon } from './Icon';

export type OrderFilter = {
  pay: 'all' | 'COD' | 'Prepaid';
  wh: 'all' | 'processed' | 'not';
  cs: 'all' | 'Processed' | 'Cancel' | 'Under Review' | 'none' | 'other';
};
export const NO_FILTER: OrderFilter = { pay: 'all', wh: 'all', cs: 'all' };

export const isFiltered = (f: OrderFilter) => f.pay !== 'all' || f.wh !== 'all' || f.cs !== 'all';

const CS_KNOWN = ['Processed', 'Cancel', 'Under Review'];

export function matchOrder(o: Pick<DrillOrder, 'payment_type' | 'wh_processed' | 'cs_action'>, f: OrderFilter) {
  if (f.pay !== 'all' && o.payment_type !== f.pay) return false;
  if (f.wh === 'processed' && !o.wh_processed) return false;
  if (f.wh === 'not' && o.wh_processed) return false;
  if (f.cs === 'none' && o.cs_action) return false;
  if (f.cs === 'other' && (!o.cs_action || CS_KNOWN.includes(o.cs_action))) return false;
  if (CS_KNOWN.includes(f.cs) && o.cs_action !== f.cs) return false;
  return true;
}

export function describe(f: OrderFilter) {
  const parts: string[] = [];
  if (f.pay !== 'all') parts.push(f.pay);
  if (f.wh !== 'all') parts.push(f.wh === 'processed' ? 'Warehouse processed' : 'Warehouse not processed');
  if (f.cs !== 'all') parts.push(`Confirmation: ${f.cs === 'none' ? 'Not attempted' : f.cs === 'other' ? 'Other status' : f.cs}`);
  return parts.join(' · ') || 'All orders';
}

/** Order status filter shown next to the date range. */
export function StatusFilter({ value, onChange }: { value: OrderFilter; onChange: (f: OrderFilter) => void }) {
  const [open, setOpen] = useState(false);
  const n = (value.pay !== 'all' ? 1 : 0) + (value.wh !== 'all' ? 1 : 0) + (value.cs !== 'all' ? 1 : 0);
  return (
    <div className={`status-filter${open ? ' open' : ''}`} role="group" aria-label="Order status filter">
      {/* on a phone the three dropdowns fold behind this button */}
      <button className="ghost sf-toggle" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        Filters{n ? ` (${n})` : ''} <span aria-hidden="true">{open ? '▴' : '▾'}</span>
      </button>
      <label>
        <span>Payment</span>
        <select value={value.pay} onChange={(e) => onChange({ ...value, pay: e.target.value as OrderFilter['pay'] })}>
          <option value="all">All</option>
          <option value="COD">COD</option>
          <option value="Prepaid">Prepaid</option>
        </select>
      </label>
      <label>
        <span>Warehouse</span>
        <select value={value.wh} onChange={(e) => onChange({ ...value, wh: e.target.value as OrderFilter['wh'] })}>
          <option value="all">All</option>
          <option value="processed">Processed</option>
          <option value="not">Not processed</option>
        </select>
      </label>
      <label>
        <span>Confirmation</span>
        <select value={value.cs} onChange={(e) => onChange({ ...value, cs: e.target.value as OrderFilter['cs'] })}>
          <option value="all">All</option>
          <option value="Processed">Processed</option>
          <option value="Cancel">Cancel</option>
          <option value="Under Review">Under review</option>
          <option value="none">Not attempted</option>
          <option value="other">Other status</option>
        </select>
      </label>
      {isFiltered(value) ? (
        <button className="link-btn clear-filter" onClick={() => onChange(NO_FILTER)}><Icon name="x" size={12} /> Clear</button>
      ) : null}
    </div>
  );
}
