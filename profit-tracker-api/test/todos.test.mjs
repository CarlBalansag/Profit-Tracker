import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
// EB committing from the app is paused for users until the EB rework
// (appCommits.js); these tests cover the commit code kept for it.
require('../services/cashouts/appCommits').PAUSED_PROVIDERS.delete('eb');
const harness = require('../../qa/harness.cjs');
const todos = require('../services/todos.js');
const { resolveToday } = require('../routes/todos.js');

let server;
let baseUrl;

beforeAll(async () => {
  server = harness.app().listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});
afterAll(() => server.close());

// Fixture dates are relative to the real date, since the route only accepts a
// `today` within a day of the server's clock.
const TODAY = new Date().toISOString().slice(0, 10);
const day = (offset) => new Date(Date.parse(`${TODAY}T12:00:00Z`) + offset * 86400000);
const dayStr = (offset) => day(offset).toISOString().slice(0, 10);
const dayOfMonth = (offset) => Number(dayStr(offset).slice(8, 10));

const request = async (method, path, body, headers = {}) => {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
};
const list = () => request('GET', `/api/todos?today=${TODAY}`);
const types = (items) => items.map((entry) => entry.type);
const byType = (items, type) => items.filter((entry) => entry.type === type);

const { ids } = harness;
const CASHOUT = '99999999-9999-4999-8999-999999999999';
const CONN = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

// A clean slate: one card with nothing due, the fixture purchase fully set up,
// no sales, so each test adds only what it is about.
function cleanSlate() {
  harness.reset();
  const { db } = harness;
  db.sales = [];
  db.expense = [];
  // The fixture card: due day and close day far from today.
  Object.assign(db.paymentMethod[0], { due_day: dayOfMonth(15), statement_close_day: dayOfMonth(-15) });
  Object.assign(db.inventory[0], { receiving_status: 'ON_HAND', is_listed: true, purchase_date: day(-5), tracking_number: '1Z999' });
  db.platform.push({ id: CASHOUT, user_id: ids.user, name: 'QA Cashout', type: 'Cashout', fee_pct: 0 });
  db.cashoutConnection.push({ id: CONN, user_id: ids.user, provider: 'eb', display_name: 'EB', status: 'active', platform_id: CASHOUT, last_error: null });
}

let seq = 0;
const uuid = () => `${String(++seq).padStart(8, '0')}-0000-4000-8000-000000000000`;

function addSale(fields = {}) {
  const sale = {
    id: uuid(), inventory_id: ids.inventory, platform_id: ids.platform, buyer_id: null, quantity: 1, unit_price: 150,
    commission_fee: 0, sale_shipping: 0, status: 'SOLD', sale_date: day(-1), payout_date: null, paid_at: null,
    paid_amount: null, payout_short_amount: null, refunded_amount: 0, refunded_qty: 0,
    workflow_status: 'AWAITING_SHIPMENT', workflow_status_changed_at: day(-1), tracking_info: null, ...fields,
  };
  harness.db.sales.push(sale);
  return sale;
}

function addPurchase(fields = {}) {
  const inv = {
    id: uuid(), user_id: ids.user, product_name: 'QA Purchase', vendor_id: ids.vendor, payment_method_id: ids.card,
    unit_purchase_cost: 50, qty_purchased: 1, qty_on_hand: 1, status: 'PURCHASED', receiving_status: 'PURCHASED',
    purchase_date: day(-1), tracking_number: '1Z1', tracking_info: null, is_listed: false, refunded_amount: 0, refunded_qty: 0,
    created_at: new Date(), ...fields,
  };
  harness.db.inventory.push(inv);
  return inv;
}

function addCommitment(fields = {}) {
  const c = {
    id: uuid(), user_id: ids.user, connection_id: CONN, sale_id: null, external_deal_id: 'd1', external_item_id: 'i1',
    quantity: 2, status: 'active', tracking_codes: [], tracking_submitted_at: null, tracking_error: null, commit_error: null,
    created_at: new Date(), updated_at: new Date(), ...fields,
  };
  harness.db.cashoutCommitment.push(c);
  return c;
}

beforeEach(cleanSlate);

describe('GET /api/todos', () => {
  it('returns nothing when everything is in order', async () => {
    const res = await list();
    expect(res.status).toBe(200);
    expect(res.body.items).toEqual([]);
    expect(res.body.counts).toMatchObject({ total: 0, urgent: 0 });
  });

  it('requires a signed-in user', async () => {
    const res = await request('GET', '/api/todos', undefined, { 'x-qa-unauthenticated': 'true' });
    expect(res.status).toBe(401);
  });

  it('never shows another user\'s records', async () => {
    harness.db.inventory.push({ id: uuid(), user_id: ids.other, product_name: 'PRIVATE', qty_on_hand: 1, receiving_status: 'PURCHASED', purchase_date: day(-10), tracking_number: null, return_by_date: day(1), payment_method_id: null });
    harness.db.paymentMethod.push({ id: uuid(), user_id: ids.other, name: 'PRIVATE CARD', type: 'Credit', due_day: dayOfMonth(1) });
    harness.db.cashoutCommitment.push({ id: uuid(), user_id: ids.other, connection_id: CONN, status: 'active', tracking_codes: [], quantity: 1, external_item_id: 'x' });
    const res = await list();
    expect(JSON.stringify(res.body)).not.toContain('PRIVATE');
    expect(res.body.items).toEqual([]);
  });
});

