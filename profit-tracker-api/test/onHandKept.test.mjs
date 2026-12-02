import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const harness = require('../../qa/harness.cjs');
const { nextOnHand } = require('../services/transactionEdit');

let server;
let baseUrl;
beforeAll(async () => {
  server = harness.app().listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});
afterAll(() => server.close());

// Bought 10, sold 4, then the owner counted 5 on the shelf (one unit lost)
// and corrected on hand to 5 instead of 6.
beforeEach(() => {
  harness.reset();
  Object.assign(harness.db.inventory[0], { qty_purchased: 10, qty_on_hand: 5, refunded_qty: 0 });
  Object.assign(harness.db.sales[0], { quantity: 4, refunded_qty: 0, restored_qty: 0 });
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
  return (await response.json()).result;
}

describe('nextOnHand', () => {
  it('moves on hand by the change in purchased and in units held by sales', () => {
    const existing = { qty_purchased: 10, qty_on_hand: 5 };
    expect(nextOnHand(existing, { purchased: 10, heldBefore: 4, heldAfter: 4 })).toBe(5);
    expect(nextOnHand(existing, { purchased: 12, heldBefore: 4, heldAfter: 4 })).toBe(7);
    expect(nextOnHand(existing, { purchased: 10, heldBefore: 4, heldAfter: 5 })).toBe(4);
  });
});

describe('edits keep a manual on-hand correction', () => {
  it('PUT /api/inventory/:id: renaming (with the quantity sent back unchanged) keeps 5', async () => {
    expect((await put('', { product_name: 'Renamed', qty_purchased: 10 })).status).toBe(200);
    expect(inv().qty_on_hand).toBe(5);
  });

  it('PUT /api/inventory/:id: bought 10 -> 12 makes 5 into 7', async () => {
    expect((await put('', { qty_purchased: 12 })).status).toBe(200);
    expect(inv().qty_on_hand).toBe(7);
  });

  it('PUT /api/inventory/:id: on hand sent as it already is is accepted; a different one is refused', async () => {
    expect((await put('', { qty_on_hand: 5 })).status).toBe(200);
    expect(inv().qty_on_hand).toBe(5);
    expect((await put('', { qty_on_hand: 6 })).status).toBe(400);
    expect(inv().qty_on_hand).toBe(5);
  });

  it('PUT /api/inventory/:id: refuses a quantity that would take on hand below zero', async () => {
    inv().qty_on_hand = 0;
    const res = await put('', { qty_purchased: 9 });
    expect(res.status).toBe(400);
    expect(inv()).toMatchObject({ qty_purchased: 10, qty_on_hand: 0 });
  });

  it('transaction edit: renaming keeps 5', async () => {
    expect((await put('/transaction', { inventory: { product_name: 'Renamed', qty_purchased: 10 }, sales: [] })).status).toBe(200);
    expect(inv().qty_on_hand).toBe(5);
  });

  it('transaction edit: bought 10 -> 12 makes 5 into 7', async () => {
    expect((await put('/transaction', { inventory: { qty_purchased: 12 }, sales: [] })).status).toBe(200);
    expect(inv().qty_on_hand).toBe(7);
  });

  it('transaction edit: raising the sale from 4 to 5 makes 5 into 4', async () => {
    const res = await put('/transaction', { inventory: {}, sales: [{ id: harness.ids.sale, quantity: 5 }] });
    expect(res.status).toBe(200);
    expect(inv().qty_on_hand).toBe(4);
  });

  it('transaction edit: refuses an edit that would take on hand below zero', async () => {
    inv().qty_on_hand = 0;
    const res = await put('/transaction', { inventory: { qty_purchased: 9 }, sales: [] });
    expect(res.status).toBe(400);
    expect(inv()).toMatchObject({ qty_purchased: 10, qty_on_hand: 0 });
  });

  it('MCP update_purchase: bought 10 -> 12 makes 5 into 7', async () => {
    const result = await callTool('update_purchase', { purchase_id: harness.ids.inventory, qty: 12 });
    expect(result.isError).toBeFalsy();
    expect(inv().qty_on_hand).toBe(7);
  });

  it('MCP update_purchase: refuses a quantity below the units sales still hold, even after a count found extra', async () => {
    inv().qty_on_hand = 8; // counted 2 more than expected
    const result = await callTool('update_purchase', { purchase_id: harness.ids.inventory, qty: 3 });
    expect(result.isError).toBe(true);
    expect(inv()).toMatchObject({ qty_purchased: 10, qty_on_hand: 8 });
  });
});
