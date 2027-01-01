// A sale only becomes Paid with the day the money arrived and how much: every
// path that can set the status is refused without them.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';

const harness = createRequire(import.meta.url)('../../qa/harness.cjs');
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
  Object.assign(sale(), { workflow_type: 'CASHOUT', workflow_status: 'WAITING_FOR_PAYMENT', status: 'SHIPPED_OUT', paid_at: null, paid_amount: null, payout_short_amount: null });
});

const sale = () => harness.db.sales[0];
const send = async (method, path, body) => {
  const response = await fetch(`${baseUrl}${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: response.status, body: await response.json() };
};
const correct = (body) => send('POST', `/api/sales/${sale().id}/actions/correct_status`, body);
const NEEDS = 'Record the payment date and amount to mark a sale paid';
const unpaid = () => expect(sale()).toMatchObject({ workflow_status: 'WAITING_FOR_PAYMENT', status: 'SHIPPED_OUT', paid_at: null, paid_amount: null });

describe('correcting the status to Paid', () => {
  it('is refused with no payment, or half of one', async () => {
    expect(await correct({ workflow_status: 'PAID' })).toMatchObject({ status: 400, body: { error: NEEDS } });
    expect((await correct({ workflow_status: 'PAID', paid_date: '2026-12-20' })).body.error).toBe('Payment amount is required');
    expect((await correct({ workflow_status: 'PAID', amount: '273.00' })).body.error).toBe('Payment date is required');
    unpaid();
  });

  it('records the payment with it, and one Undo takes both back', async () => {
    const res = await correct({ workflow_status: 'PAID', paid_date: '2026-12-20', amount: '270.00', reference: 'X1' });
    expect(res.status).toBe(200);
    expect(sale()).toMatchObject({ workflow_status: 'PAID', paid_reference: 'X1' });
    expect(Number(sale().paid_amount)).toBe(270);
    expect(Number(sale().payout_short_amount)).toBe(3);
    expect(new Date(sale().paid_at).toISOString()).toBe('2026-12-20T12:00:00.000Z');
    expect((await send('POST', `/api/activity/${res.body.activity_id}/undo`, {})).status).toBe(200);
    expect(sale()).toMatchObject({ workflow_status: 'WAITING_FOR_PAYMENT', paid_at: null, paid_amount: null });
  });

  it('a reopened sale with a complete payment goes back to Paid as it was', async () => {
    Object.assign(sale(), { paid_at: new Date('2026-12-01T12:00:00Z'), paid_amount: 273 });
    expect((await correct({ workflow_status: 'PAID' })).status).toBe(200);
    expect(Number(sale().paid_amount)).toBe(273);
  });

  it('a payment sent with any other status is not saved', async () => {
    expect((await correct({ workflow_status: 'SCANNED_IN', paid_date: '2026-12-20', amount: '270.00' })).status).toBe(200);
    expect(sale()).toMatchObject({ workflow_status: 'SCANNED_IN', paid_at: null, paid_amount: null });
  });
});

describe('the edit and add forms', () => {
  it('refuse Paid and Completed in both edits, and accept an untouched paid sale', async () => {
    for (const status of ['PAID', 'COMPLETED']) {
      expect((await send('PUT', `/api/sales/${sale().id}`, { status })).body.error).toBe(NEEDS);
      const edit = await send('PUT', `/api/inventory/${sale().inventory_id}/transaction`, { inventory: {}, sales: [{ id: sale().id, status }] });
      expect([status, edit.status, edit.body.error]).toEqual([status, 400, NEEDS]);
    }
    const step = await send('PUT', `/api/inventory/${sale().inventory_id}/transaction`, { inventory: {}, sales: [{ id: sale().id, workflow_status: 'PAID' }] });
    expect(step.body.error).toBe(NEEDS);
    unpaid();
    Object.assign(sale(), { status: 'PAID', workflow_status: 'PAID' }); // from before this rule
    expect((await send('PUT', `/api/sales/${sale().id}`, { status: 'PAID' })).status).toBe(200);
  });

  it('refuse a new sale that starts out paid', async () => {
    const count = harness.db.sales.length;
    for (const status of ['PAID', 'COMPLETED']) {
      const res = await send('POST', '/api/sales', { inventory_id: sale().inventory_id, quantity: 1, unit_price: '10.00', status });
      expect([status, res.status, res.body.error]).toEqual([status, 400, NEEDS]);
    }
    expect(harness.db.sales).toHaveLength(count);
  });
});

describe('changing a whole package to Paid', () => {
  const TRACKING = '1Z999AA10123456784';
  const pack = (body) => send('POST', '/api/sales/tracking-status', { tracking_number: TRACKING, ids: harness.db.sales.filter((s) => s.tracking_number === TRACKING).map((s) => s.id), status: 'PAID', ...body });
  beforeEach(() => {
    sale().tracking_number = TRACKING;
    harness.db.sales.push({ ...structuredClone(sale()), id: randomUUID() });
    harness.db.sales.push({ ...structuredClone(sale()), id: randomUUID(), paid_at: new Date('2026-12-01T12:00:00Z'), paid_amount: 5 });
  });

  it('needs the date and the amount', async () => {
    expect((await pack({})).body.error).toBe(NEEDS);
    expect((await pack({ paid_date: '2026-12-20' })).status).toBe(400);
    expect((await pack({ amount: '10.00' })).status).toBe(400);
    unpaid();
  });

  it('saves nothing when a sale in it was paid meanwhile', async () => {
    const res = await pack({ paid_date: '2026-12-20', amount: '500.01' });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/Already has a payment recorded/);
    unpaid();
  });

  it('splits one payout over the sales it is for, to the cent', async () => {
    const res = await pack({ paid_date: '2026-12-20', amount: '500.01', ids: harness.db.sales.filter((s) => s.tracking_number === TRACKING && !s.paid_at).map((s) => s.id) });
    expect(res.status).toBe(200);
    expect(res.body.changed).toHaveLength(2);
    expect(res.body.skipped).toEqual([]);
    const paid = harness.db.sales.filter((s) => res.body.changed.includes(s.id));
    expect(paid.reduce((cents, s) => cents + Math.round(Number(s.paid_amount) * 100), 0)).toBe(50001);
    for (const s of paid) expect(s.workflow_status).toBe('PAID');
    expect(harness.db.sales.at(-1).paid_amount).toBe(5);
    expect(res.body.activity_id).toBeTruthy();
  });
});

describe('adding an amount to a payment that has only its date', () => {
  const { markSalesPaid } = require('../services/markSalesPaid');
  beforeEach(() => Object.assign(sale(), { status: 'PAID', workflow_status: 'PAID', paid_at: new Date('2025-12-28T12:00:00Z'), paid_amount: null }));
  const add = (day, source) => markSalesPaid({ userId: harness.ids.user, saleIds: [sale().id], payoutDate: new Date(`${day}T12:00:00Z`), payoutAmount: '50.00', source });

  it('never moves the payment to another day for an assistant', async () => {
    await expect(add('2026-01-09', 'assistant')).rejects.toMatchObject({ status: 409, message: expect.stringContaining('2025-12-28') });
    expect(sale().paid_amount).toBe(null);
    await add('2025-12-28', 'assistant');
    expect(Number(sale().paid_amount)).toBe(50);
  });

  it('lets a person correct the day of one sale', async () => {
    await add('2025-12-27', 'web');
    expect(new Date(sale().paid_at).toISOString().slice(0, 10)).toBe('2025-12-27');
  });
});

describe('a package payment stays inside the package and undoes as one', () => {
  const TRACKING = '1Z999AA10123456784';
  const pack = (ids) => send('POST', '/api/sales/tracking-status', { tracking_number: TRACKING, ids, status: 'PAID', paid_date: '2026-12-20', amount: '546.00' });
  beforeEach(() => {
    sale().tracking_number = TRACKING;
    harness.db.sales.push({ ...structuredClone(sale()), id: randomUUID() });
  });

  it('pays nothing when one id is another user’s sale, or has another tracking number', async () => {
    const mine = harness.db.sales.map((s) => s.id);
    const theirs = { ...structuredClone(harness.db.inventory[0]), id: randomUUID(), user_id: harness.ids.other };
    harness.db.inventory.push(theirs);
    harness.db.sales.push({ ...structuredClone(sale()), id: randomUUID(), inventory_id: theirs.id });
    expect((await pack([...mine, harness.db.sales.at(-1).id])).status).toBe(404);
    const stray = { ...structuredClone(sale()), id: randomUUID(), tracking_number: 'OTHERBOX' };
    harness.db.sales.push(stray);
    expect((await pack([...mine, stray.id])).status).toBe(400);
    expect(harness.db.sales.filter((s) => s.paid_at || s.paid_amount !== null)).toEqual([]);
  });

  it('one Undo takes the payment off every sale in it', async () => {
    const res = await pack(harness.db.sales.map((s) => s.id));
    expect(res.status).toBe(200);
    expect(harness.db.sales.map((s) => Number(s.paid_amount))).toEqual([273, 273]);
    expect((await send('POST', `/api/activity/${res.body.activity_id}/undo`, {})).status).toBe(200);
    for (const s of harness.db.sales) expect(s).toMatchObject({ workflow_status: 'WAITING_FOR_PAYMENT', paid_at: null, paid_amount: null });
  });
});

describe('a sale reopened with part of its payment on record', () => {
  it('needs the amount when only the date is there', async () => {
    Object.assign(sale(), { paid_at: new Date('2026-12-01T12:00:00Z'), paid_amount: null });
    expect(await correct({ workflow_status: 'PAID' })).toMatchObject({ status: 400, body: { error: NEEDS } });
    expect(sale().workflow_status).toBe('WAITING_FOR_PAYMENT');
  });

  it('a complete payment of $0 counts as a payment', async () => {
    Object.assign(sale(), { paid_at: new Date('2026-12-01T12:00:00Z'), paid_amount: 0 });
    expect((await correct({ workflow_status: 'PAID' })).status).toBe(200);
    expect(Number(sale().paid_amount)).toBe(0);
  });

  it('paying the expected amount or more settles an earlier short pay', async () => {
    sale().payout_short_amount = 3;
    expect((await correct({ workflow_status: 'PAID', paid_date: '2026-12-20', amount: '280.00' })).status).toBe(200);
    expect(sale().payout_short_amount).toBe(null);
  });
});

describe('the transaction edit form cannot add a sale that starts out paid', () => {
  it('refuses it and changes neither the stock nor the sales', async () => {
    const before = structuredClone({ sales: harness.db.sales, inventory: harness.db.inventory });
    const res = await send('PUT', `/api/inventory/${sale().inventory_id}/transaction`, {
      inventory: {}, sales: [], newSale: { quantity: 1, unit_price: '10.00', status: 'PAID' },
    });
    expect([res.status, res.body.error]).toEqual([400, NEEDS]);
    expect({ sales: harness.db.sales, inventory: harness.db.inventory }).toEqual(before);
  });
});

describe('adding amounts to several payments at once', () => {
  const { markSalesPaid } = require('../services/markSalesPaid');
  const pay = (day, extra) => markSalesPaid({ userId: harness.ids.user, saleIds: harness.db.sales.map((s) => s.id), payoutDate: new Date(`${day}T12:00:00Z`), payoutAmount: '546.00', ...extra });
  beforeEach(() => {
    Object.assign(sale(), { status: 'PAID', workflow_status: 'PAID', paid_at: new Date('2025-12-28T12:00:00Z'), paid_amount: null, paid_reference: 'OLD-REF' });
    harness.db.sales.push({ ...structuredClone(sale()), id: randomUUID() });
  });

  it('refuses another day even from the app, and saves none of them', async () => {
    await expect(pay('2026-01-09', { source: 'web' })).rejects.toMatchObject({ status: 409 });
    expect(harness.db.sales.map((s) => s.paid_amount)).toEqual([null, null]);
  });

  it('on the same day adds the amounts and keeps each reference', async () => {
    await pay('2025-12-28', { source: 'assistant' });
    expect(harness.db.sales.map((s) => [Number(s.paid_amount), s.paid_reference])).toEqual([[273, 'OLD-REF'], [273, 'OLD-REF']]);
  });
});

describe('the payment date must be a real day', () => {
  it.each(['2026-02-30', '2026-13-01'])('refuses %s for a package and for Completed, and saves nothing', async (paid_date) => {
    sale().tracking_number = '1Z999AA10123456784';
    const pack = await send('POST', '/api/sales/tracking-status', { tracking_number: '1Z999AA10123456784', ids: [sale().id], status: 'PAID', paid_date, amount: '1.00' });
    const complete = await send('POST', `/api/sales/${sale().id}/complete`, { paid_date, amount: '1.00' });
    expect([pack.status, complete.status]).toEqual([400, 400]);
    expect(sale()).toMatchObject({ workflow_status: 'WAITING_FOR_PAYMENT', paid_at: null, paid_amount: null });
  });
});

describe('a reopened sale that still has its payment, paid again with others', () => {
  it('is refused, and told to change that payment, not to add an amount', async () => {
    Object.assign(sale(), { paid_at: new Date('2026-12-01T12:00:00Z'), paid_amount: 50 });
    harness.db.sales.push({ ...structuredClone(sale()), id: randomUUID(), paid_at: null, paid_amount: null });
    const { markSalesPaid } = require('../services/markSalesPaid');
    await expect(markSalesPaid({ userId: harness.ids.user, saleIds: harness.db.sales.map((s) => s.id), payoutDate: new Date('2026-12-20T12:00:00Z'), payoutAmount: '100.00' }))
      .rejects.toMatchObject({ status: 409, message: expect.stringContaining('Change that payment on its own first.') });
    expect(harness.db.sales.map((s) => s.paid_amount)).toEqual([50, null]);
  });
});
