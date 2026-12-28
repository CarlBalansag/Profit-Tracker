// The one card calculation (services/cardLedger.js), and that the Credit Card
// page, the AI tools and Cash Flow all show it. Made-up card: closes on the 4th,
// due on the 1st, seen on 2026-12-24, so the Dec 4 statement is due Jan 1.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const harness = require('../../qa/harness.cjs');
const { cardLedger, settleCard, cardEntries, cardSummary, presentCycles, limitUse } = require('../services/cardLedger');
const { computeCardDashboard } = require('../services/cardNetToPay');
const { computeCashFlow } = require('../services/cashFlow');
const { listCardBills } = require('../services/cardBills');
const { setCardBill } = require('../services/cardBillWrites');
const { Decimal } = require('../services/money');
const { ids, prisma } = harness;

const TODAY = '2026-12-24';
const JAN = '2027-01-01';
const DEC = '2026-12-01';
const card = { id: 'c', statement_close_day: 4, due_day: 1, credit_limit: 5000 };
const row = (amount, date) => ({ kind: amount < 0 ? 'refund' : 'purchase', id: `${date}${amount}`, name: 'Thing', date, amount: new Decimal(amount) });
const bill = (statement_balance, over = {}) => ({ due_date: JAN, statement_balance, statement_close_date: null, created_at: new Date('2026-12-10T12:00:00Z'), ...over });
const pay = (amount, date, allocation = null, due_date = JAN) => ({ id: `${date}${amount}`, amount, date, allocation, due_date });
const see = (over = {}, on = card) => { const s = settleCard({ card: on, today: TODAY, ...over }); return { ...cardSummary(on, s), settled: s }; };

describe('a statement that closed at $0', () => {
  it('moves charges made on the closing day to the next statement instead of dropping them', () => {
    const { est_reselling_balance, statement, settled } = see({ entries: [row(300, '2026-12-04')], bills: [bill(0)] });
    expect(est_reselling_balance).toBe(300);
    expect(statement).toMatchObject({ balance: 0, remaining_due: 0, paid: true });
    expect(settled.current.carried_in.toNumber()).toBe(300);
  });

  it('puts the closing day on the statement that closes, and the next day on the open cycle', () => {
    const { current_cycle, last_cycle } = see({ entries: [row(300, '2026-12-04'), row(50, '2026-12-05')] });
    expect(last_cycle).toMatchObject({ start_date: '2026-11-05', end_date: '2026-12-04', due_date: JAN, reselling_unpaid: 300 });
    expect(current_cycle).toEqual({ start_date: '2026-12-05', end_date: '2027-01-04', reselling_spend: 50 });
  });

  it('keeps the rest when a paid statement was lower than the tracked charges', () => {
    const records = { bills: [bill(400)], payments: [pay(400, '2026-12-20')], marks: new Set([JAN]) };
    expect(see({ entries: [row(500, '2026-12-01')], ...records }).est_reselling_balance).toBe(100);
  });

  it('never makes up a $0 statement when none was entered', () => {
    expect(see({ entries: [row(300, '2026-12-01')] }).statement).toBeNull();
    expect(see({ entries: [row(300, '2026-12-01')], bills: [bill(null)] }).statement).toBeNull();
  });
});

describe('refunds and credits', () => {
  it('lower the running balance once, before and after the close', () => {
    expect(see({ entries: [row(500, '2026-11-20'), row(-100, '2026-11-25')] }).est_reselling_balance).toBe(400);
    expect(see({ entries: [row(500, '2026-11-20'), row(-100, '2026-12-20')] }).est_reselling_balance).toBe(400);
  });

  it('after the close leave an entered statement as it is, and come off the open cycle', () => {
    const { statement, current_cycle, est_reselling_balance } = see({ entries: [row(500, '2026-11-20'), row(200, '2026-12-10'), row(-150, '2026-12-20')], bills: [bill(500)] });
    expect(statement.remaining_due).toBe(500);
    expect(current_cycle.reselling_spend).toBe(50);
    expect(est_reselling_balance).toBe(550);
  });

  it('a credit statement carries nothing owed', () => {
    const { est_reselling_balance, statement } = see({ entries: [row(100, '2026-11-20'), row(-160, '2026-11-25')], bills: [bill(-60)] });
    expect(statement).toMatchObject({ balance: -60, paid: true });
    expect(est_reselling_balance).toBe(-60);
  });
});

describe('payments', () => {
  it('one made before the statement closed is already in its balance, never taken off twice', () => {
    const { statement, est_reselling_balance } = see({ entries: [row(500, '2026-11-20')], bills: [bill(300)], payments: [pay(200, '2026-12-02', 'reselling')] });
    expect(statement).toMatchObject({ balance: 300, amount_paid: 0, remaining_due: 300 });
    expect(est_reselling_balance).toBe(300);
  });

  it('one made after it closed comes off both', () => {
    const { statement, est_reselling_balance } = see({ entries: [row(500, '2026-11-20')], bills: [bill(900)], payments: [pay(200, '2026-12-20', 'reselling')] });
    expect(statement).toMatchObject({ amount_paid: 200, remaining_due: 700 });
    expect(est_reselling_balance).toBe(300);
  });

  it('counts against a balance typed in before the usual closing day', () => {
    const early = { ...card, statement_close_day: 29, due_day: 23 };
    const { statement } = see({ bills: [bill(100, { due_date: '2027-01-23', created_at: new Date(`${TODAY}T12:00:00Z`) })], payments: [pay(40, TODAY, null, '2027-01-23')] }, early);
    expect(statement).toMatchObject({ remaining_due: 60, amount_paid: 40 });
  });

  it('a prior cycle\'s payment lowers what is owed without touching the current statement', () => {
    const entries = [row(400, '2026-10-20'), row(500, '2026-11-20')];
    const bills = [bill(400, { due_date: DEC, created_at: new Date('2026-11-08T12:00:00Z') }), bill(500)];
    const { statement, est_reselling_balance } = see({ entries, bills, payments: [pay(400, '2026-11-25', 'reselling', DEC)] });
    expect(statement).toMatchObject({ balance: 500, remaining_due: 500, amount_paid: 0 });
    expect(est_reselling_balance).toBe(500);
  });

  it('a mixed payment that does not finish the statement is reported apart, not split', () => {
    const { est_reselling_balance, unallocated_payments } = see({ entries: [row(500, '2026-11-20')], bills: [bill(900)], payments: [pay(200, '2026-12-20', 'mixed')] });
    expect(est_reselling_balance).toBe(500);
    expect(unallocated_payments).toBe(200);
  });

  it('any payments that finish the statement clear the reselling on it', () => {
    const { est_reselling_balance, unallocated_payments } = see({ entries: [row(500, '2026-11-20'), row(70, '2026-12-10')], bills: [bill(900)], payments: [pay(900, '2026-12-20', 'mixed')] });
    expect(est_reselling_balance).toBe(70);
    expect(unallocated_payments).toBe(0);
  });

  it('paying a later statement in full also clears what an earlier one left', () => {
    const entries = [row(400, '2026-10-20'), row(500, '2026-11-20')];
    const bills = [bill(400, { due_date: DEC, created_at: new Date('2026-11-08T12:00:00Z') }), bill(900)];
    expect(see({ entries, bills }).est_reselling_balance).toBe(900);
    expect(see({ entries, bills, payments: [pay(900, '2026-12-20')] }).est_reselling_balance).toBe(0);
  });
});

