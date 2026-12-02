// Cash Flow's money out for buyer refunds, and what a card-paid label does to
// money owed. A buyer refund counts only while its sale does, and not when it
// was already taken out of the payout that was recorded.
import { beforeEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const harness = require('../../qa/harness.cjs');
const { computeCashFlow, computeCashFlowPeriod } = require('../services/cashFlow');
const { ids } = harness;

beforeEach(() => harness.reset());

const at = (iso) => computeCashFlow(harness.prisma, ids.user, new Date(iso));
const sept = (cf) => cf.monthly.find((m) => m.month === '2026-09');
const sale = () => harness.db.sales[0];
const refund = (extra) => harness.db.refund.push({
  id: `r${harness.db.refund.length + 1}`, user_id: ids.user, sale_id: ids.sale, inventory_id: null,
  amount: 40, quantity: 0, date: new Date('2026-09-20T12:00:00Z'), created_at: new Date(), ...extra,
});
// Fixture sale: 2 x $150 - $15 fee - $12 label = $273, sold 2026-09-03.
const paid = (extra = {}) => Object.assign(sale(), { paid_at: new Date('2026-09-12T12:00:00Z'), paid_amount: 233, workflow_status: 'PAID', ...extra });

describe('buyer refunds in money out', () => {
  it('counts a refund made after the payout as money out', async () => {
    paid();
    refund({ date: new Date('2026-09-20T12:00:00Z') });
    expect(sept(await at('2026-09-30T12:00:00Z')).buyerRefunds).toBe(40);
  });

  it('does not count a refund already taken out of the recorded payout, on the payout day or before', async () => {
    paid();
    refund({ id: 'r-before', date: new Date('2026-09-10T12:00:00Z') });
    refund({ id: 'r-same-day', date: new Date('2026-09-12T18:00:00Z') });
    const cf = await at('2026-09-30T12:00:00Z');
    expect(sept(cf).buyerRefunds).toBe(0);
  });

  it('counts a refund on an unpaid sale, since no payout has taken it out yet', async () => {
    refund({ date: new Date('2026-09-10T12:00:00Z') });
    expect(sept(await at('2026-09-30T12:00:00Z')).buyerRefunds).toBe(40);
  });

  it('drops the refund once its sale is cancelled and no longer counts', async () => {
    paid();
    refund();
    sale().status = 'CANCELLED';
    sale().workflow_status = 'CANCELLED';
    const cf = await at('2026-09-30T12:00:00Z');
    expect(sept(cf).buyerRefunds).toBe(0);
    expect(sept(cf).payouts).toBe(0);
  });

  it('only counts the refunds of the signed-in user\'s own sales', async () => {
    paid();
    refund({ sale_id: 'not-a-sale-of-mine', amount: 77, date: new Date('2026-09-25T12:00:00Z') });
    expect(sept(await at('2026-09-30T12:00:00Z')).buyerRefunds).toBe(0);
  });
});

describe('a label paid by card', () => {
  it('is added back to what the platform owes, since it never came out of the payout', async () => {
    Object.assign(sale(), { workflow_status: 'WAITING_FOR_PAYMENT', sale_shipping_payment_method_id: ids.card });
    const cf = await at('2026-09-30T12:00:00Z');
    expect(cf.summary.owedTotal).toBeCloseTo(285, 2);
  });

  it('counts the full 273 when the payout comes out of the platform\'s pocket', async () => {
    Object.assign(sale(), { workflow_status: 'WAITING_FOR_PAYMENT', sale_shipping_payment_method_id: null });
    expect((await at('2026-09-30T12:00:00Z')).summary.owedTotal).toBeCloseTo(273, 2);
  });
});

describe('Cash Flow tiles count items sold together as one sale', () => {
  it('counts a two-item sale once, with the money of both', async () => {
    Object.assign(sale(), { sale_group_id: 'g1' });
    harness.db.sales.push({ ...sale(), id: '99999999-9999-4999-8999-0000000000c1', unit_price: 50, quantity: 1, commission_fee: 0, sale_shipping: 0 });
    const p = await computeCashFlowPeriod(harness.prisma, ids.user, { date: '30 Days' }, new Date('2026-09-30T12:00:00Z'));
    expect(p.soldCount).toBe(1);
    expect(p.sold).toBeCloseTo(323, 2);
  });

  it('counts separate sales separately', async () => {
    harness.db.sales.push({ ...sale(), id: '99999999-9999-4999-8999-0000000000c2' });
    const p = await computeCashFlowPeriod(harness.prisma, ids.user, { date: '30 Days' }, new Date('2026-09-30T12:00:00Z'));
    expect(p.soldCount).toBe(2);
  });
});