describe('cash-out items', () => {
  it('asks for tracking on an active commitment with none sent', async () => {
    const sale = addSale({ platform_id: CASHOUT, workflow_status: 'AWAITING_SHIPMENT', sale_date: day(-10), workflow_status_changed_at: day(-10) });
    addCommitment({ sale_id: sale.id });
    const { body } = await list();
    // The commitment's item replaces the plain "Ship it" one.
    expect(types(body.items)).toEqual(['send_tracking']);
    expect(body.items[0]).toMatchObject({ group: 'cashout', title: 'Send tracking', link: { kind: 'transaction', saleId: sale.id } });
  });

  it('flags failed tracking, pending commits, commits with no purchase, and closed deals', async () => {
    const a = addSale({ platform_id: CASHOUT });
    const b = addSale({ platform_id: CASHOUT, tracking_number: '1ZTRACK' });
    const c = addSale({ platform_id: CASHOUT });
    addCommitment({ sale_id: a.id, tracking_error: 'Provider said no', tracking_codes: ['1Z'] });
    addCommitment({ sale_id: b.id, status: 'pending' });
    addCommitment({ sale_id: c.id, status: 'pending', commit_error: 'Deal limit reached' });
    addCommitment({ sale_id: null });
    addCommitment({ sale_id: null, status: 'closed' });
    addCommitment({ sale_id: null, status: 'withdrawn' });
    addCommitment({ sale_id: null, status: 'expired', tracking_codes: ['1Z'], tracking_submitted_at: new Date() });
    const { body } = await list();
    expect(types(body.items).sort()).toEqual(['commit_no_purchase', 'commit_pending', 'commit_pending', 'deal_closed_unshipped', 'tracking_failed']);
    expect(byType(body.items, 'commit_pending').map((entry) => entry.title).sort()).toEqual(["Commit to the cash-out", "Couldn't commit"]);
  });

  it('flags a broken connection', async () => {
    harness.db.cashoutConnection[0].status = 'attention_needed';
    harness.db.cashoutConnection[0].last_error = 'Key rejected';
    const { body } = await list();
    expect(body.items).toEqual([expect.objectContaining({ type: 'reconnect_cashout', title: 'Reconnect EB', detail: 'Key rejected' })]);
  });

  it('flags units not scanned in and cash-out payments that are late', async () => {
    addSale({ platform_id: CASHOUT, workflow_status: 'DELIVERED_TO_PROVIDER', workflow_status_changed_at: day(-6) });
    addSale({ platform_id: CASHOUT, workflow_status: 'DELIVERED_TO_PROVIDER', workflow_status_changed_at: day(-2) });
    addSale({ platform_id: CASHOUT, workflow_status: 'SCANNED_IN', workflow_status_changed_at: day(-8) });
    addSale({ platform_id: CASHOUT, workflow_status: 'WAITING_FOR_PAYMENT', workflow_status_changed_at: day(-3) });
    const { body } = await list();
    expect(types(body.items).sort()).toEqual(['not_scanned_in', 'payout_late']);
    expect(byType(body.items, 'payout_late')[0]).toMatchObject({ group: 'cashout', title: 'Cash-out payment late' });
  });
});

describe('sale items', () => {
  it('flags an unshipped sale after 3 days, overdue after 7', async () => {
    addSale({ workflow_status_changed_at: day(-2), sale_date: day(-2) });
    const late = addSale({ workflow_status_changed_at: day(-4), sale_date: day(-4) });
    const later = addSale({ workflow_status: 'AWAITING_HANDOFF', workflow_status_changed_at: day(-8), sale_date: day(-8) });
    const { body } = await list();
    expect(body.items.map((entry) => [entry.key, entry.urgency, entry.title])).toEqual([
      [`ship:${later.id}`, 'overdue', 'Hand it off'],
      [`ship:${late.id}`, 'soon', 'Ship it'],
    ]);
  });

  it('items sold together in one sale get one to-do, not one each', async () => {
    const first = addSale({ workflow_status_changed_at: day(-4), sale_date: day(-4), sale_group_id: 'g1', unit_price: 100 });
    addSale({ workflow_status_changed_at: day(-4), sale_date: day(-4), sale_group_id: 'g1', unit_price: 50, quantity: 2 });
    addSale({ workflow_status_changed_at: day(-4), sale_date: day(-4), sale_group_id: 'g1', unit_price: 25 });
    // Sold on its own the same day: still its own to-do.
    addSale({ workflow_status_changed_at: day(-4), sale_date: day(-4) });
    const { body } = await list();
    const ships = byType(body.items, 'ship');
    expect(ships).toHaveLength(2);
    const whole = ships.find((entry) => entry.key === `ship:${first.id}`);
    expect(whole.detail).toMatch(/^QA Multi-unit Sneaker \+ 2 more · sold on /);
    expect(whole.amount).toBe(225);
    // Add tracking goes on every item of the sale, so it stays a button.
    expect(whole.record.allowed_actions.map((a) => a.action)).toEqual(['add_outbound_tracking']);
  });

  it('reads the legacy status when the workflow status is empty', async () => {
    addSale({ workflow_status: null, status: 'SOLD', workflow_status_changed_at: null, sale_date: day(-5) });
    const { body } = await list();
    expect(types(body.items)).toEqual(['ship']);
  });

  it('flags a delivered sale whose status was never moved', async () => {
    addSale({ workflow_status: 'OUTBOUND', tracking_info: { trackable: true, status: 'Delivered' } });
    addSale({ workflow_status: 'OUTBOUND', tracking_info: { trackable: true, status: 'In Transit' } });
    const { body } = await list();
    expect(types(body.items)).toEqual(['sale_delivered']);
  });

  it('flags a payout past its expected date or the buyer\'s usual time, never a paid sale', async () => {
    const buyer = { id: uuid(), user_id: ids.user, name: 'Bob', avg_days_to_payout: 3 };
    harness.db.buyer.push(buyer);
    const byDate = addSale({ workflow_status: 'WAITING_FOR_PAYMENT', payout_date: day(-1), unit_price: 100, quantity: 2 });
    addSale({ workflow_status: 'WAITING_FOR_PAYMENT', payout_date: day(2) });
    const byBuyer = addSale({ workflow_status: 'WAITING_FOR_PAYMENT', buyer_id: buyer.id, sale_date: day(-5) });
    addSale({ workflow_status: 'WAITING_FOR_PAYMENT', payout_date: day(-3), paid_at: day(-1), paid_amount: 150 });
    addSale({ workflow_status: 'WAITING_FOR_PAYMENT', workflow_status_changed_at: day(-2), sale_date: day(-2) });
    const { body } = await list();
    const late = byType(body.items, 'payout_late');
    expect(late.map((entry) => entry.key).sort()).toEqual([`payout:${byBuyer.id}`, `payout:${byDate.id}`].sort());
    expect(late.find((entry) => entry.key === `payout:${byDate.id}`)).toMatchObject({ urgency: 'overdue', amount: 200, due_date: dayStr(-1) });
  });

  it('still loads when a payout date has a mistyped year', async () => {
    addSale({ workflow_status: 'WAITING_FOR_PAYMENT', payout_date: new Date('+020225-01-01T00:00:00Z') });
    addSale({ workflow_status: 'DISPUTED' });
    const { status, body } = await list();
    expect(status).toBe(200);
    expect(types(body.items)).toContain('open_dispute');
  });

  it('flags short-paid sales, open returns and disputes, and skips voided ones', async () => {
    addSale({ workflow_status: 'PAID', paid_at: day(-1), paid_amount: 100, payout_short_amount: 40 });
    addSale({ workflow_status: 'RETURN_IN_PROGRESS' });
    addSale({ workflow_status: 'DISPUTED' });
    addSale({ workflow_status: 'DISPUTED', voided_at: day(-1) });
    const { body } = await list();
    // Same urgency, no due date: the one with money on it comes first.
    expect(types(body.items)).toEqual(['open_dispute', 'short_paid', 'open_return']);
    expect(byType(body.items, 'short_paid')[0]).toMatchObject({ title: 'Short-paid $40.00', amount: 40 });
  });

  it('carries the sale action that clears the item, so it can be done right there', async () => {
    addSale({ workflow_status: 'AWAITING_SHIPMENT', workflow_status_changed_at: day(-4) });
    addSale({ workflow_status: 'WAITING_FOR_PAYMENT', workflow_status_changed_at: day(-10), unit_price: 200, quantity: 2 });
    const { body } = await list();
    const ship = byType(body.items, 'ship')[0];
    expect(ship.stale).toBe(false);
    expect(ship.record).toMatchObject({ kind: 'sale', workflow_status: 'AWAITING_SHIPMENT' });
    expect(ship.record.allowed_actions.map((a) => [a.action, a.label])).toEqual([['add_outbound_tracking', 'Add tracking']]);
    expect(ship.lot).toMatch(/^Lot bought /);
    const payout = byType(body.items, 'payout_late')[0];
    expect(payout.record).toMatchObject({ unit_price: 200, quantity: 2 });
    expect(payout.record.allowed_actions.map((a) => a.action)).toEqual(['mark_paid']);
    expect(payout.detail).toMatch(/no change in 10 days · sold /);
  });

  it('offers to fix the status of a sale stuck unshipped for months', async () => {
    addSale({ workflow_status: 'AWAITING_SHIPMENT', sale_date: day(-120), workflow_status_changed_at: day(-120) });
    const { body } = await list();
    const [ship] = byType(body.items, 'ship');
    expect(ship).toMatchObject({ urgency: 'overdue', stale: true });
    expect(ship.detail).toMatch(/already done\? Fix its status$/);
    expect(ship.record.allowed_actions.map((a) => a.action)).toEqual(['add_outbound_tracking', 'correct_status']);
    expect(ship.record.allowed_actions.every((a) => a.secondary === false)).toBe(true);
  });

  it('gives old rows from before the status workflow no inline action', async () => {
    addSale({ workflow_status: null, status: 'SOLD', workflow_status_changed_at: day(-4) });
    const { body } = await list();
    expect(byType(body.items, 'ship')[0].record).toBeNull();
  });
});