describe('a paid mark', () => {
  const marked = (day, due = JAN) => new Map([[due, day]]);
  it('leaves a refund that came after it as a credit', () => {
    const entries = [row(500, '2026-11-20'), row(-150, '2026-12-20')];
    expect(see({ entries, marks: marked('2026-12-10') }).est_reselling_balance).toBe(-150);
    expect(see({ entries, payments: [pay(500, '2026-12-10', 'reselling')] }).est_reselling_balance).toBe(-150);
    expect(see({ entries, marks: marked('2026-12-22') }).est_reselling_balance).toBe(0);
  });
  it('made before the statement closed does not clear charges made after it', () => {
    const late = { ...card, statement_close_day: 28, due_day: 23 };
    const entries = [row(100, '2026-12-10'), row(70, '2026-12-26')];
    for (const today of ['2026-12-27', '2026-12-28', '2026-12-29']) {
      expect(see({ entries, marks: marked('2026-12-24', '2027-01-23'), today }, late).est_reselling_balance).toBe(70);
    }
  });
});

it('an early mark never clears later charges, even once the statement is entered', () => {
  const late = { ...card, statement_close_day: 28, due_day: 23 };
  const s = see({
    entries: [row(100, '2026-12-10'), row(70, '2026-12-26')], marks: new Map([['2027-01-23', '2026-12-24']]), today: '2027-01-03',
    bills: [bill(170, { due_date: '2027-01-23', created_at: new Date('2027-01-02T12:00:00Z') })],
  }, late);
  expect(s).toMatchObject({ est_reselling_balance: 70, statement: { paid: false } });
});

describe('payments nobody explained', () => {
  it('leave out one the paid mark settled', () => {
    const s = see({ entries: [row(100, '2026-12-10')], payments: [pay(100, '2026-12-20', null, '2027-02-01')], marks: new Map([['2027-02-01', '2026-12-20']]) });
    expect(s).toMatchObject({ est_reselling_balance: 0, unallocated_payments: 0 });
  });
  const unallocated = (p, statement = 900) => see({ entries: [row(500, '2026-11-20')], bills: [bill(statement)], payments: [p] });
  it('leave out personal ones', () => expect(unallocated(pay(200, '2026-12-20', 'personal')).unallocated_payments).toBe(0));
  it('leave out the part that had to pay reselling', () => {
    expect(unallocated(pay(700, '2026-12-20', 'mixed'))).toMatchObject({ est_reselling_balance: 200, unallocated_payments: 400 });
  });
});

it('a refund that paid the last statement down is not also a negative open cycle', () => {
  const s = see({ entries: [row(500, '2026-11-20'), row(-150, '2026-12-20')] });
  expect(s).toMatchObject({ est_reselling_balance: 350, last_cycle: { reselling_unpaid: 350 }, current_cycle: { reselling_spend: 0 } });
});

describe('old cycles', () => {
  const entries = [row(1000, '2026-08-10'), row(400, '2026-10-20'), row(500, '2026-11-20')];
  it('count as paid once overdue while nothing is recorded on the card', () => {
    const s = see({ entries });
    expect(s).toMatchObject({ est_reselling_balance: 500, assumes_past_paid: true });
    expect(s.settled.cycles.filter((c) => c.settled_by === 'assumed')).toHaveLength(2);
  });

  it('are never dropped from the first saved record on', () => {
    const s = see({ entries, bills: [bill(400, { due_date: DEC, created_at: new Date('2026-11-08T12:00:00Z') })] });
    // August is from before tracking began; October was entered and never paid.
    expect(s).toMatchObject({ est_reselling_balance: 900, assumes_past_paid: false });
  });

  it('a bill marked paid by hand settles that cycle only', () => {
    expect(see({ entries, marks: new Set([DEC]) }).est_reselling_balance).toBe(500);
    expect(see({ entries, marks: new Set([JAN]) }).est_reselling_balance).toBe(0);
  });
});

describe('a card used for reselling and personal things', () => {
  it('keeps the bank statement and the reselling figures apart', () => {
    const s = see({ entries: [row(500, '2026-11-20'), row(80, '2026-12-10')], bills: [bill(2000)] });
    expect(s.statement.balance).toBe(2000);
    expect(s.current_cycle.reselling_spend).toBe(80);
    expect(s.est_reselling_balance).toBe(580);
  });
});

