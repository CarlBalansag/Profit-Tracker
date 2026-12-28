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

let nextId = 1;
async function callTool(name, args = {}) {
  const response = await fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method: 'tools/call', params: { name, arguments: args } }),
  });
  const payload = await response.json();
  if (payload.error) return { isError: true, data: payload.error.message };
  const text = payload.result.content?.[0]?.text;
  return { isError: payload.result.isError || false, data: text && !payload.result.isError ? JSON.parse(text) : text };
}

const CHECKING = '66666666-0000-4000-8000-0000000000c1';
const SPARE = '66666666-0000-4000-8000-0000000000c2';
const card = () => harness.db.paymentMethod.find((p) => p.id === harness.ids.card);
const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
let today;
let due;

beforeEach(async () => {
  harness.reset();
  today = (await callTool('get_todos')).data.today;
  due = addDays(today, 2);
  Object.assign(card(), { due_day: Number(due.slice(8)), last4: '1005' });
  harness.db.paymentMethod.push(
    { id: CHECKING, user_id: harness.ids.user, name: 'QA Checking', type: 'Debit' },
    { id: SPARE, user_id: harness.ids.user, name: 'QA Spare Card', type: 'Credit', last4: '2009' },
  );
});
const bills = async (args = {}) => (await callTool('list_card_bills', args)).data.bills;
const pay = (args = {}) => callTool('record_card_payment', { card: 'QA Credit Card', amount: 100, date: today, ...args });
const cardDue = async () => (await callTool('get_todos')).data.items.find((i) => i.type === 'card_due');

describe('list_card_bills', () => {
  it('lists every credit card, the unconfigured ones too, and writes nothing', async () => {
    harness.calls.length = 0;
    const rows = await bills();
    expect(rows.map((b) => [b.card_name, b.status])).toEqual([['QA Credit Card', 'nothing_owed'], ['QA Spare Card', 'unconfigured']]);
    expect(rows[0]).toMatchObject({ due_date: due, statement_balance: null, reselling_net_to_pay: 0, remaining_due: null, personal_remainder: null, amount_paid: 0, payments: [] });
    expect(rows[1].due_date).toBeNull();
    expect(harness.calls.filter((c) => /create|update|delete|upsert/.test(c.op))).toEqual([]);
  });

  it('counts reselling over the bill\'s own statement cycle, both ends included', async () => {
    Object.assign(card(), { due_day: 5, statement_close_day: 10 });
    const inv = harness.db.inventory[0];
    const on = (date) => { inv.purchase_date = new Date(`${date}T12:00:00Z`); };
    const row = async () => (await bills({ month: '2026-10', card: '1005' }))[0];
    on('2026-09-10');
    const inside = await row();
    expect(inside).toMatchObject({ due_date: '2026-10-05', statement_close_date: '2026-09-10', reselling_period: { start_date: '2026-08-11', end_date: '2026-09-10' } });
    expect(inside.reselling_net_to_pay).toBeGreaterThan(0);
    const calendar = (await callTool('get_card_net_to_pay', { month: '2026-09' })).data.find((c) => c.card === 'QA Credit Card').net_to_pay;
    on('2026-09-11');
    // Next cycle now; only the shipping label or refunds, if any, could remain.
    expect((await row()).reselling_net_to_pay).toBeLessThan(inside.reselling_net_to_pay);
    expect(inside.reselling_net_to_pay).toBe(calendar);
  });

  it('filters by month, card and paid', async () => {
    expect(await bills({ card: 'spare' })).toHaveLength(1);
    expect((await callTool('list_card_bills', { card: 'nope' })).isError).toBe(true);
    expect((await callTool('list_card_bills', { month: '2026-13' })).isError).toBe(true);
    await pay({ mark_bill_paid: true });
    expect((await bills({ include_paid: false })).map((b) => b.card_name)).toEqual(['QA Spare Card']);
    expect((await bills({ month: due.slice(0, 7) }))[0]).toMatchObject({ status: 'paid', marked_paid_in_todo: true });
  });
});

