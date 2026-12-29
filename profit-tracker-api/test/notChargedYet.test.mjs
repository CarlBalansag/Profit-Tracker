// "Not charged yet": an order the store hasn't charged the card for. It is on
// no statement, balance or net to pay until it ships (or is charged by hand),
// and from then on it is billed on the day it was charged, not the day it was
// ordered. Made-up card: closes on the 15th, due on the 10th.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const harness = require('../../qa/harness.cjs');
const { computeCardDashboard } = require('../services/cardNetToPay');
const { cardLedger, settleCards } = require('../services/cardLedger');
const { listCardBills } = require('../services/cardBills');
const { computeCashFlow, computeCashFlowPeriod } = require('../services/cashFlow');
const { reconcileCandidates } = require('../services/bookkeeping');
const { buildCalendarFeed } = require('../services/calendarFeed');
const { chargeChange, settleShipped } = require('../services/cardCharge');
const { userDays } = require('../services/cardLedger');
const { measure } = require('../services/goalProgress');
const { ids, prisma } = harness;
const TODAY = '2026-12-27';
const noon = (day) => new Date(`${day}T12:00:00.000Z`);
const isoDay = (d) => (d ? new Date(d).toISOString().slice(0, 10) : null);

let server;
let baseUrl;
let realToday;
beforeAll(async () => {
  server = harness.app().listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});
afterAll(() => server.close());
beforeEach(async () => {
  harness.reset();
  harness.db.inventory = [];
  harness.db.sales = [];
  harness.db.expense = [];
  harness.db.paymentMethod.push({ id: DEBIT, user_id: ids.user, name: 'QA Debit', type: 'Debit', default_cashback_rate: 0, category_rates: '[]' });
  realToday = (await userDays(prisma, ids.user))(new Date());
});

