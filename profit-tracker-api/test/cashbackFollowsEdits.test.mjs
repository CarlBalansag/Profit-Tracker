import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const harness = require('../../qa/harness.cjs');
const { recomputeCashbackEarned } = require('../services/decimalFinance');

let server;
let baseUrl;
beforeAll(async () => {
  server = harness.app().listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});
afterAll(() => server.close());

// One $100 unit at a saved 5% rate: $5 cashback. No sales, no extras.
beforeEach(() => {
  harness.reset();
  harness.db.sales.length = 0;
  Object.assign(harness.db.inventory[0], {
    unit_purchase_cost: 100, qty_purchased: 1, qty_on_hand: 1,
    sales_tax: 0, shipping_cost_inbound: 0, fees: 0, gift_card_amount: 0,
    cashback_rate: 5, cashback_earned: 5,
  });
});

const inv = () => harness.db.inventory[0];
const put = async (path, body) => {
  const response = await fetch(`${baseUrl}/api/inventory/${harness.ids.inventory}${path}`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
};
let nextId = 1;
async function callTool(name, args) {
  const response = await fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method: 'tools/call', params: { name, arguments: args } }),
  });
  const payload = await response.json();
  return payload.result;
}

describe('recomputeCashbackEarned', () => {
  const base = { unit_purchase_cost: 100, qty_purchased: 1, sales_tax: 0, shipping_cost_inbound: 0, fees: 0, gift_card_amount: 0, cashback_rate: 5 };
  it('follows quantity, cost, tax, shipping, fees, gift card and rate', () => {
    expect(recomputeCashbackEarned(base, { ...base, qty_purchased: 3 })).toBe(15);
    expect(recomputeCashbackEarned(base, { ...base, sales_tax: 8, shipping_cost_inbound: 2, fees: 1, gift_card_amount: 11 })).toBe(5);
    expect(recomputeCashbackEarned(base, { ...base, cashback_rate: 2.5 })).toBe(2.5);
    expect(recomputeCashbackEarned(base, { ...base, unit_purchase_cost: 33.33, qty_purchased: 3 })).toBe(5);
  });
  it('writes nothing when no rate is saved or nothing relevant changed', () => {
    expect(recomputeCashbackEarned({ ...base, cashback_rate: null }, { ...base, cashback_rate: null, qty_purchased: 3 })).toBeUndefined();
    expect(recomputeCashbackEarned(base, { ...base, product_name: 'x' })).toBeUndefined();
  });
  it('never goes negative', () => {
    expect(recomputeCashbackEarned(base, { ...base, gift_card_amount: 500 })).toBe(0);
  });
});

describe('cashback follows cost and quantity edits', () => {
  it('PUT /api/inventory/:id: qty 1 -> 3 makes $5 into $15', async () => {
    expect((await put('', { qty_purchased: 3 })).status).toBe(200);
    expect(Number(inv().cashback_earned)).toBe(15);
  });

  it('PUT /api/inventory/:id: cost $1,000 -> $100 makes $50 into $5', async () => {
    Object.assign(inv(), { unit_purchase_cost: 1000, cashback_earned: 50 });
    expect((await put('', { unit_purchase_cost: '100' })).status).toBe(200);
    expect(Number(inv().cashback_earned)).toBe(5);
  });

  it('transaction edit: qty 1 -> 3 makes $5 into $15', async () => {
    expect((await put('/transaction', { inventory: { qty_purchased: 3 }, sales: [] })).status).toBe(200);
    expect(Number(inv().cashback_earned)).toBe(15);
  });

  it('transaction edit: the detail window sending back the unchanged stored cashback still recomputes', async () => {
    const res = await put('/transaction', { inventory: { qty_purchased: 3, cashback_rate: 5, cashback_earned: 5 }, sales: [] });
    expect(res.status).toBe(200);
    expect(Number(inv().cashback_earned)).toBe(15);
  });

  it('MCP update_purchase: qty 1 -> 3 makes $5 into $15', async () => {
    const result = await callTool('update_purchase', { purchase_id: harness.ids.inventory, qty: 3 });
    expect(result.isError).toBeFalsy();
    expect(Number(inv().cashback_earned)).toBe(15);
  });

  it('MCP update_purchase: cost $1,000 -> $100 makes $50 into $5', async () => {
    Object.assign(inv(), { unit_purchase_cost: 1000, cashback_earned: 50 });
    const result = await callTool('update_purchase', { purchase_id: harness.ids.inventory, unit_cost: 100 });
    expect(result.isError).toBeFalsy();
    expect(Number(inv().cashback_earned)).toBe(5);
  });

  it('a request that sends its own cashback amount wins', async () => {
    expect((await put('', { qty_purchased: 3, cashback_earned: '7' })).status).toBe(200);
    expect(Number(inv().cashback_earned)).toBe(7);
    expect((await put('/transaction', { inventory: { qty_purchased: 4, cashback_earned: 9 }, sales: [] })).status).toBe(200);
    expect(Number(inv().cashback_earned)).toBe(9);
  });

  it('a purchase with no saved rate keeps its dynamic cashback untouched', async () => {
    Object.assign(inv(), { cashback_rate: null, cashback_earned: 10.4 });
    expect((await put('', { qty_purchased: 3 })).status).toBe(200);
    expect((await put('/transaction', { inventory: { qty_purchased: 4 }, sales: [] })).status).toBe(200);
    await callTool('update_purchase', { purchase_id: harness.ids.inventory, qty: 5 });
    expect(inv().cashback_rate).toBeNull();
    expect(Number(inv().cashback_earned)).toBe(10.4);
  });
});