describe('purchase items', () => {
  it('flags delivered purchases, missing tracking, old pre-orders and aging stock', async () => {
    addPurchase({ receiving_status: 'INBOUND', tracking_info: { trackable: true, status: 'Delivered' } });
    addPurchase({ tracking_number: null, purchase_date: day(-3) });
    addPurchase({ tracking_number: null, purchase_date: day(-1) }); // too new
    addPurchase({ tracking_number: null, purchase_date: day(-3), qty_on_hand: 0 }); // nothing left to receive
    addPurchase({ tracking_number: null, purchase_date: day(-90) }); // too old to chase
    addPurchase({ receiving_status: 'PRE_ORDER', purchase_date: day(-31) });
    addPurchase({ receiving_status: 'ON_HAND', purchase_date: day(-40), received_date: day(-35) });
    addPurchase({ receiving_status: 'ON_HAND', purchase_date: day(-40), received_date: day(-10) });
    addPurchase({ receiving_status: 'ON_HAND', purchase_date: day(-40), is_listed: true });
    // A settled cancel (cancel_kind set); one with no answer yet is a status_review item (statusReview.test.mjs).
    addPurchase({ receiving_status: 'ON_HAND', purchase_date: day(-40), cancelled_at: day(-1), cancel_kind: 'not_charged', tracking_number: null });
    const { body } = await list();
    expect(types(body.items).sort()).toEqual(['aging_stock', 'mark_received', 'pre_order', 'purchase_tracking']);
    expect(byType(body.items, 'aging_stock')[0].title).toBe('Sitting 35 days, not listed');
    expect(byType(body.items, 'aging_stock')[0]).toMatchObject({ amount: 50, actions: ['hold', 'snooze', 'dismiss'] });
  });

  it('flags a closing return window only while units are unsold', async () => {
    const soon = addPurchase({ receiving_status: 'ON_HAND', is_listed: true, return_by_date: day(1), qty_on_hand: 2 });
    addPurchase({ receiving_status: 'ON_HAND', is_listed: true, return_by_date: day(1), qty_on_hand: 0 });
    addPurchase({ receiving_status: 'ON_HAND', is_listed: true, return_by_date: day(5) });
    addPurchase({ receiving_status: 'ON_HAND', is_listed: true, return_by_date: day(-1) });
    const { body } = await list();
    expect(body.items).toEqual([expect.objectContaining({
      key: `return-window:${soon.id}:${dayStr(1)}`, urgency: 'today', title: 'Return window closes tomorrow', detail: '2 unsold · QA Purchase · QA Store',
    })]);
  });

  it('flags a recent purchase with no card', async () => {
    addPurchase({ payment_method_id: null, receiving_status: 'ON_HAND', is_listed: true });
    addPurchase({ payment_method_id: null, receiving_status: 'ON_HAND', is_listed: true, purchase_date: day(-100) });
    const { body } = await list();
    expect(body.items).toEqual([expect.objectContaining({ type: 'missing_card', group: 'cards' })]);
  });
});

