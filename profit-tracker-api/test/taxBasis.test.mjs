// The tax method comparison and the Year-end check, worked by hand.
import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { compareMethods, placeSale } = require('../services/taxBasis');
const { buildYearEndCheck, statusAt } = require('../services/yearEndCheck');
const { scheduleCBooks } = require('../services/scheduleCBooks');
const { expenseWorksheet } = require('../services/scheduleC');
const { derivedExpenseLines } = require('../services/derivedExpenses');
const { localNow } = require('../services/notificationRun');
const { isCalendarDay } = require('../services/userTime');

const clock = (today, zone = 'America/Los_Angeles') => ({
  zone, today, now: new Date(`${today}T12:00:00Z`),
  dayOf: (v) => { const d = new Date(v); return isCalendarDay(d) ? d.toISOString().slice(0, 10) : localNow(d, zone).date; },
});
const noon = (day) => new Date(`${day}T12:00:00Z`);
const sale = (over) => ({ quantity: 1, unit_price: 100, commission_fee: 0, sale_shipping: 0, refunded_amount: 0, refunded_qty: 0, restored_qty: 0, status: 'SOLD', workflow_type: 'STANDARD', platform: { name: 'eBay' }, paid_at: null, paid_amount: null, ...over });
const batch = (sales, over = {}) => ({ id: 'A', product_name: 'Console', purchase_date: noon('2026-02-01'), unit_purchase_cost: 40, qty_purchased: 10, sales_tax: 0, shipping_cost_inbound: 0, fees: 0, gift_card_amount: 0, refunded_amount: 0, refunded_qty: 0, cashback_rate: 0, cashback_earned: 0, sales, ...over });
const paid = (day, over = {}) => ({ workflow_status: 'PAID', status: 'PAID', paid_at: noon(day), paid_amount: 100, ...over });

async function compare(inventories, year, { time = clock('2027-02-01'), refunds = [], moves = new Map(), records = null } = {}) {
  const worksheet = await expenseWorksheet([], year, derivedExpenseLines(inventories), refunds);
  const out = compareMethods({ inventories, refunds, year, worksheet, bookArgs: { records }, movesBySale: moves, time });
  const books = scheduleCBooks({ inventories, year, worksheet, records });
  return { out, books, by: Object.fromEntries(out.methods.map((m) => [m.key, m])) };
}

