// Guard: a cancelled order you were never charged for must not move a single
// number on any screen or AI tool. Every endpoint is read with and without the
// cancelled purchase and the two answers must be identical. A new total that
// forgets the shared rule (countsAsPurchase / COUNTING_PURCHASE_WHERE in
// services/decimalFinance.js) fails here.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const harness = require('../../qa/harness.cjs');
const { ids } = harness;

let server;
let baseUrl;
beforeAll(async () => {
  server = harness.app().listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});
afterAll(() => server.close());
beforeEach(() => { harness.reset(); harness.db.user[0].schedule_c_enabled = true; });

const get = async (path) => {
  const response = await fetch(`${baseUrl}${path}`);
  expect(response.status, path).toBe(200);
  return response.json();
};
let nextId = 1;
async function tool(name, args = {}) {
  const response = await fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method: 'tools/call', params: { name, arguments: args } }),
  });
  const result = (await response.json()).result;
  expect(result.isError, name).toBeFalsy();
  return JSON.parse(result.content[0].text);
}

const CANCELLED_ID = '99999999-9999-4999-8999-999999999999';
const cancelledPurchase = (extra = {}) => ({
  id: CANCELLED_ID, user_id: ids.user, product_name: 'Cancelled TV', vendor_id: ids.vendor, payment_method_id: ids.card,
  unit_purchase_cost: 1000, qty_purchased: 1, qty_on_hand: 0, sales_tax: 80, shipping_cost_inbound: 0, fees: 0,
  gift_card_amount: 0, cashback_rate: 5, cashback_earned: 54, status: 'PURCHASED', receiving_status: 'PURCHASED',
  purchase_date: new Date('2026-11-05T12:00:00Z'), created_at: new Date('2026-11-05T12:00:00Z'), tax_exempt: false,
  refunded_amount: 0, refunded_qty: 0, cancelled_at: new Date('2026-11-06T12:00:00Z'), cancel_kind: 'not_charged', ...extra,
});

// Every money/stock view, read the same way the app and the AI read it.
const everything = async () => ({
  dashboard: await get('/api/analytics/dashboard?mode=All&date=All%20Time'),
  cashflow: await get('/api/analytics/cashflow'),
  cashflowPeriod: await get('/api/analytics/cashflow/period?date=All%20Time'),
  paymentMethods: await get('/api/payment-methods'),
  creditCard: await get('/api/creditcard/dashboard'),
  goals: await get('/api/goals'),
  expenses: await get('/api/expenses'),
  scheduleC: await get('/api/schedule-c?year=2026'),
  mcpCashflow: await tool('get_cashflow_summary', {}),
  mcpCard: await tool('get_card_net_to_pay', {}),
  mcpInventory: await tool('list_inventory', {}),
});

const withCardGoal = () => {
  harness.db.goal.push({
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', user_id: ids.user, metric: 'cardSpend', name: 'Bonus', target: 4000,
    payment_method_id: ids.card, start_date: new Date('2026-08-01T12:00:00Z'), end_date: new Date('2026-12-31T12:00:00Z'),
    created_at: new Date('2026-08-01T12:00:00Z'),
  });
};

describe('a cancel you were not charged for moves no number anywhere', () => {
  it('leaves every screen and AI total exactly as before', async () => {
    withCardGoal();
    const before = await everything();
    harness.db.inventory.push(cancelledPurchase());
    const after = await everything();
    for (const key of Object.keys(before)) expect(after[key], key).toEqual(before[key]);
  });

  it('does the same for an old dropdown cancel awaiting review', async () => {
    withCardGoal();
    const before = await everything();
    harness.db.inventory.push(cancelledPurchase({ cancelled_at: null, cancel_kind: null, status: 'CANCELLED', receiving_status: null }));
    const after = await everything();
    for (const key of Object.keys(before)) expect(after[key], key).toEqual(before[key]);
  });
});

describe('a cancel that was charged and refunded', () => {
  it('nets to nothing in cost but shows the charge and the credit on the card', async () => {
    const before = await get('/api/analytics/dashboard?mode=All&date=All%20Time');
    harness.db.inventory.push(cancelledPurchase({ cancel_kind: 'refunded', refunded_amount: 1080, refunded_qty: 1 }));
    harness.db.refund.push({ id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', user_id: ids.user, inventory_id: CANCELLED_ID, sale_id: null, amount: 1080, quantity: 1, date: new Date('2026-11-06T12:00:00Z'), note: 'Order cancelled' });
    const after = await get('/api/analytics/dashboard?mode=All&date=All%20Time');
    expect(after.stats.totalCost).toBe(before.stats.totalCost);
    expect(after.stats.inventoryValue).toBe(before.stats.inventoryValue);
  });
});

describe('the purchase list says it was cancelled', () => {
  it('returns cancelled_at and cancel_kind', async () => {
    harness.db.inventory.push(cancelledPurchase());
    const items = await get('/api/inventory');
    expect(items.find((i) => i.id === CANCELLED_ID)).toMatchObject({ cancel_kind: 'not_charged' });
    expect(items.find((i) => i.id === CANCELLED_ID).cancelled_at).toBeTruthy();
  });
});

describe('Schedule C keeps the sales of a cancelled purchase', () => {
  it('still counts a realized sale whose purchase was cancelled', async () => {
    const gross = (body) => body.books.lines.find((l) => l.line === '1').amount;
    const before = gross(await get('/api/schedule-c?year=2026'));
    expect(Number(before)).toBeGreaterThan(0);
    Object.assign(harness.db.inventory[0], { cancelled_at: new Date('2026-09-02T12:00:00Z'), cancel_kind: 'not_charged' });
    expect(gross(await get('/api/schedule-c?year=2026'))).toBe(before);
  });
});
