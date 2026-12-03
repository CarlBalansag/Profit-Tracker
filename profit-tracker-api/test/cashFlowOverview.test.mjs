// GET /api/analytics/cashflow (services/cashFlow.js) and the Analytics
// additions that came with the Cash Flow / Analytics overhaul: store ROI,
// cashback by card, business expenses, last-period stats.
//
// Harness data: one card (closes 15th, due 10th, $5,000 limit); one purchase
// on it on 2026-09-01 (5 x $100 + $40 tax + $20 ship + $10 fees - $50 gift
// card = $520 charged); one unpaid sale of 2 units on 2026-09-03 for
// $150 x 2 - $15 commission - $12 shipping = $273; one $25 expense.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const harness = require('../../qa/harness.cjs');
const { computeCashFlow, computeCashFlowPeriod, _internal } = require('../services/cashFlow');

let server;
let baseUrl;

beforeAll(async () => {
  server = harness.app().listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});
beforeEach(() => harness.reset());
afterAll(() => server.close());

const get = async (path) => {
  const response = await fetch(`${baseUrl}${path}`);
  return { status: response.status, body: await response.json() };
};

// Runs the service against the harness's in-memory database at a fixed "now".
const at = (iso) => computeCashFlow(harness.prisma, harness.ids.user, new Date(iso));

describe('cash flow dates', () => {
  it('clamps a day past the end of a short month', () => {
    expect(_internal.dayInMonth(2026, 1, 31).toISOString().slice(0, 10)).toBe('2026-02-28');
  });
  it('finds the last close and next due around month edges', () => {
    const today = new Date('2026-09-20T00:00:00Z');
    expect(_internal.lastOccurrence(15, today).toISOString().slice(0, 10)).toBe('2026-09-15');
    expect(_internal.lastOccurrence(25, today).toISOString().slice(0, 10)).toBe('2026-08-25');
    expect(_internal.nextOccurrenceAfter(10, new Date('2026-09-15T00:00:00Z')).toISOString().slice(0, 10)).toBe('2026-10-10');
  });
});

