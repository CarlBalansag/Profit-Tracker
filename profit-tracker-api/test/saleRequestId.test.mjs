// Record Sale sends a request_id with every sale: the same sale sent again (a
// double tap, a retry after a lost reply) saves once, takes its stock once and
// gets the first answer back. Two at once against real Postgres are in
// clientRequestPostgres.test.mjs.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const harness = require('../../qa/harness.cjs');
const { ids } = harness;
const db = new Proxy({}, { get: (_t, key) => harness.db[key] });

let server;
let baseUrl;
beforeAll(async () => {
  server = harness.app().listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});
afterAll(() => server.close());

const SECOND = '99999999-9999-4999-8999-000000000002';
beforeEach(() => {
  harness.reset();
  db.inventory.push({ ...db.inventory[0], id: SECOND, product_name: 'QA Second Item', unit_purchase_cost: 40, qty_purchased: 2, qty_on_hand: 2, sales_tax: 0, shipping_cost_inbound: 0, fees: 0, gift_card_amount: 0, cashback_earned: 0 });
});

const post = async (path, body) => {
  const response = await fetch(`${baseUrl}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: response.status, body: await response.json() };
};
const sale = (inventory_id, over = {}) => ({ inventory_id, platform_id: ids.platform, sale_date: '2026-12-15', quantity: 1, unit_price: '100.00', commission_fee: 12, ...over });
const stock = (id) => db.inventory.find((i) => i.id === id).qty_on_hand;
const salesOf = (id) => db.sales.filter((s) => s.inventory_id === id);

const R1 = '5a1e5a1e-0000-4000-8000-000000000001';
const R2 = '5a1e5a1e-0000-4000-8000-000000000002';

describe('POST /api/sales with a request_id', () => {
  it('the same sale sent twice saves once, takes its stock once and answers the same', async () => {
    const before = { sales: salesOf(ids.inventory).length, log: db.activityLog.length, stock: stock(ids.inventory) };
    const first = await post('/api/sales', sale(ids.inventory, { request_id: R1 }));
    const second = await post('/api/sales', sale(ids.inventory, { request_id: R1 }));
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.body).toEqual(first.body);
    expect(salesOf(ids.inventory).length - before.sales).toBe(1);
    expect(stock(ids.inventory)).toBe(before.stock - 1);
    expect(db.activityLog.length - before.log).toBe(1);
  });

  it('without a request_id, or with a new one, each sale saves', async () => {
    const before = salesOf(ids.inventory).length;
    await post('/api/sales', sale(ids.inventory));
    await post('/api/sales', sale(ids.inventory));
    await post('/api/sales', sale(ids.inventory, { request_id: R1 }));
    expect(salesOf(ids.inventory).length - before).toBe(3);
  });

  it('a sale that failed keeps its request_id free for the retry', async () => {
    const before = salesOf(ids.inventory).length;
    const tooMany = await post('/api/sales', sale(ids.inventory, { quantity: 50, request_id: R1 }));
    expect(tooMany.status).toBe(400);
    const retry = await post('/api/sales', sale(ids.inventory, { request_id: R1 }));
    expect(retry.status).toBe(200);
    expect(salesOf(ids.inventory).length - before).toBe(1);
  });

  it('refuses a request_id that is not a UUID, or one already used to save something else', async () => {
    const before = salesOf(ids.inventory).length;
    expect((await post('/api/sales', sale(ids.inventory, { request_id: 'twice' }))).status).toBe(400);
    db.clientRequest.push({ id: 'cr-1', user_id: ids.user, request_id: R2, kind: 'inventory', result: { id: 'a purchase' }, created_at: new Date() });
    const reused = await post('/api/sales', sale(ids.inventory, { request_id: R2 }));
    expect(reused.status).toBe(409);
    expect(salesOf(ids.inventory).length).toBe(before);
  });
});

describe('POST /api/sales/batch with a request_id', () => {
  const items = () => [sale(ids.inventory, { quantity: 2 }), sale(SECOND)];

  it('the same sale of several items sent twice saves one group and answers the same', async () => {
    const first = await post('/api/sales/batch', { items: items(), request_id: R1 });
    const second = await post('/api/sales/batch', { items: items(), request_id: R1 });
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.body).toEqual(first.body);
    expect(db.sales.filter((s) => s.sale_group_id).length).toBe(2);
    expect([stock(ids.inventory), stock(SECOND)]).toEqual([1, 1]);
  });

  it('refuses a request_id that is not a UUID and saves nothing', async () => {
    const res = await post('/api/sales/batch', { items: items(), request_id: 'twice' });
    expect(res.status).toBe(400);
    expect(db.sales.filter((s) => s.sale_group_id).length).toBe(0);
    expect([stock(ids.inventory), stock(SECOND)]).toEqual([3, 2]);
  });
});
