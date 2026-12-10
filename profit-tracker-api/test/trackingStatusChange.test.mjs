// Change every item in one package (same tracking number) to one status at
// once: POST /api/sales/tracking-status and /api/inventory/tracking-status.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';

const require = createRequire(import.meta.url);
const harness = require('../../qa/harness.cjs');

let server;
let baseUrl;

beforeAll(async () => {
  server = harness.app().listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});
beforeEach(() => harness.reset());
afterAll(() => server.close());

const send = async (method, path, body) => {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
};
const bulk = (kind, body) => send('POST', `/api/${kind}/tracking-status`, body);

const TRACKING = '1Z999AA10123456784';
const MONEY = ['unit_price', 'commission_fee', 'sale_shipping', 'sale_tax_collected', 'paid_amount', 'refunded_amount', 'quantity'];

// Three cash-out sales in one box, plus an unrelated one with another number.
function seedSales() {
  const base = harness.db.sales[0];
  Object.assign(base, {
    workflow_type: 'CASHOUT', workflow_status: 'OUTBOUND', status: 'SHIPPED_OUT', tracking_number: TRACKING,
    extra_tracking_numbers: [], restored_qty: 0, cancelled_at: null, voided_at: null,
  });
  const copy = (overrides) => {
    const row = { ...structuredClone(base), id: randomUUID(), ...overrides };
    harness.db.sales.push(row);
    return row;
  };
  const b = copy({ tracking_number: ' 1z999aa1 0123456784 ' }); // same number, typed differently
  const c = copy({ tracking_number: 'OTHERBOX1', extra_tracking_numbers: [TRACKING] }); // second box of its sale
  const other = copy({ tracking_number: 'SOMETHINGELSE' });
  return { a: base, b, c, other };
}

const byId = (model, id) => harness.db[model].find((row) => row.id === id);

