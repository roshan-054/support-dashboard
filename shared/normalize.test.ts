import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normOrderNo, parseDate, parseTimestamp, paymentType, mapOrders, mapCalls, mapWarehouse, sheetDate, personName } from './normalize.ts';

test('order numbers', () => {
  assert.equal(normOrderNo('#OD-10551'), '#OD-10551');
  assert.equal(normOrderNo('##OD-5073'), '#OD-5073');
  assert.equal(normOrderNo('#OD- 2776'), '#OD-2776');
  assert.equal(normOrderNo('6245'), '#6245'); // old numbering stays separate
  assert.equal(normOrderNo('9876543210'), null); // phone number typed by mistake
  assert.equal(normOrderNo(''), null);
});

test('dates in all the sheet formats', () => {
  assert.equal(parseDate('2-Jan-26'), '2026-01-02');
  assert.equal(parseDate('16-Sep-2026'), '2026-09-16');
  assert.equal(parseDate('5-Jul-2062'), '2026-07-05');
  assert.equal(parseDate('2026-12-01T18:30:00.000Z'), '2026-12-02'); // midnight IST from Apps Script
  assert.equal(parseDate('02/12/2026'), '2026-12-02');
  assert.equal(parseDate('nonsense'), null);
  assert.equal(parseTimestamp('2026-11-26 10:00:00 +0530'), '2026-11-26T04:30:00.000Z');
  assert.equal(sheetDate('2026-12-02'), '02-Dec-26');
});

test('payment type and names', () => {
  assert.equal(paymentType('Cash on Delivery (COD)', 'pending'), 'COD');
  assert.equal(paymentType('Razorpay Secure (UPI, Cards, Wallets, NetBanking)', 'paid'), 'Prepaid');
  assert.equal(paymentType('', 'pending'), 'COD');
  assert.equal(personName('shivanshh'), 'Shivansh');
  assert.equal(personName('Vineet Tiwari'), 'Vineet');
});

test('orders group line items', () => {
  const { orders, items } = mapOrders([
    { _row: 2, Name: '#OD-1', 'Financial Status': 'pending', 'Created at': '2026-12-01T05:00:00.000Z', 'Lineitem name': 'Kumkum', 'Lineitem quantity': 2, 'Payment Method': 'Cash on Delivery (COD)', Total: '499.00' },
    { _row: 3, Name: '#OD-1', 'Lineitem name': 'Janeu', 'Lineitem quantity': 1 },
    { _row: 4, Name: '#OD-2', 'Financial Status': 'paid', 'Created at': '2026-12-01 11:00:00 +0530', 'Lineitem name': 'Itra', 'Payment Method': 'Razorpay' },
  ]);
  assert.equal(orders.length, 2);
  assert.equal(orders[0].payment_type, 'COD');
  assert.equal(orders[0].total, 499);
  assert.equal(items.filter((i) => i.order_no === '#OD-1').length, 2);
});

test('calls and warehouse rows', () => {
  const [c] = mapCalls([{ _row: 9, 'Order Id': '#OD-10551', Calling_Date: '02-Dec-26', 'Call Attempts': 'Call Attempt 3', 'Call Done by': 'bhoomi', 'Action on Order': 'processed' }]);
  assert.deepEqual([c.order_no, c.call_date, c.attempt, c.agent, c.action], ['#OD-10551', '2026-12-02', 3, 'Bhoomi', 'Processed']);
  const w = mapWarehouse([
    { _row: 2, F: '2-Jan-26', 'ORDER ID': '6245', 'CS_Order Action_Status': 'Kumkum', 'Order Process Status': 'OK', 'Packed By': 'Vineet', 'Logistic Partner': 'Shiprocket' },
    { _row: 3, F: '2-Jan-26', 'ORDER ID': '', 'CS_Order Action_Status': 'Tulsi Mala' },
    { _row: 4, F: '', 'ORDER ID': '#OD-10570', 'Processed Date': '3-Dec-2026' },
    { _row: 5, 'ORDER ID': '#OD-10571', 'Order Process Status': 'ISSUE', Remark: 'Drop Pincode is not serviceable', 'Packed By': 'Rahul' },
    { _row: 6, 'ORDER ID': '#OD-10572', 'CS_Order Action_Status': 'CANCEL', 'Order Process Status': 'OK', 'Packed By': 'Rahul' },
  ]);
  assert.deepEqual(w.map((x) => [x.order_no, x.status]), [['#6245', 'Packed'], ['#OD-10570', 'Pending'], ['#OD-10571', 'On Hold'], ['#OD-10572', 'Cancelled']]);
  assert.equal(w[0].pack_date, '2026-01-02');
  assert.equal(w[2].issue_reason, 'Pincode not serviceable');
});
