// The checks on the Data issues page (computed by data_issues() in sql/05_connected_sheets.sql).

export type IssueList = { n: number; rows: Record<string, unknown>[] };

export const ISSUES: { key: string; title: string; why: string; fix: string; cols: [string, string][] }[] = [
  {
    key: 'cancelled_packed', title: 'Cancelled but packed',
    why: 'Cancelled in Shopify or on the confirmation call, yet marked packed by the warehouse.',
    fix: 'Stop the shipment or correct the status. The dashboard now refuses to mark a cancelled order as packed.',
    cols: [['order_no', 'Order'], ['created_at', 'Placed'], ['customer_name', 'Customer'], ['phone', 'Phone'], ['payment_type', 'Payment'], ['last_call_action', 'Call outcome'], ['cancelled_at', 'Cancelled in Shopify']],
  },
  {
    key: 'conflicting_calls', title: 'Both confirmed and cancelled on calls',
    why: 'The same order has one call marked Processed and another marked Cancel.',
    fix: 'Check with the customer which one is right. The latest call decides the order’s stage.',
    cols: [['order_no', 'Order'], ['actions', 'Call outcomes'], ['calls', 'Calls'], ['agents', 'By'], ['last_call', 'Last call']],
  },
  {
    key: 'cod_packed_no_call', title: 'COD packed without a confirmation call',
    why: 'Cash-on-delivery orders that were packed but have no call logged.',
    fix: 'Log the call (or confirm the team’s rule for skipping it).',
    cols: [['order_no', 'Order'], ['created_at', 'Placed'], ['customer_name', 'Customer'], ['phone', 'Phone'], ['total', 'Amount'], ['pack_date', 'Packed on'], ['packed_by', 'Packed by']],
  },
  {
    key: 'waiting_long', title: 'COD orders waiting over 48 hours',
    why: 'Not called yet or still under review two days after the order was placed.',
    fix: 'Call them first: these are the orders most likely to be refused at the door.',
    cols: [['order_no', 'Order'], ['created_at', 'Placed'], ['customer_name', 'Customer'], ['phone', 'Phone'], ['total', 'Amount'], ['call_stage', 'Stage']],
  },
  {
    key: 'duplicate_calls', title: 'Same call logged twice',
    why: 'Rows in the call sheet with the same order, attempt and date.',
    fix: 'Delete the extra rows in the call sheet. New calls from the dashboard can no longer be logged twice.',
    cols: [['order_no', 'Order'], ['attempt', 'Attempt'], ['call_date', 'Date'], ['times', 'Times'], ['agents', 'By'], ['sheet_rows', 'Call sheet rows']],
  },
  {
    key: 'calls_unknown_order', title: 'Calls with an order ID that doesn’t exist',
    why: 'Usually a typo in the order ID in the call sheet (missing digits, a phone number in the ID column).',
    fix: 'Correct the order ID in the call sheet at the row shown.',
    cols: [['order_no', 'Order ID as typed (cleaned)'], ['call_date', 'Date'], ['customer_name', 'Customer'], ['phone', 'Phone'], ['agent', 'By'], ['action', 'Outcome'], ['sheet_row', 'Call sheet row']],
  },
  {
    key: 'warehouse_unknown_order', title: 'Warehouse rows with an order ID that doesn’t exist',
    why: 'A typo in the warehouse sheet’s ORDER ID column.',
    fix: 'Correct the order ID in the warehouse sheet at the row shown.',
    cols: [['order_no', 'Order ID (cleaned)'], ['status', 'Status'], ['pack_date', 'Pack date'], ['packed_by', 'Packed by'], ['sheet_row', 'Warehouse sheet row']],
  },
  {
    key: 'repeat_customer_same_day', title: 'Same phone, several orders on one day',
    why: 'Often a customer placing the same order twice. Sometimes genuine.',
    fix: 'Call the customer and cancel the extra order if it is a repeat.',
    cols: [['day', 'Day'], ['phone', 'Phone'], ['customer_name', 'Customer'], ['orders', 'Orders'], ['order_nos', 'Order IDs']],
  },
];

export function fmtCell(k: string, v: unknown): string {
  if (v === null || v === undefined || v === '') return '';
  if (/(_at)$/.test(k)) return new Date(String(v)).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: '2-digit', hour: '2-digit', minute: '2-digit' });
  if (k === 'total') return '₹' + Math.round(Number(v)).toLocaleString('en-IN');
  return String(v);
}
