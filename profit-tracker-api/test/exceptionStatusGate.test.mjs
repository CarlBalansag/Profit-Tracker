// Cancelled, Returned and Disputed change money and stock, so a sale only gets
// them through Cancel Sale, Mark Return Received or Report Dispute, never by
// picking a status. Moving a sale out of one (a won dispute) makes it count
// again. A purchase can't be set to one by an edit either.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const harness = require('../../qa/harness.cjs');
const { ids } = harness;
const { isRealizedSale } = require('../services/decimalFinance');
const { EXCEPTION_ACTION_FOR } = require('../services/statusTransitions');

let server;
let baseUrl;
beforeAll(async () => {
  server = harness.app().listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});
afterAll(() => server.close());
beforeEach(() => {
  harness.reset();
  harness.db.inventory[0].receiving_status = 'ON_HAND';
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
const sale = () => harness.db.sales[0];
const inv = () => harness.db.inventory[0];
const correct = (workflow_status) => request('POST', `/api/sales/${ids.sale}/actions/correct_status`, { workflow_status });

let nextId = 1;
async function tool(name, args) {
  const response = await fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method: 'tools/call', params: { name, arguments: args } }),
  });
  return (await response.json()).result;
}

describe('sale exception statuses', () => {
  it('names the action for each', () => {
    expect(EXCEPTION_ACTION_FOR).toEqual({ CANCELLED: 'cancel_sale', RETURNED: 'mark_returned', DISPUTED: 'report_dispute' });
  });

  it.each([
    ['CANCELLED', 'Use "Cancel Sale" to mark a sale cancelled'],
    ['RETURNED', 'Use "Mark Return Received" to mark a sale returned'],
    ['DISPUTED', 'Use "Report Dispute" to mark a sale disputed'],
  ])('Correct Workflow Step refuses %s', async (status, message) => {
    const res = await correct(status);
    expect(res.status).toBe(400);
    expect(res.body.error).toBe(message);
    expect(sale()).toMatchObject({ workflow_status: 'AWAITING_SHIPMENT', status: 'SOLD' });
  });

  it('the transaction editor refuses a sale status of CANCELLED and leaves stock alone', async () => {
    const before = inv().qty_on_hand;
    const res = await request('PUT', `/api/inventory/${ids.inventory}/transaction`, {
      inventory: {}, sales: [{ id: ids.sale, status: 'CANCELLED' }],
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Use "Cancel Sale" to mark a sale cancelled');
    expect(sale().status).toBe('SOLD');
    expect(inv().qty_on_hand).toBe(before);
  });

  it('a sale edit refuses a status of DISPUTED', async () => {
    const res = await request('PUT', `/api/sales/${ids.sale}`, { status: 'DISPUTED' });
    expect(res.status).toBe(400);
    expect(sale().status).toBe('SOLD');
  });

  it('the AI update_shipment tool refuses RETURNED', async () => {
    const result = await tool('update_shipment', { item_id: ids.sale, status: 'RETURNED' });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('Mark Return Received');
    expect(sale().workflow_status).toBe('AWAITING_SHIPMENT');
  });

  it('a won dispute counts again once corrected back to Paid', async () => {
    Object.assign(sale(), { workflow_status: 'DISPUTED', status: 'DISPUTED', paid_at: new Date('2026-09-05T12:00:00Z'), paid_amount: 250 });
    const before = (await request('GET', '/api/analytics/dashboard?mode=All&date=All%20Time')).body.stats;
    const res = await correct('PAID');
    expect(res.status).toBe(200);
    expect(sale().status).toBe('PAID');
    expect(isRealizedSale(sale())).toBe(true);
    const after = (await request('GET', '/api/analytics/dashboard?mode=All&date=All%20Time')).body.stats;
    expect(after.totalRevenue).toBeGreaterThan(before.totalRevenue);
  });

  it('an edit that moves a sale out of Cancelled resets the old status too', async () => {
    Object.assign(sale(), { workflow_status: 'CANCELLED', status: 'CANCELLED', restored_qty: 0 });
    const res = await request('PUT', `/api/inventory/${ids.inventory}/transaction`, {
      inventory: {}, sales: [{ id: ids.sale, workflow_status: 'OUTBOUND' }],
    });
    expect(res.status).toBe(200);
    expect(sale()).toMatchObject({ workflow_status: 'OUTBOUND', status: 'SHIPPED_OUT' });
  });
});

describe('purchase status edits', () => {
  it('refuses a new CANCELLED status', async () => {
    const res = await request('PUT', `/api/inventory/${ids.inventory}`, { status: 'CANCELLED' });
    expect(res.status).toBe(400);
    expect(inv().status).toBe('PURCHASED');
  });

  it('refuses it in the transaction editor too', async () => {
    const res = await request('PUT', `/api/inventory/${ids.inventory}/transaction`, { inventory: { status: 'RETURNED' }, sales: [] });
    expect(res.status).toBe(400);
    expect(inv().status).toBe('PURCHASED');
  });

  it('still lets an old row that already says CANCELLED be edited', async () => {
    inv().status = 'CANCELLED';
    const res = await request('PUT', `/api/inventory/${ids.inventory}`, { product_name: 'Renamed', status: 'CANCELLED' });
    expect(res.status).toBe(200);
    expect(inv().product_name).toBe('Renamed');
  });
});
