// Several items sold together: POST /api/sales/batch saves them as one sale
// group (all or nothing, one Undo); tracking added to one goes on the group,
// and Completed pays the whole group.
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
  // A second purchase in stock to sell alongside the fixture one.
  db.inventory.push({ ...db.inventory[0], id: SECOND, product_name: 'QA Second Item', unit_purchase_cost: 40, qty_purchased: 2, qty_on_hand: 2, sales_tax: 0, shipping_cost_inbound: 0, fees: 0, gift_card_amount: 0, cashback_earned: 0 });
});

const post = async (path, body) => {
  const response = await fetch(`${baseUrl}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: response.status, body: await response.json() };
};
const shared = { platform_id: ids.platform, sale_date: '2026-11-29' };
const line = (inventory_id, over = {}) => ({ ...shared, inventory_id, quantity: 1, unit_price: '100.00', commission_fee: 12, sale_shipping: 5, ...over });
const stock = (id) => db.inventory.find((i) => i.id === id).qty_on_hand;
const groupSales = (gid) => db.sales.filter((s) => s.sale_group_id === gid);

describe('POST /api/sales/batch', () => {
  it('saves every item as its own sale in one group, takes each one’s stock, and logs one change', async () => {
    const before = db.activityLog.length;
    const res = await post('/api/sales/batch', { items: [line(ids.inventory, { quantity: 2, unit_price: '150.00' }), line(SECOND, { unit_price: '60.00', commission_fee: 3 })] });
    expect(res.status).toBe(200);
    expect(res.body.sale_group_id).toBeTruthy();
    const made = groupSales(res.body.sale_group_id);
    expect(made.map((s) => [s.inventory_id, s.quantity, Number(s.unit_price), Number(s.commission_fee)])).toEqual([[ids.inventory, 2, 150, 12], [SECOND, 1, 60, 3]]);
    expect(made.every((s) => s.platform_id === ids.platform && s.workflow_status)).toBe(true);
    expect([stock(ids.inventory), stock(SECOND)]).toEqual([1, 1]);
    expect(db.activityLog.length - before).toBe(1);
    expect(res.body.activity_id).toBeTruthy();
  });

  it('one Undo removes every sale in the group and puts all their stock back', async () => {
    const { body } = await post('/api/sales/batch', { items: [line(ids.inventory, { quantity: 2 }), line(SECOND)] });
    expect([stock(ids.inventory), stock(SECOND)]).toEqual([1, 1]);
    const undo = await post(`/api/activity/${body.activity_id}/undo`, {});
    expect(undo.status).toBe(200);
    expect(groupSales(body.sale_group_id)).toHaveLength(0);
    expect([stock(ids.inventory), stock(SECOND)]).toEqual([3, 2]);
  });

  it('all or nothing: one item without enough stock saves none and takes no stock', async () => {
    const res = await post('/api/sales/batch', { items: [line(ids.inventory), line(SECOND, { quantity: 5 })] });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/Insufficient quantity/);
    expect(db.sales.filter((s) => s.sale_group_id).length).toBe(0);
    expect([stock(ids.inventory), stock(SECOND)]).toEqual([3, 2]);
  });

  it('refuses items that don’t share the buyer, platform and dates, the same item twice, a single item, and another user’s stock', async () => {
    expect((await post('/api/sales/batch', { items: [line(ids.inventory), line(SECOND, { sale_date: '2026-11-28' })] })).status).toBe(400);
    expect((await post('/api/sales/batch', { items: [line(ids.inventory), line(ids.inventory)] })).status).toBe(400);
    expect((await post('/api/sales/batch', { items: [line(ids.inventory)] })).status).toBe(400);
    const foreign = '99999999-9999-4999-8999-000000000003';
    db.inventory.push({ ...db.inventory[0], id: foreign, user_id: ids.other });
    expect((await post('/api/sales/batch', { items: [line(ids.inventory), line(foreign)] })).status).toBe(404);
    expect((await post('/api/sales/batch', { items: [line(ids.inventory, { platform_id: ids.foreign }), line(SECOND, { platform_id: ids.foreign })] })).status).toBe(404);
    expect(db.sales.filter((s) => s.sale_group_id).length).toBe(0);
    expect([stock(ids.inventory), stock(SECOND)]).toEqual([3, 2]);
  });

  it('tracking added to one item goes on the others still waiting to ship', async () => {
    const { body } = await post('/api/sales/batch', { items: [line(ids.inventory), line(SECOND)] });
    const [first, second] = groupSales(body.sale_group_id);
    expect(first.workflow_status).toBe('AWAITING_SHIPMENT');
    const res = await post(`/api/sales/${first.id}/actions/add_outbound_tracking`, { tracking_number: '1Z999AA10123456784' });
    expect(res.status).toBe(200);
    expect(res.body.group_count).toBe(2);
    expect([first, second].map((s) => [s.workflow_status, s.tracking_number])).toEqual([
      ['OUTBOUND', '1Z999AA10123456784'], ['OUTBOUND', '1Z999AA10123456784'],
    ]);
  });

  it('Completed pays the whole group from one payout', async () => {
    const { body } = await post('/api/sales/batch', { items: [line(ids.inventory), line(SECOND, { unit_price: '60.00', commission_fee: 0, sale_shipping: 0 })] });
    const [first, second] = groupSales(body.sale_group_id);
    const res = await post(`/api/sales/${first.id}/complete`, { paid_date: '2026-11-30', amount: '143.00' });
    expect(res.status).toBe(200);
    expect(res.body.count).toBe(2);
    expect([first, second].map((s) => [s.workflow_status, Number(s.paid_amount)])).toEqual([['PAID', 83], ['PAID', 60]]);
  });
});

describe('a sale group only becomes Paid with its payment', () => {
  const complete = async (id) => { const r = await fetch(`${baseUrl}/api/sales/${id}/complete`); return { status: r.status, body: await r.json() }; };

  it('saves no item when the several-item sale is sent as paid', async () => {
    const before = [db.sales.length, stock(ids.inventory), stock(SECOND)];
    const res = await post('/api/sales/batch', { items: [line(ids.inventory, { status: 'PAID' }), line(SECOND, { status: 'PAID' })] });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Record the payment date and amount to mark a sale paid');
    expect([db.sales.length, stock(ids.inventory), stock(SECOND)]).toEqual(before);
  });

  it('the Completed form expects the unpaid items together, and leaves a paid one out', async () => {
    const { body } = await post('/api/sales/batch', { items: [line(ids.inventory), line(SECOND, { unit_price: '60.00', commission_fee: 0, sale_shipping: 0 })] });
    const [first, second] = groupSales(body.sale_group_id);
    expect(await complete(first.id)).toEqual({ status: 200, body: { expected: '143.00', count: 2 } });
    Object.assign(second, { workflow_status: 'PAID', status: 'PAID', paid_at: new Date('2026-11-30T12:00:00Z'), paid_amount: 60 });
    expect(await complete(first.id)).toEqual({ status: 200, body: { expected: '83.00', count: 1 } });
  });

  it('does not show another user’s sale', async () => {
    const { body } = await post('/api/sales/batch', { items: [line(ids.inventory), line(SECOND)] });
    const [first] = groupSales(body.sale_group_id);
    db.inventory.find((i) => i.id === first.inventory_id).user_id = ids.other;
    expect((await complete(first.id)).status).toBe(404);
  });
});