describe('tax methods', () => {
  // Sold in December 2026: one paid and delivered in 2026, one delivered in
  // 2026 and paid in 2027, one delivered and paid in 2027, one still unpaid.
  const sales = () => [
    sale({ id: 's1', sale_date: noon('2026-12-01'), delivered_at: noon('2026-12-05'), ...paid('2026-12-10') }),
    sale({ id: 's2', sale_date: noon('2026-12-20'), delivered_at: noon('2026-12-24'), commission_fee: 10, ...paid('2027-01-05') }),
    sale({ id: 's3', sale_date: noon('2026-12-30'), delivered_at: noon('2027-01-03'), ...paid('2027-01-08') }),
    sale({ id: 's4', sale_date: noon('2026-12-15'), delivered_at: noon('2026-12-18'), workflow_status: 'WAITING_FOR_PAYMENT' }),
  ];

  it('puts income and cost in the year each method says, and nothing else moves', async () => {
    const { by, books } = await compare([batch(sales())], 2026);
    expect(by.sale_date.profit).toBe(books.netProfit);
    expect(by.sale_date.profit).toBe('230.00'); // 400 - 160 - 10
    expect([by.accrual_delivery.receipts, by.accrual_delivery.cogs, by.accrual_delivery.profit]).toEqual(['300.00', '120.00', '170.00']);
    // Income only when paid; cost of all three delivered; the fee waits with its payout.
    expect([by.cash_delivery.receipts, by.cash_delivery.cogs, by.cash_delivery.expenses, by.cash_delivery.profit]).toEqual(['100.00', '120.00', '0.00', '-20.00']);
    expect([by.cash_with_payment.cogs, by.cash_with_payment.profit]).toEqual(['40.00', '60.00']);
    expect(by.cash_delivery.moved_out).toEqual({ count: 3, amount: '300.00' });
  });

  it('counts what moved out once in the next year', async () => {
    const { by, books } = await compare([batch(sales())], 2027);
    expect(books.netProfit).toBe('0.00');
    expect(by.sale_date.profit).toBe('0.00');
    // s2 and s3 paid in 2027, s3 delivered in 2027, s2's fee.
    expect([by.cash_delivery.receipts, by.cash_delivery.cogs, by.cash_delivery.expenses, by.cash_delivery.profit]).toEqual(['200.00', '40.00', '10.00', '150.00']);
    expect(by.cash_delivery.moved_in).toEqual({ count: 2, amount: '200.00' });
  });

  it('leaves a label paid by card on its own date', async () => {
    const rows = [sale({ id: 'x', sale_date: noon('2026-12-20'), delivered_at: noon('2026-12-24'), sale_shipping: 8, sale_shipping_payment_method: { name: 'Card' }, ...paid('2027-01-05') })];
    const { by } = await compare([batch(rows)], 2026);
    expect(by.cash_delivery.expenses).toBe('8.00');
  });

  it('never recovers the cost before the goods were bought', async () => {
    const rows = [sale({ id: 'x', sale_date: noon('2026-12-20'), delivered_at: noon('2026-12-28'), ...paid('2026-12-30') })];
    const { by } = await compare([batch(rows, { purchase_date: noon('2027-01-02') })], 2026);
    expect([by.cash_delivery.receipts, by.cash_delivery.cogs]).toEqual(['100.00', '0.00']);
  });

  it('never moves cost the books left out: a cancelled purchase, or more sold than bought', async () => {
    const rows = [sale({ id: 'x', quantity: 5, sale_date: noon('2026-12-20'), workflow_status: 'OUTBOUND' })];
    const oversold = await compare([batch(rows, { qty_purchased: 4 })], 2026);
    expect([oversold.by.sale_date.cogs, oversold.by.cash_delivery.cogs]).toEqual(['160.00', '0.00']);
    const cancelled = await compare([batch(rows, { cancelled_at: noon('2026-12-22') })], 2026);
    expect([cancelled.by.sale_date.cogs, cancelled.by.cash_delivery.cogs]).toEqual(['0.00', '0.00']);
  });

  it('moves a buyer refund with the income it belongs to', async () => {
    const s = sale({ id: 'x', sale_date: noon('2026-12-01'), delivered_at: noon('2026-12-05'), refunded_amount: 15, ...paid('2027-01-10') });
    const refunds = [{ sale_id: 'x', amount: 15, date: noon('2026-12-20'), sale: s }];
    const y26 = await compare([batch([s])], 2026, { refunds });
    expect([y26.by.sale_date.returns, y26.by.cash_delivery.returns]).toEqual(['15.00', '0.00']);
    expect(y26.by.sale_date.profit).toBe(y26.books.netProfit);
    const y27 = await compare([batch([s])], 2027, { refunds });
    expect(y27.by.cash_delivery.returns).toBe('15.00');
  });

  it('keeps sale date equal to the books with a home office and mixed cents', async () => {
    const rows = [sale({ id: 'x', quantity: 3, unit_price: 19.99, sale_date: noon('2026-03-01'), commission_fee: 1.37 }), sale({ id: 'y', unit_price: 33.33, sale_date: noon('2026-04-01') })];
    const inv = batch(rows, { unit_purchase_cost: 7.77, sales_tax: 1.01, shipping_cost_inbound: 3.33, qty_purchased: 7 });
    const { by, books } = await compare([inv], 2026, { records: { trips: [], assets: [], setting: { year: 2026, home_office_sqft: 100, home_office_months: 12 }, mileageRates: {}, wages: 0 } });
    expect(by.sale_date.profit).toBe(books.netProfit);
  });

  it('says what the current year becomes if everything on the way arrives', async () => {
    const rows = [sale({ id: 'x', sale_date: noon('2026-12-20'), workflow_status: 'OUTBOUND' })];
    const { by } = await compare([batch(rows)], 2026, { time: clock('2026-12-28') });
    expect(by.cash_delivery.profit).toBe('0.00');
    expect(by.cash_delivery.if_all_arrive).toEqual({ count: 1, profit: '-40.00' });
    expect((await compare([batch(rows)], 2026)).by.cash_delivery.if_all_arrive).toBe(null);
  });
});

