// Card bills on real Postgres: what the in-memory harness can't show -- the
// migration over saved bills, two payments at the same moment, the same bank
// line sent twice, and undo through real Decimals, dates and foreign keys.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import EmbeddedPostgres from 'embedded-postgres';

const require = createRequire(import.meta.url);
const { PrismaClient } = require('@prisma/client');
let pg;
let db;
let writes;
let bills;
let activityLog;
let user;
let card;

const freePort = () => new Promise((resolve, reject) => {
  const probe = createServer();
  probe.once('error', reject);
  probe.listen(0, '127.0.0.1', () => {
    const { port } = probe.address();
    probe.close(() => resolve(port));
  });
});

beforeAll(async () => {
  const port = await freePort();
  pg = new EmbeddedPostgres({ databaseDir: join(mkdtempSync(join(tmpdir(), 'profittracker-card-bills-')), 'db'), port, user: 'postgres', password: 'isolated-qa-only', persistent: true, initdbFlags: ['--encoding=UTF8', '--locale=C'], onLog: () => {}, onError: () => {} });
  await pg.initialise();
  await pg.start();
  await pg.createDatabase('card_bills_qa');
  const url = `postgresql://postgres:isolated-qa-only@127.0.0.1:${port}/card_bills_qa`;
  execFileSync(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy'], {
    cwd: join(import.meta.dirname, '..'), env: { ...process.env, DATABASE_URL: url, DIRECT_URL: url }, stdio: 'pipe',
  });
  db = new PrismaClient({ datasources: { db: { url } } });
  const path = require.resolve('../prisma.js');
  require.cache[path] = { id: path, filename: path, loaded: true, exports: db };
  writes = require('../services/cardBillWrites');
  bills = require('../services/cardBills');
  activityLog = require('../services/activityLog');
}, 180000);

afterAll(async () => {
  await db?.$disconnect();
  await pg?.stop();
});

beforeEach(async () => {
  // A new user each time: one with purchases can't be deleted.
  user = await db.user.create({ data: { email: `card-bills-${Date.now()}-${Math.random()}@example.invalid` } });
  card = await db.paymentMethod.create({ data: { user_id: user.id, name: 'QA Card', type: 'Credit', last4: '1005', due_day: 23, statement_close_day: 29 } });
});

const TODAY = '2026-12-24';
const DUE = '2027-01-23';
const ctx = () => ({ userId: user.id, source: 'assistant', today: TODAY });
const pay = (input) => writes.recordCardPayment(db, ctx(), async () => card, { date: TODAY, due_date: DUE, ...input });
const set = (input) => writes.setCardBill(db, ctx(), card, input);
// Undo, and the id of the entry it made (to undo that).
const undo = async (id) => {
  await activityLog.undoActivity(user.id, id);
  return (await db.activityLog.findUnique({ where: { id } })).undone_by;
};
const row = async () => (await bills.listCardBills(db, user.id, { today: TODAY })).bills.find((b) => b.due_date === DUE);