describe('card items', () => {
  it('asks to pay a card due within 3 days, with a mark-paid action', async () => {
    harness.db.paymentMethod[0].due_day = dayOfMonth(2);
    const { body } = await list();
    const due = dayStr(2);
    // Days 29-31 don't exist in every month, so only assert when the due day
    // maps back onto the same date.
    if (Number(due.slice(8, 10)) <= 28) {
      expect(body.items).toEqual([expect.objectContaining({
        key: `card-due:${ids.card}:${due}`, type: 'card_due', urgency: 'soon', title: 'Pay QA Credit Card', actions: ['mark_paid', 'snooze', 'dismiss'],
      })]);
    }
  });

  it('flags a card due a few days ago as overdue until it is marked paid', async () => {
    harness.db.paymentMethod[0].due_day = dayOfMonth(-2);
    const first = await list();
    const key = `card-due:${ids.card}:${dayStr(-2)}`;
    if (Number(dayStr(-2).slice(8, 10)) > 28) return;
    expect(first.body.items).toEqual([expect.objectContaining({ key, type: 'card_overdue', urgency: 'overdue' })]);

    const paid = await request('POST', '/api/todos/state', { key, action: 'done', today: TODAY });
    expect(paid).toMatchObject({ status: 200, body: { key, state: 'done', until: null } });
    const after = await list();
    expect(after.body.items).toEqual([]);
    expect(after.body.hidden).toBe(1);
    expect(after.body.hidden_items).toEqual([]); // paid is done, not "bring back"
  });

  it('asks once to finish setting up the cards in use that are missing their bill dates', async () => {
    Object.assign(harness.db.paymentMethod[0], { due_day: null, credit_limit: null });
    const { body } = await list();
    expect(body.items).toEqual([expect.objectContaining({
      type: 'card_setup',
      title: 'Finish card setup: QA Credit Card',
      detail: 'QA Credit Card · add the due day and statement close day so bill reminders work',
    })]);
  });

  it('leaves alone a card missing only its limit, or one not used in 90 days', async () => {
    harness.db.paymentMethod[0].credit_limit = null;
    expect((await list()).body.items).toEqual([]);
    Object.assign(harness.db.paymentMethod[0], { due_day: null });
    harness.db.inventory[0].purchase_date = day(-100);
    expect((await list()).body.items).toEqual([]);
  });

  it('folds several unfinished cards into one item whose key follows the set of cards', async () => {
    harness.db.paymentMethod[0].due_day = null;
    const second = { ...harness.db.paymentMethod[0], id: uuid(), name: 'Another Card', due_day: null };
    harness.db.paymentMethod.push(second);
    addPurchase({ payment_method_id: second.id, is_listed: true, receiving_status: 'ON_HAND' });
    const first = (await list()).body.items.filter((entry) => entry.type === 'card_setup');
    expect(first).toEqual([expect.objectContaining({ title: 'Finish setup on 2 cards' })]);
    expect(first[0].detail).toMatch(/^Another Card, QA Credit Card · /);

    await request('POST', '/api/todos/state', { key: first[0].key, action: 'dismiss', today: TODAY });
    expect((await list()).body.items.filter((entry) => entry.type === 'card_setup')).toEqual([]);
    // A third card joins: a new item, not hidden by the old dismiss.
    const third = { ...harness.db.paymentMethod[0], id: uuid(), name: 'Third Card', due_day: null };
    harness.db.paymentMethod.push(third);
    addPurchase({ payment_method_id: third.id, is_listed: true, receiving_status: 'ON_HAND' });
    const later = (await list()).body.items.filter((entry) => entry.type === 'card_setup');
    expect(later).toEqual([expect.objectContaining({ title: 'Finish setup on 3 cards' })]);
    expect(later[0].key).not.toBe(first[0].key);
  });

  it('warns about a statement closing soon, or to pay down a card over 30% before it closes', async () => {
    harness.db.paymentMethod[0].statement_close_day = dayOfMonth(2);
    if (dayOfMonth(2) > 28) return;
    const quiet = await list();
    expect(types(quiet.body.items)).toEqual(['statement_closes']);

    // $1,600 of this month's purchases on a $5,000 limit = 32%.
    addPurchase({ purchase_date: day(0), unit_purchase_cost: 1600, receiving_status: 'ON_HAND', is_listed: true });
    harness.db.inventory[0].purchase_date = day(-400);
    const busy = await list();
    expect(types(busy.body.items)).toEqual(['card_pay_down']);
    expect(busy.body.items[0].detail).toMatch(/^32% of the limit/);
  });
  it('asks to pay down what the card still carries, expenses included, refunds taken off', async () => {
    const card = harness.db.paymentMethod[0];
    card.statement_close_day = dayOfMonth(2);
    if (dayOfMonth(2) > 28) return;
    harness.db.inventory[0].purchase_date = day(-400);
    harness.db.expense.push({ id: uuid(), user_id: ids.user, name: 'Supplies', amount: 1600, date: day(0), payment_method_id: ids.card });
    expect(types((await list()).body.items)).toEqual(['card_pay_down']);
    card.credit_limit = 50; // Too small to be real: no percentage, so nothing to pay down.
    expect(types((await list()).body.items)).toEqual(['statement_closes']);
    card.credit_limit = 5000;
    harness.db.expense = [];
    const bought = addPurchase({ purchase_date: day(0), unit_purchase_cost: 1600, receiving_status: 'ON_HAND', is_listed: true });
    harness.db.refund.push({ id: uuid(), user_id: ids.user, inventory_id: bought.id, sale_id: null, amount: '1600', quantity: 0, date: day(0) });
    expect(types((await list()).body.items)).toEqual(['statement_closes']);
  });
});

describe('bookkeeping items', () => {
  it('lists a recurring expense coming up in the next 3 days', async () => {
    harness.db.recurringExpense.push(
      { id: uuid(), user_id: ids.user, name: 'Pirate Ship', amount: 20, frequency: 'weekly', start_date: day(-5), end_date: null, active: true },
      { id: uuid(), user_id: ids.user, name: 'Far off', amount: 20, frequency: 'weekly', start_date: day(-1), end_date: null, active: true },
      { id: uuid(), user_id: ids.user, name: 'Ended', amount: 20, frequency: 'weekly', start_date: day(-5), end_date: day(0), active: true },
      { id: uuid(), user_id: ids.user, name: 'Paused', amount: 20, frequency: 'weekly', start_date: day(-5), end_date: null, active: false },
    );
    const { body } = await list();
    expect(body.items).toEqual([expect.objectContaining({ type: 'recurring_expense', title: 'Coming up: Pirate Ship', due_date: dayStr(2), amount: 20 })]);
  });
});

describe('snooze, dismiss and undo', () => {
  it('snoozes an item until a date, then shows it again', async () => {
    const sale = addSale({ workflow_status: 'DISPUTED' });
    const key = `dispute:${sale.id}`;
    const snoozed = await request('POST', '/api/todos/state', { key, action: 'snooze', until: dayStr(3), today: TODAY });
    expect(snoozed).toMatchObject({ status: 200, body: { state: 'snoozed', until: dayStr(3) } });
    const hidden = await list();
    expect(hidden.body.items).toEqual([]);
    expect(hidden.body.hidden_items).toEqual([expect.objectContaining({ key, state: 'snoozed', until: dayStr(3) })]);

    // Snoozing again updates the same row rather than adding one.
    await request('POST', '/api/todos/state', { key, action: 'snooze', until: dayStr(1), today: TODAY });
    expect(harness.db.todoState).toHaveLength(1);
    expect(todos.isHidden(harness.db.todoState[0], dayStr(1))).toBe(false);

    const undone = await request('DELETE', `/api/todos/state?key=${encodeURIComponent(key)}`);
    expect(undone).toMatchObject({ status: 200, body: { restored: true } });
    expect(types((await list()).body.items)).toEqual(['open_dispute']);
  });

  it('dismisses an item for good', async () => {
    const sale = addSale({ workflow_status: 'RETURN_IN_PROGRESS' });
    await request('POST', '/api/todos/state', { key: `return:${sale.id}`, action: 'dismiss', today: TODAY });
    expect((await list()).body.items).toEqual([]);
  });

  it('rejects bad keys, actions and snooze dates without writing', async () => {
    const bad = await Promise.all([
      request('POST', '/api/todos/state', { key: 'nope', action: 'dismiss' }),
      request('POST', '/api/todos/state', { key: 'ship:abc', action: 'explode' }),
      request('POST', '/api/todos/state', { key: 'ship:abc', action: 'snooze' }),
      request('POST', '/api/todos/state', { key: 'ship:abc', action: 'snooze', until: TODAY, today: TODAY }),
      request('POST', '/api/todos/state', { key: 'ship:abc', action: 'snooze', until: dayStr(400), today: TODAY }),
      request('POST', '/api/todos/state', { key: 'ship:abc', action: 'dismiss', extra: true }),
      request('DELETE', '/api/todos/state?key=%3Cscript%3E'),
    ]);
    expect(bad.map((res) => res.status)).toEqual([400, 400, 400, 400, 400, 400, 400]);
    expect(harness.db.todoState).toHaveLength(0);
  });

  it('keeps each user\'s states separate', async () => {
    harness.db.todoState.push({ id: uuid(), user_id: ids.other, key: 'dispute:shared', state: 'dismissed', until: null });
    const undone = await request('DELETE', '/api/todos/state?key=dispute:shared');
    expect(undone.body.restored).toBe(false);
    expect(harness.db.todoState).toHaveLength(1);
  });

  it('keeps the stored records untouched when saving a state fails', async () => {
    harness.faults['todoState.upsert'] = true;
    const res = await request('POST', '/api/todos/state', { key: 'ship:abc', action: 'dismiss' });
    expect(res.status).toBe(500);
    expect(harness.db.todoState).toHaveLength(0);
  });

  it('requires a signed-in user to save a state', async () => {
    const res = await request('POST', '/api/todos/state', { key: 'ship:abc', action: 'dismiss' }, { 'x-qa-unauthenticated': 'true' });
    expect(res.status).toBe(401);
  });
});

