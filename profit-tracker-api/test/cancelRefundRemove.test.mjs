// A cancelled purchase has no stock and its refunds net it out. Removing one of
// its refunds on its own would bring the stock back as sellable while it stays
// cancelled, so it is refused: the way back is undoing the cancel in Activity.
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

// The fixture: 5 bought, $520 charged in all, 3 on hand. Its sale is dropped
// so the order can be cancelled.
beforeEach(() => {
  harness.reset();
  harness.db.inventory[0].receiving_status = 'PURCHASED';
  harness.db.sales = [];
});

const request = async (method, path, body) => {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
};
const cancel = (charged) => request('POST', `/api/inventory/${ids.inventory}/actions/cancel`, { charged });
const addRefund = (body) => request('POST', '/api/refunds', { inventory_id: ids.inventory, date: '2026-11-20', ...body });
const removeRefund = (id) => request('DELETE', `/api/refunds/${id}`);
const undo = (activityId) => request('POST', `/api/activity/${activityId}/undo`);
const sell = (quantity = 1) => request('POST', '/api/sales', {
  inventory_id: ids.inventory, platform_id: ids.platform, quantity, unit_price: 150, sale_date: '2026-11-20',
});
const inv = () => harness.db.inventory[0];
const refundNoted = (note) => harness.db.refund.find((r) => r.note === note);
const money = () => ({
  qty_on_hand: inv().qty_on_hand,
  refunded_qty: inv().refunded_qty,
  refunded_amount: Number(inv().refunded_amount),
  cancel_kind: inv().cancel_kind,
  refunds: harness.db.refund.length,
});

let nextId = 1;
async function tool(name, args) {
  const response = await fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method: 'tools/call', params: { name, arguments: args } }),
  });
  return (await response.json()).result;
}

const REFUSED = /cancelled.*undo its cancel in Activity/i;

describe('removing a refund from a cancelled purchase', () => {
  it("is refused for the cancel's own refund, and nothing changes", async () => {
    expect((await cancel(true)).status).toBe(200);
    const before = money();
    expect(before).toMatchObject({ qty_on_hand: 0, refunded_qty: 3, refunded_amount: 520, cancel_kind: 'refunded', refunds: 1 });

    const res = await removeRefund(refundNoted('Order cancelled').id);
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(REFUSED);
    expect(money()).toEqual(before);
    // Still nothing to sell.
    expect((await sell()).status).toBe(400);
    expect(inv().qty_on_hand).toBe(0);
  });

  it('is refused for a refund recorded before the cancel too', async () => {
    const earlier = await addRefund({ amount: 104, quantity: 1, note: 'One sent back' });
    expect(earlier.status).toBe(200);
    expect((await cancel(true)).status).toBe(200);
    const before = money();
    expect(before).toMatchObject({ qty_on_hand: 0, refunded_qty: 3, refunded_amount: 520, refunds: 2 });

    expect((await removeRefund(earlier.body.id)).status).toBe(409);
    // Undo of that earlier refund removes it the same way, so it is refused too.
    const undone = await undo(earlier.body.activity_id);
    expect(undone.status).toBe(409);
    expect(undone.body.error).toMatch(REFUSED);
    expect(money()).toEqual(before);
  });

  it('is refused on a cancel you were not charged for', async () => {
    const units = await addRefund({ amount: 0, quantity: 1, note: 'Sent one back' });
    expect(units.status).toBe(200);
    expect((await cancel(false)).status).toBe(200);
    const before = money();
    expect(before).toMatchObject({ qty_on_hand: 0, cancel_kind: 'not_charged', refunds: 1 });

    expect((await removeRefund(units.body.id)).status).toBe(409);
    expect(money()).toEqual(before);
  });

  it('is refused through the AI delete_refund tool', async () => {
    expect((await cancel(true)).status).toBe(200);
    const before = money();
    const result = await tool('delete_refund', { refund_id: refundNoted('Order cancelled').id, confirm: true });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(REFUSED);
    expect(money()).toEqual(before);
  });

  it('is refused when the cancel is saved while the removal is under way', async () => {
    const earlier = await addRefund({ amount: 104, quantity: 1 });
    // The removal read the purchase before the cancel was saved.
    const read = harness.prisma.refund.findUnique;
    harness.prisma.refund.findUnique = async (args) => {
      const row = await read(args);
      return { ...row, inventory: { ...row.inventory, cancel_kind: null, cancelled_at: null } };
    };
    try {
      expect((await cancel(true)).status).toBe(200);
      const before = money();
      expect((await removeRefund(earlier.body.id)).status).toBe(409);
      expect(money()).toEqual(before);
    } finally {
      harness.prisma.refund.findUnique = read;
    }
  });

  it('still works after the cancel is undone in Activity', async () => {
    const earlier = await addRefund({ amount: 104, quantity: 1, note: 'One sent back' });
    const cancelled = await cancel(true);
    expect((await undo(cancelled.body.activity_id)).status).toBe(200);
    expect(money()).toMatchObject({ qty_on_hand: 2, refunded_qty: 1, refunded_amount: 104, cancel_kind: null, refunds: 1 });

    expect((await removeRefund(earlier.body.id)).status).toBe(200);
    expect(money()).toMatchObject({ qty_on_hand: 3, refunded_qty: 0, refunded_amount: 0, refunds: 0 });
  });

  it('still works on an old cancel waiting for its To-Do answer', async () => {
    // Not counted anywhere and not sellable until the To-Do settles it, which
    // works the stock out again. A refund entered by mistake has to come off
    // before "Wasn't charged" can be picked.
    const mistake = await addRefund({ amount: 50, quantity: 0 });
    Object.assign(inv(), { cancelled_at: new Date('2026-11-01T12:00:00Z'), cancel_kind: null });
    expect((await removeRefund(mistake.body.id)).status).toBe(200);
    expect(money()).toMatchObject({ refunded_amount: 0, refunds: 0, cancel_kind: null });
  });

  it('says so on each refund in the list', async () => {
    await addRefund({ amount: 104, quantity: 1 });
    const open = await request('GET', `/api/refunds?inventory_id=${ids.inventory}`);
    expect(open.body).toHaveLength(1);
    expect(open.body[0].remove_blocked).toBeNull();

    await cancel(true);
    const listed = await request('GET', `/api/refunds?inventory_id=${ids.inventory}`);
    expect(listed.body).toHaveLength(2);
    for (const refund of listed.body) expect(refund.remove_blocked).toMatch(REFUSED);
  });
});
