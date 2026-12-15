// MCP tools for acting on the To-Do list, adding a reminder, marking a card
// bill paid, saving once per request_id, and Cash Flow over a date range.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const harness = require('../../qa/harness.cjs');
const { computeCashFlowPeriod } = require('../services/cashFlow');

const { ids } = harness;
let server;
let baseUrl;
beforeAll(async () => {
  server = harness.app().listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});
afterAll(() => server.close());
beforeEach(() => harness.reset());

let nextId = 1;
async function callTool(name, args = {}) {
  const response = await fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method: 'tools/call', params: { name, arguments: args } }),
  });
  const payload = await response.json();
  if (payload.error) return { rpcError: payload.error };
  const text = payload.result.content?.[0]?.text;
  return { isError: payload.result.isError || false, data: text && !payload.result.isError ? JSON.parse(text) : text };
}

const card = () => harness.db.paymentMethod.find((p) => p.id === ids.card);
// A bill due within the next few days, so the card shows on the To-Do list.
function billDueSoon() {
  const soon = new Date(Date.now() + 2 * 86400000);
  card().due_day = soon.getUTCDate();
}
async function todoOf(type) {
  const { data } = await callTool('get_todos', { include_hidden: true });
  return [...data.items, ...(data.hidden_items || [])].find((entry) => entry.type === type);
}
const stateOf = (key) => harness.db.todoState.find((s) => s.key === key);

describe('update_todo', () => {
  it('marks a card bill paid from the list, and show_again brings it back', async () => {
    billDueSoon();
    const bill = await todoOf('card_due');
    expect(bill.actions).toContain('done');
    const { isError, data } = await callTool('update_todo', { key: bill.key, action: 'done' });
    expect(isError).toBe(false);
    expect(data).toMatchObject({ key: bill.key, state: 'done' });
    expect(stateOf(bill.key).state).toBe('done');
    const { data: list } = await callTool('get_todos', {});
    expect(list.items.find((entry) => entry.key === bill.key)).toBeUndefined();

    const back = await callTool('update_todo', { key: bill.key, action: 'show_again' });
    expect(back.data).toMatchObject({ key: bill.key, restored: true });
    expect(stateOf(bill.key)).toBeUndefined();
  });

  it('snoozes until a date, and needs one', async () => {
    billDueSoon();
    const bill = await todoOf('card_due');
    const missing = await callTool('update_todo', { key: bill.key, action: 'snooze' });
    expect(missing.isError).toBe(true);
    expect(missing.data).toMatch(/until/i);
    const until = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10);
    const { data } = await callTool('update_todo', { key: bill.key, action: 'snooze', until });
    expect(data).toMatchObject({ state: 'snoozed', until });
  });

  it('refuses a key that is not on the list, and an action the item does not take', async () => {
    const unknown = await callTool('update_todo', { key: 'card-due:nope:2026-01-01', action: 'dismiss' });
    expect(unknown.isError).toBe(true);
    expect(unknown.data).toMatch(/not on the To-Do list/i);
    expect(harness.db.todoState).toEqual([]);

    billDueSoon();
    const bill = await todoOf('card_due');
    const wrong = await callTool('update_todo', { key: bill.key, action: 'until_paid' });
    expect(wrong.isError).toBe(true);
    expect(harness.db.todoState).toEqual([]);
  });

  it('done on a reminder finishes it the way the To-Do page does', async () => {
    const today = new Date().toISOString().slice(0, 10);
    const { data: made } = await callTool('add_reminder', { title: 'Call the bank', due_date: today });
    const reminder = await todoOf('reminder');
    expect(reminder.title).toMatch(/Call the bank/);
    const { isError, data } = await callTool('update_todo', { key: reminder.key, action: 'done' });
    expect(isError).toBe(false);
    expect(data.state).toBe('done');
    expect(harness.db.reminder.find((r) => r.id === made.id).done_at).toBeTruthy();
  });
});