describe('GET /api/analytics/cashflow', () => {
  it('responds for the signed-in user', async () => {
    harness.db.sales[0].workflow_status = 'WAITING_FOR_PAYMENT';
    const res = await get('/api/analytics/cashflow');
    expect(res.status).toBe(200);
    expect(res.body.summary.owedTotal).toBeCloseTo(273, 2);
    expect(res.body.monthly).toHaveLength(12);
    expect(res.body.tiedUp).toHaveLength(16);
  });

  it('lists the unpaid sale as owed, late once its expected payout date passes', async () => {
    harness.db.sales[0].workflow_status = 'WAITING_FOR_PAYMENT';
    const cf = await at('2026-09-30T12:00:00Z');
    expect(cf.owed).toHaveLength(1);
    const g = cf.owed[0];
    expect(g.name).toBe('QA Marketplace');
    expect(g.amount).toBeCloseTo(273, 2);
    expect(g.expectedDays).toBe(14); // no paid history, no buyer setting
    expect(g.items[0].expectedDate).toBe('2026-09-17');
    expect(g.items[0].lateDays).toBe(13);
    expect(g.state).toBe('late');
    expect(cf.summary.lateCount).toBe(1);
  });

  it('items sold together in one sale are one owed row and one sale', async () => {
    const [sale] = harness.db.sales;
    Object.assign(sale, { sale_group_id: 'g1', workflow_status: 'WAITING_FOR_PAYMENT' });
    harness.db.sales.push({ ...sale, id: '99999999-9999-4999-8999-0000000000a1', quantity: 1, unit_price: 50, commission_fee: 0, sale_shipping: 0 });
    const cf = await at('2026-09-30T12:00:00Z');
    expect(cf.owed).toHaveLength(1);
    expect(cf.owed[0].count).toBe(1);
    expect(cf.owed[0].items).toHaveLength(1);
    expect(cf.owed[0].items[0]).toMatchObject({ product: 'QA Multi-unit Sneaker + 1 more', itemCount: 2 });
    expect(cf.owed[0].items[0].amount).toBeCloseTo(323, 2);
    expect(cf.owed[0].amount).toBeCloseTo(323, 2);
  });

  it('keeps sales not taken in yet out of owed, in their own on-the-way list', async () => {
    // Legacy SOLD: not shipped yet.
    let cf = await at('2026-09-30T12:00:00Z');
    expect(cf.owed).toHaveLength(0);
    expect(cf.summary.owedTotal).toBe(0);
    expect(cf.summary.owedCount).toBe(0);
    expect(cf.summary.lateCount).toBe(0);
    expect(cf.onTheWay).toHaveLength(1);
    const g = cf.onTheWay[0];
    expect(g.name).toBe('QA Marketplace');
    expect(g.amount).toBeCloseTo(273, 2);
    expect(g.oldestDays).toBe(27);
    expect(g.items[0]).toMatchObject({ step: 'Waiting to ship', lateDays: 0, state: null });
    expect(cf.summary.onTheWay).toBeCloseTo(273, 2);
    expect(cf.summary.onTheWayCount).toBe(1);
    // Bills still count it: it is coming.
    expect(cf.summary.coverageGap).toBeCloseTo(273 - cf.summary.billsDue30, 2);

    // Delivered to the cash-out provider but not scanned in: still on the way.
    Object.assign(harness.db.sales[0], { workflow_type: 'CASHOUT', workflow_status: 'DELIVERED_TO_PROVIDER', delivered_at: new Date('2026-09-10T12:00:00Z') });
    cf = await at('2026-09-30T12:00:00Z');
    expect(cf.owed).toHaveLength(0);
    expect(cf.onTheWay[0].items[0].step).toBe('Not scanned in yet');

    // Scanned in: owed, and late by its expected date.
    harness.db.sales[0].workflow_status = 'SCANNED_IN';
    cf = await at('2026-09-30T12:00:00Z');
    expect(cf.onTheWay).toHaveLength(0);
    expect(cf.owed[0].items[0].step).toBeUndefined();
    expect(cf.owed[0].state).toBe('late');
    expect(cf.summary.owedTotal).toBeCloseTo(273, 2);
    expect(cf.summary.onTheWay).toBe(0);
  });

  it('drops a paid sale from owed and counts its payout as money in that month', async () => {
    Object.assign(harness.db.sales[0], { paid_at: new Date('2026-09-12T12:00:00Z'), workflow_status: 'PAID' });
    const cf = await at('2026-09-30T12:00:00Z');
    expect(cf.owed).toHaveLength(0);
    const sep = cf.monthly.find((m) => m.month === '2026-09');
    expect(sep.payouts).toBeCloseTo(273, 2);
    expect(sep.purchases).toBeCloseTo(520, 2);
    expect(sep.expenses).toBeCloseTo(25, 2);
    expect(sep.net).toBeCloseTo(273 - 520 - 25, 2);
    expect(cf.map.paidBack).toBeCloseTo(273, 2);
  });

  it('counts only the short amount of a short-paid sale as owed', async () => {
    Object.assign(harness.db.sales[0], { paid_at: new Date('2026-09-12T12:00:00Z'), paid_amount: 250, payout_short_amount: 23 });
    const cf = await at('2026-09-30T12:00:00Z');
    expect(cf.summary.owedTotal).toBeCloseTo(23, 2);
    expect(cf.monthly.find((m) => m.month === '2026-09').payouts).toBeCloseTo(250, 2);
  });

  it('leaves cancelled sales out of owed and money in', async () => {
    harness.db.sales[0].status = 'CANCELLED';
    const cf = await at('2026-09-30T12:00:00Z');
    expect(cf.owed).toHaveLength(0);
    expect(cf.summary.owedTotal).toBe(0);
  });

  it('estimates the card bill from the closed statement and checks payouts against it', async () => {
    // Statement Aug 15 -> Sep 15 holds the Sep 1 purchase; due Oct 10.
    const cf = await at('2026-09-20T12:00:00Z');
    const card = cf.cards[0];
    expect(card.statementBalance).toBeCloseTo(520, 2); // the $50 gift card was not charged to the card
    expect(card.statementDue).toBe('2026-10-10');
    expect(card.statementOpen).toBe(true);
    expect(card.utilizationPct).toBeCloseTo(card.balance / 50, 2);
    const bill = cf.coverage.find((b) => b.final);
    expect(bill.dueDate).toBe('2026-10-10');
    expect(bill.payoutsBefore).toBeCloseTo(273, 2);
    expect(bill.covered).toBe(false);
    expect(bill.gap).toBeCloseTo(273 - card.statementBalance, 2);
  });

  it('shows no open bill once the statement due date has passed', async () => {
    const cf = await at('2026-10-12T12:00:00Z');
    expect(cf.cards[0].statementOpen).toBe(false);
    expect(cf.coverage.filter((b) => b.final)).toHaveLength(0);
  });

  it('tracks stock and unpaid sales in cash tied up', async () => {
    const cf = await at('2026-09-30T12:00:00Z');
    const last = cf.tiedUp[cf.tiedUp.length - 1];
    expect(last.inventory).toBeCloseTo(520 * 3 / 5, 2);
    expect(last.unpaid).toBeCloseTo(273, 2);
    const beforePurchase = cf.tiedUp.find((w) => w.date < '2026-09-01');
    expect(beforePurchase.total).toBe(0);
  });

  it('splits unpaid sales into on the way vs delivered and waiting for payout', async () => {
    // Legacy SOLD with no delivery: still on its way.
    let cf = await at('2026-09-30T12:00:00Z');
    expect(cf.map.onTheWay).toBeCloseTo(273, 2);
    expect(cf.map.onTheWayCount).toBe(1);
    expect(cf.map.awaitingPayout).toBe(0);
    expect(cf.map.awaitingPayoutCount).toBe(0);
    expect(cf.summary.onTheWay).toBeCloseTo(273, 2);
    let last = cf.tiedUp[cf.tiedUp.length - 1];
    expect(last.onTheWay).toBeCloseTo(273, 2);
    expect(last.awaitingPayout).toBe(0);

    // Delivered on 2026-09-20: waiting for payout now, on its way before that.
    Object.assign(harness.db.sales[0], { workflow_status: 'WAITING_FOR_PAYMENT', delivered_at: new Date('2026-09-20T12:00:00Z') });
    cf = await at('2026-09-30T12:00:00Z');
    expect(cf.map.onTheWay).toBe(0);
    expect(cf.map.awaitingPayout).toBeCloseTo(273, 2);
    expect(cf.map.awaitingPayoutCount).toBe(1);
    expect(cf.map.unpaid).toBeCloseTo(273, 2);
    last = cf.tiedUp[cf.tiedUp.length - 1];
    expect(last.awaitingPayout).toBeCloseTo(273, 2);
    expect(last.unpaid).toBeCloseTo(273, 2);
    const weekBefore = cf.tiedUp.find((w) => w.date === '2026-09-16');
    expect(weekBefore.onTheWay).toBeCloseTo(273, 2);
    expect(weekBefore.awaitingPayout).toBe(0);

    // A new-workflow status past delivery counts as delivered even without a date.
    Object.assign(harness.db.sales[0], { workflow_status: 'SCANNED_IN', delivered_at: null });
    cf = await at('2026-09-30T12:00:00Z');
    expect(cf.map.awaitingPayout).toBeCloseTo(273, 2);
    Object.assign(harness.db.sales[0], { workflow_status: 'OUTBOUND' });
    cf = await at('2026-09-30T12:00:00Z');
    expect(cf.map.onTheWay).toBeCloseTo(273, 2);
  });

  it('only reads the signed-in user\'s records', async () => {
    harness.db.expense.push({ id: 'other-exp', user_id: harness.ids.other, name: 'Not mine', amount: 999, date: new Date('2026-09-05T12:00:00Z'), tax_version: 0 });
    const cf = await at('2026-09-30T12:00:00Z');
    expect(cf.monthly.find((m) => m.month === '2026-09').expenses).toBeCloseTo(25, 2);
  });
});