describe('date helpers', () => {
  it('only trusts a device date within a day of the server', () => {
    expect(resolveToday(TODAY)).toBe(TODAY);
    expect(resolveToday(dayStr(-1))).toBe(dayStr(-1));
    expect(resolveToday(dayStr(5))).toBe(TODAY);
    expect(resolveToday('2026-02-30')).toBe(TODAY);
    expect(resolveToday(undefined)).toBe(TODAY);
  });

  it('clamps monthly days to short months', () => {
    expect(todos.monthlyDates(31, '2026-02-10')).toEqual({ next: '2026-02-28', previous: '2026-01-31' });
    expect(todos.monthlyDates(10, '2026-12-11')).toEqual({ next: '2027-01-10', previous: '2026-12-10' });
    expect(todos.monthlyDates(10, '2026-12-10')).toEqual({ next: '2026-12-10', previous: '2026-11-10' });
  });

  it('steps recurring expenses from their start date', () => {
    expect(todos.nextRecurringDate({ frequency: 'monthly', start_date: '2026-01-31' }, '2026-02-15')).toBe('2026-02-28');
    expect(todos.nextRecurringDate({ frequency: 'biweekly', start_date: '2026-11-01' }, '2026-11-16')).toBe('2026-11-29');
    expect(todos.nextRecurringDate({ frequency: 'weekly', start_date: '2026-12-01' }, '2026-11-20')).toBe('2026-12-01');
  });
});

describe('money and escalation', () => {
  it('puts the sale value on items about a sale', async () => {
    addSale({ workflow_status: 'AWAITING_SHIPMENT', workflow_status_changed_at: day(-4), unit_price: 120, quantity: 3 });
    const { body } = await list();
    expect(byType(body.items, 'ship')[0].amount).toBe(360);
  });

  it('moves a late payout with no expected date to overdue after three weeks', async () => {
    addSale({ workflow_status: 'WAITING_FOR_PAYMENT', workflow_status_changed_at: day(-10) });
    addSale({ workflow_status: 'WAITING_FOR_PAYMENT', workflow_status_changed_at: day(-21) });
    const { body } = await list();
    expect(byType(body.items, 'payout_late').map((entry) => entry.urgency).sort()).toEqual(['overdue', 'soon']);
  });

  it('notes late payouts on a card bill coming due', async () => {
    harness.db.paymentMethod[0].due_day = dayOfMonth(2);
    if (dayOfMonth(2) > 28) return;
    addSale({ workflow_status: 'WAITING_FOR_PAYMENT', workflow_status_changed_at: day(-10), unit_price: 300 });
    addSale({ workflow_status: 'WAITING_FOR_PAYMENT', workflow_status_changed_at: day(-12), unit_price: 150.5 });
    const { body } = await list();
    const [bill] = byType(body.items, 'card_due');
    expect(bill.detail).toMatch(/ · \$450\.50 in late payouts not in yet \(2\)$/);
    expect(bill.payouts_out).toBe(450.5);
  });

  it('leaves a card bill alone when no payout is late', async () => {
    harness.db.paymentMethod[0].due_day = dayOfMonth(2);
    if (dayOfMonth(2) > 28) return;
    const { body } = await list();
    expect(byType(body.items, 'card_due')[0].detail).not.toMatch(/late payouts/);
  });
});

describe('cash-out deals ending', () => {
  it('raises a purchase waiting to commit as its deal nears its end', async () => {
    addCommitment({ status: 'pending', deal_expires_at: day(1) });
    addCommitment({ status: 'pending', deal_expires_at: day(3) });
    addCommitment({ status: 'pending', deal_expires_at: day(10) });
    const { body } = await list();
    const pending = byType(body.items, 'commit_pending');
    expect(pending.map((entry) => [entry.urgency, entry.detail.split(' · ').pop(), entry.due_date])).toEqual([
      ['today', 'deal ends tomorrow', dayStr(1)],
      ['soon', 'deal ends in 3 days', dayStr(3)],
      ['soon', 'EB', null],
    ]);
  });

  it('says when a deal ended before the purchase was committed', async () => {
    addCommitment({ status: 'pending', deal_expires_at: day(-1) });
    const { body } = await list();
    expect(body.items).toEqual([expect.objectContaining({
      type: 'deal_closed_unshipped', urgency: 'today', title: 'Deal ended before you committed',
    })]);
    expect(body.items[0].detail).toMatch(/deal ended .* · sell, return or commit it elsewhere$/);
  });

  it('notes the deal end on a commitment still waiting for tracking', async () => {
    const sale = addSale({ platform_id: CASHOUT, workflow_status: 'AWAITING_SHIPMENT' });
    addCommitment({ status: 'active', sale_id: sale.id, deal_expires_at: day(0) });
    const { body } = await list();
    expect(body.items).toEqual([expect.objectContaining({ type: 'send_tracking', urgency: 'today', due_date: dayStr(0) })]);
    expect(body.items[0].detail).toMatch(/ · deal ends today$/);
  });

  it('notes it on a commitment with no purchase logged yet', async () => {
    addCommitment({ status: 'active', deal_expires_at: day(2) });
    const { body } = await list();
    expect(body.items).toEqual([expect.objectContaining({ type: 'commit_no_purchase', urgency: 'soon', due_date: dayStr(2) })]);
    expect(body.items[0].detail).toMatch(/ · deal ends in 2 days$/);
  });
});

