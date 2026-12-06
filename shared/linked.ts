// Connected sheets: any Google Sheet added by link. Pure functions only (tested in linked.test.ts).
import { customerName, normOrderNo, normPhone, num, parseDate, str, titleCase } from './normalize.ts';

/** Dashboard fields a sheet column can be mapped to. */
export const FIELDS = [
  ['order_no', 'Order ID', 'Cleaned to #OD-12345, used to link the row to the order'],
  ['phone', 'Phone', 'Cleaned to 10 digits (no +91, spaces or dashes)'],
  ['person', 'Customer or person name', 'Extra spaces removed, consistent capitals'],
  ['date', 'Date', 'Used for the date filter and the per-day chart'],
  ['amount', 'Amount', 'Added up in totals and charts'],
  ['status', 'Status', 'Filter and chart by status'],
  ['category', 'Category', 'A second filter and chart, e.g. reason, courier, agent'],
] as const;
export type Field = (typeof FIELDS)[number][0];
export type Mapping = Partial<Record<Field, string>>;

export const UNIQUE_RULES = [
  ['order_no', 'Order ID (one row per order)'],
  ['order_phone', 'Order ID + phone'],
  ['phone', 'Phone (one row per customer)'],
  ['none', 'No rule (allow repeats)'],
] as const;
export type UniqueRule = (typeof UNIQUE_RULES)[number][0];

export type View = {
  columns?: string[];                     // columns shown in the table, in order; empty = all
  group_by?: string;                      // extra chart: rows per value of this column
  unique_by?: UniqueRule;                 // what counts as a duplicate
  entry?: boolean;                        // allow adding rows from the dashboard
  entry_columns?: string[];               // columns in the entry form; empty = all
  choices?: Record<string, string[]>;     // drop-down choices per column
  required?: string[];                    // columns that must be filled in the entry form
};

export type Derived = {
  order_no: string | null; phone: string | null; person: string | null; row_date: string | null;
  amount: number | null; status: string | null; category: string | null; dup_key: string | null;
};

/** Same spelling for the same word: "CANCEL", "cancel " -> "Cancel". Mixed case is kept as typed. */
export function label(v: unknown): string | null {
  const s = str(v);
  if (!s) return null;
  return s === s.toUpperCase() || s === s.toLowerCase() ? titleCase(s) : s;
}

export function dupKey(rule: UniqueRule | undefined, orderNo: string | null, phone: string | null): string | null {
  if (rule === 'order_no') return orderNo;
  if (rule === 'phone') return phone;
  if (rule === 'order_phone') return orderNo && phone ? `${orderNo}|${phone}` : null;
  return null;
}

/** Cleans the mapped columns of one sheet row into dashboard fields. */
export function derive(data: Record<string, unknown>, m: Mapping, rule?: UniqueRule): Derived {
  const get = (f: Field) => (m[f] ? data[m[f]!] : undefined);
  const order_no = m.order_no ? normOrderNo(get('order_no')) : null;
  const phone = m.phone ? normPhone(get('phone')) : null;
  return {
    order_no,
    phone,
    person: m.person ? customerName(get('person')) : null,
    row_date: m.date ? parseDate(get('date')) : null,
    amount: m.amount ? num(get('amount')) : null,
    status: m.status ? label(get('status')) : null,
    category: m.category ? label(get('category')) : null,
    dup_key: dupKey(rule ?? 'none', order_no, phone),
  };
}

/** Best guess of the mapping from the header names, so a new sheet works without setup. */
export function guessMapping(headers: string[]): Mapping {
  const find = (re: RegExp, not?: RegExp) => headers.find((h) => re.test(h) && !(not && not.test(h)));
  const m: Mapping = {
    order_no: find(/order.?(id|no|number|#)|^order$/i),
    phone: find(/phone|mobile|contact.?no|whats.?app/i),
    person: find(/customer.?name|client.?name|^customer$|full.?name|billing name|shipping name/i),
    date: find(/date|created|^day$/i, /update|modified/i),
    amount: find(/amount|total|price|value|charges?|cod.?amt/i, /qty|quantity/i),
    status: find(/status|action|outcome|result/i),
    category: find(/reason|courier|logistic|partner|agent|done.?by|category|type|platform/i),
  };
  for (const k of Object.keys(m) as Field[]) if (!m[k]) delete m[k];
  return m;
}

/** Cleans a value typed into the dashboard entry form before it goes into the database and the sheet. */
export function cleanEntry(header: string, value: string, m: Mapping): string {
  const v = str(value);
  if (!v) return '';
  if (header === m.order_no) return normOrderNo(v) ?? v;
  if (header === m.phone) return normPhone(v) ?? v;
  if (header === m.person) return customerName(v) ?? v;
  if (header === m.status || header === m.category) return label(v) ?? v;
  return v;
}

/** Parses the "drop-down choices" box: one choice per line or comma separated. */
export function parseChoices(text: string): string[] {
  return [...new Set(text.split(/[\n,]/).map((s) => str(s)).filter(Boolean))].slice(0, 100);
}