describe('where a sale with a missing date belongs', () => {
  const base = { id: 'x', sale_date: noon('2026-12-20'), workflow_status: 'PAID' };
  it('uses the only year it can be, and is uncertain otherwise', () => {
    const inYear = placeSale(sale({ ...base, workflow_type: 'CASHOUT', workflow_status_changed_at: '2026-12-28T20:00:00.123Z' }), { time: clock('2027-02-01') });
    expect([inYear.payment, inYear.delivery]).toEqual([{ state: 'known', year: 2026 }, { state: 'known', year: 2026 }]);
    const across = placeSale(sale({ ...base, workflow_status_changed_at: '2027-01-03T20:00:00.123Z' }), { time: clock('2027-02-01') });
    expect([across.payment.state, across.delivery.state]).toEqual(['uncertain', 'uncertain']);
    // History settles the delivery but not the payment.
    const moves = [{ at: '2026-12-29T20:00:00.123Z', from: 'OUTBOUND', to: 'WAITING_FOR_PAYMENT' }];
    const settled = placeSale(sale({ ...base, workflow_status_changed_at: '2027-01-03T20:00:00.123Z' }), { moves, time: clock('2027-02-01') });
    expect([settled.payment.state, settled.delivery]).toEqual(['uncertain', { state: 'known', year: 2026 }]);
  });

  it('does not take a marketplace payment as proof the item arrived', () => {
    const at = (over, today = '2027-02-01') => placeSale(sale({ ...base, ...paid('2026-12-28'), workflow_status_changed_at: '2026-12-28T20:00:00.123Z', ...over }), { time: clock(today) }).delivery;
    expect(at({}).state).toBe('uncertain');
    expect(at({}, '2026-12-28').state).toBe('uncertain');
    // A cash-out pays once it has the item, and a sale from March has long arrived.
    expect(at({ platform: { name: 'Group', type: 'Cashout' } })).toEqual({ state: 'known', year: 2026 });
    expect(at({ sale_date: noon('2026-03-01') })).toEqual({ state: 'known', year: 2026 });
    expect(at({ sale_date: noon('2026-11-15') }).state).toBe('uncertain');
  });

  it('leaves an uncertain sale out of the total and counts it', async () => {
    const { by } = await compare([batch([sale({ ...base, workflow_status_changed_at: '2027-01-03T20:00:00.123Z' })])], 2026);
    expect(by.cash_delivery.receipts).toBe('0.00');
    expect(by.cash_delivery.uncertain).toEqual({ count: 1, amount: '100.00' });
  });

  it('reads a real timestamp in the user’s zone and a picked day as it is', () => {
    const late = { ...base, workflow_status: 'WAITING_FOR_PAYMENT', delivered_at: '2027-01-01T07:30:00.500Z' }; // 11:30 PM Dec 31 Pacific
    expect(placeSale(sale(late), { time: clock('2027-02-01') }).delivery.year).toBe(2026);
    expect(placeSale(sale(late), { time: clock('2027-02-01', 'America/New_York') }).delivery.year).toBe(2027);
    expect(placeSale(sale({ ...late, delivered_at: '2027-01-01T00:00:00.000Z' }), { time: clock('2027-02-01') }).delivery.year).toBe(2027);
  });
});

