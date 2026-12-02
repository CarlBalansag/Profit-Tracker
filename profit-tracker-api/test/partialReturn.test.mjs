// Mark Return Received with fewer units than the sale holds: the buyer kept
// the rest, so the sale stays a sale for those, the returned units go back in
// stock, and the money given back is a buyer refund. One Activity entry.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import * as shared from '../../shared/finance.mjs';

const require = createRequire(import.meta.url);
const harness = require('../../qa/harness.cjs');
const { ids } = harness;
const api = require('../services/decimalFinance');

let server;
let baseUrl;
beforeAll(async () => {
  server = harness.app().listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});
afterAll(() => server.close());

// Sale of 2 @ $150, $15 fee, $12 label; 3 more on hand. The buyer asked to return.
beforeEach(() => {
  harness.reset();
  harness.db.inventory[0].receiving_status = 'ON_HAND';
  Object.assign(harness.db.sales[0], {
    workflow_type: 'STANDARD_MARKETPLACE', workflow_status: 'RETURN_IN_PROGRESS', status: 'PAID', restored_qty: 0,
    paid_at: new Date('2026-09-05T12:00:00Z'), paid_amount: 273,
  });
});

const request = async (method, path, body) => {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
};
const returned = (body) => request('POST', `/api/sales/${ids.sale}/actions/mark_returned`, body);
const sale = () => harness.db.sales[0];
const inv = () => harness.db.inventory[0];
const revenue = async () => (await request('GET', '/api/analytics/dashboard?mode=All&date=All%20Time')).body.stats.totalRevenue;

describe('Mark Return Received', () => {
  it('a full return works as before', async () => {
    const res = await returned({ quantity: 2 });
    expect(res.status).toBe(200);
    expect(sale()).toMatchObject({ workflow_status: 'RETURNED', status: 'RETURNED', restored_qty: 2 });
    expect(inv().qty_on_hand).toBe(5);
    expect(harness.db.refund).toHaveLength(0);
  });

  it('a full return refuses a refund amount (the sale already counts nowhere)', async () => {
    const res = await returned({ quantity: 2, refund_amount: '300' });
    expect(res.status).toBe(400);
    expect(sale().workflow_status).toBe('RETURN_IN_PROGRESS');
    expect(inv().qty_on_hand).toBe(3);
  });

  it('1 of 2 back keeps the sale for the unit the buyer kept', async () => {
    const before = await revenue();
    const logs = harness.db.activityLog.length;
    const res = await returned({ quantity: 1, refund_amount: '150' });
    expect(res.status).toBe(200);
    expect(sale()).toMatchObject({ workflow_status: 'RETURN_IN_PROGRESS', status: 'PAID', restored_qty: 1 });
    expect(sale().returned_at ?? null).toBeNull();
    expect(Number(sale().refunded_amount)).toBe(150);
    expect(inv().qty_on_hand).toBe(4);
    expect(harness.db.refund).toHaveLength(1);
    expect(harness.db.refund[0]).toMatchObject({ sale_id: ids.sale, quantity: 0 });
    expect(Number(harness.db.refund[0].amount)).toBe(150);
    expect(harness.db.activityLog.length).toBe(logs + 1);
    expect(api.isRealizedSale(sale())).toBe(true);
    expect(await revenue()).toBeCloseTo(before - 150, 2);
  });

  it('costs only the unit the buyer kept, in both money modules', () => {
    const kept = { ...sale(), restored_qty: 1, refunded_amount: 150 };
    expect(api.saleEconomics(inv(), kept).cost.toNumber()).toBeCloseTo(api.allocatedCost(inv(), 1).toNumber(), 2);
    expect(shared.saleEconomics(inv(), kept).cost).toBeCloseTo(shared.allocatedCost(inv(), 1), 2);
    expect(api.saleEconomics(inv(), kept).revenue.toNumber()).toBe(123);
    expect(shared.saleEconomics(inv(), kept).revenue).toBe(123);
  });

  it('0 back with money refunded keeps all stock out and records the refund', async () => {
    const res = await returned({ quantity: 0, refund_amount: '60' });
    expect(res.status).toBe(200);
    expect(inv().qty_on_hand).toBe(3);
    expect(sale().restored_qty).toBe(0);
    expect(Number(harness.db.refund[0].amount)).toBe(60);
    expect(api.isRealizedSale(sale())).toBe(true);
  });

  it('refuses a refund above what the sale took in, and changes nothing', async () => {
    const res = await returned({ quantity: 1, refund_amount: '301' });
    expect(res.status).toBe(400);
    expect(sale().restored_qty).toBe(0);
    expect(inv().qty_on_hand).toBe(3);
    expect(harness.db.refund).toHaveLength(0);
  });

  it('one undo puts the partial return back', async () => {
    const res = await returned({ quantity: 1, refund_amount: '150' });
    const undone = await request('POST', `/api/activity/${res.body.activity_id}/undo`);
    expect(undone.status).toBe(200);
    expect(sale().restored_qty).toBe(0);
    expect(Number(sale().refunded_amount)).toBe(0);
    expect(inv().qty_on_hand).toBe(3);
    expect(harness.db.refund).toHaveLength(0);
  });

  // Every screen counts the unit that came back as stock, not as sold.
  it('counts only the kept unit as sold everywhere', async () => {
    expect((await returned({ quantity: 1, refund_amount: '150' })).status).toBe(200);
    const stats = (await request('GET', '/api/analytics/dashboard?mode=All&date=All%20Time')).body.stats;
    expect(stats.unitsSold).toBe(1);
    expect(api.heldSaleQuantity(sale())).toBe(1);
  });

  it('Schedule C does not flag a partial return as a problem', async () => {
    expect((await returned({ quantity: 1, refund_amount: '150' })).status).toBe(200);
    const { scheduleCBooks } = require('../services/scheduleCBooks');
    const books = scheduleCBooks({ inventories: [{ ...inv(), sales: [sale()] }], year: 2026, worksheet: {}, records: [] });
    expect(JSON.stringify(books)).toMatch(/"salesWithRestoredUnits":0/);
  });

  // The rest coming back later makes the sale count nowhere, so the refund
  // given on the first part must leave the totals with it, not count twice.
  it('a later full return leaves the earlier buyer refund out of Cash Flow', async () => {
    expect((await returned({ quantity: 1, refund_amount: '100' })).status).toBe(200);
    expect((await returned({ quantity: 1 })).status).toBe(200);
    expect(sale().workflow_status).toBe('RETURNED');
    const flow = (await request('GET', '/api/analytics/cashflow')).body;
    const out = (flow.monthly || []).reduce((n, m) => n + Number(m.buyerRefunds || 0), 0);
    expect(out).toBe(0);
  });

  it('the kept sale can be moved back to Paid afterwards', async () => {
    await returned({ quantity: 1, refund_amount: '150' });
    const res = await request('POST', `/api/sales/${ids.sale}/actions/correct_status`, { workflow_status: 'PAID' });
    expect(res.status).toBe(200);
    expect(sale().workflow_status).toBe('PAID');
  });
});
