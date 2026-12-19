// A marketplace or cash-out can name the debit card its payouts land on. A sale
// to it that is marked paid with no "Paid to" gets that card's name, and its
// past paid sales with no Paid to become a To-Do: fill all, or look at each.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const harness = require('../../qa/harness.cjs');
const { listTodos } = require('../services/todos');

const { ids } = harness;
const DEBIT = '77777777-7777-4777-8777-777777777771';
const DEBIT2 = '77777777-7777-4777-8777-777777777772';
const OTHER_DEBIT = '77777777-7777-4777-8777-777777777773';

let server;
let baseUrl;
beforeAll(async () => {
  server = harness.app().listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});
afterAll(() => server.close());
beforeEach(() => {
  harness.reset();
  harness.db.paymentMethod.push(
    { id: DEBIT, user_id: ids.user, name: 'QA Debit', type: 'Debit' },
    { id: DEBIT2, user_id: ids.user, name: 'QA Savings Debit', type: 'Debit' },
    { id: OTHER_DEBIT, user_id: ids.other, name: 'Someone else debit', type: 'Debit' },
  );
});

async function api(method, path, body) {
  const response = await fetch(`${baseUrl}${path}`, {
    method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json().catch(() => null) };
}
const platform = () => harness.db.platform.find((p) => p.id === ids.platform);
const setDefault = (id = DEBIT) => { platform().payout_payment_method_id = id; };

let seq = 0;
function paidSale(fields = {}) {
  const id = `88888888-8888-4888-8888-${String(++seq).padStart(12, '0')}`;
  harness.db.sales.push({
    id, inventory_id: ids.inventory, platform_id: ids.platform, buyer_id: null, quantity: 1, unit_price: 100, commission_fee: 0,
    sale_shipping: 0, sale_tax_collected: 0, taxable: true, customer_tax_exempt: false, status: 'PAID', workflow_status: 'PAID',
    sale_date: new Date('2026-10-01T12:00:00Z'), paid_at: new Date('2026-10-05T12:00:00Z'), paid_amount: 100,
    paid_reference: null, payout_account: null, payout_short_amount: null, refunded_amount: 0, refunded_qty: 0,
    ...fields,
  });
  return id;
}
const sale = (id) => harness.db.sales.find((s) => s.id === id);
const today = new Date().toISOString().slice(0, 10);
const paidToItem = async () => (await listTodos(harness.prisma, ids.user, today)).items.find((i) => i.type === 'paid_to');

describe('the Paid to setting', () => {
  it('saves a debit card on a marketplace and clears it with null', async () => {
    const saved = await api('PUT', `/api/platforms/${ids.platform}`, { payout_payment_method_id: DEBIT });
    expect(saved.status).toBe(200);
    expect(platform().payout_payment_method_id).toBe(DEBIT);
    await api('PUT', `/api/platforms/${ids.platform}`, { payout_payment_method_id: null });
    expect(platform().payout_payment_method_id).toBe(null);
  });

  it('refuses a credit card, another user\'s card, and a store you buy from', async () => {
    expect((await api('PUT', `/api/platforms/${ids.platform}`, { payout_payment_method_id: ids.card })).status).toBe(400);
    expect((await api('PUT', `/api/platforms/${ids.platform}`, { payout_payment_method_id: OTHER_DEBIT })).status).toBe(400);
    expect((await api('PUT', `/api/platforms/${ids.vendor}`, { payout_payment_method_id: DEBIT })).status).toBe(400);
    expect(platform().payout_payment_method_id ?? null).toBe(null);
  });
});

describe('adding a place with a Paid to card', () => {
  it('saves the card on a new marketplace', async () => {
    const added = await api('POST', '/api/platforms', { name: 'New Market', type: 'Marketplace', payout_payment_method_id: DEBIT });
    expect(added.status).toBe(200);
    expect(harness.db.platform.find((p) => p.id === added.body.id).payout_payment_method_id).toBe(DEBIT);
  });

  it('refuses a credit card or another user\'s card, and adds nothing', async () => {
    const before = harness.db.platform.length;
    expect((await api('POST', '/api/platforms', { name: 'X', type: 'Marketplace', payout_payment_method_id: ids.card })).status).toBe(400);
    expect((await api('POST', '/api/platforms', { name: 'Y', type: 'Cashout', payout_payment_method_id: OTHER_DEBIT })).status).toBe(400);
    expect(harness.db.platform.length).toBe(before);
  });

  it('refuses one on a vendor', async () => {
    expect((await api('POST', '/api/platforms', { name: 'Shop', type: 'Vendor', payout_payment_method_id: DEBIT })).status).toBe(400);
  });
});

describe('when the card stops being a debit card', () => {
  it('the place can still be edited, and the card is no longer used or offered', async () => {
    setDefault();
    paidSale();
    harness.db.paymentMethod.find((m) => m.id === DEBIT).type = 'Credit';
    const edit = await api('PUT', `/api/platforms/${ids.platform}`, { name: 'QA Marketplace 2', payout_payment_method_id: DEBIT });
    expect(edit.status).toBe(200);
    expect(await paidToItem()).toBeUndefined();
    harness.db.sales[0].workflow_status = 'WAITING_FOR_PAYMENT';
    await api('POST', '/api/sales/mark-paid-batch', { sale_ids: [ids.sale], payout_date: '2026-10-05', payout_amount: 273 });
    expect(sale(ids.sale).payout_account).toBe(null);
  });
});

describe('a payment fills Paid to', () => {
  it('Mark paid with no Paid to uses the card; one typed in wins', async () => {
    setDefault();
    harness.db.sales[0].workflow_status = 'WAITING_FOR_PAYMENT';
    const first = await api('POST', '/api/sales/mark-paid-batch', { sale_ids: [ids.sale], payout_date: '2026-10-05', payout_amount: 273 });
    expect(first.status).toBe(200);
    expect(sale(ids.sale).payout_account).toBe('QA Debit');

    const other = paidSale({ status: 'SOLD', workflow_status: 'WAITING_FOR_PAYMENT', paid_at: null, paid_amount: null });
    await api('POST', '/api/sales/mark-paid-batch', { sale_ids: [other], payout_date: '2026-10-05', payout_amount: 100, payout_account: 'PayPal' });
    expect(sale(other).payout_account).toBe('PayPal');
  });

  it('a sale that already has a Paid to keeps it, on the batch and the single Mark Paid', async () => {
    setDefault();
    const batchSale = paidSale({ status: 'SOLD', workflow_status: 'WAITING_FOR_PAYMENT', paid_at: null, paid_amount: null, payout_account: 'PayPal' });
    await api('POST', '/api/sales/mark-paid-batch', { sale_ids: [batchSale], payout_date: '2026-10-05', payout_amount: 100 });
    expect(sale(batchSale).payout_account).toBe('PayPal');
    const singleSale = paidSale({ status: 'SOLD', workflow_status: 'WAITING_FOR_PAYMENT', paid_at: null, paid_amount: null, payout_account: 'Venmo' });
    const result = await api('POST', `/api/sales/${singleSale}/actions/mark_paid`, { paid_date: '2026-10-05', paid_amount: 100 });
    expect(result.status).toBe(200);
    expect(sale(singleSale).payout_account).toBe('Venmo');
  });

  it('the mark_paid status action uses the card too', async () => {
    setDefault();
    harness.db.sales[0].workflow_status = 'WAITING_FOR_PAYMENT';
    const result = await api('POST', `/api/sales/${ids.sale}/actions/mark_paid`, { paid_date: '2026-10-05', paid_amount: 273 });
    expect(result.status).toBe(200);
    expect(sale(ids.sale).payout_account).toBe('QA Debit');
  });

  it('a mark_paid that clears Paid to on purpose keeps it blank', async () => {
    setDefault();
    harness.db.sales[0].workflow_status = 'WAITING_FOR_PAYMENT';
    await api('POST', `/api/sales/${ids.sale}/actions/mark_paid`, { paid_date: '2026-10-05', paid_amount: 273, payout_account: '' });
    expect(sale(ids.sale).payout_account).toBe(null);
  });

  it('without a setting nothing is filled', async () => {
    harness.db.sales[0].workflow_status = 'WAITING_FOR_PAYMENT';
    await api('POST', '/api/sales/mark-paid-batch', { sale_ids: [ids.sale], payout_date: '2026-10-05', payout_amount: 273 });
    expect(sale(ids.sale).payout_account).toBe(null);
  });
});

describe('the past-sales To-Do', () => {
  it('lists paid sales with no Paid to, once a card is set', async () => {
    paidSale(); paidSale(); paidSale({ payout_account: 'PayPal' }); paidSale({ paid_at: null, status: 'SOLD', workflow_status: 'WAITING_FOR_PAYMENT' });
    expect(await paidToItem()).toBeUndefined();
    setDefault();
    const item = await paidToItem();
    expect(item).toMatchObject({ key: `paid-to:${ids.platform}`, group: 'bookkeeping', urgency: 'info', count: 2 });
    expect(item.title).toMatch(/2 past QA Marketplace sales/);
    expect(item.detail).toMatch(/QA Debit/);
    expect(item.actions).toEqual(['fill_all', 'review', 'dismiss']);
  });

  it('Fill all fills every blank one in one Undo, and the To-Do clears', async () => {
    setDefault();
    const a = paidSale(); const b = paidSale(); const typed = paidSale({ payout_account: 'PayPal' });
    const before = harness.db.activityLog.length;
    const result = await api('POST', `/api/todos/paid-to/${ids.platform}`, { all: true });
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ filled: 2, skipped: 0 });
    expect([sale(a).payout_account, sale(b).payout_account, sale(typed).payout_account]).toEqual(['QA Debit', 'QA Debit', 'PayPal']);
    expect(harness.db.activityLog.length).toBe(before + 1);
    expect(await paidToItem()).toBeUndefined();
  });

  it('Look at each: lists the sales and debit cards, then saves a choice per sale', async () => {
    setDefault();
    const a = paidSale(); const b = paidSale(); const c = paidSale();
    const list = await api('GET', `/api/todos/paid-to/${ids.platform}`);
    expect(list.status).toBe(200);
    expect(list.body.card).toMatchObject({ id: DEBIT, name: 'QA Debit' });
    expect(list.body.sales.map((s) => s.id).sort()).toEqual([a, b, c].sort());
    expect(list.body.cards.map((x) => x.name).sort()).toEqual(['QA Debit', 'QA Savings Debit']);

    const saved = await api('POST', `/api/todos/paid-to/${ids.platform}`, {
      fills: [{ sale_id: a, payment_method_id: DEBIT }, { sale_id: b, payment_method_id: DEBIT2 }], skip: [c],
    });
    expect(saved.body).toMatchObject({ filled: 2, skipped: 1 });
    expect([sale(a).payout_account, sale(b).payout_account, sale(c).payout_account]).toEqual(['QA Debit', 'QA Savings Debit', null]);
    expect(await paidToItem()).toBeUndefined();
  });

  it('refuses a credit card or another user\'s card, and never touches another user\'s sale or a filled one', async () => {
    setDefault();
    const a = paidSale();
    expect((await api('POST', `/api/todos/paid-to/${ids.platform}`, { fills: [{ sale_id: a, payment_method_id: ids.card }] })).status).toBe(400);
    expect((await api('POST', `/api/todos/paid-to/${ids.platform}`, { fills: [{ sale_id: a, payment_method_id: OTHER_DEBIT }] })).status).toBe(400);
    expect(sale(a).payout_account).toBe(null);

    const filled = paidSale();
    sale(filled).payout_account = 'Typed meanwhile';
    const result = await api('POST', `/api/todos/paid-to/${ids.platform}`, { fills: [{ sale_id: filled, payment_method_id: DEBIT }] });
    expect(result.body).toMatchObject({ filled: 0 });
    expect(sale(filled).payout_account).toBe('Typed meanwhile');

    expect((await api('GET', `/api/todos/paid-to/${ids.foreign}`)).status).toBe(404);
  });
});