describe('the closing day itself', () => {
  it('a payment made that day is in the typed balance, one made the next day comes off it', () => {
    const records = (date, allocation = 'reselling') => ({ entries: [row(500, '2026-11-20')], bills: [bill(500)], payments: [pay(200, date, allocation)] });
    expect(see(records('2026-12-04'))).toMatchObject({ statement: { amount_paid: 0, remaining_due: 500 }, est_reselling_balance: 300 });
    expect(see(records('2026-12-05'))).toMatchObject({ statement: { amount_paid: 200, remaining_due: 300 }, est_reselling_balance: 300 });
    // A personal one leaves the reselling balance, while the statement still has room for it.
    expect(see({ ...records('2026-12-05', 'personal'), bills: [bill(900)] })).toMatchObject({ statement: { remaining_due: 700 }, est_reselling_balance: 500, unallocated_payments: 0 });
  });
});

describe('short months and missing days', () => {
  it.each([
    ['2027-02-28', '2027-03-01', '2027-02-01', '2027-03-31'],
    ['2028-02-29', '2028-03-01', '2028-02-01', '2028-03-31'],
    ['2027-04-30', '2027-05-01', '2027-04-01', '2027-05-31'],
  ])('a card closing on the 31st closes on %s', (close, next, start, nextEnd) => {
    const s = see({ entries: [row(100, close), row(70, next)], today: next }, { ...card, statement_close_day: 31, due_day: 25 });
    expect(s.last_cycle).toMatchObject({ start_date: start, end_date: close, reselling_unpaid: 100 });
    expect(s.current_cycle).toEqual({ start_date: next, end_date: nextEnd, reselling_spend: 70 });
  });

  it('a card with no closing day uses calendar months, the last day included', () => {
    const none = { ...card, statement_close_day: null, due_day: 15 };
    const entries = [row(300, '2026-11-30'), row(100, '2026-12-01')];
    expect(see({ entries, today: '2026-11-30' }, none).current_cycle).toEqual({ start_date: '2026-11-01', end_date: '2026-11-30', reselling_spend: 300 });
    expect(see({ entries, today: '2026-12-01' }, none)).toMatchObject({
      last_cycle: { end_date: '2026-11-30', due_date: '2026-12-15', reselling_unpaid: 300 }, current_cycle: { start_date: '2026-12-01', reselling_spend: 100 },
    });
  });

  it('a card with no due day takes its closed cycles as paid right away', () => {
    const s = see({ entries: [row(400, '2026-10-20'), row(500, '2026-11-20'), row(30, '2026-12-10')] }, { ...card, due_day: null });
    expect(s).toMatchObject({ est_reselling_balance: 30, assumes_past_paid: true, last_cycle: { due_date: null, reselling_unpaid: 0 } });
  });
});

describe('what stays owed', () => {
  it('a charge the typed balance was too low to hold is carried forward once', () => {
    const records = {
      entries: [row(500, '2026-10-20')], bills: [bill(300, { due_date: DEC, created_at: new Date('2026-11-08T12:00:00Z') })],
      payments: [pay(300, '2026-11-20', 'reselling', DEC)],
    };
    for (const today of [TODAY, '2027-01-10', '2027-03-10']) expect(see({ ...records, today }).est_reselling_balance).toBe(200);
  });

  it('a payment or a paid mark ends the assuming, a note on a bill does not', () => {
    const entries = [row(1000, '2026-08-10'), row(400, '2026-10-20'), row(500, '2026-11-20')];
    const later = (records) => see({ entries, today: '2027-02-10', ...records });
    expect(later({ bills: [bill(null, { due_date: DEC })] })).toMatchObject({ est_reselling_balance: 0, assumes_past_paid: true });
    expect(later({ payments: [pay(400, '2026-11-25', 'reselling', DEC)] })).toMatchObject({ est_reselling_balance: 500, assumes_past_paid: false });
    expect(later({ marks: new Map([[DEC, '2026-11-25']]) })).toMatchObject({ est_reselling_balance: 500, assumes_past_paid: false });
  });

  it('a refund on the due date pays the estimated statement down, one the day after does not', () => {
    const at = (date) => see({ entries: [row(500, '2026-11-20'), row(-150, date)], payments: [pay(100, '2026-12-20', 'reselling')], today: '2027-01-03' });
    expect(at(JAN)).toMatchObject({ est_reselling_balance: 250, last_cycle: { reselling_unpaid: 250 }, current_cycle: { reselling_spend: 0 } });
    expect(at('2027-01-02')).toMatchObject({ est_reselling_balance: 250, last_cycle: { reselling_unpaid: 400 }, current_cycle: { reselling_spend: -150 } });
  });
});

describe('credit limits', () => {
  it('gives no percentage without a limit, or with one that must be a typo', () => {
    for (const limit of [null, undefined, 0, -5]) expect(limitUse(limit, 100)).toEqual({ limit_status: 'none', limit_left: null, utilization_pct: null });
    expect(limitUse(5, 100)).toEqual({ limit_status: 'check', limit_left: null, utilization_pct: null });
    expect(limitUse(5000, 1000)).toEqual({ limit_status: 'ok', limit_left: 4000, utilization_pct: 20 });
    expect(limitUse(5000, -40).utilization_pct).toBe(0);
    expect(limitUse(99.99, 10).limit_status).toBe('check');
    expect(limitUse(100, 10)).toEqual({ limit_status: 'ok', limit_left: 90, utilization_pct: 10 });
  });
});

describe('the calendar', () => {
  it('puts every day in exactly one cycle when a statement closed on another day', () => {
    const s = settleCard({ card, today: TODAY, entries: [row(1, '2026-11-06'), row(2, '2026-12-06'), row(4, '2026-12-07')], bills: [bill(null, { statement_close_date: '2026-12-06' })] });
    s.cycles.forEach((c, i) => { if (i) expect(Date.parse(c.start) - Date.parse(s.cycles[i - 1].end)).toBe(86400000); });
    expect(s.last.charges.toNumber()).toBe(3);
    expect(s.current.charges.toNumber()).toBe(4);
  });

  it('every row is in the ledger once, and each cycle adds up', () => {
    const entries = [row(1000, '2026-08-10'), row(-30, '2026-09-02'), row(400, '2026-10-20'), row(500, '2026-12-04'), row(-20, '2026-12-20')];
    const s = settleCard({ card, today: TODAY, entries, bills: [bill(450)], payments: [pay(100, '2026-12-20', 'reselling')] });
    const cycles = presentCycles(s);
    expect(cycles.flatMap((c) => c.rows)).toHaveLength(entries.length);
    cycles.forEach((c) => expect(c.charges - c.credits).toBeCloseTo(c.rows.reduce((t, r) => t + r.amount, 0), 2));
    // Every step from the charges to what is left is there to check.
    cycles.forEach((c) => expect(c.carried_in + c.charges - c.credits + c.credit_used_before - c.moved_on - c.refunded_after - c.settled).toBeCloseTo(c.left, 2));
    expect(s.running.toNumber()).toBe(500 - 100 - 20);
  });
});

