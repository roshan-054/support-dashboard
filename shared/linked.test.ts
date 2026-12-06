import { test } from 'node:test';
import assert from 'node:assert/strict';
import { derive, guessMapping, cleanEntry, parseChoices, label } from './linked.ts';
import { normPhone, customerName, mapCalls } from './normalize.ts';

test('phone numbers', () => {
  assert.equal(normPhone('+91 98765 43210'), '9876543210');
  assert.equal(normPhone('919876543210'), '9876543210');
  assert.equal(normPhone('098765-43210'), '9876543210');
  assert.equal(normPhone('98765 43210'), '9876543210');
  assert.equal(normPhone(''), null);
});

test('customer names', () => {
  assert.equal(customerName('  RAHUL   kumar '), 'Rahul Kumar');
  assert.equal(customerName('RAHUL KUMAR'), 'Rahul Kumar');
  assert.equal(customerName('priya sharma'), 'Priya Sharma');
  assert.equal(customerName('McDonald'), 'McDonald');
});

test('call sheet phones are cleaned', () => {
  const [c] = mapCalls([{ _row: 3, 'Order Id': 'OD- 5073', 'Mobile No.': '+91 98765 43210', 'Customer Name': 'ANITA' }]);
  assert.equal(c.order_no, '#OD-5073');
  assert.equal(c.phone, '9876543210');
  assert.equal(c.customer_name, 'Anita');
});

test('guess mapping from headers', () => {
  const m = guessMapping(['S.NO', 'Calling_Date', 'Order Id', 'Customer Name', 'Mobile No.', 'Reason to call', 'Action on Order', 'Last updated']);
  assert.deepEqual(m, {
    order_no: 'Order Id', phone: 'Mobile No.', person: 'Customer Name', date: 'Calling_Date',
    status: 'Action on Order', category: 'Reason to call',
  });
});

test('derive cleans mapped columns and builds the duplicate key', () => {
  const m = { order_no: 'Order', phone: 'Phone', date: 'Date', amount: 'Amt', status: 'Status' };
  const d = derive({ Order: 'od 5073', Phone: '+91 98765 43210', Date: '2-Jan-26', Amt: '₹1,299', Status: 'CANCEL' }, m, 'order_phone');
  assert.equal(d.order_no, '#OD-5073');
  assert.equal(d.phone, '9876543210');
  assert.equal(d.row_date, '2026-01-02');
  assert.equal(d.amount, 1299);
  assert.equal(d.status, 'Cancel');
  assert.equal(d.dup_key, '#OD-5073|9876543210');
  assert.equal(derive({ Order: '' }, m, 'order_no').dup_key, null);
  assert.equal(derive({ Order: '5073' }, m, 'none').dup_key, null);
});

test('entry form values are cleaned', () => {
  const m = { order_no: 'Order', phone: 'Phone', status: 'Status' };
  assert.equal(cleanEntry('Order', ' OD-77 ', m), '#OD-77');
  assert.equal(cleanEntry('Phone', '+91 98765 43210', m), '9876543210');
  assert.equal(cleanEntry('Status', 'processed', m), 'Processed');
  assert.equal(cleanEntry('Notes', '  hello  there ', m), 'hello there');
  assert.deepEqual(parseChoices('Yes, No\nYes\n Maybe '), ['Yes', 'No', 'Maybe']);
  assert.equal(label('Under Review'), 'Under Review');
});
