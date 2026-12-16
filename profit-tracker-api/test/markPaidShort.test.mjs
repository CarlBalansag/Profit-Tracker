// Mark Paid on one sale records a short payment the same way the batch Mark
// Paid does: the missing part is kept as payout_short_amount, so Cash Flow and
// the Dashboard show it as still owed instead of fully paid.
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

const send = async (method, path, body) => {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
};

// One sale of one unit at $100, no fees or label: it should pay out $100.
const seedSale = (overrides = {}) => Object.assign(harness.db.sales[0], {
  quantity: 1, unit_price: 100, commission_fee: 0, sale_shipping: 0, sale_tax_collected: 0,
  workflow_status: 'WAITING_FOR_PAYMENT', ...overrides,
});

const paySingle = (amount) => send('POST', `/api/sales/${harness.ids.sale}/actions/mark_paid`, { paid_date: '2026-09-30', amount });
const payBatch = (amount) => send('POST', '/api/sales/mark-paid-batch', { sale_ids: [harness.ids.sale], payout_date: '2026-09-30', payout_amount: amount });

const PAYMENT_FIELDS = ['workflow_status', 'paid_at', 'paid_amount', 'paid_reference', 'payout_account', 'payout_short_amount'];
const paymentOf = (sale) => Object.fromEntries(PAYMENT_FIELDS.map((field) => {
  const value = sale[field];
  if (value instanceof Date) return [field, value.toISOString()];
  if (field === 'paid_amount' || field === 'payout_short_amount') return [field, value === null || value === undefined ? null : Number(value)];
  return [field, value ?? null];
}));

// What Cash Flow and the Dashboard show for the sale after a payment.
const screens = async () => {
  const cashFlow = (await send('GET', '/api/analytics/cashflow')).body;
  const dashboard = (await send('GET', '/api/analytics/dashboard')).body;
  const row = dashboard.cashFlowTransactions.find((t) => t.id === harness.ids.sale);
  return {
    cashFlow,
    owedToYou: dashboard.stats.owedToYou,
    waitingForPayment: dashboard.stats.waitingForPayment,
    pipeline: dashboard.workflowPipelines,
    transaction: { payout_status: row.payout_status, payout_short_amount: row.payout_short_amount, status: row.status },
  };
};

describe('Mark Paid on one sale with less than expected', () => {
  it('records the missing part as short, like the batch Mark Paid', async () => {
    seedSale();
    const res = await paySingle(80);
    expect(res.status).toBe(200);
    const single = paymentOf(harness.db.sales[0]);
    expect(single).toMatchObject({ workflow_status: 'PAID', paid_amount: 80, payout_short_amount: 20 });

    harness.reset();
    seedSale();
    expect((await payBatch(80)).status).toBe(200);
    expect(single).toEqual(paymentOf(harness.db.sales[0]));
  });

  it('shows on Cash Flow and the Dashboard exactly as a batch short pay does', async () => {
    seedSale();
    await paySingle(80);
    const single = await screens();

    harness.reset();
    seedSale();
    await payBatch(80);
    const batch = await screens();

    expect(single).toEqual(batch);
    // $20 is still owed, on both screens.
    expect(single.cashFlow.summary.owedTotal).toBe(20);
    expect(single.cashFlow.owed[0].items[0]).toMatchObject({ amount: 20, payoutStatus: 'partial' });
    expect(single.transaction).toMatchObject({ payout_status: 'partial', payout_short_amount: 20 });
    expect(single.owedToYou).toEqual({ value: 20, units: 1 });
  });

  it('keeps no short when the full amount or more is paid', async () => {
    for (const amount of [100, 120]) {
      harness.reset();
      seedSale();
      expect((await paySingle(amount)).status).toBe(200);
      expect(harness.db.sales[0].payout_short_amount).toBeNull();
      const { cashFlow, owedToYou } = await screens();
      expect(cashFlow.summary.owedTotal).toBe(0);
      expect(owedToYou.value).toBe(0);
    }
  });

  it('settles an earlier short pay once the full amount is paid', async () => {
    seedSale({ payout_short_amount: 20 });
    expect((await paySingle(100)).status).toBe(200);
    expect(harness.db.sales[0].payout_short_amount).toBeNull();
  });

  it('works out the short from the exact Decimal price, not the Float one', async () => {
    // The Float column can hold a price the exact column rounds: 2 x 49.995
    // is 99.99 as a Float but 2 x 50.00 = 100.00 exactly.
    for (const pay of [paySingle, payBatch]) {
      harness.reset();
      seedSale({ quantity: 2, unit_price: 49.995, unit_price_decimal: '50.00' });
      expect((await pay(99.99)).status).toBe(200);
      expect(Number(harness.db.sales[0].payout_short_amount)).toBe(0.01);
    }
  });

  it('Undo puts the short back to what it was', async () => {
    seedSale();
    const res = await paySingle(80);
    expect(harness.db.sales[0].payout_short_amount).toBe(20);
    expect((await send('POST', `/api/activity/${res.body.activity_id}/undo`)).status).toBe(200);
    expect(harness.db.sales[0]).toMatchObject({ workflow_status: 'WAITING_FOR_PAYMENT', paid_at: null, paid_amount: null, payout_short_amount: null });
  });

  it('leaves the sale unpaid when the payment fails', async () => {
    seedSale();
    harness.faults['sales.updateMany'] = true;
    expect((await paySingle(80)).status).toBe(500);
    expect(harness.db.sales[0]).toMatchObject({ workflow_status: 'WAITING_FOR_PAYMENT', paid_at: null, paid_amount: null, payout_short_amount: null });
  });
});
