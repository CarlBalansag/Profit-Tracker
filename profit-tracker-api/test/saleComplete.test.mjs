// POST /api/sales/:id/complete: the Dashboard pipeline's "Completed". Pays the
// sale the amount received, on the given day, from any step of its
// path, with one undoable Activity entry.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
const harness = createRequire(import.meta.url)('../../qa/harness.cjs');
let server;
let baseUrl;
beforeAll(async () => {
  server = harness.app().listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});
afterAll(() => server.close());
beforeEach(() => harness.reset());

const complete = async (id, body) => {
  const response = await fetch(`${baseUrl}/api/sales/${id}/complete`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
};
const sale = () => harness.db.sales[0];

describe('POST /api/sales/:id/complete', () => {
  for (const step of ['AWAITING_SHIPMENT', 'OUTBOUND', 'DELIVERED_TO_PROVIDER', 'WAITING_FOR_PAYMENT']) {
    it(`pays a sale on ${step} its expected payout on the given day and moves it to Paid`, async () => {
      Object.assign(sale(), { workflow_status: step, paid_at: null, paid_amount: null });
      const res = await complete(sale().id, { paid_date: '2026-11-20', amount: '273.00' });
      expect(res.status).toBe(200);
      // Expected payout: price x qty less commission and shipping (150*2 - 15 - 12).
      expect(sale()).toMatchObject({ workflow_status: 'PAID' });
      expect(Number(sale().paid_amount)).toBe(273);
      expect(new Date(sale().paid_at).toISOString().slice(0, 10)).toBe('2026-11-20');
      expect(res.body.activity_id).toBeTruthy();
    });
  }

  it('pays a sale from before the status workflow (no step stored, legacy SOLD)', async () => {
    Object.assign(sale(), { workflow_status: null, workflow_type: null, status: 'SOLD', paid_at: null, paid_amount: null });
    const res = await complete(sale().id, { paid_date: '2026-11-21', amount: '273.00' });
    expect(res.status).toBe(200);
    expect(sale().workflow_status).toBe('PAID');
    expect(Number(sale().paid_amount)).toBe(273);
  });

  it('shows what it should pay out before saving, and saves nothing doing so', async () => {
    Object.assign(sale(), { workflow_status: 'OUTBOUND', paid_at: null, paid_amount: null });
    const response = await fetch(`${baseUrl}/api/sales/${sale().id}/complete`);
    expect(await response.json()).toEqual({ expected: '273.00', count: 1 });
    expect(sale()).toMatchObject({ workflow_status: 'OUTBOUND', paid_at: null, paid_amount: null });
  });

  it('records the amount typed, not the expected one, and keeps the rest as short', async () => {
    Object.assign(sale(), { workflow_status: 'OUTBOUND', paid_at: null, paid_amount: null });
    expect((await complete(sale().id, { paid_date: '2026-11-20', amount: '250.10' })).status).toBe(200);
    expect(Number(sale().paid_amount)).toBe(250.1);
    expect(Number(sale().payout_short_amount)).toBe(22.9);
  });

  it('refuses without an amount, and changes nothing', async () => {
    Object.assign(sale(), { workflow_status: 'OUTBOUND', paid_at: null, paid_amount: null });
    for (const amount of [undefined, '', 'abc', '-5', '1.234', 273]) {
      expect((await complete(sale().id, { paid_date: '2026-11-20', amount })).status).toBe(400);
    }
    expect(sale()).toMatchObject({ workflow_status: 'OUTBOUND', paid_at: null, paid_amount: null });
  });

  it('refuses a sale already paid, or cancelled, and changes nothing', async () => {
    Object.assign(sale(), { workflow_status: 'PAID', paid_at: new Date('2026-11-01'), paid_amount: 10 });
    expect((await complete(sale().id, { paid_date: '2026-11-20', amount: '273.00' })).status).toBe(409);
    expect(Number(sale().paid_amount)).toBe(10);
    Object.assign(sale(), { workflow_status: 'CANCELLED', paid_at: null, paid_amount: null });
    expect((await complete(sale().id, { paid_date: '2026-11-20', amount: '273.00' })).status).toBe(409);
    expect(sale().workflow_status).toBe('CANCELLED');
  });

  it('needs a paid date, and only the owner can do it', async () => {
    Object.assign(sale(), { workflow_status: 'OUTBOUND' });
    expect((await complete(sale().id, {})).status).toBe(400);
    expect((await complete(sale().id, { paid_date: 'soon' })).status).toBe(400);
    const otherSale = harness.db.sales.find((s) => harness.db.inventory.find((i) => i.id === s.inventory_id)?.user_id !== harness.ids.user);
    if (otherSale) expect((await complete(otherSale.id, { paid_date: '2026-11-20', amount: '273.00' })).status).toBe(404);
    expect((await complete('00000000-0000-4000-8000-000000000000', { paid_date: '2026-11-20', amount: '273.00' })).status).toBe(404);
    expect(sale().workflow_status).toBe('OUTBOUND');
  });
});

// The dropdown's other moves use the existing correct_status action; every
// step it offers must be accepted from every step it lists items on.
describe('the pipeline dropdown’s other moves', () => {
  const act = async (kind, id, body) => {
    const response = await fetch(`${baseUrl}/api/${kind}/${id}/actions/correct_status`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };
  const STOCK = ['PRE_ORDER', 'PURCHASED', 'INBOUND', 'ON_HAND'];
  const CASHOUT = ['AWAITING_SHIPMENT', 'OUTBOUND', 'DELIVERED_TO_PROVIDER', 'SCANNED_IN', 'WAITING_FOR_PAYMENT'];

  it('unsold stock moves between any two stock steps', async () => {
    const inv = harness.db.inventory.find((i) => i.id === harness.ids.inventory);
    for (const from of STOCK) {
      for (const to of STOCK.filter((s) => s !== from)) {
        inv.receiving_status = from;
        const res = await act('inventory', inv.id, { receiving_status: to });
        expect([from, to, res.status]).toEqual([from, to, 200]);
        expect(inv.receiving_status).toBe(to);
      }
    }
  });

  it('a cash-out sale stored with the marketplace default moves between any two cash-out steps', async () => {
    for (const from of CASHOUT) {
      for (const to of CASHOUT.filter((s) => s !== from)) {
        Object.assign(sale(), { workflow_type: 'STANDARD_MARKETPLACE', workflow_status: from, paid_at: null });
        const res = await act('sales', sale().id, { workflow_status: to, workflow_type: 'CASHOUT' });
        expect([from, to, res.status]).toEqual([from, to, 200]);
        expect(sale()).toMatchObject({ workflow_status: to, workflow_type: 'CASHOUT' });
      }
    }
  });
});