describe('record_card_payment', () => {
  it('adds up partial payments, then marks the bill paid once covered', async () => {
    const first = await pay({ amount: 100.1, statement_balance: 300.3, minimum_due: 35, paid_from_account: 'QA Checking', notes: 'half' });
    expect(first.data).toMatchObject({
      already_recorded: false, card: 'QA Credit Card', due_date: due, amount: 100.1, paid_from_account: 'QA Checking',
      bill: { statement_balance: 300.3, minimum_due: 35, amount_paid: 100.1, remaining_due: 200.2, status: 'partial', marked_paid_in_todo: false },
    });
    expect(await cardDue()).toBeTruthy();
    const second = await pay({ card: '1005', amount: 200.2 });
    expect(second.data.bill).toMatchObject({ amount_paid: 300.3, remaining_due: 0, status: 'paid', marked_paid_in_todo: true });
    expect(await cardDue()).toBeUndefined();
    const [row] = await bills();
    expect(row).toMatchObject({ status: 'paid', amount_paid: 300.3 });
    expect(row.personal_remainder).toBeCloseTo(300.3 - row.reselling_net_to_pay, 2);
    expect(row.payments.map((p) => p.amount)).toEqual([100.1, 200.2]);
    expect((await callTool('mark_card_bill_paid', { card: 'QA Credit Card' })).data.already_paid).toBe(true);
    expect((await callTool('get_profit_report', {})).data.totals.expenses).toBe(25);
  });

  it('undo takes back the payment, its balance and the paid mark, and leaves other payments', async () => {
    await pay({ amount: 40 });
    const { data } = await pay({ amount: 60, statement_balance: 100 });
    expect(data.bill.status).toBe('paid');
    const undone = await callTool('undo_activity', { activity_id: data.activity_id, confirm: true });
    expect(undone.isError).toBe(false);
    expect((await bills())[0]).toMatchObject({ status: 'partial', statement_balance: null, amount_paid: 40, marked_paid_in_todo: false });
    expect(harness.db.todoState).toEqual([]);
    expect(await cardDue()).toBeTruthy();
  });

  it('never saves the same external_id twice', async () => {
    const first = (await pay({ external_id: 'txn-1' })).data;
    const again = (await pay({ external_id: ' txn-1 ', amount: 999, statement_balance: 5 })).data;
    expect(again).toMatchObject({ id: first.id, already_recorded: true, amount: 100, activity_id: null });
    expect(harness.db.cardPayment).toHaveLength(1);
    expect(harness.db.cardBill).toEqual([]);
  });

  it('never replaces a saved balance on a bill that was not named', async () => {
    card().due_day = 10;
    await pay({ date: '2026-10-05', amount: 100, statement_balance: 1000 });
    const next = (await pay({ date: '2026-10-20', amount: 1100, statement_balance: 1100 })).data;
    expect(next).toMatchObject({ due_date: '2026-11-10', bill: { status: 'paid', statement_balance: 1100 } });
    expect((await bills({ month: '2026-10' }))[0]).toMatchObject({ statement_balance: 1000, amount_paid: 100, status: 'partial' });
    const refused = await pay({ date: '2026-11-08', amount: 5, statement_balance: 1200 });
    expect(refused.data).toContain('Pass due_date');
    expect(harness.db.cardPayment).toHaveLength(2);
    // Named, it is a correction, and the bill opens again.
    expect((await pay({ date: '2026-11-08', amount: 50, statement_balance: 1200, due_date: '2026-11-10' })).data.bill)
      .toMatchObject({ status: 'partial', remaining_due: 50, marked_paid_in_todo: false });
  });

  it('undoes payments to one bill newest first', async () => {
    const first = (await pay({ amount: 300, statement_balance: 500 })).data;
    await new Promise((resolve) => setTimeout(resolve, 5));
    const second = (await pay({ amount: 200 })).data;
    const undo = (id) => callTool('undo_activity', { activity_id: id, confirm: true });
    expect((await undo(first.activity_id)).data).toContain('Undo that one first');
    expect((await bills())[0]).toMatchObject({ status: 'paid', statement_balance: 500, amount_paid: 500 });
    expect((await undo(second.activity_id)).isError).toBe(false);
    expect((await bills())[0]).toMatchObject({ status: 'partial', remaining_due: 200 });
    expect((await undo(first.activity_id)).isError).toBe(false);
    expect((await bills())[0]).toMatchObject({ status: 'nothing_owed', statement_balance: null, reselling_net_to_pay: 0 });
  });

  it('can still be undone after the paid mark was taken off on the To-Do list', async () => {
    const { activity_id } = (await pay({ amount: 500, statement_balance: 500 })).data;
    harness.db.todoState.length = 0;
    expect((await callTool('undo_activity', { activity_id, confirm: true })).isError).toBe(false);
    expect(harness.db.cardPayment).toEqual([]);
    expect(harness.db.cardBill).toEqual([]);
  });

  it('old bills with no balance known drop off the list, known short ones stay', async () => {
    const old = [1, 2, 3].map((n) => `2026-0${n}-10`);
    old.forEach((due_date, i) => harness.db.cardPayment.push({ id: `old-${i}`, user_id: harness.ids.user, payment_method_id: harness.ids.card, due_date, date: due_date, amount: 5, paid_from_id: null, external_id: null, notes: null, created_at: new Date() }));
    expect((await bills({ card: '1005' })).map((b) => b.due_date)).toEqual([due]);
    harness.db.cardBill.push({ id: 'b-old', user_id: harness.ids.user, payment_method_id: harness.ids.card, due_date: old[1], statement_balance: 50, minimum_due: null });
    expect((await bills({ card: '1005' })).map((b) => b.due_date)).toEqual([old[1], due]);
    // The due day changed since: the recorded bill still takes a payment.
    expect((await pay({ amount: 45, due_date: old[1] })).data.bill).toMatchObject({ status: 'paid', amount_paid: 50 });
  });

  it('mark_bill_paid decides when given', async () => {
    expect((await pay({ statement_balance: 100, mark_bill_paid: false })).data.bill).toMatchObject({ status: 'paid', marked_paid_in_todo: false });
    harness.db.cardPayment.length = 0;
    expect((await pay({ amount: 10, mark_bill_paid: true })).data.bill).toMatchObject({ status: 'paid', marked_paid_in_todo: true, remaining_due: 90, note: expect.stringContaining('by hand') });
  });

  it('a late payment goes to the earlier bill the tracker knows is short, or to the one named', async () => {
    card().due_day = 10;
    await pay({ date: '2026-10-05', amount: 50, statement_balance: 80 });
    expect((await pay({ date: '2026-10-14', amount: 30 })).data).toMatchObject({ due_date: '2026-10-10', bill: { status: 'paid' } });
    expect((await pay({ date: '2026-10-15', amount: 30 })).data.due_date).toBe('2026-11-10');
    expect((await pay({ date: '2026-10-15', amount: 5, due_date: '2026-09-10' })).data.due_date).toBe('2026-09-10');
  });

  it('refuses what cannot be right and saves nothing', async () => {
    for (const args of [
      { amount: 0 }, { amount: -5 }, { amount: 1.005 }, { date: addDays(today, 3) }, { date: '2026-02-30' }, { due_date: addDays(due, 1) },
      { card: 'QA Checking' }, { card: 'No Such Card' }, { card: 'QA Spare Card' }, { paid_from_account: 'QA Credit Card' }, { statement_balance: 1.005 }, { minimum_due: -1 },
      { allocation: 'both' }, { statement_close_date: due }, { statement_close_date: addDays(due, -90) },
    ]) expect((await pay(args)).isError, JSON.stringify(args)).toBe(true);
    expect(harness.db.cardPayment).toEqual([]);
    expect(harness.db.cardBill).toEqual([]);
    // A card with no due day takes a payment when the due date is given.
    expect((await pay({ card: 'QA Spare Card', due_date: '2026-12-01' })).isError).toBe(false);
    expect((await bills({ card: 'spare' }))[0]).toMatchObject({ due_date: '2026-12-01', status: 'partial' });
  });
});