// Cards saved by older versions have types like "Debit Card" (the card form
// reads any type with "debit" in it as a debit card), so Paid to must take them.
describe('a debit card saved with an older type name', () => {
  const OLD_DEBIT = '77777777-7777-4777-8777-777777777774';
  beforeEach(() => {
    harness.db.paymentMethod.push({ id: OLD_DEBIT, user_id: ids.user, name: 'Old Checking', type: 'Debit Card' });
  });

  it('can be the Paid to card, fills a payment, and shows on the To-Do and Look at each', async () => {
    expect((await api('PUT', `/api/platforms/${ids.platform}`, { payout_payment_method_id: OLD_DEBIT })).status).toBe(200);
    expect(platform().payout_payment_method_id).toBe(OLD_DEBIT);

    harness.db.sales[0].workflow_status = 'WAITING_FOR_PAYMENT';
    await api('POST', '/api/sales/mark-paid-batch', { sale_ids: [ids.sale], payout_date: '2026-10-05', payout_amount: 273 });
    expect(sale(ids.sale).payout_account).toBe('Old Checking');

    const past = paidSale();
    expect((await paidToItem()).detail).toMatch(/Old Checking/);
    const list = await api('GET', `/api/todos/paid-to/${ids.platform}`);
    expect(list.body.card).toMatchObject({ id: OLD_DEBIT });
    expect(list.body.cards.map((x) => x.name)).toContain('Old Checking');
    expect((await api('POST', `/api/todos/paid-to/${ids.platform}`, { all: true })).body).toMatchObject({ filled: 1 });
    expect(sale(past).payout_account).toBe('Old Checking');
  });
});

describe('items sold together', () => {
  it('count as one sale on the To-Do and in what Fill all reports', async () => {
    setDefault();
    const group = '99999999-9999-4999-8999-999999999991';
    const a = paidSale({ sale_group_id: group }); const b = paidSale({ sale_group_id: group }); const single = paidSale();
    expect((await paidToItem()).count).toBe(2);
    const result = await api('POST', `/api/todos/paid-to/${ids.platform}`, { all: true });
    expect(result.body).toMatchObject({ filled: 2 });
    expect([sale(a), sale(b), sale(single)].map((s) => s.payout_account)).toEqual(['QA Debit', 'QA Debit', 'QA Debit']);
  });
});
