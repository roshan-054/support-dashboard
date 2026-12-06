// Turns raw Google Sheet rows (objects keyed by header name) into database rows.
// Pure functions only, so they can be tested against the real CSV exports.

export type SheetRow = Record<string, unknown> & { _row?: number };

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};

export function str(v: unknown): string {
  if (v === null || v === undefined) return '';
  return String(v).replace(/\s+/g, ' ').trim();
}

/**
 * "OD-5073", "#OD- 5073", "##OD-5073" -> "#OD-5073".
 * Plain numbers ("6245") are the older numbering used until March 2026 and overlap the #OD- series,
 * so they stay separate as "#6245" (Shopify's default name format). Phone-number-like values are rejected.
 */
export function normOrderNo(v: unknown): string | null {
  const s = str(v);
  const digits = s.replace(/\D/g, '');
  if (!digits || digits.length > 7) return null;
  return (/od/i.test(s) ? '#OD-' : '#') + digits;
}

/** Calendar date (YYYY-MM-DD) in India time from the many formats the sheets use. */
export function parseDate(v: unknown): string | null {
  const s = str(v);
  if (!s) return null;
  // ISO timestamp (Apps Script sends Date cells this way, in UTC)
  if (/^\d{4}-\d{2}-\d{2}T/.test(s)) {
    const d = new Date(s);
    if (isNaN(d.getTime())) return null;
    return new Date(d.getTime() + 330 * 60000).toISOString().slice(0, 10);
  }
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/); // 2026-11-26 or Shopify "2026-11-26 10:00:00 +0530"
  if (m) return valid(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[-\s/]([A-Za-z]{3})[A-Za-z]*[-\s/](\d{2,4})$/); // 2-Jan-26, 16-Sep-2026
  if (m) {
    const mon = MONTHS[m[2].toLowerCase()];
    let y = +m[3];
    if (y < 100) y += 2000;
    if (y > 2050 && y < 2100) y = 2000 + (y % 100 === 62 ? 26 : y % 100); // typo 2062 -> 2026
    return mon ? valid(y, mon, +m[1]) : null;
  }
  m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/); // 02/12/2026 (day first, India)
  if (m) {
    let y = +m[3];
    if (y < 100) y += 2000;
    return valid(y, +m[2], +m[1]);
  }
  return null;
}

function valid(y: number, mo: number, d: number): string | null {
  if (y < 2020 || y > 2050 || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** Full timestamp for Shopify's "Created at" etc. */
export function parseTimestamp(v: unknown): string | null {
  const s = str(v);
  if (!s) return null;
  const m = s.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2})?)\s*([+-]\d{2}:?\d{2}|Z)?$/);
  if (m) {
    const tz = m[3] ? (m[3] === 'Z' ? 'Z' : m[3].replace(/^([+-]\d{2})(\d{2})$/, '$1:$2')) : '+05:30';
    const d = new Date(`${m[1]}T${m[2].length === 5 ? m[2] + ':00' : m[2]}${tz}`);
    return isNaN(d.getTime()) ? null : d.toISOString();
  }
  if (/^\d{4}-\d{2}-\d{2}T/.test(s)) {
    const d = new Date(s);
    return isNaN(d.getTime()) ? null : d.toISOString();
  }
  const day = parseDate(s);
  return day ? new Date(`${day}T00:00:00+05:30`).toISOString() : null;
}

export function num(v: unknown): number | null {
  const s = str(v).replace(/[₹,\s]/g, '');
  if (!s) return null;
  const n = Number(s);
  return isFinite(n) ? n : null;
}

/** COD or Prepaid from Shopify's Payment Method / Financial Status. */
export function paymentType(method: unknown, financialStatus: unknown): 'COD' | 'Prepaid' {
  const m = str(method).toLowerCase();
  if (/cash on delivery|\bcod\b|cash_on_delivery/.test(m)) return 'COD';
  if (m) return 'Prepaid';
  return str(financialStatus).toLowerCase() === 'pending' ? 'COD' : 'Prepaid';
}

export const titleCase = (s: string) => s.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());

/** "+91 98765 43210", "098765-43210", "919876543210" -> "9876543210". Same rule as norm_phone() in SQL. */
export function normPhone(v: unknown): string | null {
  const d = str(v).replace(/\D/g, '');
  if (!d) return null;
  if (d.length === 12 && d.startsWith('91')) return d.slice(2);
  if (d.length === 11 && d.startsWith('0')) return d.slice(1);
  return d;
}