describe('add_reminder', () => {
  it('adds a reminder, optionally about a card', async () => {
    const { isError, data } = await callTool('add_reminder', {
      title: 'Ask for a credit limit raise', due_date: '2027-01-15', due_time: '09:30', repeat: 'monthly', card: 'QA Credit Card', notes: 'after 6 months',
    });
    expect(isError).toBe(false);
    expect(data).toMatchObject({ title: 'Ask for a credit limit raise', due_date: '2027-01-15', due_time: '09:30', repeat: 'monthly', card: 'QA Credit Card' });
    expect(harness.db.reminder).toHaveLength(1);
    expect(harness.db.reminder[0]).toMatchObject({ user_id: ids.user, payment_method_id: ids.card, repeat_from: '2027-01-15' });
  });

  it('refuses a card that does not exist or a bad date, saving nothing', async () => {
    expect((await callTool('add_reminder', { title: 'x', due_date: '2027-01-15', card: 'No Such Card' })).isError).toBe(true);
    expect((await callTool('add_reminder', { title: 'x', due_date: '2027-02-30' })).isError).toBe(true);
    expect(harness.db.reminder).toEqual([]);
  });
});

describe('mark_card_bill_paid', () => {
  it('marks the bill the Credit Card page shows (the next due date) paid, once', async () => {
    billDueSoon();
    const dueDate = (await todoOf('card_due')).due_date;
    const { isError, data } = await callTool('mark_card_bill_paid', { card: 'QA Credit Card' });
    expect(isError).toBe(false);
    expect(data).toMatchObject({ card: 'QA Credit Card', due_date: dueDate, already_paid: false, key: `card-due:${ids.card}:${dueDate}` });
    expect(stateOf(data.key).state).toBe('done');
    const again = await callTool('mark_card_bill_paid', { card: 'QA Credit Card' });
    expect(again.data.already_paid).toBe(true);
    expect(harness.db.todoState).toHaveLength(1);
  });

  it('takes an earlier due date, but only a real due date of that card', async () => {
    card().due_day = 10;
    const ok = await callTool('mark_card_bill_paid', { card: 'QA Credit Card', due_date: '2026-11-10' });
    expect(ok.data.key).toBe(`card-due:${ids.card}:2026-11-10`);
    const bad = await callTool('mark_card_bill_paid', { card: 'QA Credit Card', due_date: '2026-11-11' });
    expect(bad.isError).toBe(true);
    expect(bad.data).toMatch(/due on the 10th/);
  });

  it('on the due day itself, marks the bill the To-Do list shows, not next month\'s', async () => {
    const { data: list } = await callTool('get_todos', {});
    const today = list.today;
    card().due_day = Number(today.slice(8));
    const bill = await todoOf('card_due');
    expect(bill.due_date).toBe(today);
    const { data } = await callTool('mark_card_bill_paid', { card: 'QA Credit Card' });
    expect(data).toMatchObject({ due_date: today, key: bill.key });
  });

  it('get_card_net_to_pay gives the same due date as the bill, due today included', async () => {
    const { data: list } = await callTool('get_todos', {});
    card().due_day = Number(list.today.slice(8));
    const { data: cards } = await callTool('get_card_net_to_pay', {});
    expect(cards.find((c) => c.card === 'QA Credit Card').due_date).toBe(list.today);
  });

  it('a due day past the end of a short month falls on its last day', async () => {
    card().due_day = 31;
    const { isError, data } = await callTool('mark_card_bill_paid', { card: 'QA Credit Card', due_date: '2026-11-30' });
    expect(isError).toBe(false);
    expect(data.key).toBe(`card-due:${ids.card}:2026-11-30`);
  });

  it('refuses a card with no due day', async () => {
    card().due_day = null;
    const { isError, data } = await callTool('mark_card_bill_paid', { card: 'QA Credit Card' });
    expect(isError).toBe(true);
    expect(data).toMatch(/due day/i);
    expect(harness.db.todoState).toEqual([]);
  });
});