describe('POST /api/sales/tracking-status', () => {
  it('changes every sale in the package at once, matching the number upper-cased without spaces', async () => {
    const { a, b, c, other } = seedSales();
    const res = await bulk('sales', { tracking_number: TRACKING, ids: [a.id, b.id, c.id], status: 'DELIVERED_TO_PROVIDER' });
    expect(res.status).toBe(200);
    expect(res.body.changed).toEqual([a.id, b.id, c.id]);
    expect(res.body.skipped).toEqual([]);
    for (const sale of [a, b, c]) {
      expect(byId('sales', sale.id).workflow_status).toBe('DELIVERED_TO_PROVIDER');
      expect(byId('sales', sale.id).workflow_status_changed_at).toBeTruthy();
    }
    expect(byId('sales', other.id).workflow_status).toBe('OUTBOUND');
  });

  it('never changes prices, fees, quantities or payments', async () => {
    const { a, b } = seedSales();
    const before = [a, b].map((sale) => Object.fromEntries(MONEY.map((key) => [key, byId('sales', sale.id)[key]])));
    await bulk('sales', { tracking_number: TRACKING, ids: [a.id, b.id], status: 'WAITING_FOR_PAYMENT' });
    const after = [a, b].map((sale) => Object.fromEntries(MONEY.map((key) => [key, byId('sales', sale.id)[key]])));
    expect(after).toEqual(before);
  });

  it('logs one Activity entry, and one Undo puts every item back', async () => {
    const { a, b, c } = seedSales();
    const activityBefore = harness.db.activityLog.length;
    const res = await bulk('sales', { tracking_number: TRACKING, ids: [a.id, b.id, c.id], status: 'SCANNED_IN' });
    expect(harness.db.activityLog.length).toBe(activityBefore + 1);
    expect(res.body.activity_id).toBeTruthy();

    const undone = await send('POST', `/api/activity/${res.body.activity_id}/undo`);
    expect(undone.status).toBe(200);
    for (const sale of [a, b, c]) expect(byId('sales', sale.id).workflow_status).toBe('OUTBOUND');
  });

  it('skips and reports items that cannot take the status, and changes the rest', async () => {
    const { a, b, c } = seedSales();
    // Already there; and a standard marketplace sale has no "Delivered to Provider" step.
    Object.assign(byId('sales', b.id), { workflow_status: 'DELIVERED_TO_PROVIDER' });
    Object.assign(byId('sales', c.id), { workflow_type: 'STANDARD_MARKETPLACE' });
    const res = await bulk('sales', { tracking_number: TRACKING, ids: [a.id, b.id, c.id], status: 'DELIVERED_TO_PROVIDER' });
    expect(res.status).toBe(200);
    expect(res.body.changed).toEqual([a.id]);
    expect(res.body.skipped.map((s) => s.id)).toEqual([b.id, c.id]);
    expect(res.body.skipped[0].reason).toMatch(/Already/);
    expect(res.body.skipped[1].reason).toMatch(/no "Delivered to Provider" step/);
    expect(byId('sales', c.id).workflow_status).toBe('OUTBOUND');
  });

  it('never pulls a disputed or cancelled sale out of that status as part of a package', async () => {
    const { a, b } = seedSales();
    Object.assign(byId('sales', b.id), { workflow_status: 'DISPUTED', status: 'DISPUTED' });
    const res = await bulk('sales', { tracking_number: TRACKING, ids: [a.id, b.id], status: 'DELIVERED_TO_PROVIDER' });
    expect(res.body.changed).toEqual([a.id]);
    expect(res.body.skipped[0]).toMatchObject({ id: b.id, reason: expect.stringMatching(/own card/) });
    expect(byId('sales', b.id)).toMatchObject({ workflow_status: 'DISPUTED', status: 'DISPUTED' });
  });

  it('does nothing and logs nothing when no item can take the status', async () => {
    const { a } = seedSales();
    const activityBefore = harness.db.activityLog.length;
    const res = await bulk('sales', { tracking_number: TRACKING, ids: [a.id], status: 'OUTBOUND' });
    expect(res.status).toBe(200);
    expect(res.body.changed).toEqual([]);
    expect(res.body.activity_id).toBeNull();
    expect(harness.db.activityLog.length).toBe(activityBefore);
  });

  it('refuses Cancelled, Returned and Disputed, which have their own actions', async () => {
    const { a, b } = seedSales();
    for (const status of ['CANCELLED', 'RETURNED', 'DISPUTED']) {
      const res = await bulk('sales', { tracking_number: TRACKING, ids: [a.id, b.id], status });
      expect(res.status).toBe(400);
    }
    expect(byId('sales', a.id).workflow_status).toBe('OUTBOUND');
  });

  it('rejects an unknown status and a malformed body', async () => {
    const { a } = seedSales();
    expect((await bulk('sales', { tracking_number: TRACKING, ids: [a.id], status: 'TELEPORTED' })).status).toBe(400);
    expect((await bulk('sales', { tracking_number: TRACKING, ids: [], status: 'PAID' })).status).toBe(400);
    expect((await bulk('sales', { tracking_number: '   ', ids: [a.id], status: 'PAID' })).status).toBe(400);
    expect((await bulk('sales', { tracking_number: TRACKING, ids: ['not-a-uuid'], status: 'PAID' })).status).toBe(400);
  });

  it('rejects an item without that tracking number, changing nothing', async () => {
    const { a, other } = seedSales();
    const res = await bulk('sales', { tracking_number: TRACKING, ids: [a.id, other.id], status: 'SCANNED_IN' });
    expect(res.status).toBe(400);
    expect(byId('sales', a.id).workflow_status).toBe('OUTBOUND');
    expect(byId('sales', other.id).workflow_status).toBe('OUTBOUND');
  });

  it("rejects another user's sale with 404, changing nothing", async () => {
    const { a } = seedSales();
    const foreignInv = await harness.prisma.inventory.create({
      data: { user_id: harness.ids.other, product_name: 'Not yours', unit_purchase_cost: 5, qty_purchased: 1, qty_on_hand: 0 },
    });
    const foreign = await harness.prisma.sales.create({
      data: {
        inventory_id: foreignInv.id, quantity: 1, unit_price: 10, status: 'SHIPPED_OUT',
        workflow_type: 'CASHOUT', workflow_status: 'OUTBOUND', tracking_number: TRACKING, sale_date: new Date(),
      },
    });
    const res = await bulk('sales', { tracking_number: TRACKING, ids: [a.id, foreign.id], status: 'SCANNED_IN' });
    expect(res.status).toBe(404);
    expect(byId('sales', a.id).workflow_status).toBe('OUTBOUND');
    expect(byId('sales', foreign.id).workflow_status).toBe('OUTBOUND');
  });

  it('is all or none: a sale that changed while saving rolls every change back', async () => {
    const { a, b, c } = seedSales();
    const prisma = harness.prisma;
    const original = prisma.sales.updateMany;
    let calls = 0;
    // The second guarded update finds the sale already moved on.
    prisma.sales.updateMany = async (args) => {
      calls += 1;
      if (calls === 2) return { count: 0 };
      return original.call(prisma.sales, args);
    };
    try {
      const res = await bulk('sales', { tracking_number: TRACKING, ids: [a.id, b.id, c.id], status: 'SCANNED_IN' });
      expect(res.status).toBe(409);
      expect(res.body.error).toMatch(/changed while saving/);
    } finally {
      prisma.sales.updateMany = original;
    }
    for (const sale of [a, b, c]) expect(byId('sales', sale.id).workflow_status).toBe('OUTBOUND');
  });
  it('skips a sale with no status yet and a fully returned sale whose units are back in stock', async () => {
    const { a, b, c } = seedSales();
    Object.assign(byId('sales', b.id), { workflow_status: null });
    Object.assign(byId('sales', c.id), { restored_qty: byId('sales', c.id).quantity, workflow_status: 'OUTBOUND' });
    const res = await bulk('sales', { tracking_number: TRACKING, ids: [a.id, b.id, c.id], status: 'SCANNED_IN' });
    expect(res.status).toBe(200);
    expect(res.body.changed).toEqual([a.id]);
    expect(res.body.skipped.map((s) => s.id)).toEqual([b.id, c.id]);
    expect(res.body.skipped[0].reason).toMatch(/no status yet/);
    expect(byId('sales', c.id).workflow_status).toBe('OUTBOUND');
    expect(byId('sales', c.id).restored_qty).toBe(byId('sales', c.id).quantity);
  });

  it('counts a repeated id once', async () => {
    const { a } = seedSales();
    const activityBefore = harness.db.activityLog.length;
    const res = await bulk('sales', { tracking_number: TRACKING, ids: [a.id, a.id], status: 'SCANNED_IN' });
    expect(res.status).toBe(200);
    expect(res.body.changed).toEqual([a.id]);
    expect(harness.db.activityLog.length).toBe(activityBefore + 1);
  });
});