const setBill = (args = {}) => callTool('set_card_bill', { card: 'QA Credit Card', ...args });
const undo = (activity_id) => callTool('undo_activity', { activity_id, confirm: true });
const web = async (method, path, body) => {
  const response = await fetch(`${baseUrl}/api/creditcard${path}`, { method, headers: { 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: response.status, data: await response.json() };
};

describe('the whole life of a bill', () => {
  it('statement, partial payment, the rest, undo -- and never an expense', async () => {
    const before = (await callTool('get_profit_report', {})).data.totals;
    const cash = (await callTool('get_cashflow_summary', {})).data;
    const set = (await setBill({ statement_balance: 8250.35, minimum_due: 82.5 })).data;
    expect(set.bill).toMatchObject({ due_date: due, statement_balance: 8250.35, minimum_due: 82.5, remaining_due: 8250.35, status: 'unpaid', marked_paid_in_todo: false });
    const part = (await pay({ amount: 3000, paid_from_account: 'Some Bank Checking', allocation: 'reselling', external_id: 'life-1' })).data;
    expect(part.payment).toMatchObject({ amount: 3000, paid_from_account: 'Some Bank Checking', allocation: 'reselling', external_id: 'life-1' });
    expect(part.bill).toMatchObject({ status: 'partial', amount_paid: 3000, remaining_due: 5250.35, reselling_paid: 3000, unallocated_paid: 0 });
    expect((await cardDue()).detail).toContain('$5250.35 left of $8250.35');
    expect((await pay({ amount: 3000, external_id: 'life-1' })).data).toMatchObject({ already_recorded: true, bill: { amount_paid: 3000 } });
    const rest = (await pay({ amount: 5250.35 })).data;
    expect(rest.bill).toMatchObject({ status: 'paid', remaining_due: 0, reselling_remaining: 0, marked_paid_in_todo: true });
    expect(await cardDue()).toBeUndefined();
    expect((await callTool('get_profit_report', {})).data.totals).toEqual(before);
    expect((await callTool('get_cashflow_summary', {})).data).toEqual(cash);
    expect((await undo(rest.activity_id)).isError).toBe(false);
    expect((await bills())[0]).toMatchObject({ status: 'partial', remaining_due: 5250.35, marked_paid_in_todo: false });
    expect(await cardDue()).toBeTruthy();
  });

  it('counts only payments marked reselling as reselling', async () => {
    harness.db.inventory[0].purchase_date = new Date(`${addDays(due, -30)}T12:00:00Z`);
    Object.assign(card(), { statement_close_day: Number(addDays(due, -25).slice(8)) });
    const net = (await bills())[0].reselling_net_to_pay;
    expect(net).toBeGreaterThan(3);
    await setBill({ statement_balance: 5000 });
    await pay({ amount: 1, allocation: 'reselling' });
    await pay({ amount: 2, allocation: 'personal' });
    await pay({ amount: 3, allocation: 'mixed' });
    const { bill } = (await pay({ amount: 4 })).data;
    expect(bill).toMatchObject({ amount_paid: 10, reselling_paid: 1, personal_paid: 2, unallocated_paid: 7 });
    expect(bill.reselling_remaining).toBeCloseTo(net - 1, 2);
    expect(bill.personal_remainder).toBeCloseTo(5000 - net, 2);
  });
});

describe('set_card_bill', () => {
  it('a $0 statement or a credit is paid, and undo brings the To-Do back', async () => {
    for (const [statement_balance, remaining_due] of [[0, 0], [-501.23, -501.23]]) {
      expect(await cardDue()).toBeTruthy();
      const { activity_id, bill } = (await setBill({ statement_balance })).data;
      expect(bill).toMatchObject({ status: 'paid', statement_balance, remaining_due, marked_paid_in_todo: true });
      expect(await cardDue()).toBeUndefined();
      expect((await undo(activity_id)).isError).toBe(false);
      expect(harness.db.cardBill).toEqual([]);
      expect(harness.db.todoState).toEqual([]);
    }
  });

  it('a raised balance opens the bill again, null clears, an emptied bill goes', async () => {
    await setBill({ statement_balance: 0 });
    expect((await setBill({ statement_balance: 40, notes: 'late fee' })).data.bill).toMatchObject({ status: 'unpaid', notes: 'late fee', marked_paid_in_todo: false });
    expect((await setBill({ statement_balance: null })).data.bill).toMatchObject({ statement_balance: null, notes: 'late fee' });
    await setBill({ notes: null });
    expect(harness.db.cardBill).toEqual([]);
  });

  it('keeps a mark made by hand', async () => {
    await callTool('mark_card_bill_paid', { card: 'QA Credit Card' });
    expect((await setBill({ statement_balance: 500 })).data.bill).toMatchObject({ status: 'paid', marked_paid_in_todo: true, remaining_due: 500 });
    await new Promise((resolve) => setTimeout(resolve, 5));
    const { activity_id } = (await pay({ amount: 500 })).data;
    await undo(activity_id);
    expect((await bills())[0]).toMatchObject({ status: 'paid', marked_paid_in_todo: true });
  });

  it('undoing a payment that a later statement made cover the bill opens it again', async () => {
    const { activity_id } = (await pay({ amount: 200 })).data;
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect((await setBill({ statement_balance: 200 })).data.bill.status).toBe('paid');
    const undone = await undo(activity_id);
    expect(undone.isError).toBe(false);
    expect((await bills())[0]).toMatchObject({ status: 'unpaid', statement_balance: 200, marked_paid_in_todo: false });
  });

  it('uses the closing date to find the bill, and its own cycle', async () => {
    Object.assign(card(), { due_day: 23, statement_close_day: 29 });
    const month = today.slice(0, 7);
    const closed = addDays(`${month}-01`, -3);
    const { bill } = (await setBill({ statement_close_date: closed, statement_balance: 10, due_date: undefined })).data;
    expect(bill).toMatchObject({ due_date: `${month}-23`, statement_close_date: closed, reselling_period: { end_date: closed } });
    expect((await setBill({ statement_balance: 5, statement_close_date: '2020-01-01' })).isError).toBe(true);
    expect((await setBill({})).isError).toBe(true);
    expect((await setBill({ due_date: `${month}-22`, statement_balance: 5 })).isError).toBe(true);
    expect((await callTool('set_card_bill', { card: 'QA Checking', statement_balance: 1 })).isError).toBe(true);
  });
});

describe('closing and due days up to 31', () => {
  it('are saved, listed, logged and clamped to a short month', async () => {
    expect((await callTool('update_payment_method', { payment_method: 'QA Credit Card', statement_close_day: 29, payment_due_day: 31 })).isError).toBe(false);
    expect((await callTool('list_payment_methods', { type: 'Credit' })).data.find((m) => m.name === 'QA Credit Card')).toMatchObject({ statement_close_day: 29, payment_due_day: 31 });
    expect((await bills({ month: '2027-02', card: '1005' }))[0]).toMatchObject({ due_date: '2027-02-28', statement_close_date: '2027-01-29' });
    expect((await callTool('update_payment_method', { payment_method: 'QA Credit Card', payment_due_day: 32 })).isError).toBe(true);
    expect((await callTool('update_payment_method', { payment_method: 'QA Checking', payment_due_day: 5 })).isError).toBe(true);
    await callTool('update_payment_method', { payment_method: 'QA Credit Card', payment_due_day: null });
    expect(card().due_day).toBeNull();
  });
});

describe('totals', () => {
  it('a credit on one card never pays another, and unknown balances are counted apart', async () => {
    Object.assign(harness.db.paymentMethod.find((p) => p.id === SPARE), { due_day: Number(due.slice(8)) });
    await setBill({ statement_balance: 300 });
    await pay({ amount: 100 });
    await callTool('set_card_bill', { card: '2009', statement_balance: -50 });
    const { totals } = (await callTool('list_card_bills')).data;
    expect(totals).toMatchObject({ total_statement_balance: 300, total_credits: 50, total_amount_paid: 100, total_remaining_due: 200, percent_paid: 33, count_partial: 1, count_paid: 1, count_unpaid: 0, count_without_balance: 0 });
  });
});

describe('the Credit Card page uses the same bills', () => {
  it('a payment over MCP shows on the page, and one on the page shows over MCP', async () => {
    await pay({ amount: 100, statement_balance: 300 });
    expect((await web('GET', `/bills?today=${today}`)).data.bills).toEqual(await bills());
    const made = await web('POST', '/payments', { payment_method_id: harness.ids.card, amount: 200, date: today, due_date: due, allocation: 'mixed', today });
    expect(made).toMatchObject({ status: 201, data: { already_recorded: false, bill: { status: 'paid' } } });
    expect((await bills())[0]).toMatchObject({ status: 'paid', amount_paid: 300 });
  });

  it('removes any payment, not just the newest, and undo puts it back', async () => {
    const first = (await pay({ amount: 100, statement_balance: 300 })).data;
    await pay({ amount: 200 });
    const removed = await web('DELETE', `/payments/${first.id}`);
    expect(removed.data.bill).toMatchObject({ status: 'partial', amount_paid: 200, marked_paid_in_todo: false });
    expect((await web('DELETE', `/payments/${first.id}`)).status).toBe(404);
    expect((await undo(removed.data.activity_id)).isError).toBe(false);
    expect((await bills())[0]).toMatchObject({ status: 'paid', amount_paid: 300, marked_paid_in_todo: true });
  });

  it('saves a statement with the card\'s days in one go, and one undo takes both back', async () => {
    const spare = harness.db.paymentMethod.find((p) => p.id === SPARE);
    const day = Number(due.slice(8));
    const saved = await web('PUT', '/bills', { payment_method_id: SPARE, due_date: due, statement_balance: 75, due_day: day, statement_close_day: 29, today });
    expect(saved).toMatchObject({ status: 200, data: { bill: { statement_balance: 75, status: 'unpaid' } } });
    expect(spare).toMatchObject({ due_day: day, statement_close_day: 29 });
    expect((await undo(saved.data.activity_id)).isError).toBe(false);
    const after = harness.db.paymentMethod.find((p) => p.id === SPARE);
    expect(after.due_day ?? null).toBeNull();
    expect(harness.db.cardBill).toEqual([]);
  });

  it('refuses other people\'s cards and payments, and bad input', async () => {
    harness.db.paymentMethod.push({ id: 'other-card', user_id: 'someone-else', name: 'Not Mine', type: 'Credit', due_day: 5 });
    harness.db.cardPayment.push({ id: 'other-pay', user_id: 'someone-else', payment_method_id: 'other-card', due_date: due, date: today, amount: 5, created_at: new Date() });
    expect((await web('POST', '/payments', { payment_method_id: 'other-card', amount: 5, date: today })).status).toBe(404);
    expect((await web('PUT', '/bills', { payment_method_id: 'other-card', statement_balance: 5 })).status).toBe(404);
    expect((await web('DELETE', '/payments/other-pay')).status).toBe(404);
    for (const body of [{ amount: 0 }, { amount: 1.001 }, { amount: 5, date: '2026-02-30' }, { amount: 5, date: addDays(today, 5) }, { amount: 5, allocation: 'x' }]) {
      expect((await web('POST', '/payments', { payment_method_id: harness.ids.card, date: today, today, ...body })).status, JSON.stringify(body)).toBe(400);
    }
    expect((await web('PUT', '/bills', { payment_method_id: harness.ids.card, today })).status).toBe(400);
    expect((await web('GET', '/bills?month=2026-13')).status).toBe(400);
    expect(harness.db.cardPayment).toHaveLength(1);
  });
});

describe('the page routes on their own', () => {
  const signedOut = (method, path, body) => fetch(`${baseUrl}/api/creditcard${path}`, {
    method, headers: { 'Content-Type': 'application/json', 'x-qa-unauthenticated': 'true' }, ...(body ? { body: JSON.stringify(body) } : {}),
  }).then((r) => r.status);

  it('refuses anyone who is not signed in, and saves nothing', async () => {
    await pay({ amount: 10 });
    const id = harness.db.cardPayment[0].id;
    expect(await signedOut('GET', '/bills')).toBe(401);
    expect(await signedOut('POST', '/payments', { payment_method_id: harness.ids.card, amount: 5, date: today })).toBe(401);
    expect(await signedOut('PUT', '/bills', { payment_method_id: harness.ids.card, statement_balance: 5 })).toBe(401);
    expect(await signedOut('DELETE', `/payments/${id}`)).toBe(401);
    expect(harness.db.cardPayment).toHaveLength(1);
    expect(harness.db.cardBill).toEqual([]);
  });

  it('never lists another user\'s card, or links their account to a payment', async () => {
    harness.db.paymentMethod.push(
      { id: 'other-card', user_id: 'someone-else', name: 'Not Mine', type: 'Credit', due_day: Number(due.slice(8)) },
      { id: 'other-bank', user_id: 'someone-else', name: 'Their Checking', type: 'Debit' },
    );
    harness.db.cardBill.push({ id: 'other-bill', user_id: 'someone-else', payment_method_id: 'other-card', due_date: due, statement_balance: 900, minimum_due: null });
    const listed = (await web('GET', `/bills?today=${today}`)).data;
    expect(listed.bills.map((b) => b.card_name)).toEqual(['QA Credit Card', 'QA Spare Card']);
    expect(listed.totals.total_statement_balance).toBe(0);
    const made = await web('POST', '/payments', { payment_method_id: harness.ids.card, amount: 5, date: today, paid_from_account: 'Their Checking', today });
    expect(made.status).toBe(201);
    expect(harness.db.cardPayment[0].paid_from_id ?? null).toBeNull();
    expect(harness.db.cardPayment[0].paid_from_label).toBe('Their Checking');
  });

  it('turns bad statements and payments away with 400, changing nothing', async () => {
    const id = harness.ids.card;
    for (const body of [
      { due_day: 0 }, { due_day: 32 }, { due_day: 1.5 }, { statement_close_day: 32 }, { statement_balance: 1.005 }, { statement_balance: '5' },
      { statement_balance: 5, minimum_due: -1 }, { statement_balance: 5, due_date: '2026-02-30' }, { statement_balance: 5, user_id: 'someone-else' },
      { from_due_date: due }, { statement_balance: 5, statement_close_date: due },
    ]) expect((await web('PUT', '/bills', { payment_method_id: id, today, ...body })).status, JSON.stringify(body)).toBe(400);
    for (const body of [{ amount: -1 }, { amount: '5' }, { amount: 5, user_id: 'someone-else' }, { amount: 5, due_date: addDays(due, 1) }]) {
      expect((await web('POST', '/payments', { payment_method_id: id, date: today, today, ...body })).status, JSON.stringify(body)).toBe(400);
    }
    expect((await web('PUT', '/bills', { payment_method_id: CHECKING, statement_balance: 5, today })).status).toBe(400);
    expect((await web('POST', '/payments', { payment_method_id: CHECKING, amount: 5, date: today, today })).status).toBe(400);
    expect(harness.db.cardBill).toEqual([]);
    expect(harness.db.cardPayment).toEqual([]);
    expect(card()).toMatchObject({ due_day: Number(due.slice(8)) });
  });

  it('answers a repeated bank line with 200 and no second payment, and is never an expense', async () => {
    const expenses = harness.db.expense.length;
    const body = { payment_method_id: harness.ids.card, amount: 12.34, date: today, external_id: 'web-1', today };
    expect((await web('POST', '/payments', body)).status).toBe(201);
    expect(await web('POST', '/payments', body)).toMatchObject({ status: 200, data: { already_recorded: true } });
    expect(harness.db.cardPayment).toHaveLength(1);
    expect(harness.db.expense).toHaveLength(expenses);
  });

  it('a chosen month lists the bills due in that month only', async () => {
    Object.assign(card(), { due_day: 31 });
    harness.db.cardBill.push({ id: 'b-jan', user_id: harness.ids.user, payment_method_id: harness.ids.card, due_date: '2026-01-31', statement_balance: 80, minimum_due: null });
    const month = async (key) => (await web('GET', `/bills?month=${key}&today=${today}`)).data;
    const january = await month('2026-01');
    expect(january.bills.filter((b) => b.card_name === 'QA Credit Card').map((b) => b.due_date)).toEqual(['2026-01-31']);
    expect(january.totals.total_remaining_due).toBe(80);
    const february = await month('2026-02');
    expect(february.bills.filter((b) => b.card_name === 'QA Credit Card').map((b) => [b.due_date, b.statement_balance])).toEqual([['2026-02-28', null]]);
    expect(february.totals.total_remaining_due).toBe(0);
  });
});

describe('Settings card days', () => {
  it('accepts day 31 and refuses day 32', async () => {
    const add = (name, due_day, statement_close_day) => fetch(`${baseUrl}/api/payment-methods`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, type: 'Credit', due_day, statement_close_day }),
    }).then((r) => r.status);
    expect(await add('QA Month End', 31, 29)).toBe(200);
    expect(harness.db.paymentMethod.find((p) => p.name === 'QA Month End')).toMatchObject({ due_day: 31, statement_close_day: 29 });
    expect(await add('QA Too Late', 32, 1)).toBe(400);
    expect(await add('QA Too Late', 1, 32)).toBe(400);
    expect(harness.db.paymentMethod.find((p) => p.name === 'QA Too Late')).toBeUndefined();
  });
});