describe('every screen and tool', () => {
  let server; let base;
  beforeAll(async () => { server = harness.app().listen(0, '127.0.0.1'); await new Promise((r) => server.once('listening', r)); base = `http://127.0.0.1:${server.address().port}`; });
  afterAll(() => server.close());
  beforeEach(() => {
    harness.reset();
    Object.assign(harness.db.paymentMethod.find((p) => p.id === ids.card), { statement_close_day: 4, due_day: 1, credit_limit: 5000 });
  });
  const at = (iso) => new Date(`${iso}T12:00:00Z`);
  const tool = async (name, args = {}) => {
    const res = await fetch(`${base}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
    return JSON.parse((await res.json()).result.content[0].text);
  };

  it('counts expenses, tax, fees, inbound shipping, labels and refunds the same', async () => {
    const inv = harness.db.inventory[0];
    Object.assign(inv, { purchase_date: at('2026-12-08'), unit_purchase_cost: 100, qty_purchased: 2, sales_tax: 10, fees: 3, shipping_cost_inbound: 7, gift_card_amount: 0, cashback_earned: 0 });
    Object.assign(harness.db.sales[0], { inventory_id: inv.id, sale_date: at('2026-12-09'), sale_shipping: 12, sale_shipping_payment_method_id: ids.card, unit_price: 500 });
    harness.db.expense.push({ id: 'e1', user_id: ids.user, name: 'Boxes', amount: 25, date: at('2026-12-10'), payment_method_id: ids.card });
    harness.db.refund.push({ id: 'r1', user_id: ids.user, inventory_id: inv.id, sale_id: null, amount: '40', quantity: 0, date: at('2026-12-11') });
    const page = (await computeCardDashboard(prisma, ids.user, '2026-12', { today: TODAY })).cards[0];
    const flow = (await computeCashFlow(prisma, ids.user, at(TODAY))).cards.find((c) => c.id === ids.card);
    const expected = 220 + 12 + 25 - 40;
    expect(page.totalSpend).toBe(expected);
    expect(page.items.reduce((t, i) => t + i.cost, 0)).toBeCloseTo(expected, 2);
    expect(page.ledger).toMatchObject({ est_reselling_balance: expected, current_cycle: { reselling_spend: expected } });
    expect(flow.balance).toBe(expected);
  });

  it('leaves out a label on a cancelled sale everywhere', async () => {
    Object.assign(harness.db.inventory[0], { purchase_date: at('2026-12-08') });
    Object.assign(harness.db.sales[0], { sale_date: at('2026-12-09'), sale_shipping: 12, sale_shipping_payment_method_id: ids.card, status: 'CANCELLED', workflow_status: 'CANCELLED' });
    const page = (await computeCardDashboard(prisma, ids.user, '2026-12', { today: TODAY })).cards[0];
    const flow = (await computeCashFlow(prisma, ids.user, at(TODAY))).cards[0];
    expect(page.totalSpend).toBe(520);
    expect(flow.balance).toBe(page.totalSpend);
  });

  it('get_card_net_to_pay gives the page\'s own numbers', async () => {
    const [mine] = await tool('get_card_net_to_pay');
    const { today } = await tool('get_todos');
    const page = await (await fetch(`${base}/api/creditcard/dashboard?today=${today}`)).json();
    const { net_to_pay, statement, current_cycle, est_reselling_balance } = mine;
    expect({ net_to_pay, statement, current_cycle, est_reselling_balance }).toEqual({
      net_to_pay: page.cards[0].amountToPay, statement: page.cards[0].ledger.statement,
      current_cycle: page.cards[0].ledger.current_cycle, est_reselling_balance: page.cards[0].ledger.est_reselling_balance,
    });
  });

  it('list_card_bills shows the same statement, and what moved to the next cycle', async () => {
    Object.assign(harness.db.inventory[0], { purchase_date: at('2026-12-04') });
    harness.db.sales.length = 0;
    harness.db.cardBill.push({ id: 'b1', user_id: ids.user, payment_method_id: ids.card, due_date: JAN, statement_balance: 0, statement_close_date: null, minimum_due: null, notes: null, created_at: at('2026-12-10') });
    const listed = (await listCardBills(prisma, ids.user, { today: TODAY })).bills.find((b) => b.due_date === JAN);
    const page = (await computeCardDashboard(prisma, ids.user, '2026-12', { today: TODAY })).cards[0];
    expect(listed).toMatchObject({ statement_balance: 0, remaining_due: 0, reselling_remaining: 0 });
    expect(listed.reselling_moved_on).toBe(page.ledger.est_reselling_balance);
    expect(listed.reselling_moved_on).toBeGreaterThan(0);
  });

  const only = (rows) => {
    const inv = harness.db.inventory[0];
    harness.db.sales.length = 0;
    harness.db.inventory.splice(0, harness.db.inventory.length, ...rows.map(([amount, date], i) => ({ ...inv, id: `inv${i}`, purchase_date: at(date), unit_purchase_cost: amount, qty_purchased: 1, sales_tax: 0, fees: 0, shipping_cost_inbound: 0, gift_card_amount: 0, cashback_earned: 0 })));
  };
  const saved = (over) => harness.db.cardBill.push({ id: `b${harness.db.cardBill.length}`, user_id: ids.user, payment_method_id: ids.card, statement_close_date: null, minimum_due: null, notes: null, created_at: at('2026-12-10'), ...over });
  const billDue = async (due) => { const all = await listCardBills(prisma, ids.user, { today: TODAY }); return { ...all.bills.find((b) => b.due_date === due), totals: all.totals }; };

  it('a bill counts what an earlier statement left for it as reselling, never personal, and once in the totals', async () => {
    only([[300, '2026-11-04'], [50, '2026-11-20']]);
    saved({ due_date: DEC, statement_balance: 0, created_at: at('2026-11-06') });
    saved({ due_date: JAN, statement_balance: 350 });
    const jan = await billDue(JAN);
    expect(jan).toMatchObject({ reselling_net_to_pay: 350, reselling_remaining: 350, personal_remainder: 0 });
    expect(jan.totals).toMatchObject({ total_reselling_remaining: 350, total_reselling_net_to_pay: 350 });
  });

  it('the totals never hide what an earlier bill still owes', async () => {
    only([[400, '2026-10-20']]);
    saved({ due_date: DEC, statement_balance: 400, created_at: at('2026-11-06') });
    saved({ due_date: JAN, statement_balance: 0 });
    expect((await billDue(DEC)).totals.total_reselling_remaining).toBe(400);
  });

  describe('a bill nobody recorded anything on', () => {
    const inMonth = async (month, today = TODAY) => { const all = await listCardBills(prisma, ids.user, { today, month }); return { ...all.bills[0], totals: all.totals }; };

    it('says assumed paid once it is past due, as the ledger does, and leaves nothing to pay', async () => {
      only([[500, '2026-10-01']]);
      const old = await inMonth('2026-11');
      expect(old).toMatchObject({ due_date: '2026-11-01', status: 'assumed_paid', reselling_net_to_pay: 500, reselling_remaining: 0, reselling_to_settle: 500 });
      expect(old.totals).toMatchObject({ count_unpaid: 0, count_assumed_paid: 1, count_nothing_owed: 0, total_reselling_remaining: 0 });
    });

    it('stays unpaid for the days To-Do still shows it as missed', async () => {
      only([[500, '2026-10-01']]);
      expect((await inMonth('2026-11', '2026-11-01')).status).toBe('unpaid');
      expect((await inMonth('2026-11', '2026-11-06')).status).toBe('unpaid');
      expect((await inMonth('2026-11', '2026-11-07')).status).toBe('assumed_paid');
    });

    it('stays unpaid when a record exists from an earlier statement on', async () => {
      only([[500, '2026-10-01']]);
      saved({ due_date: '2026-10-01', statement_balance: 0, created_at: at('2026-09-06') });
      expect(await inMonth('2026-11')).toMatchObject({ status: 'unpaid', reselling_remaining: 500 });
    });

    it('says nothing owed with no reselling on it: closed, still open, or before the first charge', async () => {
      only([[80, '2026-12-10']]);
      expect(await inMonth('2027-01')).toMatchObject({ status: 'nothing_owed', reselling_net_to_pay: 0, totals: { count_unpaid: 0, count_nothing_owed: 1 } });
      expect((await inMonth('2027-02')).status).toBe('unpaid');
      expect((await inMonth('2026-05')).status).toBe('nothing_owed');
      only([]);
      expect((await inMonth('2027-01')).status).toBe('nothing_owed');
    });

    it('a balance or a payment on it still counts, reselling or not', async () => {
      only([]);
      saved({ due_date: JAN, statement_balance: 120 });
      expect(await inMonth('2027-01')).toMatchObject({ status: 'unpaid', remaining_due: 120 });
      harness.db.cardBill.length = 0;
      harness.db.cardPayment.push({ id: 'p1', user_id: ids.user, payment_method_id: ids.card, due_date: JAN, amount: '40', date: '2026-12-20', allocation: 'personal', created_at: at('2026-12-20') });
      expect((await inMonth('2027-01')).status).toBe('partial');
    });

    it('charges fully offset by cashback are not nothing owed: the card still charged them', async () => {
      only([[500, '2026-11-20']]);
      harness.db.inventory[0].cashback_earned = 500;
      expect((await inMonth('2027-01')).status).toBe('unpaid');
    });
  });

  it('a bill marked paid before it closed shows what was charged after', async () => {
    Object.assign(harness.db.paymentMethod.find((p) => p.id === ids.card), { statement_close_day: 20, due_day: 15 });
    only([[100, '2026-12-10'], [70, '2026-12-19']]);
    harness.db.todoState.push({ id: 't', user_id: ids.user, key: `card-due:${ids.card}:2027-01-15`, state: 'done', until: null, updated_at: at('2026-12-15') });
    expect(await billDue('2027-01-15')).toMatchObject({ status: 'unpaid', reselling_net_to_pay: 170, reselling_remaining: 70 });
  });

  it('undoing a corrected balance brings back the day it was saved, and so what was paid since', async () => {
    const day = at('2026-12-03');
    saved({ due_date: JAN, statement_balance: 100, updated_at: day });
    const mine = harness.db.paymentMethod.find((p) => p.id === ids.card);
    const { activity_id } = await setCardBill(prisma, { userId: ids.user, source: 'web', today: TODAY }, mine, { due_date: JAN, statement_balance: 120 });
    const undo = async (id) => { const r = await fetch(`${base}/api/activity/${id}/undo`, { method: 'POST' }); return { status: r.status, body: await r.json() }; };
    expect((await undo(activity_id)).status).toBe(200);
    expect(Number(harness.db.cardBill[0].statement_balance)).toBe(100);
    expect(new Date(harness.db.cardBill[0].updated_at)).toEqual(day);
  });

  it('a refund after the close lowers the bill like the ledger', async () => {
    only([[500, '2026-11-20']]);
    harness.db.refund.push({ id: 'r1', user_id: ids.user, inventory_id: 'inv0', sale_id: null, amount: '150', quantity: 0, date: at('2026-12-20') });
    const page = (await computeCardDashboard(prisma, ids.user, '2026-12', { today: TODAY })).cards[0].ledger;
    expect((await billDue(JAN)).reselling_remaining).toBe(350);
    expect(page.last_cycle.reselling_unpaid).toBe(350);
  });

  it('Cash Flow still counts an overdue statement nobody paid', async () => {
    harness.db.paymentMethod.find((p) => p.id === ids.card).due_day = 20;
    only([[500, '2026-11-20']]);
    saved({ due_date: '2026-12-20', statement_balance: 500 });
    const { coverage } = await computeCashFlow(prisma, ids.user, at(TODAY));
    expect(coverage).toEqual([expect.objectContaining({ dueDate: '2026-12-20', dueInDays: -4, amount: 500 })]);
  });

  it('a new note keeps the day the balance was saved', async () => {
    const day = at('2026-12-03');
    saved({ due_date: JAN, statement_balance: 100, updated_at: day });
    const mine = harness.db.paymentMethod.find((p) => p.id === ids.card);
    const set = (input) => setCardBill(prisma, { userId: ids.user, source: 'web', today: TODAY }, mine, { due_date: JAN, ...input });
    await set({ notes: 'called the bank', statement_balance: 100 });
    expect(harness.db.cardBill[0]).toMatchObject({ notes: 'called the bank', updated_at: day });
    await set({ statement_balance: 120 });
    expect(harness.db.cardBill[0].updated_at).not.toEqual(day);
  });

  it('the ledger adds up to the balance, and another user\'s card is not found', async () => {
    const res = await fetch(`${base}/api/creditcard/ledger/${ids.card}?today=2026-09-20`);
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.cycles[0].state).toBe('open');
    const open = body.cycles.find((c) => c.state === 'open').left + (body.summary.last_cycle?.reselling_unpaid || 0);
    expect(open).toBeCloseTo(body.summary.est_reselling_balance, 2);
    harness.db.paymentMethod.push({ id: 'theirs', user_id: ids.other, name: 'Theirs', type: 'Credit' });
    expect((await fetch(`${base}/api/creditcard/ledger/theirs`)).status).toBe(404);
  });

  it('asks before saving a tiny limit, and refuses a negative one', async () => {
    const mine = harness.db.paymentMethod.find((p) => p.id === ids.card);
    const put = async (body) => { const r = await fetch(`${base}/api/payment-methods/${ids.card}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: mine.name, type: 'Credit', ...body }) }); return { status: r.status, body: await r.json() }; };
    expect(await put({ credit_limit: 5 })).toMatchObject({ status: 400, body: { code: 'LOW_CREDIT_LIMIT' } });
    expect(mine.credit_limit).toBe(5000);
    expect((await put({ credit_limit: -10 })).status).toBe(400);
    expect((await put({ credit_limit: 5, confirm_low_limit: true })).status).toBe(200);
    // Saving something else on a card that already has it doesn't ask again.
    expect((await put({ credit_limit: 5, last4: '1234' })).status).toBe(200);
  });

  const api = async (path, method = 'GET', body) => {
    const r = await fetch(`${base}${path}`, { method, headers: { 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: r.status, body: await r.json() };
  };
  const dashboard = async () => (await computeCardDashboard(prisma, ids.user, '2026-12', { today: TODAY })).cards[0].ledger;
  const flowNow = () => computeCashFlow(prisma, ids.user, at(TODAY));
  const mine = () => harness.db.paymentMethod.find((p) => p.id === ids.card);
  const web = { userId: ids.user, source: 'web', today: TODAY };
  const paid = (over) => harness.db.cardPayment.push({ id: `p${harness.db.cardPayment.length}`, user_id: ids.user, payment_method_id: ids.card, due_date: JAN, allocation: 'reselling', paid_from_id: null, notes: null, external_id: null, created_at: at(over.date), ...over });

  it('one statement and payment read the same on the page, Cash Flow and the bill', async () => {
    only([[500, '2026-11-20'], [70, '2026-12-10']]);
    saved({ due_date: JAN, statement_balance: 500 });
    paid({ amount: 200, date: '2026-12-20' });
    expect(await dashboard()).toMatchObject({ statement: { remaining_due: 300 }, last_cycle: { reselling_unpaid: 300 }, current_cycle: { reselling_spend: 70 }, est_reselling_balance: 370, utilization_pct: 7.4 });
    const flow = await flowNow();
    expect(flow.cards[0]).toMatchObject({ balance: 370, statementBalance: 300, currentCycle: 70, limit: 5000, limitStatus: 'ok', utilizationPct: 7.4, hasDates: true });
    expect(flow.coverage.map((b) => [b.dueDate, b.amount, b.final])).toEqual([[JAN, 300, true], ['2027-02-01', 70, false]]);
    expect(await billDue(JAN)).toMatchObject({ remaining_due: 300, reselling_remaining: 300, status: 'partial' });
    expect((await api(`/api/creditcard/ledger/${ids.card}`)).status).toBe(200);
  });

  it('a limit that must be a typo gives Cash Flow no percentage', async () => {
    mine().credit_limit = 5;
    expect((await flowNow()).cards[0]).toMatchObject({ limit: 5, limitStatus: 'check', utilizationPct: null });
  });

  it('payouts expected today count against an overdue statement', async () => {
    mine().due_day = 20;
    Object.assign(harness.db.inventory[0], { purchase_date: at('2026-11-20') });
    // Sold long ago and still unpaid: its money could land any day.
    Object.assign(harness.db.sales[0], { sale_date: at('2026-10-01'), payout_date: null, paid_at: null, unit_price: 1000, quantity: 1, status: 'SOLD', workflow_status: 'AWAITING_PAYOUT' });
    saved({ due_date: '2026-12-20', statement_balance: 500 });
    const { coverage } = await flowNow();
    expect(coverage[0]).toMatchObject({ dueDate: '2026-12-20', dueInDays: -4 });
    expect(coverage[0].payoutsBefore).toBeGreaterThan(0);
  });

  it('never counts another user\'s rows, even ones pointing at this card', async () => {
    const before = { page: await dashboard(), balance: (await flowNow()).cards[0].balance, bill: (await billDue(JAN)).reselling_remaining };
    const theirs = { user_id: ids.other, payment_method_id: ids.card };
    const inv = { ...harness.db.inventory[0], ...theirs, id: 'their-inv', purchase_date: at('2026-12-10'), unit_purchase_cost: 9000 };
    harness.db.inventory.push(inv);
    harness.db.sales.push({ ...harness.db.sales[0], id: 'their-sale', inventory_id: inv.id, sale_date: at('2026-12-11'), sale_shipping: 800, sale_shipping_payment_method_id: ids.card });
    harness.db.expense.push({ ...theirs, id: 'their-exp', name: 'Theirs', amount: 700, date: at('2026-12-10') });
    harness.db.refund.push({ id: 'their-refund', user_id: ids.other, inventory_id: inv.id, sale_id: null, amount: '600', quantity: 0, date: at('2026-12-11') });
    harness.db.cardBill.push({ ...theirs, id: 'their-bill', due_date: JAN, statement_balance: 4000, statement_close_date: null, created_at: at('2026-12-10') });
    harness.db.cardPayment.push({ ...theirs, id: 'their-pay', due_date: JAN, amount: 300, date: '2026-12-20', allocation: 'reselling', created_at: at('2026-12-20') });
    harness.db.todoState.push({ id: 'their-mark', user_id: ids.other, key: `card-due:${ids.card}:${JAN}`, state: 'done', until: null, updated_at: at('2026-12-20') });
    expect({ page: await dashboard(), balance: (await flowNow()).cards[0].balance, bill: (await billDue(JAN)).reselling_remaining }).toEqual(before);
    const { body } = await api(`/api/creditcard/ledger/${ids.card}`);
    expect(JSON.stringify(body)).not.toMatch(/their-/);
  });

  it('a buyer\'s refund is not a card credit', async () => {
    only([[500, '2026-12-10']]);
    harness.db.refund.push({ id: 'r1', user_id: ids.user, inventory_id: 'inv0', sale_id: ids.sale, amount: '150', quantity: 0, date: at('2026-12-11') });
    expect((await dashboard()).est_reselling_balance).toBe(500);
  });

  it('has no ledger for a card that is not a credit card', async () => {
    harness.db.paymentMethod.push({ id: 'debit', user_id: ids.user, name: 'Checking', type: 'Debit' });
    expect((await api('/api/creditcard/ledger/debit')).status).toBe(404);
  });

  it('taking the paid mark back off owes the statement again', async () => {
    only([[500, '2026-11-20']]);
    const key = `card-due:${ids.card}:${JAN}`;
    harness.db.todoState.push({ id: 't', user_id: ids.user, key, state: 'done', until: null, updated_at: at('2026-12-20') });
    expect((await dashboard()).est_reselling_balance).toBe(0);
    expect((await api(`/api/todos/state?key=${encodeURIComponent(key)}`, 'DELETE')).status).toBe(200);
    expect((await dashboard()).est_reselling_balance).toBe(500);
  });

  it('removing a payment puts the ledger back as it was', async () => {
    only([[500, '2026-11-20']]);
    saved({ due_date: JAN, statement_balance: 500 });
    const before = await dashboard();
    paid({ amount: 500, date: '2026-12-20' });
    expect((await dashboard()).est_reselling_balance).toBe(0);
    expect((await api(`/api/creditcard/payments/${harness.db.cardPayment[0].id}`, 'DELETE')).status).toBe(200);
    expect(await dashboard()).toEqual(before);
  });

  it('redoing a corrected balance brings back the day it was corrected', async () => {
    saved({ due_date: JAN, statement_balance: 100, updated_at: at('2026-12-03') });
    const { activity_id } = await setCardBill(prisma, web, mine(), { due_date: JAN, statement_balance: 120 });
    const corrected = new Date(harness.db.cardBill[0].updated_at);
    const undone = await api(`/api/activity/${activity_id}/undo`, 'POST');
    expect(undone.status).toBe(200);
    const entry = harness.db.activityLog.find((a) => a.reverts_id === activity_id);
    expect((await api(`/api/activity/${entry.id}/undo`, 'POST')).status).toBe(200);
    expect(Number(harness.db.cardBill[0].statement_balance)).toBe(120);
    expect(new Date(harness.db.cardBill[0].updated_at)).toEqual(corrected);
  });

  it('a bill moved to another due date keeps the day of its balance and of its paid mark', async () => {
    const [balanceDay, markDay] = [at('2026-12-06'), at('2026-12-07')];
    saved({ due_date: JAN, statement_balance: 100, updated_at: balanceDay });
    harness.db.todoState.push({ id: 't', user_id: ids.user, key: `card-due:${ids.card}:${JAN}`, state: 'done', until: null, updated_at: markDay });
    await setCardBill(prisma, web, mine(), { from_due_date: JAN, due_date: '2027-01-08', due_day: 8 });
    expect(harness.db.cardBill[0]).toMatchObject({ due_date: '2027-01-08', updated_at: balanceDay });
    expect(harness.db.todoState).toEqual([expect.objectContaining({ key: `card-due:${ids.card}:2027-01-08`, updated_at: markDay })]);
  });

  it('a card in credit from refunds takes nothing off another card\'s reselling total', async () => {
    only([[300, '2026-11-20']]);
    const alone = (await listCardBills(prisma, ids.user, { today: TODAY })).totals;
    harness.db.paymentMethod.push({ ...mine(), id: 'second', name: 'Second', last4: '2222' });
    harness.db.inventory.push({ ...harness.db.inventory[0], id: 'old', payment_method_id: 'second', unit_purchase_cost: 90, purchase_date: at('2026-08-10') });
    harness.db.refund.push({ id: 'r1', user_id: ids.user, inventory_id: 'old', sale_id: null, amount: '90', quantity: 0, date: at('2026-11-20') });
    const both = await listCardBills(prisma, ids.user, { today: TODAY });
    expect(both.bills.find((b) => b.card_name === 'Second' && b.due_date === JAN).reselling_net_to_pay).toBe(-90);
    expect(both.totals).toMatchObject({ total_reselling_net_to_pay: alone.total_reselling_net_to_pay, total_reselling_remaining: alone.total_reselling_remaining });
  });

  it('asks about a tiny limit on a new card too', async () => {
    const add = (body) => api('/api/payment-methods', 'POST', { name: 'New card', type: 'Credit', ...body });
    const count = harness.db.paymentMethod.length;
    expect(await add({ credit_limit: 99 })).toMatchObject({ status: 400, body: { code: 'LOW_CREDIT_LIMIT' } });
    expect(harness.db.paymentMethod).toHaveLength(count);
    expect((await add({ credit_limit: 99, confirm_low_limit: true })).status).toBeLessThan(300);
    expect((await add({ name: 'Another', credit_limit: 100 })).status).toBeLessThan(300);
    expect(harness.db.paymentMethod).toHaveLength(count + 2);
  });

  it('the page and Cash Flow take the user\'s own day, and only a believable one', async () => {
    const today = new Date().toISOString().slice(0, 10);
    const yesterday = new Date(Date.parse(`${today}T12:00:00Z`) - 86400000).toISOString().slice(0, 10);
    only([[100, today]]);
    const balances = async (day) => [
      (await api(`/api/creditcard/dashboard?today=${day}`)).body.summary.totalResellingBalance,
      (await api(`/api/analytics/cashflow?today=${day}`)).body.cards[0].balance,
      (await api(`/api/creditcard/ledger/${ids.card}?today=${day}`)).body.summary.est_reselling_balance,
    ];
    expect(await balances(today)).toEqual([100, 100, 100]);
    expect(await balances(yesterday)).toEqual([0, 0, 0]);
    expect(await balances('2001-01-01')).toEqual([100, 100, 100]);
  });
});