describe('year-end check', () => {
  const check = async (inventories, year, { time = clock('2027-02-01'), moves, expenses = [] } = {}) => {
    const worksheet = await expenseWorksheet(expenses, year, derivedExpenseLines(inventories), []);
    const books = scheduleCBooks({ inventories, year, worksheet });
    const out = buildYearEndCheck({ year, inventories, worksheet, books, time, ...(moves ? { moves } : {}) });
    return { out, line: (key) => out.lines.find((l) => l.key === key) };
  };

  it('shows each sale as it stood on December 31', async () => {
    const rows = [
      sale({ id: 'later', sale_date: noon('2026-06-01'), delivered_at: noon('2026-06-05'), ...paid('2027-01-05') }),
      sale({ id: 'open', sale_date: noon('2026-12-01'), delivered_at: noon('2026-12-05'), workflow_status: 'WAITING_FOR_PAYMENT' }),
      sale({ id: 'done', sale_date: noon('2026-12-02'), delivered_at: noon('2026-12-05'), ...paid('2026-12-31') }),
      sale({ id: 'cancelled-after', sale_date: noon('2026-12-03'), status: 'CANCELLED', workflow_status: 'CANCELLED', cancelled_at: '2027-01-10T18:00:00.100Z' }),
      sale({ id: 'cancelled-before', sale_date: noon('2026-12-03'), status: 'CANCELLED', workflow_status: 'CANCELLED', cancelled_at: '2026-12-10T18:00:00.100Z' }),
      sale({ id: 'next-year', sale_date: noon('2027-01-02'), workflow_status: 'WAITING_FOR_PAYMENT' }),
    ];
    const { line } = await check([batch(rows)], 2026);
    expect(line('unpaid').records.map((r) => r.sale_id)).toEqual(['later', 'open', 'cancelled-after']);
    expect(line('unpaid').amount).toBe('300.00');
    expect(line('paid_later').records.map((r) => r.sale_id)).toEqual(['later']);
    const next = await check([batch(rows)], 2027);
    expect(next.line('earlier_paid').records.map((r) => r.sale_id)).toEqual(['later']);
    expect(next.out).toMatchObject({ state: 'open', as_of: '2027-02-01' });
  });

  it('asks for missing payment and delivery details, and counts what it cannot tell', async () => {
    const rows = [
      sale({ id: 'no-date', sale_date: noon('2026-12-28'), workflow_status: 'PAID', workflow_status_changed_at: '2027-01-04T18:00:00.100Z', commission_fee: 10 }),
      sale({ id: 'no-amount', sale_date: noon('2026-05-01'), ...paid('2026-05-09', { paid_amount: null }) }),
      sale({ id: 'no-delivery', sale_date: noon('2026-05-01'), workflow_status: 'WAITING_FOR_PAYMENT' }),
    ];
    const { line } = await check([batch(rows)], 2026);
    expect(line('paid_no_date')).toMatchObject({ count: 1, amount: '90.00' });
    expect(line('paid_no_amount').records.map((r) => r.sale_id)).toEqual(['no-amount', 'no-date']);
    expect(line('delivered_no_date').records.map((r) => r.sale_id)).toEqual(['no-delivery', 'no-date']);
    expect(line('unpaid')).toMatchObject({ count: 1, uncertain: 1 });
    const moves = { sales: new Map([['no-date', [{ at: '2027-01-04T18:00:00.100Z', from: 'OUTBOUND', to: 'PAID' }]]]), purchases: new Map(), since: '2026-01-01T18:00:00.100Z' };
    expect((await check([batch(rows)], 2026, { moves })).line('unpaid')).toMatchObject({ count: 2, uncertain: 0 });
  });

  it('lists stock and preorders as of the year end', async () => {
    const preorder = batch([], { id: 'P', product_name: 'Preorder', purchase_date: noon('2026-12-10'), qty_purchased: 2, receiving_status: 'RECEIVED', received_at: '2027-01-08T18:00:00.100Z', receiving_status_changed_at: '2027-01-08T18:00:00.100Z' });
    const moves = { sales: new Map(), purchases: new Map([['P', [{ at: '2027-01-08T18:00:00.100Z', from: 'PRE_ORDER', to: 'RECEIVED' }]]]), since: '2026-01-01T18:00:00.100Z' };
    const { line } = await check([batch([sale({ id: 's', quantity: 4, sale_date: noon('2026-05-01') })]), preorder], 2026, { moves });
    expect(line('inventory')).toMatchObject({ count: 8, start: '0.00', amount: '320.00' });
    expect(line('preorders')).toMatchObject({ count: 1, amount: '80.00' });
  });

  it('keeps a preorder cancelled in January, and counts one it cannot tell', async () => {
    const po = (over) => batch([], { purchase_date: noon('2026-12-10'), qty_purchased: 2, receiving_status: 'PRE_ORDER', receiving_status_changed_at: '2026-12-10T18:00:00.100Z', ...over });
    const { line } = await check([
      po({ id: 'after', cancelled_at: '2027-01-05T18:00:00.100Z', cancel_kind: 'not_charged' }),
      po({ id: 'before', cancelled_at: '2026-12-20T18:00:00.100Z', cancel_kind: 'not_charged' }),
      po({ id: 'unknown', receiving_status: 'ON_HAND', received_at: '2027-02-01T18:00:00.100Z', receiving_status_changed_at: '2027-02-01T18:00:00.100Z' }),
    ], 2026);
    expect(line('preorders').records.map((r) => r.inventory_id)).toEqual(['after']);
    expect(line('preorders').uncertain).toBe(1);
    expect(line('inventory').records.map((r) => r.inventory_id)).toEqual(['unknown']);
  });

  it('does not call a sale unpaid when it was paid, then returned in January', async () => {
    const row = sale({ id: 'r', sale_date: noon('2026-12-10'), status: 'RETURNED', workflow_status: 'RETURNED', returned_at: '2027-01-10T18:00:00.100Z', workflow_status_changed_at: '2027-01-10T18:00:00.100Z' });
    const moves = { sales: new Map([['r', [{ at: '2026-12-22T18:00:00.100Z', from: 'OUTBOUND', to: 'PAID' }, { at: '2027-01-10T18:00:00.100Z', from: 'PAID', to: 'RETURNED' }]]]), purchases: new Map(), since: '2026-01-01T18:00:00.100Z' };
    expect((await check([batch([row])], 2026, { moves })).line('unpaid')).toMatchObject({ count: 0, uncertain: 0 });
    expect((await check([batch([row])], 2026)).line('unpaid')).toMatchObject({ count: 0, uncertain: 1 });
  });

  it('lists an older sale whose missing date could fall in this year', async () => {
    const row = sale({ id: 'old', sale_date: noon('2025-12-28'), workflow_status: 'PAID', workflow_status_changed_at: '2026-01-04T18:00:00.100Z' });
    const { line } = await check([batch([row], { purchase_date: noon('2025-12-01') })], 2026);
    expect(line('paid_no_date').count).toBe(1);
    expect(line('delivered_no_date').count).toBe(1);
  });

  it('has nothing to check in a year that has not started', async () => {
    expect((await check([], 2030)).out).toMatchObject({ state: 'future', lines: [] });
  });

  it('reads a past status from the dates, then the history, and never guesses', () => {
    const { dayOf } = clock('2027-02-01');
    const at = (o) => statusAt('2026-12-31', { dayOf, ...o });
    expect(at({ current: 'PAID', changedAt: '2027-01-01T07:59:00.100Z' })).toBe('PAID'); // 11:59 PM Dec 31 Pacific
    expect(at({ current: 'PAID', changedAt: '2027-01-01T08:01:00.100Z' })).toBe(undefined);
    expect(at({ current: 'PAID', changedAt: '2027-01-05T08:01:00.100Z', moves: [{ at: '2026-12-30T08:01:00.100Z', from: 'A', to: 'B' }, { at: '2027-01-05T08:01:00.100Z', from: 'B', to: 'PAID' }] })).toBe('B');
    // The first logged move only speaks for days the history covers.
    const first = { current: 'PAID', changedAt: '2027-01-05T08:01:00.100Z', moves: [{ at: '2027-01-05T08:01:00.100Z', from: 'B', to: 'PAID' }] };
    expect(at({ ...first, since: '2026-06-01T08:01:00.100Z' })).toBe('B');
    expect(at({ ...first, since: '2027-01-02T08:01:00.100Z' })).toBe(undefined);
  });
});