/** Customer names: extra spaces removed; words in ALL CAPS or all lower case become Title Case ("McDonald" stays). */
export function customerName(v: unknown): string | null {
  const s = str(v);
  if (!s) return null;
  return s.split(' ').map((w) => (w === w.toUpperCase() || w === w.toLowerCase() ? titleCase(w) : w)).join(' ');
}

/** Choices for "What the customer said", so the call sheet gets the same words every time. */
export const CUSTOMER_RESPONSES = [
  'Confirmed the order', 'Wants to cancel', 'Did not pick up', 'Switched off / not reachable',
  'Asked to call back later', 'Wrong number', 'Address change', 'Wants to pay online', 'Other',
];

/** "shivanshh", "Vineet Tiwari" -> consistent names */
export function personName(v: unknown): string | null {
  const s = str(v);
  if (!s) return null;
  const t = titleCase(s);
  const aliases: Record<string, string> = { Shivanshh: 'Shivansh', 'Vineet Tiwari': 'Vineet' };
  return aliases[t] ?? t;
}

// ---------------------------------------------------------------- Shopify master sheet

export type OrderRec = {
  order_no: string; shopify_id: string | null; created_at: string; customer_name: string | null;
  phone: string | null; email: string | null; city: string | null; state: string | null; pincode: string | null;
  payment_type: string; payment_method: string | null; financial_status: string | null;
  fulfillment_status: string | null; subtotal: number | null; discount: number | null; shipping: number | null;
  total: number | null; discount_code: string | null; tags: string | null; source: string | null;
  cancelled_at: string | null;
};
export type ItemRec = { order_no: string; sku: string | null; name: string | null; quantity: number | null; price: number | null; vendor: string | null };

const n2 = (s: string) => s || null;