it('cardEntries counts one user\'s rows by card and skips cancelled orders never charged', () => {
  const inv = { id: 'i', payment_method_id: 'c', purchase_date: '2026-12-01', unit_purchase_cost: 10, qty_purchased: 1, product_name: 'A' };
  const map = cardEntries({ inventories: [inv, { ...inv, id: 'j', cancel_kind: 'not_charged' }], refunds: [{ id: 'r', inventory_id: 'j', amount: 10, date: '2026-12-02' }] });
  expect(map.get('c').map((e) => e.id)).toEqual(['i']);
});

// Evenings in the US are already the next day in UTC, where dates are stored.
describe('the day something was saved is the user\'s own day', () => {
  beforeEach(() => {
    harness.reset();
    Object.assign(harness.db.paymentMethod.find((c) => c.id === ids.card), { statement_close_day: 28, due_day: 23, credit_limit: 5000 });
    for (const model of ['inventory', 'sales', 'expense', 'refund', 'cardBill', 'cardPayment', 'todoState']) harness.db[model].length = 0;
    harness.db.notificationSettings = [{ id: 'n', user_id: ids.user, timezone: 'America/Los_Angeles' }];
  });
  const evening = new Date('2026-12-25T03:00:00Z'); // 7pm on the 24th in Los Angeles
  const spent = (id, date, amount) => harness.db.expense.push({ id, user_id: ids.user, payment_method_id: ids.card, name: 'Boxes', category: 'Supplies', amount, date: new Date(`${date}T12:00:00Z`) });
  const today = '2026-12-26';

  it('a bill marked paid in the evening doesn\'t cover the next day\'s charge', async () => {
    spent('a', '2026-12-10', 100);
    spent('b', '2026-12-25', 70);
    harness.db.todoState.push({ id: 't', user_id: ids.user, key: `card-due:${ids.card}:2027-01-23`, state: 'done', until: null, updated_at: evening });
    const { summary } = await cardLedger(prisma, ids.user, ids.card, today);
    expect(summary.est_reselling_balance).toBe(70);
  });

  it('a balance typed in early in the evening closes that statement that day, for the page and the bill list', async () => {
    spent('a', '2026-12-10', 100);
    spent('b', '2026-12-25', 70);
    harness.db.cardBill.push({ id: 'b1', user_id: ids.user, payment_method_id: ids.card, due_date: '2027-01-23', statement_balance: 100, statement_close_date: null, created_at: evening, updated_at: evening });
    const { cycles } = await cardLedger(prisma, ids.user, ids.card, today);
    expect(cycles.map((c) => c.end_date)).toContain('2026-12-24');
    const { bills } = await listCardBills(prisma, ids.user, { today });
    expect(bills.find((b) => b.due_date === '2027-01-23')).toMatchObject({ reselling_net_to_pay: 100, reselling_period: { end_date: '2026-12-24' } });
  });
});