// Purchase and expense on 2026-09-01 ($520 + $25), sale on 2026-09-03 ($273 net).
const period = (q, iso = '2026-09-30T12:00:00Z') => computeCashFlowPeriod(harness.prisma, harness.ids.user, q, new Date(iso));

describe('Cash Flow tiles for a date range', () => {
  it('adds up sold, paid and spent in the last 30 days, next to the 30 before', async () => {
    const p = await period({ date: '30 Days' });
    expect([p.from, p.to]).toEqual(['2026-09-01', '2026-09-30']);
    expect(p.sold).toBeCloseTo(273, 2);
    expect(p.soldCount).toBe(1);
    expect(p.paid).toBe(0);
    expect(p.spent).toBeCloseTo(545, 2);
    expect(p.purchases).toBeCloseTo(520, 2);
    expect(p.expenses).toBeCloseTo(25, 2);
    expect([p.previous.from, p.previous.to]).toEqual(['2026-08-02', '2026-08-31']);
    expect(p.previous.sold).toBe(0);
    expect(p.previous.spent).toBe(0);
  });

  it('counts a payout on the day it was paid, not the day it sold', async () => {
    Object.assign(harness.db.sales[0], { paid_at: new Date('2026-10-02T12:00:00Z'), paid_amount: 270 });
    const sept = await period({ date: 'Custom', from: '2026-09-01', to: '2026-09-30' }, '2026-10-05T12:00:00Z');
    expect(sept.sold).toBeCloseTo(273, 2);
    expect(sept.paid).toBe(0);
    const week = await period({ date: '7 Days' }, '2026-10-05T12:00:00Z');
    expect(week.sold).toBe(0);
    expect(week.paid).toBeCloseTo(270, 2);
    expect(week.paidCount).toBe(1);
    expect(week.previous.sold).toBe(0);
  });

  it('leaves cancelled sales out and has nothing to compare for All Time', async () => {
    let p = await period({ date: 'All Time' });
    expect(p.from).toBeNull();
    expect(p.previous).toBeNull();
    expect(p.sold).toBeCloseTo(273, 2);
    harness.db.sales[0].status = 'CANCELLED';
    p = await period({ date: 'All Time' });
    expect(p.sold).toBe(0);
  });

  it('compares YTD with the same days last year', async () => {
    const p = await period({ date: 'YTD' });
    expect([p.from, p.to]).toEqual(['2026-01-01', '2026-09-30']);
    expect([p.previous.from, p.previous.to]).toEqual(['2025-01-01', '2025-09-30']);
  });

  it('is served at /api/analytics/cashflow/period and checks the range', async () => {
    const ok = await get('/api/analytics/cashflow/period?date=All%20Time');
    expect(ok.status).toBe(200);
    expect(ok.body.sold).toBeCloseTo(273, 2);
    expect((await get('/api/analytics/cashflow/period?date=Custom&from=2026-09-10')).status).toBe(400);
    expect((await get('/api/analytics/cashflow/period?date=Custom&from=2026-09-10&to=2026-09-01')).status).toBe(400);
    expect((await get('/api/analytics/cashflow/period?date=Forever')).status).toBe(400);
  });

  it('only counts the signed-in user\'s records', async () => {
    harness.db.expense.push({ id: 'other-exp-2', user_id: harness.ids.other, name: 'Not mine', amount: 999, date: new Date('2026-09-05T12:00:00Z'), tax_version: 0 });
    const p = await period({ date: '30 Days' });
    expect(p.expenses).toBeCloseTo(25, 2);
  });
});