/** Groups line-item rows (one per product) into orders + items. */
export function mapOrders(rows: SheetRow[]): { orders: OrderRec[]; items: ItemRec[] } {
  const orders = new Map<string, OrderRec>();
  const items: ItemRec[] = [];
  for (const r of rows) {
    const no = normOrderNo(r['Name']);
    if (!no) continue;
    const created = parseTimestamp(r['Created at']);
    if (!orders.has(no) && created && str(r['Financial Status'])) {
      const phone = normPhone(str(r['Shipping Phone']) || str(r['Phone']) || str(r['Billing Phone']));
      orders.set(no, {
        order_no: no,
        shopify_id: n2(str(r['Id'])),
        created_at: created,
        customer_name: customerName(str(r['Shipping Name']) || str(r['Billing Name'])),
        phone,
        email: n2(str(r['Email'])),
        city: n2(str(r['Shipping City']) || str(r['Billing City'])),
        state: n2(str(r['Shipping Province Name']) || str(r['Shipping Province']) || str(r['Billing Province Name'])),
        pincode: n2(str(r['Shipping Zip']).replace(/^'/, '')),
        payment_type: paymentType(r['Payment Method'], r['Financial Status']),
        payment_method: n2(str(r['Payment Method'])),
        financial_status: n2(str(r['Financial Status'])),
        fulfillment_status: n2(str(r['Fulfillment Status'])),
        subtotal: num(r['Subtotal']),
        discount: num(r['Discount Amount']),
        shipping: num(r['Shipping']),
        total: num(r['Total']),
        discount_code: n2(str(r['Discount Code'])),
        tags: n2(str(r['Tags'])),
        source: n2(str(r['Source'])),
        cancelled_at: parseTimestamp(r['Cancelled at']),
      });
    }
    if (str(r['Lineitem name']) || str(r['Lineitem sku'])) {
      items.push({
        order_no: no,
        sku: n2(str(r['Lineitem sku'])),
        name: n2(str(r['Lineitem name'])),
        quantity: num(r['Lineitem quantity']),
        price: num(r['Lineitem price']),
        vendor: n2(str(r['Vendor'])),
      });
    }
  }
  const keep = new Set(orders.keys());
  return { orders: [...orders.values()], items: items.filter((i) => keep.has(i.order_no)) };
}

// ---------------------------------------------------------------- Call sheet

export type CallRec = {
  sheet_row: number; order_no: string; call_date: string | null; customer_name: string | null;
  phone: string | null; email: string | null; platform: string | null; reason: string | null;
  attempt: number | null; customer_response: string | null; agent: string | null; action: string | null;
  remarks: string | null; ticket_id: string | null; status: string | null;
};

export const CALL_ACTIONS = ['Processed', 'CANCEL', 'Under Review', 'Re -Order', 'Refund Issue', 'No action required'];

function normAction(v: unknown): string | null {
  const s = str(v);
  if (!s) return null;
  const hit = CALL_ACTIONS.find((a) => a.toLowerCase() === s.toLowerCase());
  return hit ?? s;
}

export function mapCalls(rows: SheetRow[]): CallRec[] {
  const out: CallRec[] = [];
  for (const r of rows) {
    const no = normOrderNo(r['Order Id']);
    if (!no || !r._row) continue;
    const att = str(r['Call Attempts']).match(/\d/);
    out.push({
      sheet_row: r._row,
      order_no: no,
      call_date: parseDate(r['Calling_Date']),
      customer_name: customerName(r['Customer Name']),
      phone: normPhone(r['Mobile No.']),
      email: n2(str(r['Email Id'])),
      platform: n2(str(r['Platform'])),
      reason: n2(str(r['Reason to call'])),
      attempt: att ? +att[0] : null,
      customer_response: n2(str(r['Customer Response'])),
      agent: personName(r['Call Done by']),
      action: normAction(r['Action on Order']),
      remarks: n2(str(r['REMARKS'])),
      ticket_id: n2(str(r['Ticked ID'])),
      status: n2(str(r['Status'])),
    });
  }
  return out;
}

// ---------------------------------------------------------------- Warehouse sheet

export type WarehouseRec = {
  order_no: string; status: string; pack_date: string | null; processed_by: string | null;
  packed_by: string | null; courier: string | null; issue_reason: string | null; remark: string | null;
  shipping_charge: number | null; processed_date: string | null; sheet_row: number;
};

export const COURIERS = ['Delhivery', 'Shiprocket', 'Ekart', 'Amazon Shipping', 'Prozo', 'Velocity'];
export const HOLD_REASONS = ['Address issue', 'Pincode not serviceable', 'Courier change', 'High quantity', 'Customer request', 'Stock issue', 'Other'];

function normCourier(v: unknown): string | null {
  const s = str(v);
  if (!s) return null;
  return COURIERS.find((c) => c.toLowerCase() === s.toLowerCase()) ?? s;
}

/** Guess a clean hold reason from the free-text remark. */
export function holdReason(remark: string): string | null {
  const r = remark.toLowerCase();
  if (!r) return null;
  if (/pin ?code|servic/.test(r)) return 'Pincode not serviceable';
  if (/addres/.test(r)) return 'Address issue';
  if (/se process|se karna|courier/.test(r)) return 'Courier change';
  if (/qty|quantity/.test(r)) return 'High quantity';
  return 'Other';
}

/** One row per product; ORDER ID only on the first row of each order. */
export function mapWarehouse(rows: SheetRow[]): WarehouseRec[] {
  const out = new Map<string, WarehouseRec>();
  for (const r of rows) {
    const no = normOrderNo(r['ORDER ID']);
    if (!no || !r._row) continue; // continuation rows carry only product lines
    const ps = str(r['Order Process Status']).toUpperCase();
    const cs = str(r['CS_Order Action_Status']).toLowerCase(); // product name in old rows, call action in newer rows
    const remark = str(r['Remark']);
    const onHold = ps === 'ISSUE';
    const status = cs.startsWith('cancel') ? 'Cancelled'
      : onHold ? 'On Hold'
      : !ps && !str(r['Packed By']) ? 'Pending'
      : 'Packed';
    out.set(no, {
      order_no: no,
      status,
      pack_date: parseDate(r['F']) ?? (status === 'Packed' ? parseDate(r['Processed Date']) : null),
      processed_by: personName(r['Processed_By']),
      packed_by: personName(r['Packed By']),
      courier: normCourier(r['Logistic Partner']),
      issue_reason: onHold ? holdReason(remark) ?? 'Other' : null,
      remark: remark || null,
      shipping_charge: num(r['Shipping Charges']),
      processed_date: parseDate(r['Processed Date']),
      sheet_row: r._row,
    });
  }
  return [...out.values()];
}

// ---------------------------------------------------------------- Writing back to the sheets

export function sheetDate(isoDay: string): string {
  const [y, m, d] = isoDay.split('-').map(Number);
  const mon = Object.keys(MONTHS)[m - 1];
  return `${String(d).padStart(2, '0')}-${mon[0].toUpperCase()}${mon.slice(1)}-${String(y).slice(2)}`;
}

export function todayIST(): string {
  return new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
}
