// Records the old status dropdown marked Cancelled/Returned/Disputed without
// doing the real work (no refund, stock not put back, still counted) show up
// on the To-Do as questions. Nothing changes until the user picks an answer.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const harness = require('../../qa/harness.cjs');
const { ids } = harness;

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
  harness.db.inventory[0].receiving_status = 'PURCHASED';
  Object.assign(harness.db.sales[0], { workflow_type: 'STANDARD_MARKETPLACE', workflow_status: 'AWAITING_SHIPMENT', restored_qty: 0 });
});

const TODAY = new Date().toISOString().slice(0, 10);
const request = async (method, path, body) => {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
};
const reviews = async () => (await request('GET', `/api/todos?today=${TODAY}`)).body.items.filter((i) => i.type === 'status_review');
const resolve = (key, choice) => request('POST', `/api/todos/status-review/${key}`, { choice });
const choiceIds = (entry) => entry.choices.map((c) => c.id);
const inv = () => harness.db.inventory[0];
const sale = () => harness.db.sales[0];

describe('status review To-Dos', () => {
  it('lists nothing for clean records', async () => {
    expect(await reviews()).toEqual([]);
  });

  describe('a purchase the dropdown marked Cancelled', () => {
    beforeEach(() => {
      harness.db.sales = [];
      inv().status = 'CANCELLED';
    });

    it('asks whether you were charged', async () => {
      const [entry] = await reviews();
      expect(entry).toMatchObject({ key: `review-cancel:${ids.inventory}`, group: 'bookkeeping', urgency: 'soon' });
      expect(choiceIds(entry)).toEqual(['not_charged', 'charged']);
      expect(entry.link).toEqual({ kind: 'transaction', inventoryId: ids.inventory, saleId: null });
    });

    it('not charged drops it, once', async () => {
      const logs = harness.db.activityLog.length;
      const res = await resolve(`review-cancel:${ids.inventory}`, 'not_charged');
      expect(res.status).toBe(200);
      expect(res.body.activity_id).toBeTruthy();
      expect(inv()).toMatchObject({ cancel_kind: 'not_charged', qty_on_hand: 0 });
      expect(harness.db.activityLog.length).toBe(logs + 1);
      expect(await reviews()).toEqual([]);
      const again = await resolve(`review-cancel:${ids.inventory}`, 'charged');
      expect(again.status).toBe(409);
      expect(again.body.error).toBe('Already sorted out');
    });

    it('charged records the refund', async () => {
      expect((await resolve(`review-cancel:${ids.inventory}`, 'charged')).status).toBe(200);
      expect(inv().cancel_kind).toBe('refunded');
      expect(Number(harness.db.refund[0].amount)).toBe(520);
    });

    it('also covers an old Cancel action with no answer yet', async () => {
      Object.assign(inv(), { status: 'PURCHASED', cancelled_at: new Date('2026-10-01T12:00:00Z') });
      const [entry] = await reviews();
      expect(entry.key).toBe(`review-cancel:${ids.inventory}`);
      expect((await resolve(entry.key, 'not_charged')).status).toBe(200);
      expect(inv().cancelled_at.toISOString()).toBe('2026-10-01T12:00:00.000Z');
      expect(inv().cancel_kind).toBe('not_charged');
    });

    it('refuses an unknown answer', async () => {
      expect((await resolve(`review-cancel:${ids.inventory}`, 'count_again')).status).toBe(400);
      expect(inv().cancel_kind ?? null).toBeNull();
    });
  });

  describe('a purchase marked Returned with no refund', () => {
    beforeEach(() => Object.assign(inv(), { status: 'RETURNED', receiving_status: 'ON_HAND' }));

    it('offers to record the refund or say it was not returned', async () => {
      const [entry] = await reviews();
      expect(entry.key).toBe(`review-returned:${ids.inventory}`);
      expect(choiceIds(entry)).toEqual(['record_refund', 'not_returned']);
    });

    it('record_refund changes nothing and opens the refund form', async () => {
      const res = await resolve(`review-returned:${ids.inventory}`, 'record_refund');
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ open: 'refund_form', activity_id: null });
      expect(inv().status).toBe('RETURNED');
    });

    it('not_returned puts the status back to match where it is', async () => {
      expect((await resolve(`review-returned:${ids.inventory}`, 'not_returned')).status).toBe(200);
      expect(inv().status).toBe('On Hand');
      expect(await reviews()).toEqual([]);
    });
  });

  it('clears a purchase marked Disputed', async () => {
    inv().status = 'DISPUTED';
    const [entry] = await reviews();
    expect(entry.key).toBe(`review-disputed:${ids.inventory}`);
    expect(choiceIds(entry)).toEqual(['clear']);
    expect((await resolve(entry.key, 'clear')).status).toBe(200);
    expect(inv().status).toBe('PURCHASED');
  });

  describe('a sale marked Cancelled whose units never went back', () => {
    beforeEach(() => Object.assign(sale(), { workflow_status: 'CANCELLED', status: 'CANCELLED' }));

    it('offers to put them back or leave it', async () => {
      const [entry] = await reviews();
      expect(entry.key).toBe(`review-sale-units:${ids.sale}`);
      expect(choiceIds(entry)).toEqual(['put_back', 'leave']);
      expect(entry.link).toEqual({ kind: 'transaction', inventoryId: ids.inventory, saleId: ids.sale });
    });

    it('put_back restores the units and marks the sale cancelled properly', async () => {
      expect((await resolve(`review-sale-units:${ids.sale}`, 'put_back')).status).toBe(200);
      expect(inv().qty_on_hand).toBe(5);
      expect(sale().restored_qty).toBe(2);
      expect(sale().cancelled_at).toBeInstanceOf(Date);
      expect(await reviews()).toEqual([]);
    });

    it('leave hides it without changing the records', async () => {
      expect((await resolve(`review-sale-units:${ids.sale}`, 'leave')).status).toBe(200);
      expect(inv().qty_on_hand).toBe(3);
      expect(await reviews()).toEqual([]);
    });
  });

  describe('a sale whose old status still says Disputed', () => {
    beforeEach(() => Object.assign(sale(), { workflow_status: 'PAID', status: 'DISPUTED' }));

    it('asks whether it counts', async () => {
      const [entry] = await reviews();
      expect(entry.key).toBe(`review-sale-count:${ids.sale}`);
      expect(choiceIds(entry)).toEqual(['count_again', 'really_excluded']);
    });

    it('count_again makes it count', async () => {
      expect((await resolve(`review-sale-count:${ids.sale}`, 'count_again')).status).toBe(200);
      expect(sale()).toMatchObject({ workflow_status: 'PAID', status: 'PAID' });
    });

    it('really_excluded moves its step to match', async () => {
      expect((await resolve(`review-sale-count:${ids.sale}`, 'really_excluded')).status).toBe(200);
      expect(sale()).toMatchObject({ workflow_status: 'DISPUTED', status: 'DISPUTED' });
    });
  });

  it('dismiss hides an item like any other To-Do', async () => {
    inv().status = 'DISPUTED';
    const key = `review-disputed:${ids.inventory}`;
    expect((await request('POST', '/api/todos/state', { key, action: 'dismiss', today: TODAY })).status).toBe(200);
    expect(await reviews()).toEqual([]);
  });

  it('refuses another user\'s record', async () => {
    inv().status = 'DISPUTED';
    inv().user_id = '22222222-2222-4222-8222-222222222222';
    expect((await resolve(`review-disputed:${ids.inventory}`, 'clear')).status).toBe(404);
  });
});
