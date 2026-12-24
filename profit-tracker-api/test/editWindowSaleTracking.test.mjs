// Sale tracking edits: the transaction window (PUT /api/inventory/:id/transaction)
// follows the same rules as the sale's own edit (PUT /api/sales/:id): a first
// number only while the sale awaits shipment (then it moves to Outbound unless
// the save picked a status), numbers can be corrected or cleared after
// delivery, and extra boxes are cleaned and shared by the items of one sale.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const harness = createRequire(import.meta.url)('../../qa/harness.cjs');
const { ids } = harness;
let server, base;
beforeAll(async () => { server = harness.app().listen(0, '127.0.0.1'); await new Promise(r => server.once('listening', r)); base = `http://127.0.0.1:${server.address().port}`; });
afterAll(() => server.close());
beforeEach(() => harness.reset());

const send = async (method, path, body) => {
  const response = await fetch(`${base}${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: response.status, body: await response.json() };
};
const viaWindow = (sale) => send('PUT', `/api/inventory/${ids.inventory}/transaction`, { inventory: {}, sales: [{ id: ids.sale, ...sale }] });
const viaSale = (sale) => send('PUT', `/api/sales/${ids.sale}`, sale);
const sale = () => harness.db.sales[0];

describe('correcting a sale tracking number from the transaction window', () => {
  it('can still correct or clear an existing number after delivery', async () => {
    Object.assign(sale(), { workflow_type: 'CASHOUT', workflow_status: 'DELIVERED_TO_PROVIDER', status: 'SOLD', tracking_number: 'OLD1' });
    expect((await viaWindow({ tracking_number: 'NEW1' })).status).toBe(200);
    expect(sale()).toMatchObject({ tracking_number: 'NEW1', workflow_status: 'DELIVERED_TO_PROVIDER' });
    expect((await viaWindow({ tracking_number: null })).status).toBe(200);
    expect(sale().tracking_number).toBeNull();
  });
});

describe('sale tracking edit (PUT /api/sales/:id)', () => {
  it('refuses a first number on a sale that is not awaiting shipment, and moves one that is', async () => {
    Object.assign(sale(), { workflow_type: 'CASHOUT', workflow_status: 'SCANNED_IN', status: 'SOLD', tracking_number: null });
    expect((await viaSale({ tracking_number: 'T1' })).status).toBe(400);
    expect(sale().tracking_number).toBeNull();
    sale().workflow_status = 'AWAITING_SHIPMENT';
    expect((await viaSale({ tracking_number: 'T1' })).status).toBe(200);
    expect(sale()).toMatchObject({ tracking_number: 'T1', workflow_status: 'OUTBOUND' });
  });

  it('keeps the boxes when the edit does not send them, and drops a new first number from them', async () => {
    Object.assign(sale(), { tracking_number: 'A1', extra_tracking_numbers: ['B1', 'C1'] });
    expect((await viaSale({ unit_price: 151 })).status).toBe(200);
    expect(sale().extra_tracking_numbers).toEqual(['B1', 'C1']);
    expect((await viaSale({ tracking_number: 'B1' })).status).toBe(200);
    expect(sale().tracking_number).toBe('B1');
  });
});

describe('sale boxes edited from the transaction window', () => {
  it('drops blanks and repeats of the first box, like the sale edit does', async () => {
    expect((await viaWindow({ tracking_number: 'A1', extra_tracking_numbers: ['B1', ' ', 'a1', 'B1', 'C1'] })).status).toBe(200);
    expect(sale().extra_tracking_numbers).toEqual(['B1', 'C1']);
  });

  it('gives the same boxes as the sale edit for the same input', async () => {
    const input = { tracking_number: 'A1', extra_tracking_numbers: ['A1', 'B1', ''] };
    expect((await viaSale(input)).status).toBe(200);
    const fromSaleEdit = sale().extra_tracking_numbers;
    harness.reset();
    expect((await viaWindow(input)).status).toBe(200);
    expect(sale().extra_tracking_numbers).toEqual(fromSaleEdit);
  });

  it('changing the boxes of one item of a sale changes them on the others', async () => {
    const other = '99999999-9999-4999-8999-0000000000b1';
    Object.assign(sale(), { sale_group_id: 'g1', tracking_number: 'A1', extra_tracking_numbers: ['B1'] });
    harness.db.sales.push({ ...sale(), id: other }); // another item of the sale, on a purchase the user owns
    expect((await viaWindow({ extra_tracking_numbers: ['B1', 'C1'] })).status).toBe(200);
    expect(harness.db.sales.find((s) => s.id === other).extra_tracking_numbers).toEqual(['B1', 'C1']);
  });

  it("changes a box's second carrier number on every item, and clearing the only number clears it", async () => {
    const other = '99999999-9999-4999-8999-0000000000b1';
    Object.assign(sale(), { sale_group_id: 'g1', tracking_number: 'A1', extra_tracking_numbers: ['B1'], handoff_tracking_numbers: [] });
    harness.db.sales.push({ ...sale(), id: other });
    const second = () => harness.db.sales.find((s) => s.id === other);
    expect((await viaWindow({ handoff_tracking_numbers: ['U1', 'U2'] })).status).toBe(200);
    for (const row of [sale(), second()]) expect(row).toMatchObject({ extra_tracking_numbers: ['B1'], handoff_tracking_numbers: ['U1', 'U2'] });
    Object.assign(sale(), { sale_group_id: null, extra_tracking_numbers: [], handoff_tracking_numbers: ['U1'] });
    expect((await viaWindow({ tracking_number: null })).status).toBe(200);
    expect(sale()).toMatchObject({ tracking_number: null, extra_tracking_numbers: [], handoff_tracking_numbers: [] });
  });

  it('saves a second carrier number on a sale recorded from the window', async () => {
    harness.db.sales.length = 0;
    Object.assign(harness.db.inventory[0], { qty_purchased: 2, qty_on_hand: 2 });
    const res = await send('PUT', `/api/inventory/${ids.inventory}/transaction`, {
      inventory: {}, sales: [],
      newSale: { platform_id: ids.platform, quantity: 1, unit_price: 50, sale_date: '2026-12-22', tracking_number: '3872 0000 0148', handoff_tracking_numbers: ['9261 2901 0000 0000 0000 18'] },
    });
    expect(res.status).toBe(200);
    expect(sale()).toMatchObject({ tracking_number: '387200000148', extra_tracking_numbers: [], handoff_tracking_numbers: ['9261290100000000000018'] });
  });
});

describe('a first sale tracking number from the transaction window', () => {
  it('moves a sale awaiting shipment to Outbound', async () => {
    Object.assign(sale(), { workflow_type: 'CASHOUT', workflow_status: 'AWAITING_SHIPMENT', status: 'SOLD', tracking_number: null });
    expect((await viaWindow({ tracking_number: '1Z999AA10123456784' })).status).toBe(200);
    expect(sale()).toMatchObject({ tracking_number: '1Z999AA10123456784', workflow_status: 'OUTBOUND' });
  });

  it('is refused, saving nothing, once the sale is past awaiting shipment', async () => {
    Object.assign(sale(), { workflow_type: 'CASHOUT', workflow_status: 'DELIVERED_TO_PROVIDER', status: 'SOLD', tracking_number: null });
    const res = await viaWindow({ tracking_number: '1Z999AA10123456784', unit_price: 999 });
    expect(res.status).toBe(400);
    expect(sale()).toMatchObject({ tracking_number: null, unit_price: 150 });
  });
});

describe('tracking and a new status in one window save', () => {
  it('adds the first number and keeps the status the save picked', async () => {
    Object.assign(sale(), { workflow_type: 'CASHOUT', workflow_status: 'AWAITING_SHIPMENT', status: 'SOLD', tracking_number: null });
    const res = await viaWindow({ tracking_number: '1Z999AA10123456784', workflow_status: 'OUTBOUND' });
    expect(res.status).toBe(200);
    expect(sale()).toMatchObject({ tracking_number: '1Z999AA10123456784', workflow_status: 'OUTBOUND' });
  });
});