describe('card bills on Postgres', () => {
  it('the migration only adds empty columns: saved bills, payments, purchases, sales and expenses are untouched', async () => {
    const vendor = await db.platform.create({ data: { user_id: user.id, name: 'QA Store', type: 'Vendor' } });
    const market = await db.platform.create({ data: { user_id: user.id, name: 'QA Market', type: 'Marketplace' } });
    const inventory = await db.inventory.create({ data: { user_id: user.id, vendor_id: vendor.id, payment_method_id: card.id, product_name: 'Item', qty_purchased: 2, qty_on_hand: 1, unit_purchase_cost: 10.55, purchase_date: new Date(`${TODAY}T00:00:00Z`) } });
    await db.sales.create({ data: { inventory_id: inventory.id, platform_id: market.id, quantity: 1, unit_price: 20.01, sale_date: new Date(`${TODAY}T00:00:00Z`) } });
    await db.expense.create({ data: { user_id: user.id, name: 'Boxes', amount: 3.33, date: new Date() } });
    await pay({ amount: 40.1, statement_balance: 100.25 });
    const added = { CardBill: ['statement_close_date', 'notes'], CardPayment: ['paid_from_label', 'allocation'] };
    const read = async () => {
      const found = {};
      for (const table of ['Inventory', 'Sales', 'Expense', 'CardBill', 'CardPayment', 'PaymentMethod']) {
        found[table] = (await db.$queryRawUnsafe(`SELECT to_jsonb(t) AS row FROM "${table}" t ORDER BY id`))
          .map(({ row: r }) => Object.fromEntries(Object.entries(r).filter(([k]) => !added[table]?.includes(k))));
      }
      return found;
    };
    const before = await read();
    // Back to the tables as they were, then the real migration over the rows.
    for (const [table, columns] of Object.entries(added)) for (const c of columns) await db.$executeRawUnsafe(`ALTER TABLE "${table}" DROP COLUMN "${c}"`);
    const sql = readFileSync(join(import.meta.dirname, '../prisma/migrations/20261224000000_card_bill_details/migration.sql'), 'utf8');
    for (const step of sql.replace(/^--.*$/gm, '').split(';').map((s) => s.trim()).filter(Boolean)) await db.$executeRawUnsafe(step);
    expect(await read()).toEqual(before);
    expect(await row()).toMatchObject({ amount_paid: 40.1, statement_balance: 100.25, remaining_due: 60.15, status: 'partial' });
  });

  it('two payments at once that together cover the bill mark it paid', async () => {
    await set({ statement_balance: 300 });
    await Promise.all([pay({ amount: 100.1 }), pay({ amount: 199.9 })]);
    expect(await row()).toMatchObject({ status: 'paid', amount_paid: 300, remaining_due: 0, marked_paid_in_todo: true });
  });

  it('the same bank line sent three times at once is one payment', async () => {
    const sent = await Promise.all([1, 2, 3].map(() => pay({ amount: 50, external_id: 'line-1' })));
    expect(sent.filter((r) => !r.already_recorded)).toHaveLength(1);
    expect(new Set(sent.map((r) => r.payment.id)).size).toBe(1);
    expect(await db.cardPayment.count({ where: { user_id: user.id } })).toBe(1);
  });

  it('partial, the rest, undo, and undo of the undo', async () => {
    await set({ statement_balance: 8250.35 });
    await pay({ amount: 3000, allocation: 'reselling' });
    const rest = await pay({ amount: 5250.35, allocation: 'mixed', paid_from_account: 'Some Bank' });
    expect(rest.bill).toMatchObject({ status: 'paid', reselling_paid: 3000, unallocated_paid: 5250.35 });
    const undone = await undo(rest.activity_id);
    expect(await row()).toMatchObject({ status: 'partial', amount_paid: 3000, remaining_due: 5250.35, marked_paid_in_todo: false });
    await undo(undone);
    expect(await row()).toMatchObject({ status: 'paid', marked_paid_in_todo: true });
    expect((await row()).payments.at(-1)).toMatchObject({ allocation: 'mixed', paid_from_account: 'Some Bank' });
  });

  it('undoing an older payment reopens a bill a later statement had closed, and undoing that closes it', async () => {
    const paid = await pay({ amount: 200 });
    await set({ statement_balance: 200 });
    expect(await row()).toMatchObject({ status: 'paid' });
    const undone = await undo(paid.activity_id);
    expect(await row()).toMatchObject({ status: 'unpaid', marked_paid_in_todo: false });
    await undo(undone);
    expect(await row()).toMatchObject({ status: 'paid', marked_paid_in_todo: true });
  });

  it('a payment removed from the history comes back with undo, and a mark made by hand first stays', async () => {
    await set({ statement_balance: 100 });
    await db.todoState.create({ data: { user_id: user.id, key: `card-due:${card.id}:${DUE}`, state: 'done' } });
    const { payment } = await pay({ amount: 100 });
    const removed = await writes.removeCardPayment(db, ctx(), payment.id);
    expect(removed.bill).toMatchObject({ amount_paid: 0, status: 'paid', marked_paid_in_todo: true });
    await undo(removed.activity_id);
    expect(await row()).toMatchObject({ amount_paid: 100 });
  });

  it('a bill saved under a wrong due date moves with its payments and mark, and undo moves it back', async () => {
    await set({ statement_balance: 100, minimum_due: 5 });
    await pay({ amount: 100, allocation: 'personal' });
    const moved = await set({ due_day: 5, from_due_date: DUE, due_date: '2027-01-05' });
    expect(moved.bill).toMatchObject({ due_date: '2027-01-05', statement_balance: 100, minimum_due: 5, amount_paid: 100, status: 'paid', marked_paid_in_todo: true });
    expect(await row()).toBeUndefined();
    expect((await db.todoState.findMany({ where: { user_id: user.id } })).map((s) => s.key)).toEqual([`card-due:${card.id}:2027-01-05`]);
    await expect(set({ from_due_date: DUE, due_date: '2027-01-05' })).rejects.toThrow(/nothing saved/);
    await undo(moved.activity_id);
    expect(await row()).toMatchObject({ amount_paid: 100, personal_paid: 100, status: 'paid', marked_paid_in_todo: true });
    expect(await db.cardBill.count({ where: { user_id: user.id } })).toBe(1);
  });

  const open = { marked_paid_in_todo: false };
  it('undoing a removal never brings back a paid mark the bill no longer earns', async () => {
    await set({ statement_balance: 100 });
    const { payment } = await pay({ amount: 100 });
    const removed = await writes.removeCardPayment(db, ctx(), payment.id);
    await set({ statement_balance: 500 });
    const undone = await undo(removed.activity_id);
    expect(await row()).toMatchObject({ ...open, status: 'partial', remaining_due: 400 });
    await undo(undone);
    expect(await row()).toMatchObject({ ...open, status: 'unpaid', amount_paid: 0 });
  });

  it('two removals undone in the wrong order, then the right one', async () => {
    await set({ statement_balance: 100 });
    const first = await pay({ amount: 60 });
    const second = await pay({ amount: 40 });
    const a = await writes.removeCardPayment(db, ctx(), first.payment.id);
    const b = await writes.removeCardPayment(db, ctx(), second.payment.id);
    await undo(a.activity_id);
    expect(await row()).toMatchObject({ ...open, status: 'partial', amount_paid: 60 });
    await undo(b.activity_id);
    expect(await row()).toMatchObject({ status: 'paid', marked_paid_in_todo: true });
  });

  it('an undo that leaves the bill covered marks it paid, and undoing that opens it', async () => {
    await set({ statement_balance: 100 });
    await pay({ amount: 40 });
    const raised = await set({ statement_balance: 200 });
    await pay({ amount: 60 });
    const undone = await undo(raised.activity_id);
    expect(await row()).toMatchObject({ status: 'paid', marked_paid_in_todo: true });
    await undo(undone);
    expect(await row()).toMatchObject({ ...open, status: 'partial', remaining_due: 100 });
  });

  it('a moved bill is never split by an undo', async () => {
    await set({ statement_balance: 100 });
    const { payment } = await pay({ amount: 30 });
    const removed = await writes.removeCardPayment(db, ctx(), payment.id);
    const moved = await set({ due_day: 5, from_due_date: DUE, due_date: '2027-01-05' });
    await expect(undo(removed.activity_id)).rejects.toThrow(/moved to another due date/);
    const late = await pay({ amount: 20, due_date: '2027-01-05' });
    await expect(undo(moved.activity_id)).rejects.toThrow(/recorded on this bill since it moved/);
    await undo(late.activity_id);
    await undo(moved.activity_id);
    await undo(removed.activity_id);
    expect(await row()).toMatchObject({ statement_balance: 100, amount_paid: 30 });
  });

  it('two cards paid from each other at once both save', async () => {
    const other = await db.paymentMethod.create({ data: { user_id: user.id, name: 'QA Other', type: 'Credit', due_day: 23 } });
    for (let i = 0; i < 5; i += 1) {
      await Promise.all([
        pay({ amount: 1, paid_from_account: 'QA Other' }),
        writes.recordCardPayment(db, ctx(), async () => other, { date: TODAY, due_date: DUE, amount: 1, paid_from_account: 'QA Card' }),
      ]);
    }
    expect(await db.cardPayment.count({ where: { user_id: user.id } })).toBe(10);
  });

  it('a closing date with a payment picks that statement\'s bill; the reselling part left is capped', async () => {
    const { bill } = await pay({ amount: 5, due_date: undefined, statement_close_date: '2026-11-29', statement_balance: 50 });
    expect(bill).toMatchObject({ due_date: '2026-12-23', statement_balance: 50 });
    const store = await db.platform.create({ data: { user_id: user.id, name: 'QA Store', type: 'Vendor' } });
    await db.inventory.create({ data: { user_id: user.id, vendor_id: store.id, payment_method_id: card.id, product_name: 'Item', qty_purchased: 1, qty_on_hand: 1, unit_purchase_cost: 600, purchase_date: new Date('2026-12-10T00:00:00Z') } });
    await set({ due_date: DUE, statement_balance: 1000 });
    const mixed = await pay({ amount: 900, allocation: 'mixed' });
    expect(mixed.bill).toMatchObject({ reselling_net_to_pay: 600, remaining_due: 100, reselling_remaining: 100 });
  });

  it('a card in credit from refunds does not lower what the other cards owe', async () => {
    const { listCardBills } = require('../services/cardBills');
    const other = await db.paymentMethod.create({ data: { user_id: user.id, name: 'QA Refunded', type: 'Credit', due_day: 23 } });
    const store = await db.platform.create({ data: { user_id: user.id, name: 'QA Store', type: 'Vendor' } });
    const buy = (payment_method_id, cost, date) => db.inventory.create({ data: { user_id: user.id, vendor_id: store.id, payment_method_id, product_name: 'Item', qty_purchased: 1, qty_on_hand: 1, unit_purchase_cost: cost, purchase_date: new Date(`${date}T00:00:00Z`) } });
    await buy(card.id, 600, '2026-12-10');
    const old = await buy(other.id, 200, '2026-08-10');
    await db.refund.create({ data: { user_id: user.id, inventory_id: old.id, amount: 200, date: new Date('2026-12-10T00:00:00Z') } });
    const { bills, totals } = await listCardBills(db, user.id, { today: TODAY });
    expect(bills.some((b) => b.payment_method_id === other.id && b.reselling_net_to_pay < 0)).toBe(true);
    expect(totals).toMatchObject({ total_reselling_net_to_pay: 600, total_reselling_remaining: 600 });
  });

  it('a due day changed in Settings leaves one bill per statement, still reminded until paid', async () => {
    const { listCardBills } = require('../services/cardBills');
    const { listTodos } = require('../services/todos');
    await set({ due_date: '2026-12-23', statement_balance: 1000 });
    await pay({ amount: 200, due_date: '2026-12-23' });
    card = await db.paymentMethod.update({ where: { id: card.id }, data: { due_day: 27 } });
    const dues = async () => (await listTodos(db, user.id, TODAY)).items.filter((i) => /^card_(due|overdue)$/.test(i.type));
    const december = async () => (await listCardBills(db, user.id, { today: TODAY })).bills.filter((b) => b.due_date < '2027');
    expect((await december()).map((b) => b.due_date)).toEqual(['2026-12-23']);
    expect((await listCardBills(db, user.id, { today: TODAY, month: '2026-12' })).bills).toHaveLength(1);
    const items = await dues();
    expect(items).toMatchObject([{ due_date: '2026-12-23', bill: { remaining_due: 800 } }]);
    expect(items[0].bill).not.toHaveProperty('statement_end');
    // A payment with no due date named goes to that same bill, and closes it.
    const rest = await pay({ amount: 800, due_date: undefined });
    expect(rest.bill).toMatchObject({ due_date: '2026-12-23', status: 'paid' });
    expect(await dues()).toEqual([]);
    expect((await listCardBills(db, user.id, { today: '2027-01-02' })).bills.map((b) => b.due_date)).toContain('2027-01-27');
  });

  it('$0 and credits are paid; card days saved with a statement undo together', async () => {
    const zero = await set({ statement_balance: 0 });
    expect(zero.bill).toMatchObject({ due_date: DUE, status: 'paid', remaining_due: 0 });
    await undo(zero.activity_id);
    expect(await db.cardBill.count({ where: { user_id: user.id } })).toBe(0);
    expect(await db.todoState.count({ where: { user_id: user.id } })).toBe(0);
    const moved = await set({ due_day: 31, statement_close_day: 7, statement_balance: -501.23 });
    expect(moved.bill).toMatchObject({ due_date: '2026-12-31', statement_close_date: '2026-12-07', remaining_due: -501.23, status: 'paid' });
    await undo(moved.activity_id);
    expect(await db.paymentMethod.findUnique({ where: { id: card.id } })).toMatchObject({ due_day: 23, statement_close_day: 29 });
    expect(await db.cardBill.count({ where: { user_id: user.id } })).toBe(0);
  });
});