describe('a label logged as two expenses', () => {
  const label = [{ id: 'sale:s:shipping', source: 'sale', category: 'SHIPPING_LABEL', name: 'Console · Shipping label', product_name: 'Console', amount: 30, date: noon('2026-08-31'), sale_id: 's' }];
  const expense = (id, amount, name = 'eBay shipping label', day = '2026-09-14') => ({ id, name, amount, category: 'SHIPPING', date: noon(day), tax_details: null });
  const flagged = async (expenses, lines = label) => (await expenseWorksheet(expenses, 2026, lines, [])).rows.filter((r) => r.possible_duplicate_of).map((r) => r.id);

  it('flags both parts when they add up to the label', async () => {
    expect(await flagged([expense('a', 17.1), expense('b', 12.9), expense('c', 5)])).toEqual(['a', 'b']);
  });
  it('leaves other amounts, other kinds of expense and far-off dates alone', async () => {
    expect(await flagged([expense('a', 17.1), expense('b', 12.8)])).toEqual([]);
    expect(await flagged([expense('a', 17.1, 'Lunch'), expense('b', 12.9, 'Tape')].map((e) => ({ ...e, category: 'OTHER' })))).toEqual([]);
    expect(await flagged([expense('a', 17.1), expense('b', 12.9, 'eBay shipping label', '2026-11-14')])).toEqual([]);
  });
  it('does not pair against a label already matched by one expense', async () => {
    const near = [{ ...label[0], date: noon('2026-09-12') }];
    expect(await flagged([expense('one', 30), expense('a', 17.1), expense('b', 12.9)], near)).toEqual(['one']);
  });
});

describe('year-end check: expenses still to sort out', () => {
  it('lists the year’s unreviewed and possibly duplicated expenses only', async () => {
    const expense = (id, day, amount = 12.5) => ({ id, name: 'Boxes', amount, category: 'Supplies', date: noon(day), tax_details: null });
    const worksheet = await expenseWorksheet([expense('a', '2026-03-01'), expense('b', '2026-03-01'), { ...expense('next', '2027-03-01'), tax_details: { paid_date: '2027-03-01' } }], 2026, [], []);
    const books = scheduleCBooks({ inventories: [], year: 2026, worksheet });
    const { lines } = buildYearEndCheck({ year: 2026, inventories: [], worksheet, books, time: clock('2027-02-01') });
    const line = (key) => lines.find((l) => l.key === key);
    expect(line('unreviewed_expenses')).toMatchObject({ count: 2, amount: '25.00' });
    expect(line('unreviewed_expenses').records.map((r) => r.expense_id)).toEqual(['a', 'b']);
    expect(line('duplicate_expenses').count).toBeGreaterThan(0);
  });
});
