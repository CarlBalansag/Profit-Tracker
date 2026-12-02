// Sale tracking edits: a number can be corrected or cleared from the
// transaction window after delivery, and PUT /api/sales/:id gates and advances
// a first number and keeps the extra boxes.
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