const DEBIT = '66666666-6666-4666-8666-66666666666d';
const send = async (method, path, body) => {
  const response = await fetch(`${baseUrl}${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, body: await response.json() };
};
let nextId = 1;
async function tool(name, args = {}) {
  const response = await fetch(`${baseUrl}/mcp`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method: 'tools/call', params: { name, arguments: args } }),
  });
  const payload = await response.json();
  if (payload.error) return { isError: true, data: payload.error.message };
  const text = payload.result.content?.[0]?.text;
  return { isError: payload.result.isError || false, data: text && !payload.result.isError ? JSON.parse(text) : text };
}
const row = (id) => harness.db.inventory.find((r) => r.id === id);
const only = () => harness.db.inventory[0];
const seed = (over = {}) => {
  const made = {
    id: ids.inventory, user_id: ids.user, product_name: 'Console', vendor_id: ids.vendor, payment_method_id: ids.card, unit_purchase_cost: 100, qty_purchased: 2, qty_on_hand: 2,
    sales_tax: 10, shipping_cost_inbound: 0, fees: 0, gift_card_amount: 0, cashback_earned: 0, refunded_amount: 0, refunded_qty: 0,
    status: 'PURCHASED', receiving_status: 'PURCHASED', purchase_date: noon('2026-12-10'), created_at: new Date(), tracking_number: null, order_number: null,
    cancelled_at: null, cancel_kind: null, not_charged_yet: false, card_charged_date: null, ...over,
  };
  harness.db.inventory.push(made);
  return made;
};
const uncharged = (over = {}) => seed({ not_charged_yet: true, ...over });
const seedSale = (over = {}) => {
  harness.db.sales.push({
    id: ids.sale, inventory_id: ids.inventory, platform_id: ids.platform, quantity: 2, unit_price: 150, commission_fee: 0, sale_shipping: 0, status: 'SOLD',
    workflow_type: 'STANDARD_MARKETPLACE', workflow_status: 'AWAITING_SHIPMENT', sale_date: noon('2026-12-11'), refunded_amount: 0, refunded_qty: 0, restored_qty: 0, tracking_number: null, ...over,
  });
};
const card = async (month = '2026-12', today = TODAY) => (await computeCardDashboard(prisma, ids.user, month, { today })).cards.find((c) => c.id === ids.card);
const flipped = (r = only()) => ({ flag: r.not_charged_yet, date: isoDay(r.card_charged_date) });
const newPurchase = (over = {}) => ({ product_name: 'Console', vendor_id: ids.vendor, payment_method_id: ids.card, purchase_date: '2026-12-10', unit_purchase_cost: 100, qty_purchased: 2, ...over });
const base = { item: 'Console', qty: 2, unit_cost: 100, store: 'QA Store', card_used: 'QA Credit Card', purchase_date: '2026-12-10' };

describe('a purchase saved without the new fields', () => {
  it('is charged on its purchase date, as before', async () => {
    const made = await send('POST', '/api/inventory', newPurchase());
    expect(made.status).toBe(200);
    expect(flipped(row(made.body.id))).toEqual({ flag: false, date: null });
    const c = await card();
    expect(c).toMatchObject({ totalSpend: 200, amountToPay: 200 });
    expect(c.ledger).toMatchObject({ est_reselling_balance: 200, uncharged_reselling_total: 0, uncharged_count: 0 });
  });

  it('reads the same for a row that has no such columns at all', async () => {
    const r = seed();
    delete r.not_charged_yet;
    delete r.card_charged_date;
    expect((await card()).ledger).toMatchObject({ est_reselling_balance: 210, uncharged_reselling_total: 0 });
  });
});

describe('not charged yet', () => {
  it.each([['Pre Order', 'PRE_ORDER'], ['PURCHASED', 'PURCHASED']])('%s: is left out of every card figure and listed apart', async (status, receiving) => {
    const made = await send('POST', '/api/inventory', newPurchase({ status, not_charged_yet: true }));
    expect(made.status).toBe(200);
    expect(row(made.body.id)).toMatchObject({ not_charged_yet: true, receiving_status: receiving });
    const c = await card();
    expect(c).toMatchObject({ totalSpend: 0, amountToPay: 0, cashbackEarned: 0, txnCount: 0, items: [] });
    expect(c.ledger).toMatchObject({ est_reselling_balance: 0, utilization_pct: 0, uncharged_reselling_total: 200, uncharged_count: 1 });
    expect(c.ledger.current_cycle.reselling_spend).toBe(0);
    const ledger = await cardLedger(prisma, ids.user, ids.card, TODAY);
    expect(ledger.uncharged).toEqual([expect.objectContaining({ inventory_id: made.body.id, name: 'Console', date: '2026-12-10', amount: 200 })]);
    expect(ledger.cycles.flatMap((x) => x.rows)).toEqual([]);
  });

  it('is on no bill, Cash Flow balance, goal or Settings total', async () => {
    uncharged();
    const bills = await listCardBills(prisma, ids.user, { today: TODAY });
    expect(bills.bills.every((b) => !b.reselling_net_to_pay)).toBe(true);
    expect(bills.totals).toMatchObject({ uncharged_reselling_total: 210, uncharged_count: 1 });
    expect(bills.uncharged_by_card).toEqual([{ payment_method_id: ids.card, card_name: 'QA Credit Card', last4: null, uncharged_reselling_total: 210, uncharged_count: 1 }]);
    const flow = await computeCashFlow(prisma, ids.user, noon(TODAY));
    expect(JSON.stringify(flow.cards || flow.cardBalances)).not.toContain('210');
    const methods = await send('GET', '/api/payment-methods');
    expect(methods.body.find((m) => m.id === ids.card).total_spend).toBe(0);
  });

  it('stays out of the calendar until it is charged, then is due from the charge date', async () => {
    uncharged({ purchase_date: noon('2026-11-20') });
    const due = async () => (await send('GET', '/api/calendar-events/auto?month=2027-01')).body.filter((e) => e.type === 'credit_due').map((e) => e.date);
    expect(await due()).toEqual([]);
    Object.assign(only(), { not_charged_yet: false, card_charged_date: noon('2027-01-02') });
    expect(await due()).toEqual(['2027-02-10']);
  });

  it.each([
    ['a debit card', { payment_method_id: DEBIT }, /credit card/],
    ['one already shipped', { status: 'SHIPPED_IN' }, /shipped/],
    ['one already here', { status: 'On Hand' }, /shipped/],
    ['one with a tracking number', { tracking_number: '9400111899223856928499' }, /shipped/],
    ['one with a charge date too', { card_charged_date: '2026-12-11' }, /not both/],
  ])('is refused on %s, and nothing is saved', async (_label, over, message) => {
    const made = await send('POST', '/api/inventory', newPurchase({ not_charged_yet: true, ...over }));
    expect(made.status).toBe(400);
    expect(made.body.error).toMatch(message);
    expect(harness.db.inventory).toHaveLength(0);
  });

  it('works for every item on one receipt', async () => {
    const made = await send('POST', '/api/inventory/batch', { items: [newPurchase({ not_charged_yet: true }), newPurchase({ product_name: 'Game', not_charged_yet: true })] });
    expect(made.status).toBe(200);
    expect(harness.db.inventory.map((r) => r.not_charged_yet)).toEqual([true, true]);
    expect((await card()).ledger).toMatchObject({ uncharged_reselling_total: 400, uncharged_count: 2 });
  });
});

describe('it becomes charged by itself', () => {
  const done = () => ({ flag: false, date: realToday });
  it.each([
    ['tracking added', () => send('POST', `/api/inventory/${ids.inventory}/actions/add_tracking`, { tracking_number: '9400111899223856928499' })],
    ['marked on hand', () => send('POST', `/api/inventory/${ids.inventory}/actions/mark_on_hand`, {})],
    ['status corrected to Inbound', () => send('POST', `/api/inventory/${ids.inventory}/actions/correct_status`, { receiving_status: 'INBOUND' })],
    ['edited to Shipped In', () => send('PUT', `/api/inventory/${ids.inventory}`, { status: 'SHIPPED_IN' })],
    ['edited to On Hand while the form still says not charged', () => send('PUT', `/api/inventory/${ids.inventory}`, { status: 'On Hand', not_charged_yet: true })],
    ['tracking typed in the edit', () => send('PUT', `/api/inventory/${ids.inventory}`, { tracking_number: '9400111899223856928499' })],
    ['the edit window', () => send('PUT', `/api/inventory/${ids.inventory}/transaction`, { inventory: { status: 'On Hand', not_charged_yet: true }, sales: [] })],
    ['update_purchase tracking', () => tool('update_purchase', { purchase_id: ids.inventory, tracking_number: '9400111899223856928499' })],
    ['update_shipment status', () => tool('update_shipment', { item_id: ids.inventory, status: 'ON_HAND' })],
  ])('%s', async (_label, act) => {
    uncharged();
    const res = await act();
    expect(res.isError || (res.status && res.status !== 200) ? res : null).toBeNull();
    expect(flipped()).toEqual(done());
    expect(isoDay(only().purchase_date)).toBe('2026-12-10');
  });

  it('when every item sharing a tracking number changes at once', async () => {
    // A first number is never on an uncharged row in the app; an old one could be.
    uncharged({ tracking_number: '9400111899223856928499' });
    const res = await send('POST', '/api/inventory/tracking-status', { tracking_number: '9400111899223856928499', status: 'INBOUND', ids: [ids.inventory] });
    expect(res.status).toBe(200);
    expect(flipped()).toEqual(done());
  });

  it('when its sale gets tracking (a cash-out shipped straight there)', async () => {
    uncharged({ qty_on_hand: 0 });
    seedSale();
    const res = await send('POST', `/api/sales/${ids.sale}/actions/add_outbound_tracking`, { tracking_number: '9400111899223856928499' });
    expect(res.status).toBe(200);
    expect(flipped()).toEqual(done());
  });

  it('when update_sale puts tracking on its sale', async () => {
    uncharged({ qty_on_hand: 0 });
    seedSale();
    const res = await tool('update_sale', { sale_id: ids.sale, tracking_number: '9400111899223856928499' });
    expect(res.isError).toBe(false);
    expect(flipped()).toEqual(done());
  });

  it('keeps the charge date it was given', async () => {
    uncharged();
    const res = await tool('update_purchase', { purchase_id: ids.inventory, tracking_number: '9400111899223856928499', card_charged_date: '2026-12-12' });
    expect(res.isError).toBe(false);
    expect(res.data).toMatchObject({ not_charged_yet: false, card_charged_date: '2026-12-12' });
    expect(flipped()).toEqual({ flag: false, date: '2026-12-12' });
  });

  it('a sale recorded before it ships, or any other edit, leaves it alone', async () => {
    uncharged();
    seedSale();
    await send('PUT', `/api/inventory/${ids.inventory}`, { order_number: 'A-1', not_charged_yet: true });
    await send('PUT', `/api/sales/${ids.sale}`, { unit_price: 160 });
    expect(only().order_number).toBe('A-1');
    expect(flipped()).toEqual({ flag: true, date: null });
  });

  it('a shipped row whose flag was missed still counts, from the day it shipped', async () => {
    uncharged({ receiving_status: 'INBOUND', receiving_status_changed_at: noon('2026-12-20') });
    expect((await card()).ledger).toMatchObject({ uncharged_reselling_total: 0, est_reselling_balance: 210, current_cycle: { reselling_spend: 210 } });
    expect((await card()).totalSpend).toBe(210);
  });

  it('never changes a purchase that was already charged', async () => {
    seed();
    await send('POST', `/api/inventory/${ids.inventory}/actions/mark_on_hand`, {});
    expect(flipped()).toEqual({ flag: false, date: null });
  });
});

describe('undo never hides a charge while the order is still shipped', () => {
  const T = '9400111899223856928499';
  const SECOND = '66666666-6666-4666-8666-6666666666a2';
  const ship = (id) => send('POST', `/api/sales/${id}/actions/add_outbound_tracking`, { tracking_number: T });
  const newest = () => harness.db.activityLog.filter((e) => !e.undone_at).at(-1).id;
  const undo = (id) => send('POST', `/api/activity/${id}/undo`, {});

  it('one of two sales undone', async () => {
    uncharged({ qty_on_hand: 0 });
    seedSale({ quantity: 1 });
    seedSale({ id: SECOND, quantity: 1 });
    await ship(ids.sale);
    const first = newest();
    expect((await ship(SECOND)).status).toBe(200);
    expect((await undo(first)).status).toBe(200);
    expect(flipped()).toEqual({ flag: false, date: realToday });
  });

  it('the purchase\'s own tracking undone after its sale shipped', async () => {
    uncharged({ qty_on_hand: 0 });
    seedSale();
    await send('PUT', `/api/inventory/${ids.inventory}`, { tracking_number: T });
    const first = newest();
    await ship(ids.sale);
    expect((await undo(first)).status).toBe(200);
    expect(only().tracking_number).toBeNull();
    expect(flipped()).toEqual({ flag: false, date: realToday });
  });

  it('a status action undone after its sale shipped', async () => {
    uncharged({ qty_on_hand: 0 });
    seedSale();
    await send('POST', `/api/inventory/${ids.inventory}/actions/mark_on_hand`, {});
    const first = newest();
    await ship(ids.sale);
    expect((await undo(first)).status).toBe(200);
    expect(only().receiving_status).toBe('PURCHASED');
    expect(flipped()).toEqual({ flag: false, date: realToday });
  });

  it('a hand-made untick undone after its sale shipped', async () => {
    uncharged({ qty_on_hand: 0 });
    seedSale();
    await send('PUT', `/api/inventory/${ids.inventory}`, { not_charged_yet: false, card_charged_date: '2026-12-12' });
    const first = newest();
    await ship(ids.sale);
    expect((await undo(first)).status).toBe(200);
    expect(flipped()).toEqual({ flag: false, date: '2026-12-12' });
  });

  it('a sale step corrected back, the order marked waiting, then the correction undone', async () => {
    seed({ qty_on_hand: 0 });
    seedSale({ workflow_status: 'OUTBOUND' });
    expect((await send('POST', `/api/sales/${ids.sale}/actions/correct_status`, { workflow_status: 'AWAITING_SHIPMENT' })).status).toBe(200);
    const correction = newest();
    expect((await send('PUT', `/api/inventory/${ids.inventory}`, { not_charged_yet: true })).status).toBe(200);
    expect((await undo(correction)).status).toBe(200);
    expect(harness.db.sales[0].workflow_status).toBe('OUTBOUND');
    expect(flipped()).toEqual({ flag: false, date: realToday });
  });
});

describe('a sale moved straight to Paid', () => {
  it.each([
    ['CASHOUT', 'AWAITING_SHIPMENT', false],
    ['STANDARD_MARKETPLACE', 'AWAITING_SHIPMENT', true],
  ])('%s: still waiting is %s -> %s', async (workflow_type, workflow_status, flag) => {
    uncharged({ qty_on_hand: 0 });
    seedSale({ workflow_type, workflow_status });
    expect((await send('POST', `/api/sales/${ids.sale}/actions/correct_status`, { workflow_status: 'PAID', paid_date: '2026-11-20', amount: '100.00' })).status).toBe(200);
    expect(flipped()).toEqual({ flag, date: flag ? null : realToday });
  });

  it('a prepaid local sale handed over', async () => {
    uncharged({ qty_on_hand: 0 });
    seedSale({ workflow_type: 'DIRECT_LOCAL', workflow_status: 'AWAITING_HANDOFF', paid_at: noon('2026-12-12') });
    expect((await send('POST', `/api/sales/${ids.sale}/actions/mark_handed_over`, {})).status).toBe(200);
    expect(harness.db.sales[0].workflow_status).toBe('PAID');
    expect(flipped()).toEqual({ flag: false, date: realToday });
  });
});

describe('an order dated tomorrow (saved on a US evening)', () => {
  const tomorrow = () => isoDay(noon(realToday).getTime() + 86400000);
  it('is charged on its purchase date, and can still be edited', async () => {
    uncharged({ purchase_date: noon(tomorrow()) });
    await send('POST', `/api/inventory/${ids.inventory}/actions/mark_on_hand`, {});
    expect(flipped()).toEqual({ flag: false, date: tomorrow() });
    expect((await send('PUT', `/api/inventory/${ids.inventory}`, { order_number: 'A-2' })).status).toBe(200);
  });
  it('takes today as its charge date', async () => {
    uncharged({ purchase_date: noon(tomorrow()) });
    expect((await send('PUT', `/api/inventory/${ids.inventory}`, { card_charged_date: realToday })).status).toBe(200);
    expect(flipped()).toEqual({ flag: false, date: tomorrow() });
  });
});

describe('by hand', () => {
  it('unticking one that was charged meanwhile keeps its date', async () => {
    seed({ receiving_status: 'INBOUND', card_charged_date: noon('2026-12-12') });
    expect((await send('PUT', `/api/inventory/${ids.inventory}`, { not_charged_yet: false })).status).toBe(200);
    expect(flipped()).toEqual({ flag: false, date: '2026-12-12' });
  });

  it('unticking it charges it today, or on the day given', async () => {
    uncharged();
    expect((await send('PUT', `/api/inventory/${ids.inventory}`, { not_charged_yet: false, card_charged_date: '' })).status).toBe(200);
    expect(flipped()).toEqual({ flag: false, date: realToday });
    await send('PUT', `/api/inventory/${ids.inventory}`, { card_charged_date: '2026-12-15' });
    expect(flipped()).toEqual({ flag: false, date: '2026-12-15' });
    await send('PUT', `/api/inventory/${ids.inventory}`, { not_charged_yet: false, card_charged_date: null });
    expect(flipped()).toEqual({ flag: false, date: null });
  });

  it('ticking it on a charged order drops its charge date', async () => {
    seed({ card_charged_date: noon('2026-12-12') });
    expect((await send('PUT', `/api/inventory/${ids.inventory}`, { not_charged_yet: true })).status).toBe(200);
    expect(flipped()).toEqual({ flag: true, date: null });
  });

  it.each([
    ['a day still ahead', { card_charged_date: '2099-01-01' }, /future/],
    ['a day before the order', { card_charged_date: '2026-12-01' }, /before/],
    ['a day that does not exist', { card_charged_date: '2026-02-30' }, /date/i],
  ])('refuses %s', async (_label, body, message) => {
    uncharged();
    const res = await send('PUT', `/api/inventory/${ids.inventory}`, body);
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toMatch(message);
    expect(flipped()).toEqual({ flag: true, date: null });
  });

  it('refuses to un-charge one that already arrived', async () => {
    seed({ receiving_status: 'ON_HAND' });
    const res = await send('PUT', `/api/inventory/${ids.inventory}`, { not_charged_yet: true });
    expect(res.status).toBe(400);
    expect(flipped()).toEqual({ flag: false, date: null });
  });

  it('moving it to a debit card clears both, and to another credit card keeps it', async () => {
    uncharged();
    const other = '66666666-6666-4666-8666-66666666666c';
    harness.db.paymentMethod.push({ id: other, user_id: ids.user, name: 'Second', type: 'Credit' });
    await send('PUT', `/api/inventory/${ids.inventory}`, { payment_method_id: other });
    expect(only().not_charged_yet).toBe(true);
    await send('PUT', `/api/inventory/${ids.inventory}`, { payment_method_id: DEBIT });
    expect(flipped()).toEqual({ flag: false, date: null });
  });
});

describe('the statement it lands on', () => {
  it('is the one open on the charge date, not the order date', async () => {
    // Ordered Dec 10 (statement closing Dec 15), charged Dec 17.
    seed({ card_charged_date: noon('2026-12-17') });
    const settled = (await settleCards(prisma, ids.user, TODAY)).get(ids.card);
    expect(settled.current.rows.map((r) => r.date)).toEqual(['2026-12-17']);
    expect(settled.last.rows).toEqual([]);
    expect(settled.current.start).toBe('2026-12-16');
    const { bills } = await listCardBills(prisma, ids.user, { today: TODAY });
    expect(bills.find((b) => b.due_date === '2027-01-10').reselling_net_to_pay).toBe(0);
  });

  it('counts in the month it was charged: net to pay and rewards', async () => {
    seed({ purchase_date: noon('2026-11-30'), card_charged_date: noon('2026-12-02') });
    expect(await card('2026-11')).toMatchObject({ totalSpend: 0, amountToPay: 0, cashbackEarned: 0 });
    const dec = await card('2026-12');
    expect(dec).toMatchObject({ totalSpend: 210, amountToPay: 210 });
    expect(dec.cashbackEarned).toBeGreaterThan(0);
  });

  it('counts toward a card spending goal on the charge date', async () => {
    seed({ purchase_date: noon('2026-11-30'), card_charged_date: noon('2026-12-02') });
    uncharged({ id: 'b0000000-0000-4000-8000-000000000001', purchase_date: noon('2026-12-05') });
    const goal = { user_id: ids.user, metric: 'cardSpend', payment_method_id: ids.card, include_expenses: false };
    expect(Number(await measure(prisma, ids.user, goal, new Date('2026-12-01'), new Date('2027-01-01')))).toBe(210);
    expect(Number(await measure(prisma, ids.user, goal, new Date('2026-11-01'), new Date('2026-12-01')))).toBe(0);
  });
});

describe('cancelled or refunded', () => {
  it('cancelled and never charged: gone from both', async () => {
    uncharged();
    expect((await send('POST', `/api/inventory/${ids.inventory}/actions/cancel`, { charged: false })).status).toBe(200);
    expect(flipped()).toEqual({ flag: false, date: null });
    expect((await card()).ledger).toMatchObject({ uncharged_reselling_total: 0, uncharged_count: 0, est_reselling_balance: 0 });
  });

  it('charged and refunded: the charge and the refund meet on the same day', async () => {
    uncharged();
    expect((await send('POST', `/api/inventory/${ids.inventory}/actions/cancel`, { charged: true })).status).toBe(200);
    expect(flipped()).toEqual({ flag: false, date: realToday });
    const { ledger } = await card('2026-12', realToday);
    expect(ledger).toMatchObject({ uncharged_reselling_total: 0, est_reselling_balance: 0 });
  });

  it('cancelled on a US evening, when UTC is already tomorrow: the refund is still dated today', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-28T03:30:00Z') });
    try {
      uncharged();
      expect((await send('POST', `/api/inventory/${ids.inventory}/actions/cancel`, { charged: true })).status).toBe(200);
      expect(flipped()).toEqual({ flag: false, date: '2026-12-27' });
      expect(harness.db.refund.map((r) => isoDay(r.date))).toEqual(['2026-12-27']);
      expect((await card('2026-12', '2026-12-27')).ledger).toMatchObject({ uncharged_reselling_total: 0, est_reselling_balance: 0 });
    } finally {
      vi.useRealTimers();
    }
  });

  it('voided by the AI clears it too', async () => {
    uncharged();
    const res = await tool('void_purchase', { purchase_id: ids.inventory, reason: 'Store cancelled', confirm: true });
    expect(res.isError).toBe(false);
    expect(flipped()).toEqual({ flag: false, date: null });
  });

  it('a store refund means it was charged, and undoing the refund puts it back', async () => {
    uncharged();
    const res = await tool('add_refund', { purchase_id: ids.inventory, amount: 50, date: realToday });
    expect(res.isError ? res.data : null).toBeNull();
    expect(flipped()).toEqual({ flag: false, date: realToday });
    const entry = harness.db.activityLog.find((a) => a.kind === 'refund.add');
    expect((await send('POST', `/api/activity/${entry.id}/undo`)).status).toBe(200);
    expect(flipped()).toEqual({ flag: true, date: null });
  });
});

describe('undo', () => {
  const undoLast = async () => {
    const entry = harness.db.activityLog.at(-1);
    return send('POST', `/api/activity/${entry.id}/undo`);
  };
  it.each([
    ['a status change', () => send('POST', `/api/inventory/${ids.inventory}/actions/mark_on_hand`, {})],
    ['an edit', () => send('PUT', `/api/inventory/${ids.inventory}`, { status: 'SHIPPED_IN' })],
    ['tracking on its sale', () => send('POST', `/api/sales/${ids.sale}/actions/add_outbound_tracking`, { tracking_number: '9400111899223856928499' })],
    ['an edit of its sale', () => send('PUT', `/api/sales/${ids.sale}`, { tracking_number: '9400111899223856928499' })],
  ])('of %s brings the flag back, and undoing that charges it again', async (_label, act) => {
    uncharged({ qty_on_hand: 0 });
    seedSale();
    expect((await act()).status).toBe(200);
    expect(only().not_charged_yet).toBe(false);
    expect((await undoLast()).status).toBe(200);
    expect(flipped()).toEqual({ flag: true, date: null });
    expect((await undoLast()).status).toBe(200);
    expect(flipped()).toEqual({ flag: false, date: realToday });
  });
});

describe('AI tools', () => {
  it('add_purchase saves it, and defaults to charged', async () => {
    const plain = await tool('add_purchase', base);
    expect(plain.data).toMatchObject({ not_charged_yet: false, card_charged_date: null });
    const made = await tool('add_purchase', { ...base, not_charged_yet: true });
    expect(made.data).toMatchObject({ not_charged_yet: true, card_charged_date: null });
    const later = await tool('add_purchase', { ...base, card_charged_date: '2026-12-14' });
    expect(later.data).toMatchObject({ not_charged_yet: false, card_charged_date: '2026-12-14' });
    const [c] = (await tool('get_card_net_to_pay', { month: '2026-12' })).data;
    expect(c).toMatchObject({ net_to_pay: 400, uncharged_reselling_total: 200, uncharged_count: 1 });
    expect((await tool('list_card_bills')).data.totals).toMatchObject({ uncharged_reselling_total: 200, uncharged_count: 1 });
    const listed = (await tool('list_inventory')).data.items.find((i) => i.id === made.data.id);
    expect(listed).toMatchObject({ not_charged_yet: true, card_charged_date: null });
  });

  it.each([[{ card_used: 'QA Debit' }, /credit card/], [{ tracking_number: '9400111899223856928499' }, /shipped/], [{ card_charged_date: '2026-12-14' }, /not both/]])('add_purchase refuses it with %o and leaves no new store', async (over, message) => {
    const before = harness.db.platform.length;
    const res = await tool('add_purchase', { ...base, store: 'Brand New Store', not_charged_yet: true, ...over });
    expect(res.isError).toBe(true);
    expect(res.data).toMatch(message);
    expect(harness.db.inventory).toHaveLength(0);
    expect(harness.db.platform).toHaveLength(before);
  });

  it('add_multi_item_purchase marks every item', async () => {
    const res = await tool('add_multi_item_purchase', { items: [{ item: 'A', qty: 1, unit_cost: 5 }, { item: 'B', qty: 1, unit_cost: 7 }], store: 'QA Store', card_used: 'QA Credit Card', purchase_date: '2026-12-10', not_charged_yet: true });
    expect(res.isError).toBe(false);
    expect(harness.db.inventory.map((r) => r.not_charged_yet)).toEqual([true, true]);
  });

  it('update_purchase ticks, unticks and clears', async () => {
    seed();
    expect((await tool('update_purchase', { purchase_id: ids.inventory, not_charged_yet: true })).data).toMatchObject({ not_charged_yet: true });
    expect((await tool('update_purchase', { purchase_id: ids.inventory, not_charged_yet: false })).data).toMatchObject({ not_charged_yet: false, card_charged_date: realToday });
    expect((await tool('update_purchase', { purchase_id: ids.inventory, card_charged_date: null })).data).toMatchObject({ card_charged_date: null });
  });

  it('an idle update_purchase changes and logs nothing', async () => {
    uncharged();
    const logged = harness.db.activityLog.length;
    await tool('update_purchase', { purchase_id: ids.inventory, not_charged_yet: true });
    expect(harness.db.activityLog).toHaveLength(logged);
    expect(flipped()).toEqual({ flag: true, date: null });
  });
});

const SECOND_BUY = 'b0000000-0000-4000-8000-000000000002';
const T2 = '9400111899223856928499';
const undoNewest = () => send('POST', `/api/activity/${harness.db.activityLog.filter((e) => !e.undone_at).at(-1).id}/undo`, {});

describe('money around an uncharged order', () => {
  it('a part refund charges the whole order and takes the refund off; undo takes both back', async () => {
    uncharged();
    expect((await tool('add_refund', { purchase_id: ids.inventory, amount: 50, date: realToday })).isError).toBe(false);
    expect((await card('2026-12', realToday)).ledger).toMatchObject({ est_reselling_balance: 160, uncharged_reselling_total: 0, uncharged_count: 0 });
    expect((await undoNewest()).status).toBe(200);
    expect((await card('2026-12', realToday)).ledger).toMatchObject({ est_reselling_balance: 0, uncharged_reselling_total: 210, uncharged_count: 1 });
  });

  it('undoing a refund leaves the charge when the order has shipped since', async () => {
    uncharged();
    await tool('add_refund', { purchase_id: ids.inventory, amount: 50, date: realToday });
    const refund = harness.db.activityLog.at(-1).id;
    await send('POST', `/api/inventory/${ids.inventory}/actions/mark_on_hand`, {});
    expect((await send('POST', `/api/activity/${refund}/undo`, {})).status).toBe(200);
    expect(flipped()).toEqual({ flag: false, date: realToday });
    expect((await card('2026-12', realToday)).ledger).toMatchObject({ est_reselling_balance: 210, uncharged_count: 0 });
  });

  it('Cash Flow money out stays on the purchase date, charged or not', async () => {
    uncharged();
    const spent = async (from, to) => (await computeCashFlowPeriod(prisma, ids.user, { date: 'Custom', from, to }, noon('2027-01-31'))).purchases;
    expect(await spent('2026-12-01', '2026-12-31')).toBe(210);
    Object.assign(only(), { not_charged_yet: false, card_charged_date: noon('2027-01-05') });
    expect(await spent('2026-12-01', '2026-12-31')).toBe(210);
    expect(await spent('2027-01-01', '2027-01-31')).toBe(0);
  });

  it('bank matching skips it, then matches it on the day it was charged', () => {
    const inv = uncharged();
    const totals = () => reconcileCandidates([{ ...inv, sales: [] }], []).filter((c) => c.part === 'total');
    expect(totals()).toEqual([]);
    Object.assign(inv, { not_charged_yet: false, card_charged_date: noon('2026-12-20') });
    expect(totals()).toEqual([expect.objectContaining({ amount: 210, date: noon('2026-12-20') })]);
  });

  it('the subscribed calendar has no card due date for it until it is charged', async () => {
    uncharged({ purchase_date: noon('2026-11-20') });
    const due = async () => (await buildCalendarFeed(ids.user)).split('BEGIN:VEVENT').find((e) => e.includes(`UID:cc_due_${ids.inventory}@`));
    expect(await due()).toBeUndefined();
    Object.assign(only(), { not_charged_yet: false, card_charged_date: noon('2027-01-02') });
    expect(await due()).toContain('DTSTART;VALUE=DATE:20270210');
  });

  it('two orders sold together are both charged, and one undo puts both back', async () => {
    uncharged();
    uncharged({ id: SECOND_BUY, product_name: 'Game', unit_purchase_cost: 25, sales_tax: 0 });
    const item = (inventory_id) => ({ inventory_id, platform_id: ids.platform, quantity: 2, unit_price: 150, sale_date: '2026-12-11', tracking_number: T2 });
    const res = await send('POST', '/api/sales/batch', { items: [item(ids.inventory), item(SECOND_BUY)] });
    expect(res.status).toBe(200);
    expect(harness.db.inventory.map((r) => flipped(r))).toEqual([{ flag: false, date: realToday }, { flag: false, date: realToday }]);
    expect((await card('2026-12', realToday)).ledger).toMatchObject({ est_reselling_balance: 260, uncharged_count: 0 });
    expect((await undoNewest()).status).toBe(200);
    expect(harness.db.inventory.map((r) => flipped(r))).toEqual([{ flag: true, date: null }, { flag: true, date: null }]);
    expect((await card('2026-12', realToday)).ledger).toMatchObject({ est_reselling_balance: 0, uncharged_reselling_total: 260, uncharged_count: 2 });
  });

  it.each([[false], [true]])('undoing a cancel (charged: %s) makes it wait again', async (charged) => {
    uncharged();
    expect((await send('POST', `/api/inventory/${ids.inventory}/actions/cancel`, { charged })).status).toBe(200);
    expect((await undoNewest()).status).toBe(200);
    expect(flipped()).toEqual({ flag: true, date: null });
    expect((await card('2026-12', realToday)).ledger).toMatchObject({ est_reselling_balance: 0, uncharged_reselling_total: 210 });
  });

  it('a deleted order comes back still waiting', async () => {
    uncharged();
    expect((await send('DELETE', `/api/inventory/${ids.inventory}`)).status).toBe(200);
    expect(harness.db.inventory).toHaveLength(0);
    expect((await undoNewest()).status).toBe(200);
    expect(flipped()).toEqual({ flag: true, date: null });
  });
});

describe('another user', () => {
  const THEIR_CARD = '66666666-6666-4666-8666-6666666666f1';
  const THEIR_BUY = 'b0000000-0000-4000-8000-0000000000f1';
  const theirs = () => {
    harness.db.paymentMethod.push({ id: THEIR_CARD, user_id: ids.other, name: 'Their card', type: 'Credit' });
    return uncharged({ id: THEIR_BUY, user_id: ids.other, payment_method_id: THEIR_CARD });
  };

  it('has orders that are never listed, edited or charged by mine', async () => {
    const other = theirs();
    uncharged();
    expect((await listCardBills(prisma, ids.user, { today: TODAY })).totals).toMatchObject({ uncharged_reselling_total: 210, uncharged_count: 1 });
    expect((await send('PUT', `/api/inventory/${THEIR_BUY}`, { not_charged_yet: false })).status).toBe(404);
    other.receiving_status = 'INBOUND';
    expect(await settleShipped(prisma, ids.user, { inventory: [THEIR_BUY] })).toEqual([]);
    expect(flipped(other)).toEqual({ flag: true, date: null });
  });

  it('cannot lend me their credit card for the tick', async () => {
    theirs();
    seed();
    await expect(chargeChange(prisma, ids.user, row(ids.inventory), { payment_method_id: THEIR_CARD }, { not_charged_yet: true }))
      .rejects.toThrow(/credit card/);
  });
});