describe('waiting on payment', () => {
  it('adds up money owed by each payer, late or not, biggest first', async () => {
    addSale({ platform_id: CASHOUT, workflow_status: 'WAITING_FOR_PAYMENT', workflow_status_changed_at: day(-14), unit_price: 541.46, quantity: 5 });
    addSale({ platform_id: CASHOUT, workflow_status: 'SCANNED_IN', workflow_status_changed_at: day(-2), unit_price: 100 });
    addSale({ workflow_status: 'WAITING_FOR_PAYMENT', workflow_status_changed_at: day(-1), unit_price: 80 });
    addSale({ workflow_status: 'AWAITING_SHIPMENT' }); // not owed yet
    addSale({ workflow_status: 'PAID', paid_at: day(-1) }); // paid
    addSale({ workflow_status: 'WAITING_FOR_PAYMENT', voided_at: day(-1) }); // voided
    const { body } = await list();
    expect(body.waiting_payments).toEqual([
      { platform_id: CASHOUT, name: 'QA Cashout', cashout: true, total: 2807.3, sales: 2, oldest_days: 14, overdue_sales: 0, overdue_total: 0 },
      expect.objectContaining({ platform_id: ids.platform, cashout: false, total: 80, sales: 1, oldest_days: 1 }),
    ]);
  });

  it('keeps counting a payout the user snoozed on the list', async () => {
    const sale = addSale({ workflow_status: 'WAITING_FOR_PAYMENT', workflow_status_changed_at: day(-10) });
    await request('POST', '/api/todos/state', { key: `payout:${sale.id}`, action: 'snooze', until: dayStr(3), today: TODAY });
    const { body } = await list();
    expect(byType(body.items, 'payout_late')).toEqual([]);
    expect(body.waiting_payments).toEqual([expect.objectContaining({ total: 150, sales: 1 })]);
  });

  it('flags the sales a payer has owed for 21 days or more', async () => {
    addSale({ platform_id: CASHOUT, workflow_status: 'WAITING_FOR_PAYMENT', workflow_status_changed_at: day(-30), unit_price: 200 });
    addSale({ platform_id: CASHOUT, workflow_status: 'SCANNED_IN', workflow_status_changed_at: day(-21), unit_price: 50 });
    addSale({ platform_id: CASHOUT, workflow_status: 'SCANNED_IN', workflow_status_changed_at: day(-20), unit_price: 10 });
    const { body } = await list();
    expect(body.waiting_payments).toEqual([
      expect.objectContaining({ sales: 3, total: 260, oldest_days: 30, overdue_sales: 2, overdue_total: 250 }),
    ]);
  });
});

describe('until paid', () => {
  it('hides a late payout until it is paid, and lists it as waiting', async () => {
    const sale = addSale({ workflow_status: 'WAITING_FOR_PAYMENT', workflow_status_changed_at: day(-10) });
    const before = await list();
    expect(byType(before.body.items, 'payout_late')[0].actions).toContain('until_paid');
    const saved = await request('POST', '/api/todos/state', { key: `payout:${sale.id}`, action: 'until_paid', today: TODAY });
    expect(saved).toMatchObject({ status: 200, body: { state: 'waiting', until: null } });
    const after = await list();
    expect(byType(after.body.items, 'payout_late')).toEqual([]);
    expect(after.body.hidden_items).toEqual([expect.objectContaining({ key: `payout:${sale.id}`, state: 'waiting' })]);
    // Still owed, so still counted.
    expect(after.body.waiting_payments).toEqual([expect.objectContaining({ sales: 1 })]);
    // Paid: gone from everywhere.
    Object.assign(sale, { workflow_status: 'PAID', paid_at: day(0) });
    const paid = await list();
    expect(paid.body.hidden_items).toEqual([]);
    expect(paid.body.waiting_payments).toEqual([]);
  });

  it('can be brought back', async () => {
    const sale = addSale({ workflow_status: 'WAITING_FOR_PAYMENT', workflow_status_changed_at: day(-10) });
    await request('POST', '/api/todos/state', { key: `payout:${sale.id}`, action: 'until_paid', today: TODAY });
    await request('DELETE', `/api/todos/state?key=payout:${sale.id}`);
    expect(byType((await list()).body.items, 'payout_late')).toHaveLength(1);
  });

  it('is refused for anything but a late payout', async () => {
    const saved = await request('POST', '/api/todos/state', { key: 'ship:abc', action: 'until_paid', today: TODAY });
    expect(saved.status).toBe(400);
    expect(harness.db.todoState.filter((row) => row.key === 'ship:abc')).toEqual([]);
  });
});

describe('cleared this week', () => {
  it('counts payouts in, sales moved on and card bills paid in the last 7 days', async () => {
    addSale({ workflow_status: 'PAID', paid_at: day(-2), paid_amount: 120, workflow_status_changed_at: day(-2) });
    addSale({ workflow_status: 'PAID', paid_at: day(-6), unit_price: 80, quantity: 1, workflow_status_changed_at: day(-6) });
    addSale({ workflow_status: 'PAID', paid_at: day(-7), paid_amount: 999, workflow_status_changed_at: day(-7) }); // last week
    addSale({ workflow_status: 'OUTBOUND', workflow_status_changed_at: day(-1) });
    addSale({ workflow_status: 'AWAITING_SHIPMENT', workflow_status_changed_at: day(-1) }); // not moved on
    addSale({ workflow_status: 'RETURNED', workflow_status_changed_at: day(-1) }); // not progress
    addSale({ workflow_status: 'PAID', paid_at: day(-1), paid_amount: 50, voided_at: day(-1) }); // voided
    harness.db.todoState.push(
      { id: uuid(), user_id: ids.user, key: 'card-due:x:2026-01-01', state: 'done', until: null, updated_at: day(-3) },
      { id: uuid(), user_id: ids.user, key: 'ship:y', state: 'dismissed', until: null, updated_at: day(-3) },
    );
    const { body } = await list();
    expect(body.cleared_week).toEqual({ since: dayStr(-6), payouts: 2, paid_total: 200, sales_moved: 3, bills_paid: 1 });
  });

  it('is all zero for a quiet week', async () => {
    const { body } = await list();
    expect(body.cleared_week).toMatchObject({ payouts: 0, paid_total: 0, sales_moved: 0, bills_paid: 0 });
  });
});

describe('dismissing email to-dos', () => {
  it('takes the keys email to-dos use', async () => {
    const id = '33333333-3333-4333-8333-333333333333';
    for (const key of [`email-cancelled:${id}`, `email-refund:${id}`, `email-deposit_check:${id}`, `email-review:${id}:${id}`, `email-review-rest:${id}`, `email-add:${id}`]) {
      const res = await request('POST', '/api/todos/state', { key, action: 'dismiss', today: TODAY });
      expect([key, res.status]).toEqual([key, 200]);
    }
  });
});