describe('GET /api/analytics/dashboard overhaul fields', () => {
  it('adds profit and ROI per store from sold units', async () => {
    const res = await get('/api/analytics/dashboard?mode=All&date=All%20Time');
    const store = res.body.vendorBreakdown.find((v) => v.name === 'QA Store');
    expect(store.soldCost).toBeCloseTo(208, 2);
    expect(store.profit).toBeCloseTo(69.16, 2);
    expect(store.roi).toBeCloseTo(69.16 / 208 * 100, 1);
    expect(store.unitsSold).toBe(2);
  });

  it('groups sales by what one unit cost, with margin and ROI', async () => {
    const res = await get('/api/analytics/dashboard?mode=All&date=All%20Time');
    const bands = Object.fromEntries(res.body.priceBands.map((b) => [b.key, b]));
    expect(res.body.priceBands.map((b) => b.label)).toEqual(['Under $50', '$50–150', '$150–300', '$300+']);
    // 2 units costing $208 together = $104 each.
    expect(bands['50to150']).toMatchObject({ unitsSold: 2, salesCount: 1, revenue: 273, cost: 208, profit: 69.16 });
    expect(bands['50to150'].margin).toBeCloseTo(69.16 / 273 * 100, 1);
    expect(bands['50to150'].roi).toBeCloseTo(69.16 / 208 * 100, 1);
    expect(bands.under50).toMatchObject({ unitsSold: 0, margin: null, roi: null });
  });

  it('gives profit per unit for each store-to-channel route', async () => {
    harness.db.sales.push({ ...harness.db.sales[0], id: 'sale-direct', platform_id: null, quantity: 1, unit_price: 90, commission_fee: 0, sale_shipping: 0 });
    const res = await get('/api/analytics/dashboard?mode=All&date=All%20Time');
    const route = (channel) => res.body.storeChannels.find((r) => r.store === 'QA Store' && r.channel === channel);
    expect(route('QA Marketplace')).toMatchObject({ unitsSold: 2, profit: 69.16, profitPerUnit: 34.58, channelType: 'Marketplace', revenue: 273, cost: 208, cashback: 4.16 });
    // The sale behind it, so the page can show how the number was reached.
    expect(route('QA Marketplace').items).toEqual([{
      id: harness.ids.sale, product: 'QA Multi-unit Sneaker', date: '2026-09-03', units: 2, revenue: 273, cost: 208, cashback: 4.16, profit: 69.16,
    }]);
    expect(route('Direct')).toMatchObject({ unitsSold: 1, channelType: 'Direct' });
  });

  it('adds cashback and its rate per card', async () => {
    const res = await get('/api/analytics/dashboard?mode=All&date=All%20Time');
    const card = res.body.topCards[0];
    expect(card.cashback).toBeGreaterThan(0);
    expect(card.cashbackRate).toBeCloseTo(card.cashback / card.amount * 100, 1);
  });

  it('subtracts business expenses in the All view only', async () => {
    const all = await get('/api/analytics/dashboard?mode=All&date=All%20Time');
    expect(all.body.stats.businessExpenses).toBeCloseTo(25, 2);
    expect(all.body.stats.profitAfterExpenses).toBeCloseTo(all.body.stats.profit - 25, 2);
    const mk = await get('/api/analytics/dashboard?mode=Marketplace&date=All%20Time');
    expect(mk.body.stats.businessExpenses).toBeNull();
  });

  it('has no last period for All Time, and one for 30 Days', async () => {
    const all = await get('/api/analytics/dashboard?mode=All&date=All%20Time');
    expect(all.body.priorStats).toBeNull();
    const d30 = await get('/api/analytics/dashboard?mode=All&date=30%20Days');
    expect(d30.body.priorStats).not.toBeNull();
    expect(Array.isArray(d30.body.priorTrend)).toBe(true);
  });

  it('counts today and the 6 days before it as 7 Days, the same days as the calendar', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-09-09T12:00:00Z'));
    try {
      const week = async () => (await get('/api/analytics/dashboard?mode=All&date=7%20Days')).body;
      // Sep 3 is the first of the 7 days (Sep 3 - Sep 9).
      harness.db.sales[0].sale_date = new Date('2026-09-03T00:00:00Z');
      let res = await week();
      expect(res.stats.salesCount).toBe(1);
      expect(res.trendMeta).toEqual({ windowStart: '2026-09-03', windowEnd: '2026-09-09' });
      expect(res.profitCalendar.from).toBe('2026-09-03');
      // Sep 2 is the 8th day back: outside this week, inside the prior one.
      harness.db.sales[0].sale_date = new Date('2026-09-02T23:59:00Z');
      res = await week();
      expect(res.stats.salesCount).toBe(0);
      expect(res.priorStats).toMatchObject({ from: '2026-08-27', to: '2026-09-02', salesCount: 1 });
      const month = (await get('/api/analytics/dashboard?mode=All&date=30%20Days')).body;
      expect(month.trendMeta.windowStart).toBe('2026-08-11');
      expect(month.profitCalendar.from).toBe('2026-08-11');
    } finally {
      vi.useRealTimers();
    }
  });

  it('sends the profit calendar for exactly the days the filter covers', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-09-05T12:00:00Z'));
    try {
      const range = async (date) => (await get(`/api/analytics/dashboard?mode=All&date=${encodeURIComponent(date)}`)).body.profitCalendar;
      expect(await range('7 Days')).toMatchObject({ from: '2026-08-30', to: '2026-09-05' });
      expect(await range('30 Days')).toMatchObject({ from: '2026-08-07', to: '2026-09-05' });
      expect(await range('YTD')).toMatchObject({ from: '2026-01-01', to: '2026-09-05' });
      const all = await range('All Time');
      expect(all.from).toBe('2026-09-03'); // All Time starts at the first sale
      // The Sep 3 sale: 2 units at $150, less $15 commission and $12 shipping.
      expect(all.days).toEqual([{
        date: '2026-09-03', profit: 69.16, revenue: 273, cost: 208, sales: 1, units: 2,
        items: [{ id: harness.ids.sale, inventory_id: harness.ids.inventory, product: 'QA Multi-unit Sneaker', account: null, storeId: harness.ids.vendor, platform: 'QA Marketplace', units: 2, revenue: 273, cost: 208, profit: 69.16 }],
      }]);
      // An older sale moves the start back with it.
      harness.db.sales.push({ ...harness.db.sales[0], id: 'sale-old', sale_date: new Date('2024-02-10T12:00:00Z') });
      expect((await range('All Time')).from).toBe('2024-02-10');
      harness.db.sales.pop();
      harness.db.sales[0].sale_date = new Date('2026-08-20T12:00:00Z');
      expect((await range('7 Days')).days).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('moves a sale from the prior 30 days onto the matching day of this window', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-09-20T12:00:00Z'));
    try {
      const d30 = await get('/api/analytics/dashboard?mode=All&date=30%20Days');
      // Window starts Aug 21; prior window Jul 22 - Aug 20. The Sep 3 sale is in this window.
      expect(d30.body.priorStats.salesCount).toBe(0);
      harness.db.sales[0].sale_date = new Date('2026-08-10T12:00:00Z');
      const again = await get('/api/analytics/dashboard?mode=All&date=30%20Days');
      expect(again.body.priorStats.salesCount).toBe(1);
      expect(again.body.priorStats.totalRevenue).toBeCloseTo(273, 2);
      expect(again.body.priorTrend[0].date).toBe('2026-09-09');
    } finally {
      vi.useRealTimers();
    }
  });
});
