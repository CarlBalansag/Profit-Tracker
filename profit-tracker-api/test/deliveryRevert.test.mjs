import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const harness = require('../../qa/harness.cjs');
const { isDeliveryReverted } = require('../services/deliveryRevert');
const { applyTransition } = require('../services/statusTransitions');
const { logStatus } = require('../services/activityLog');

let server;
let baseUrl;

beforeAll(async () => {
  server = harness.app().listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});
afterAll(() => server.close());

const TRACKING = '1Z999AA10123456784';
const sale = () => harness.db.sales[0];

beforeEach(() => {
  harness.reset();
  Object.assign(harness.db.sales[0], {
    workflow_status: 'OUTBOUND', workflow_type: 'STANDARD_MARKETPLACE', status: 'OUTBOUND',
    tracking_number: TRACKING, workflow_status_changed_at: null,
    delivery_reverted_at: null, delivery_reverted_tracking: null,
  });
});

const undo = async (id) => {
  const response = await fetch(`${baseUrl}/api/activity/${id}/undo`, { method: 'POST' });
  return { status: response.status, body: await response.json() };
};

// Moves the sale with the given action the way the carrier check does and logs it.
const move = (action) => harness.prisma.$transaction(async (tx) => {
  const before = await tx.sales.findUnique({ where: { id: sale().id }, include: { inventory: true } });
  const result = await applyTransition(tx, 'sale', before, action, { user_id: harness.ids.user });
  return logStatus(tx, harness.ids.user, 'sale', before, result, { source: 'carrier' });
});

describe('isDeliveryReverted', () => {
  const t = new Date('2026-12-10T12:00:00Z');
  const record = (extra = {}) => ({
    delivery_reverted_at: t, delivery_reverted_tracking: '1z 999', tracking_number: '1Z999',
    workflow_status_changed_at: new Date(t.getTime() - 3600000), ...extra,
  });

  it('is true when the mark matches the tracking number and no later status change', () => {
    expect(isDeliveryReverted('sale', record())).toBe(true);
  });
  it('is false when the tracking number differs', () => {
    expect(isDeliveryReverted('sale', record({ tracking_number: '1Z000' }))).toBe(false);
  });
  it('is false when the status changed after the revert', () => {
    expect(isDeliveryReverted('sale', record({ workflow_status_changed_at: new Date(t.getTime() + 1000) }))).toBe(false);
  });
  it('is false when there is no mark', () => {
    expect(isDeliveryReverted('sale', record({ delivery_reverted_at: null }))).toBe(false);
  });
  it('reads receiving_status_changed_at for inventory', () => {
    const inv = { ...record(), workflow_status_changed_at: undefined, receiving_status_changed_at: new Date(t.getTime() + 1000) };
    expect(isDeliveryReverted('inventory', inv)).toBe(false);
    expect(isDeliveryReverted('inventory', { ...inv, receiving_status_changed_at: null })).toBe(true);
  });
});

describe('undo marks a reverted delivery', () => {
  it('undo of a carrier mark_delivered sets the mark', async () => {
    const entry = await move('mark_delivered');
    expect(sale().workflow_status).not.toBe('OUTBOUND');
    const result = await undo(entry.id);
    expect(result.status).toBe(200);
    expect(sale().workflow_status).toBe('OUTBOUND');
    expect(sale().delivery_reverted_tracking).toBe(TRACKING);
    expect(sale().delivery_reverted_at).toBeInstanceOf(Date);
    expect(isDeliveryReverted('sale', sale())).toBe(true);
  });

  it('a redo (undo of the undo) clears the mark and it stays clear after a later move', async () => {
    const entry = await move('mark_delivered');
    const undone = await undo(entry.id);
    expect(isDeliveryReverted('sale', sale())).toBe(true);
    const redone = await undo(undone.body.entry.id);
    expect(redone.status).toBe(200);
    expect(sale().workflow_status).not.toBe('OUTBOUND');
    expect(isDeliveryReverted('sale', sale())).toBe(false);
    expect(sale().delivery_reverted_at).toBeNull();
    // The user later moves it off delivered with the same tracking number.
    Object.assign(sale(), { workflow_status: 'OUTBOUND', workflow_status_changed_at: new Date(Date.now() + 60000) });
    expect(isDeliveryReverted('sale', sale())).toBe(false);
  });

  it('undo of mark_paid does not set the mark', async () => {
    Object.assign(sale(), { workflow_status: 'WAITING_FOR_PAYMENT', status: 'WAITING_FOR_PAYMENT' });
    const entry = await move('mark_paid');
    const result = await undo(entry.id);
    expect(result.status).toBe(200);
    expect(sale().delivery_reverted_at).toBeNull();
    expect(sale().delivery_reverted_tracking).toBeNull();
  });

  it('a refused undo writes no mark', async () => {
    const entry = await move('mark_delivered');
    sale().workflow_status = 'CANCELLED';
    const result = await undo(entry.id);
    expect(result.status).toBe(409);
    expect(sale().delivery_reverted_at).toBeNull();
  });
});