describe('orders from email to check', () => {
  it('lists each one with its best match to answer on the To-Do, and sums up the rest', () => {
    const order = (id, over = {}) => ({
      id, merchant: 'points4days', order_number: '190261', type: 'sale', total: '85.00',
      match: { id: `m-${id}`, record_type: 'sale', names: ['Amazon Echo Dot (newest model)'], reasons: [
        { code: 'already_paid', text: 'Sale already marked paid', points: 0 }, { code: 'quantity_part', text: '1 of the 3 sold', points: 10 },
        { code: 'price_close', text: 'Price within 3%', points: 10 }, { code: 'date_far', text: '40 days apart', points: -10 },
      ] },
      ...over,
    });
    const items = todos.emailItems({ count: 3, newestId: 'a', orders: [
      order('a'),
      order('b', { merchant: 'walmart', order_number: '2000123-45678901', type: 'purchase', total: '64.74', match: { id: 'm-b', record_type: 'purchase', names: ['Pokemon Booster Bundle', 'Sleeves'], reasons: [] } }),
    ] }, []);
    expect(items.map((i) => [i.title, i.detail, i.group, i.amount, i.email_match?.id])).toEqual([
      ['Is this Points4Days email #190261 your sale?', 'Your sale: Amazon Echo Dot (newest model) · Sale already marked paid · 1 of the 3 sold · Price within 3%', 'cashout', 85, 'm-a'],
      ['Is this Walmart order #2000123-45678901 your purchase?', 'Your 2 purchases: Pokemon Booster Bundle, Sleeves', 'purchases', 64.74, 'm-b'],
      ['1 more order from email to check', 'Say yes or no to the record each one looks like.', 'purchases', null, undefined],
    ]);
  });

  it('another store’s order folds on its own, with short item names; an Amazon one reads items · account · order, then where it ships', () => {
    const items = todos.emailItems({ count: 0, orders: [] }, [], { toAdd: [
      { id: 'bb', merchant: 'bestbuy', order_number: 'BBY01-1', total: '209.94', items: [
        { name: 'Amazon - Echo Spot (2024 release), Smart alarm clock with vibrant sound and Alexa - Black', quantity: 1 },
        { name: 'Amazon - Echo Spot (2024 release), Smart alarm clock with vibrant sound and Alexa - Glacier White', quantity: 1 },
        { name: 'Amazon - Echo Spot (2024 release), Smart alarm clock with vibrant sound and Alexa - Black', quantity: 1 },
      ] },
      { id: 'az', merchant: 'amazon', order_number: '111-0000003-0000003', total: '199.96', items: [{ name: 'Electronics', quantity: 8 }],
        account_name: 'Amz One', ship_name: 'CSG', ship_to: 'BEAR, DE', cashout_name: 'LA' },
      { id: 'az2', merchant: 'amazon', order_number: '111-0000007-0000007', total: '10', items: [], ship_name: 'Sam', ship_to: 'FRESNO, CA' },
    ] });
    expect(items.map((i) => [i.fold_key, i.title, i.headline, i.detail])).toEqual([
      ['store_add:bestbuy', 'Add this Best Buy order as a purchase?', undefined, '2× Echo Spot (2024 release) - Black, Echo Spot (2024 release) - Glacier White'],
      ['amazon_add', 'New Amazon Purchase', '8 Electronics · Amz One · Order #111-0000003-0000003', 'Ships to cash-out LA (CSG - BEAR, DE)'],
      ['amazon_add', 'New Amazon Purchase', 'Order #111-0000007-0000007', 'Ships to Sam - FRESNO, CA'],
    ]);
  });
});