describe('POST /api/inventory/tracking-status', () => {
  function seedPurchases() {
    const first = harness.db.inventory[0];
    Object.assign(first, { receiving_status: 'INBOUND', tracking_number: TRACKING, cancelled_at: null, is_listed: false });
    const second = { ...structuredClone(first), id: randomUUID(), tracking_number: TRACKING.toLowerCase() };
    const cancelled = { ...structuredClone(first), id: randomUUID(), cancelled_at: new Date(), qty_on_hand: 0 };
    harness.db.inventory.push(second, cancelled);
    return { first, second, cancelled };
  }

  it('marks every purchase in the package received, skipping a cancelled one', async () => {
    const { first, second, cancelled } = seedPurchases();
    const qtyBefore = [first, second].map((row) => byId('inventory', row.id).qty_on_hand);
    const res = await bulk('inventory', { tracking_number: TRACKING, ids: [first.id, second.id, cancelled.id], status: 'ON_HAND' });
    expect(res.status).toBe(200);
    expect(res.body.changed).toEqual([first.id, second.id]);
    expect(res.body.skipped).toEqual([expect.objectContaining({ id: cancelled.id, reason: expect.stringMatching(/cancelled/) })]);
    expect(byId('inventory', first.id).receiving_status).toBe('ON_HAND');
    expect(byId('inventory', second.id).receiving_status).toBe('ON_HAND');
    expect(byId('inventory', cancelled.id).receiving_status).toBe('INBOUND');
    // Logged as a purchase change, like every other purchase entry.
    expect(harness.db.activityLog.find((e) => e.id === res.body.activity_id).record_type).toBe('purchase');
    // Stock and cost are left alone.
    expect([first, second].map((row) => byId('inventory', row.id).qty_on_hand)).toEqual(qtyBefore);
  });

  it('rejects a sale status for purchases', async () => {
    const { first } = seedPurchases();
    expect((await bulk('inventory', { tracking_number: TRACKING, ids: [first.id], status: 'PAID' })).status).toBe(400);
  });
  it("rejects another user's purchase with 404, and one Undo puts every purchase back", async () => {
    const { first, second } = seedPurchases();
    const foreign = await harness.prisma.inventory.create({
      data: { user_id: harness.ids.other, product_name: 'Not yours', unit_purchase_cost: 5, qty_purchased: 1, qty_on_hand: 1, receiving_status: 'INBOUND', tracking_number: TRACKING },
    });
    const denied = await bulk('inventory', { tracking_number: TRACKING, ids: [first.id, foreign.id], status: 'ON_HAND' });
    expect(denied.status).toBe(404);
    expect(byId('inventory', first.id).receiving_status).toBe('INBOUND');
    expect(byId('inventory', foreign.id).receiving_status).toBe('INBOUND');

    const res = await bulk('inventory', { tracking_number: TRACKING, ids: [first.id, second.id], status: 'ON_HAND' });
    expect(res.status).toBe(200);
    const undone = await send('POST', `/api/activity/${res.body.activity_id}/undo`);
    expect(undone.status).toBe(200);
    expect(byId('inventory', first.id).receiving_status).toBe('INBOUND');
    expect(byId('inventory', second.id).receiving_status).toBe('INBOUND');
  });

  it('skips a purchase with no status and one already in that status', async () => {
    const { first, second, cancelled } = seedPurchases();
    Object.assign(byId('inventory', second.id), { receiving_status: null });
    Object.assign(byId('inventory', cancelled.id), { cancelled_at: null, receiving_status: 'ON_HAND' });
    const res = await bulk('inventory', { tracking_number: TRACKING, ids: [first.id, second.id, cancelled.id], status: 'ON_HAND' });
    expect(res.body.changed).toEqual([first.id]);
    expect(res.body.skipped.map((s) => s.id)).toEqual([second.id, cancelled.id]);
    expect(byId('inventory', second.id).receiving_status).toBeNull();
  });
});