describe('paying the reselling part of a bill', () => {
  it('reselling_to_settle clears the balance even when cashback covered a loss', async () => {
    harness.reset();
    Object.assign(harness.db.paymentMethod.find((c) => c.id === ids.card), { statement_close_day: 4, due_day: 1, credit_limit: 5000, default_cashback_rate: 1, category_rates: [] });
    for (const model of ['expense', 'refund', 'cardBill', 'cardPayment', 'todoState']) harness.db[model].length = 0;
    const bought = harness.db.inventory[0];
    const sold = harness.db.sales[0];
    harness.db.inventory.splice(0, Infinity, { ...bought, payment_method_id: ids.card, purchase_date: new Date('2026-11-20T12:00:00Z'), qty_purchased: 1, unit_purchase_cost: 400, sales_tax: 0, fees: 0, shipping_cost_inbound: 0, gift_card_amount: 0 });
    harness.db.sales.splice(0, Infinity, { ...sold, inventory_id: bought.id, sale_date: new Date('2026-11-25T12:00:00Z'), quantity: 1, unit_price: 300, commission_fee: 0, sale_shipping: 0, sale_tax_collected: 0, sale_shipping_payment_method_id: null });
    const find = async () => (await listCardBills(prisma, ids.user, { today: TODAY })).bills.find((b) => b.due_date === JAN);

    const before = await find();
    expect(before.reselling_remaining).toBe(396); // $4 cashback goes to the loss
    expect(before.reselling_to_settle).toBe(400);
    harness.db.cardPayment.push({ id: 'p', user_id: ids.user, payment_method_id: ids.card, due_date: JAN, amount: before.reselling_to_settle, date: TODAY, allocation: 'reselling', created_at: new Date() });
    expect((await cardLedger(prisma, ids.user, ids.card, TODAY)).summary.est_reselling_balance).toBe(0);
    expect((await find()).reselling_to_settle).toBe(0);
  });
});
