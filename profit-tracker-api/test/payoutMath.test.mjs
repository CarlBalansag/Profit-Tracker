import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const harness = require('../../qa/harness.cjs');
const { computeCashFlow } = require('../services/cashFlow');
const { expectedPayout } = require('../services/decimalFinance');
const { listTodos } = require('../services/todos');
const sharedFinance = await import('../../shared/finance.mjs');
const { ids } = harness;

let server;
let base;
beforeAll(async () => {
  server = harness.app().listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
afterAll(() => server.close());

const NOW = new Date('2026-11-20T12:00:00Z');
const SECOND = '99999999-9999-4999-8999-aaaaaaaaaaaa';
// One $75 sale (no fees, no label) waiting for its payout.
beforeEach(() => {
  harness.reset();
  Object.assign(harness.db.sales[0], {
    quantity: 1, unit_price: 75, commission_fee: 0, sale_shipping: 0, sale_shipping_payment_method_id: null,
    workflow_status: 'WAITING_FOR_PAYMENT', workflow_type: 'STANDARD_MARKETPLACE', sale_date: new Date('2026-11-01T12:00:00Z'),
  });
});

const post = async (path, body) => {
  const response = await fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: response.status, body: await response.json() };
};
const sale = (id = ids.sale) => harness.db.sales.find((s) => s.id === id);
const november = async () => (await computeCashFlow(harness.prisma, ids.user, NOW)).monthly.find((m) => m.month === '2026-11');
const cashFlow = () => computeCashFlow(harness.prisma, ids.user, NOW);
const addSecondSale = (overrides = {}) => {
  harness.db.sales.push({
    ...harness.db.sales[0], id: SECOND, quantity: 1, unit_price: 50, refunded_amount: 0, refunded_qty: 0, ...overrides,
  });
  harness.db.inventory[0].qty_on_hand -= 1;
};

describe('a buyer refund is counted once', () => {
  it('refund before payment counted once', async () => {
    expect((await post('/api/refunds', { sale_id: ids.sale, amount: 30, date: '2026-11-05' })).status).toBe(200);
    const paid = await post('/api/sales/mark-paid-batch', { sale_ids: [ids.sale], payout_date: '2026-11-10', payout_amount: 45 });
    expect(paid.status).toBe(200);
    expect(Number(sale().paid_amount)).toBe(45);
    expect(await november()).toMatchObject({ payouts: 45, buyerRefunds: 0 });
    expect((await cashFlow()).map.paidBack).toBe(45);
  });

  it('refund after payment still counts', async () => {
    const paid = await post('/api/sales/mark-paid-batch', { sale_ids: [ids.sale], payout_date: '2026-11-10', payout_amount: 75 });
    expect(paid.status).toBe(200);
    expect((await post('/api/refunds', { sale_id: ids.sale, amount: 30, date: '2026-11-12' })).status).toBe(200);
    expect(await november()).toMatchObject({ payouts: 75, buyerRefunds: 30 });
    expect((await cashFlow()).map.paidBack).toBe(45);
  });
});

describe('a shipping label paid by card does not come out of the payout', () => {
  beforeEach(() => {
    Object.assign(harness.db.sales[0], { unit_price: 100, sale_shipping: 10, sale_shipping_payment_method_id: ids.card });
  });

  it('expectedPayout adds the card-paid label back, in both copies', () => {
    expect(expectedPayout(sale()).toNumber()).toBe(100);
    expect(sharedFinance.expectedPayout(sale())).toBe(100);
    const fromPayout = { ...sale(), sale_shipping_payment_method_id: null };
    expect(expectedPayout(fromPayout).toNumber()).toBe(90);
    expect(sharedFinance.expectedPayout(fromPayout)).toBe(90);
  });

  it('card-paid label: owed 100, mark-all-paid at 100 is paid in full, card bill includes 10', async () => {
    const flow = await cashFlow();
    expect(flow.summary.owedTotal).toBe(100);
    const paid = await post('/api/sales/mark-paid-batch', { sale_ids: [ids.sale], payout_date: '2026-11-10', payout_amount: 100 });
    expect(paid.status).toBe(200);
    expect(Number(sale().paid_amount)).toBe(100);
    expect(sale().payout_short_amount).toBeNull();
    // The label is a charge on the card that paid it, on the sale date.
    const card = (await cashFlow()).cards.find((c) => c.id === ids.card || c.name === 'QA Credit Card');
    expect(card).toBeTruthy();
    const withoutLabel = await (async () => {
      sale().sale_shipping_payment_method_id = null;
      return (await cashFlow()).cards.find((c) => c.id === ids.card || c.name === 'QA Credit Card');
    })();
    expect(Number(card.balance) - Number(withoutLabel.balance)).toBeCloseTo(10, 2);
  });

  it('Completed pays the card-paid label sale its full 100', async () => {
    const res = await post(`/api/sales/${ids.sale}/complete`, { paid_date: '2026-11-10', amount: '100.00' });
    expect(res.status).toBe(200);
    expect(Number(sale().paid_amount)).toBe(100);
    expect(sale().payout_short_amount).toBeNull();
  });
});

describe('a deposit above what was expected is kept', () => {
  it('overpay kept', async () => {
    Object.assign(harness.db.sales[0], { unit_price: 100 });
    addSecondSale();
    const paid = await post('/api/sales/mark-paid-batch', { sale_ids: [ids.sale, SECOND], payout_date: '2026-11-10', payout_amount: 160 });
    expect(paid.status).toBe(200);
    expect(Number(sale().paid_amount)).toBe(100);
    expect(Number(sale(SECOND).paid_amount)).toBe(60);
    expect(sale().payout_short_amount).toBeNull();
    expect(sale(SECOND).payout_short_amount).toBeNull();
    expect((await november()).payouts).toBe(160);
  });
});

describe('a later full Mark Paid clears an earlier short-pay', () => {
  it('short-pay cleared', async () => {
    Object.assign(harness.db.sales[0], { unit_price: 100 });
    const batch = await post('/api/sales/mark-paid-batch', { sale_ids: [ids.sale], payout_date: '2026-11-10', payout_amount: 80 });
    expect(batch.status).toBe(200);
    expect(Number(sale().payout_short_amount)).toBe(20);
    expect((await post(`/api/sales/${ids.sale}/actions/reopen_sale`, {})).status).toBe(200);
    const paid = await post(`/api/sales/${ids.sale}/actions/mark_paid`, { paid_date: '2026-11-15', amount: '100', payout_account: 'Checking' });
    expect(paid.status).toBe(200);
    expect(Number(sale().paid_amount)).toBe(100);
    expect(sale().payout_short_amount).toBeNull();
    expect(sale().payout_account).toBe('Checking');
    const { items, hidden_items: hidden } = await listTodos(harness.prisma, ids.user, '2026-11-20');
    expect([...items, ...hidden].some((item) => String(item.key).startsWith('short-paid:'))).toBe(false);
  });

  it('a Mark Paid below what is expected records what is still short, as the batch does', async () => {
    Object.assign(harness.db.sales[0], { unit_price: 100 });
    await post('/api/sales/mark-paid-batch', { sale_ids: [ids.sale], payout_date: '2026-11-10', payout_amount: 80 });
    await post(`/api/sales/${ids.sale}/actions/reopen_sale`, {});
    const paid = await post(`/api/sales/${ids.sale}/actions/mark_paid`, { paid_date: '2026-11-15', amount: '90' });
    expect(paid.status).toBe(200);
    expect(Number(sale().paid_amount)).toBe(90);
    expect(Number(sale().payout_short_amount)).toBe(10);
  });
});
