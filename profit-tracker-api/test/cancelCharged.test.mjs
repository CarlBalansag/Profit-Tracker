// Cancelling a purchase asks whether the store charged you. Not charged: the
// order never happened, so stock goes to 0 and it counts nowhere. Charged:
// the rest of the charge comes back as one refund dated today. Either way it
// is one Activity entry that undo reverses exactly.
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

// The fixture: 5 bought at $100 + $40 tax + $20 ship + $10 fees = $520 gross,
// 3 on hand, a sale of 2. Most cases drop the sale so the order can be cancelled.
beforeEach(() => {
  harness.reset();
  harness.db.inventory[0].receiving_status = 'PURCHASED';
  Object.assign(harness.db.sales[0], { workflow_type: 'STANDARD_MARKETPLACE', workflow_status: 'AWAITING_SHIPMENT', restored_qty: 0 });
});

const request = async (method, path, body) => {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
};
const cancel = (body) => request('POST', `/api/inventory/${ids.inventory}/actions/cancel`, body);
const inv = () => harness.db.inventory[0];
const noSales = () => { harness.db.sales = []; };

let nextId = 1;
async function tool(name, args) {
  const response = await fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method: 'tools/call', params: { name, arguments: args } }),
  });
  return (await response.json()).result;
}

describe('cancel a purchase', () => {
  it('requires saying whether you were charged', async () => {
    noSales();
    const res = await cancel({});
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Say whether you were charged');
    expect(inv().cancelled_at).toBeUndefined();
  });

  it('not charged zeroes stock and drops it, in one Activity entry', async () => {
    noSales();
    const logs = harness.db.activityLog.length;
    const res = await cancel({ charged: false });
    expect(res.status).toBe(200);
    expect(inv()).toMatchObject({ cancel_kind: 'not_charged', qty_on_hand: 0 });
    expect(inv().cancelled_at).toBeInstanceOf(Date);
    expect(harness.db.refund).toHaveLength(0);
    expect(harness.db.activityLog.length).toBe(logs + 1);
    expect(res.body.activity_id).toBe(harness.db.activityLog.at(-1).id);
  });

  it('charged records the rest of the charge as one refund', async () => {
    noSales();
    inv().refunded_amount = 20;
    const logs = harness.db.activityLog.length;
    const res = await cancel({ charged: true });
    expect(res.status).toBe(200);
    expect(harness.db.refund).toHaveLength(1);
    expect(Number(harness.db.refund[0].amount)).toBe(500);
    expect(harness.db.refund[0]).toMatchObject({ quantity: 3, note: 'Order cancelled', inventory_id: ids.inventory });
    expect(inv()).toMatchObject({ cancel_kind: 'refunded', qty_on_hand: 0 });
    expect(Number(inv().refunded_amount)).toBe(520);
    expect(harness.db.activityLog.length).toBe(logs + 1);
  });

  it('is refused while a sale still holds units, and changes nothing', async () => {
    const res = await cancel({ charged: false });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('Cancel the sale first');
    expect(inv().cancelled_at).toBeUndefined();
    expect(inv().qty_on_hand).toBe(3);
  });

  // A disputed sale keeps its units out of stock, and a won dispute counts
  // again, so it holds the purchase like any live sale.
  it('is refused while a disputed sale still holds units', async () => {
    Object.assign(harness.db.sales[0], { workflow_status: 'DISPUTED', status: 'DISPUTED' });
    const res = await cancel({ charged: false });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('Cancel the sale first');
    expect(inv().qty_on_hand).toBe(3);
  });

  // The store already gave money back, so it charged you: "not charged" would
  // leave that refund as a credit with no charge.
  it('not charged is refused once the store refunded part of it', async () => {
    noSales();
    inv().refunded_amount = 20;
    const res = await cancel({ charged: false });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/already refunded/);
    expect(inv().cancelled_at).toBeUndefined();
    expect(inv().qty_on_hand).toBe(3);
  });

  it('is refused the second time', async () => {
    noSales();
    expect((await cancel({ charged: false })).status).toBe(200);
    expect((await cancel({ charged: true })).status).toBe(409);
    expect(harness.db.refund).toHaveLength(0);
  });

  it('undo puts everything back', async () => {
    noSales();
    const res = await cancel({ charged: true });
    const undone = await request('POST', `/api/activity/${res.body.activity_id}/undo`);
    expect(undone.status).toBe(200);
    expect(harness.db.refund).toHaveLength(0);
    expect(Number(inv().refunded_amount)).toBe(0);
    expect(inv().refunded_qty).toBe(0);
    expect(inv().qty_on_hand).toBe(3);
    expect(inv().cancelled_at ?? null).toBeNull();
    expect(inv().cancel_kind ?? null).toBeNull();
  });

  it('can be undone and done the other way', async () => {
    noSales();
    const res = await cancel({ charged: true });
    await request('POST', `/api/activity/${res.body.activity_id}/undo`);
    expect((await cancel({ charged: false })).status).toBe(200);
    expect(harness.db.refund).toHaveLength(0);
    expect(inv()).toMatchObject({ cancel_kind: 'not_charged', qty_on_hand: 0 });
  });
});

describe('a cancelled purchase', () => {
  it('cannot be sold', async () => {
    noSales();
    Object.assign(inv(), { cancelled_at: new Date(), cancel_kind: null, status: 'PURCHASED', qty_on_hand: 3 });
    const res = await request('POST', '/api/sales', {
      inventory_id: ids.inventory, platform_id: ids.platform, quantity: 1, unit_price: 150, sale_date: '2026-11-20',
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('This purchase was cancelled');
    expect(inv().qty_on_hand).toBe(3);
  });

  it('takes no refund once cancelled as not charged', async () => {
    noSales();
    expect((await cancel({ charged: false })).status).toBe(200);
    const res = await request('POST', '/api/refunds', { inventory_id: ids.inventory, amount: 10, date: '2026-11-20' });
    expect(res.status).toBe(409);
    expect(harness.db.refund).toHaveLength(0);
  });

  it('cannot have its quantity adjusted back up', async () => {
    noSales();
    Object.assign(inv(), { receiving_status: 'ON_HAND', cancelled_at: new Date(), cancel_kind: 'not_charged', qty_on_hand: 0 });
    const res = await request('POST', `/api/inventory/${ids.inventory}/actions/restore_inventory`, { qty_on_hand: 3 });
    expect(res.status).toBe(409);
    expect(inv().qty_on_hand).toBe(0);
  });
});

describe('the AI void_purchase tool', () => {
  it('treats a void as not charged by default', async () => {
    noSales();
    const result = await tool('void_purchase', { purchase_id: ids.inventory, reason: 'never shipped', confirm: true });
    expect(result.isError).toBeFalsy();
    expect(inv()).toMatchObject({ cancel_kind: 'not_charged', qty_on_hand: 0 });
    expect(harness.db.refund).toHaveLength(0);
  });

  it('records the refund when told it was charged', async () => {
    noSales();
    const result = await tool('void_purchase', { purchase_id: ids.inventory, reason: 'store refunded', charged: true, confirm: true });
    expect(result.isError).toBeFalsy();
    expect(inv().cancel_kind).toBe('refunded');
    expect(harness.db.refund).toHaveLength(1);
    expect(Number(harness.db.refund[0].amount)).toBe(520);
  });
});
