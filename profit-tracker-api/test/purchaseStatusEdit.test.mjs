import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const harness = require('../../qa/harness.cjs');

let server;
let baseUrl;
beforeAll(async () => {
  server = harness.app().listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});
beforeEach(() => harness.reset());
afterAll(() => server.close());

const put = async (path, body) => {
  const response = await fetch(`${baseUrl}/api/inventory/${harness.ids.inventory}${path}`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
};

// A status picked on Transactions (old vocabulary) moves the arrival status
// that Statuses and Transactions now show, so the edit is visible.
describe('editing a purchase status moves its arrival status too', () => {
  it('detail/Transactions save: On Hand sets ON_HAND with a fresh stamp', async () => {
    harness.db.inventory[0].receiving_status = 'PURCHASED';
    expect((await put('/transaction', { inventory: { status: 'On Hand' }, sales: [] })).status).toBe(200);
    expect(harness.db.inventory[0]).toMatchObject({ status: 'On Hand', receiving_status: 'ON_HAND' });
    expect(harness.db.inventory[0].receiving_status_changed_at).toBeInstanceOf(Date);
  });

  it('PUT /:id: Shipped In sets INBOUND, and back to Purchased sets PURCHASED', async () => {
    harness.db.inventory[0].receiving_status = 'PURCHASED';
    expect((await put('', { status: 'SHIPPED_IN' })).status).toBe(200);
    expect(harness.db.inventory[0].receiving_status).toBe('INBOUND');
    expect((await put('', { status: 'PURCHASED' })).status).toBe(200);
    expect(harness.db.inventory[0].receiving_status).toBe('PURCHASED');
  });

  it('moves it even when the old status column already had that value', async () => {
    // e.g. arrived (On Hand) but the old column still said Purchased.
    harness.db.inventory[0].receiving_status = 'ON_HAND';
    expect((await put('/transaction', { inventory: { status: 'PURCHASED' }, sales: [] })).status).toBe(200);
    expect(harness.db.inventory[0].receiving_status).toBe('PURCHASED');
  });

  it('leaves the arrival status alone when the form sends the same status or one with no equivalent', async () => {
    harness.db.inventory[0].receiving_status = 'ON_HAND';
    harness.db.inventory[0].receiving_status_changed_at = null;
    expect((await put('/transaction', { inventory: { status: 'On Hand', product_name: 'Renamed' }, sales: [] })).status).toBe(200);
    expect(harness.db.inventory[0]).toMatchObject({ receiving_status: 'ON_HAND', receiving_status_changed_at: null });
    expect((await put('', { status: 'SOLD' })).status).toBe(200);
    expect(harness.db.inventory[0].receiving_status).toBe('ON_HAND');
  });
});

// Transactions and the detail window edit a sale's step on Statuses.
describe('editing a sale status from Transactions', () => {
  const sale = () => harness.db.sales[0];
  const save = (fields) => put('/transaction', { inventory: {}, sales: [{ id: harness.ids.sale, ...fields }] });

  it('moves workflow_status to a step of the sale\'s own workflow, with a fresh stamp', async () => {
    Object.assign(sale(), { workflow_type: 'CASHOUT', workflow_status: 'OUTBOUND', workflow_status_changed_at: null });
    expect((await save({ workflow_status: 'waiting_for_payment' })).status).toBe(200);
    expect(sale()).toMatchObject({ workflow_status: 'WAITING_FOR_PAYMENT', status: 'SOLD' });
    expect(sale().workflow_status_changed_at).toBeInstanceOf(Date);
  });

  it('refuses a step from another workflow and changes nothing', async () => {
    Object.assign(sale(), { workflow_type: 'STANDARD_MARKETPLACE', workflow_status: 'OUTBOUND' });
    const res = await save({ workflow_status: 'SCANNED_IN' });
    expect(res.status).toBe(400);
    expect(sale().workflow_status).toBe('OUTBOUND');
  });

  // Cancelled only comes from Cancel Sale now (exceptionStatusGate.test.mjs).
  it('refuses Cancelled from the edit form, and leaves an unchanged step alone', async () => {
    Object.assign(sale(), { workflow_type: 'STANDARD_MARKETPLACE', workflow_status: 'OUTBOUND', workflow_status_changed_at: null });
    expect((await save({ workflow_status: 'OUTBOUND', status: 'SOLD' })).status).toBe(200);
    expect(sale().workflow_status_changed_at).toBeNull();
    expect((await save({ workflow_status: 'CANCELLED' })).status).toBe(400);
    expect(sale()).toMatchObject({ workflow_status: 'OUTBOUND', status: 'SOLD' });
  });

  it('an old-vocabulary status change moves the step too', async () => {
    Object.assign(sale(), { workflow_type: 'STANDARD_MARKETPLACE', workflow_status: 'AWAITING_SHIPMENT', status: 'SOLD' });
    expect((await save({ status: 'SHIPPED_OUT' })).status).toBe(200);
    expect(sale()).toMatchObject({ status: 'SHIPPED_OUT', workflow_status: 'OUTBOUND' });
  });
});

// The edit forms send a status only when it was changed there, so a status
// changed elsewhere while the form was open (Mark Paid, a dispute, a purchase
// marked received) stays when the form saves something else.
describe('a save that sends no status keeps the stored one', () => {
  const sale = () => harness.db.sales[0];
  const paidAt = new Date('2026-12-14T12:00:00Z');

  it('keeps a sale paid, or disputed, after the form loaded it', async () => {
    Object.assign(sale(), { workflow_type: 'CASHOUT', workflow_status: 'PAID', status: 'SOLD', paid_at: paidAt });
    const res = await put('/transaction', { inventory: { product_name: 'Renamed' }, sales: [{ id: harness.ids.sale, unit_price: 150 }] });
    expect(res.status).toBe(200);
    expect(sale()).toMatchObject({ workflow_status: 'PAID', status: 'SOLD', paid_at: paidAt });

    Object.assign(sale(), { workflow_type: 'STANDARD_MARKETPLACE', workflow_status: 'DISPUTED', status: 'DISPUTED' });
    expect((await put('/transaction', { inventory: {}, sales: [{ id: harness.ids.sale, commission_fee: 20 }] })).status).toBe(200);
    expect(sale()).toMatchObject({ workflow_status: 'DISPUTED', status: 'DISPUTED', commission_fee: 20 });
  });

  it('keeps a purchase received', async () => {
    Object.assign(harness.db.inventory[0], { status: 'SHIPPED_IN', receiving_status: 'ON_HAND' });
    expect((await put('/transaction', { inventory: { product_name: 'Renamed' }, sales: [] })).status).toBe(200);
    expect(harness.db.inventory[0]).toMatchObject({ product_name: 'Renamed', receiving_status: 'ON_HAND', status: 'SHIPPED_IN' });
  });
});