describe('received items', () => {
  const RCONN = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const TRACK = '1ZRECEIVEDTODO01';

  beforeEach(() => {
    harness.db.cashoutConnection.push({ id: RCONN, user_id: ids.user, provider: 'p4d', display_name: null, status: 'active', platform_id: CASHOUT, last_error: null, received_checked_at: day(-2) });
  });

  // A cash-out sale shipped with TRACK, already handed to the cash-out.
  const cashoutSale = (fields = {}) => addSale({
    platform_id: CASHOUT, workflow_type: 'CASHOUT', workflow_status: 'DELIVERED_TO_PROVIDER', unit_price: 270,
    tracking_number: TRACK, extra_tracking_numbers: [], sale_group_id: null, voided_at: null, ...fields,
  });
  // One saved row of the cash-out's Received items table.
  const addRow = (fields = {}) => {
    const row = {
      id: uuid(), user_id: ids.user, connection_id: RCONN, provider: 'p4d', line_id: `L${seq}`, receipt_id: 'R1',
      created_on: day(-1), item: 'Scanned Thing', qty: 1, unit_price: 270, commission: 10, status: 'Received',
      verified: true, void: false, paid: false, tracking_numbers: [TRACK], sale_id: null,
      match_state: 'mismatch', problem: null, score: 4, baseline: false, first_seen_at: day(-1), updated_at: day(-1), ...fields,
    };
    harness.db.cashoutReceivedItem.push(row);
    return row;
  };
  const received = (items) => items.filter((entry) => entry.key.startsWith('received:'));

  it('lists a wrong-price scan with both prices', async () => {
    const sale = cashoutSale();
    addRow({ unit_price: 262, sale_id: sale.id });
    const { body } = await list();
    expect(received(body.items)).toEqual([expect.objectContaining({
      key: `received:${RCONN}:R1`, type: 'cashout_wrong_price', group: 'cashout', urgency: 'soon',
      title: 'Wrong price scanned',
      detail: 'Points4Days scanned the QA Multi-unit Sneaker at $262.00, your sale says $270.00. Check with them.',
      link: { kind: 'transaction', inventoryId: ids.inventory, saleId: sale.id },
      actions: ['snooze', 'dismiss'],
    })]);
  });

  it('lists an unmatched receipt once, not per row', async () => {
    addRow({ receipt_id: 'R2', tracking_numbers: ['1ZNOSALE000001'], match_state: 'unmatched', score: 0 });
    addRow({ receipt_id: 'R2', tracking_numbers: ['1ZNOSALE000001'], match_state: 'unmatched', score: 0, item: 'Other Thing' });
    const { body } = await list();
    const items = received(body.items);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      key: `received:${RCONN}:R2`, type: 'cashout_received_check', group: 'cashout', urgency: 'soon',
      title: 'Check a received item', link: { kind: 'page', to: '/add-sale' },
    });
    expect(items[0].detail).toBe('Points4Days received Scanned Thing + 1 more · 0 of 5 checks · No sale has this tracking number.');
  });

  it('groups rows with no receipt by tracking number', async () => {
    addRow({ receipt_id: null, tracking_numbers: ['1ZNOSALE000002'], match_state: 'unmatched', score: 0 });
    const { body } = await list();
    expect(received(body.items).map((entry) => entry.key)).toEqual([`received:${RCONN}:1ZNOSALE000002`]);
  });

  it('clears once the sale is fixed, before any new read', async () => {
    const sale = cashoutSale();
    addRow({ unit_price: 262, sale_id: sale.id });
    expect(received((await list()).body.items)).toHaveLength(1);
    sale.unit_price = 262;
    expect(received((await list()).body.items)).toEqual([]);
  });

  it('baseline rows make no To-Dos', async () => {
    cashoutSale();
    addRow({ unit_price: 262, baseline: true });
    addRow({ receipt_id: 'R2', tracking_numbers: ['1ZNOSALE000001'], match_state: 'unmatched', score: 0, baseline: true });
    expect(received((await list()).body.items)).toEqual([]);
  });

  it('matched rows make no To-Dos', async () => {
    const sale = cashoutSale();
    addRow({ match_state: 'matched', score: 5, sale_id: sale.id });
    expect(received((await list()).body.items)).toEqual([]);
  });

  it('a row voided after its sale moved asks for a check', async () => {
    const sale = cashoutSale({ workflow_status: 'WAITING_FOR_PAYMENT' });
    addRow({ void: true, sale_id: sale.id, match_state: 'mismatch', score: 5, problem: 'Voided by Points4Days.' });
    // A voided row whose sale this check never moved asks nothing.
    const other = cashoutSale({ tracking_number: '1ZOTHER0000001' });
    addRow({ receipt_id: 'R3', void: true, sale_id: other.id, tracking_numbers: ['1ZOTHER0000001'], match_state: 'mismatch', problem: 'Voided by Points4Days.' });
    harness.db.activityLog.push({ id: uuid(), user_id: ids.user, kind: 'status', record_type: 'sale', record_id: sale.id, source: 'cashout', detail: {}, reverts_id: null, undone_at: null, undone_by: null, created_at: day(-1) });

    const items = received((await list()).body.items);
    expect(items).toEqual([expect.objectContaining({
      key: `received:${RCONN}:R1`, type: 'cashout_received_check', title: 'Check a received item',
      link: { kind: 'transaction', inventoryId: ids.inventory, saleId: sale.id },
    })]);
    expect(items[0].detail).toBe('Points4Days received QA Multi-unit Sneaker · Voided by Points4Days. Your sale already moved to Waiting for Payment.');
  });

  it('re-scores a sale shipped in two boxes as one, like the move does', async () => {
    const sale = cashoutSale({ quantity: 2, extra_tracking_numbers: ['1ZSECONDBOX0001'] });
    addRow({ qty: 2, sale_id: sale.id });
    // The other box was fine on its own; together they are one too many.
    addRow({ receipt_id: 'R5', tracking_numbers: ['1ZSECONDBOX0001'], match_state: 'matched', score: 5, sale_id: sale.id });
    const items = received((await list()).body.items);
    expect(items.map((entry) => entry.key)).toEqual([`received:${RCONN}:R1`]);
    expect(items[0].detail).toContain('Received 3, your sale has 2.');
  });

  it('a scan with no quantity asks for a check', async () => {
    cashoutSale();
    addRow({ qty: 0, score: null });
    const items = received((await list()).body.items);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ type: 'cashout_received_check' });
    expect(items[0].detail).toContain('The scan has no quantity.');
  });

  it('never lists another user\'s received rows', async () => {
    addRow({ user_id: ids.other, receipt_id: 'R9', tracking_numbers: ['1ZNOSALE000009'], match_state: 'unmatched', score: 0 });
    expect(received((await list()).body.items)).toEqual([]);
  });
});

describe('reverted deliveries and cash-out moves', () => {
  const reverted = { tracking_number: '1Z1', delivery_reverted_tracking: '1Z1', delivery_reverted_at: new Date(day(-0).getTime() + 60000) };

  it('no "Delivered, update the status" for a reverted sale delivery', async () => {
    const delivered = { workflow_status: 'OUTBOUND', tracking_info: { trackable: true, status: 'Delivered' }, tracking_number: '1Z1' };
    const sale = addSale(delivered);
    expect(types((await list()).body.items)).toEqual(['sale_delivered']);
    Object.assign(sale, reverted);
    expect(types((await list()).body.items)).toEqual([]);
  });

  it('no "Delivered, mark it received" for a reverted purchase delivery', async () => {
    const inv = addPurchase({ receiving_status: 'INBOUND', tracking_info: { trackable: true, status: 'Delivered' } });
    expect(byType((await list()).body.items, 'mark_received')).toHaveLength(1);
    Object.assign(inv, reverted);
    expect(byType((await list()).body.items, 'mark_received')).toEqual([]);
  });

  it('cash-out moves no longer make a To-Do', async () => {
    const sale = addSale({ platform_id: CASHOUT, workflow_type: 'CASHOUT', workflow_status: 'WAITING_FOR_PAYMENT', sale_group_id: null });
    harness.db.activityLog.push({
      id: uuid(), user_id: ids.user, kind: 'status', record_type: 'sale', record_id: sale.id, source: 'cashout',
      detail: { action: 'receipt_received', product_name: 'QA Multi-unit Sneaker', provider: 'p4d' },
      reverts_id: null, undone_at: null, undone_by: null, review_state: null, created_at: day(-1),
    });
    expect(byType((await list()).body.items, 'cashout_moved')).toEqual([]);
  });
});

// Fixed dates, so these call buildTodos itself: the route only takes a `today`
// within a day of the server's clock.
describe('card due days past the end of a short month', () => {
  const card = { id: ids.card, name: 'QA Credit Card', type: 'Credit', due_day: 31, statement_close_day: null };
  const due = (today, cardAmounts) => todos.buildTodos({ cards: [card], cardAmounts }, today)
    .filter((item) => item.type === 'card_due' || item.type === 'card_overdue')
    .map(({ type, due_date, detail }) => ({ type, due_date, detail }));

  it('is due on the last day of February, and overdue from that day afterwards', () => {
    expect(due('2027-02-26')).toEqual([expect.objectContaining({ type: 'card_due', due_date: '2027-02-28' })]);
    expect(due('2027-03-02')).toEqual([expect.objectContaining({ type: 'card_overdue', due_date: '2027-02-28' })]);
    expect(due('2028-02-28')).toEqual([expect.objectContaining({ type: 'card_due', due_date: '2028-02-29' })]);
  });

  it('says what is still owed on a missed bill, and nothing when a credit covers it', () => {
    const amounts = (remaining_due, amount_paid) => new Map([[`card-due:${ids.card}:2027-02-28`, { statement_balance: 92.5, amount_paid, remaining_due }]]);
    expect(due('2027-03-02', amounts(92.5, 0))[0].detail).toContain('$92.50 left to pay');
    expect(due('2027-03-02', amounts(51.5, 41))[0].detail).toContain('$51.50 left of $92.50');
    expect(due('2027-03-02', amounts(-3, 95.5))[0].detail).not.toContain('left');
  });
});