describe('request_id', () => {
  const requestId = '11111111-2222-4333-8444-555555555555';
  const purchase = { item: 'QA Retry Item', qty: 1, unit_cost: 20, store: 'QA Vendor', card_used: 'QA Credit Card', purchase_date: '2026-12-10' };

  it('add_purchase sent twice with one request_id saves once and answers the same', async () => {
    const first = await callTool('add_purchase', { ...purchase, request_id: requestId });
    const second = await callTool('add_purchase', { ...purchase, request_id: requestId });
    expect(first.isError).toBe(false);
    expect(second.data.id).toBe(first.data.id);
    expect(first.data.repeated).toBe(false);
    expect(second.data.repeated).toBe(true);
    expect(harness.db.inventory.filter((i) => i.product_name === 'QA Retry Item')).toHaveLength(1);
    expect(harness.db.activityLog.filter((a) => a.source === 'assistant')).toHaveLength(1);
  });

  it('without a request_id, or with a new one, each call saves', async () => {
    await callTool('add_purchase', purchase);
    await callTool('add_purchase', { ...purchase, request_id: requestId });
    await callTool('add_purchase', { ...purchase, request_id: '11111111-2222-4333-8444-666666666666' });
    expect(harness.db.inventory.filter((i) => i.product_name === 'QA Retry Item')).toHaveLength(3);
  });

  it('add_sale sent twice takes the stock once', async () => {
    const before = harness.db.inventory.find((i) => i.id === ids.inventory).qty_on_hand;
    const sale = { inventory_id: ids.inventory, qty: 1, sale_price: 90, sale_date: '2026-12-10', platform: 'QA Marketplace', request_id: requestId };
    const first = await callTool('add_sale', sale);
    const second = await callTool('add_sale', sale);
    expect(second.data).toMatchObject({ id: first.data.id, repeated: true });
    expect(harness.db.inventory.find((i) => i.id === ids.inventory).qty_on_hand).toBe(before - 1);
  });

  it('add_multi_item_purchase sent twice saves the receipt once', async () => {
    const receipt = {
      items: [{ item: 'QA A', qty: 1, unit_cost: 10 }, { item: 'QA B', qty: 1, unit_cost: 20 }],
      store: 'QA Vendor', card_used: 'QA Credit Card', purchase_date: '2026-12-10', request_id: requestId,
    };
    await callTool('add_multi_item_purchase', receipt);
    const second = await callTool('add_multi_item_purchase', receipt);
    expect(second.data.repeated).toBe(true);
    expect(harness.db.inventory.filter((i) => i.product_name === 'QA A')).toHaveLength(1);
  });

  it('a request_id already used by another tool is refused', async () => {
    await callTool('add_purchase', { ...purchase, request_id: requestId });
    const { isError, data } = await callTool('add_sale', { inventory_id: ids.inventory, qty: 1, sale_price: 90, sale_date: '2026-12-10', platform: 'QA Marketplace', request_id: requestId });
    expect(isError).toBe(true);
    expect(data).toMatch(/already used/i);
  });
});

describe('get_cashflow_summary over a date range', () => {
  it('adds the Cash Flow tiles for the range, with the period before it', async () => {
    const { isError, data } = await callTool('get_cashflow_summary', { from: '2026-09-01', to: '2026-09-30' });
    expect(isError).toBe(false);
    const expected = await computeCashFlowPeriod(harness.prisma, ids.user, { date: 'Custom', from: '2026-09-01', to: '2026-09-30' });
    expect(data.period).toMatchObject({
      from: '2026-09-01', to: '2026-09-30',
      sold: expected.sold, sold_count: expected.soldCount, paid: expected.paid, paid_count: expected.paidCount,
      spent: expected.spent, purchases: expected.purchases, expenses: expected.expenses,
    });
    expect(data.period.sold).toBeGreaterThan(0);
    expect(data.period.previous).toMatchObject({ sold: expected.previous.sold });
    expect(data.owed_to_me).toEqual(expect.any(Number));
  });

  it('takes a named period, and refuses half a range or an end before the start', async () => {
    const { data } = await callTool('get_cashflow_summary', { period: '30 Days' });
    expect(data.period.date).toBe('30 Days');
    expect((await callTool('get_cashflow_summary', { from: '2026-09-01' })).isError).toBe(true);
    expect((await callTool('get_cashflow_summary', { from: '2026-09-30', to: '2026-09-01' })).isError).toBe(true);
  });

  it('without a range it answers as before, with no period', async () => {
    const { data } = await callTool('get_cashflow_summary', {});
    expect(data.period).toBeUndefined();
  });
});
