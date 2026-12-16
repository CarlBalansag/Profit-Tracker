import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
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

// No carrier keys here, even when the local .env has real ones (loaded with
// the app): the checks below go through the not_configured path and never
// call a carrier.
const dropCarrierKeys = () => {
  for (const key of Object.keys(process.env)) {
    if (/^(FEDEX|UPS|USPS|DHL)_/.test(key)) delete process.env[key];
  }
};

beforeEach(() => { harness.reset(); dropCarrierKeys(); });
afterAll(() => server.close());

const request = async (path) => {
  const response = await fetch(`${baseUrl}${path}`, { method: 'POST' });
  return { status: response.status, body: await response.json(), retryAfter: response.headers.get('retry-after') };
};

describe('POST /api/inventory/:id/track', () => {
  it('returns 400 when the item has no tracking number', async () => {
    const created = await harness.prisma.inventory.create({
      data: { user_id: harness.ids.user, product_name: 'No tracking yet', vendor_id: harness.ids.vendor, unit_purchase_cost: 10, qty_purchased: 1, qty_on_hand: 1 },
    });
    const res = await request(`/api/inventory/${created.id}/track`);
    expect(res.status).toBe(400);
  });

  it('checks the carrier and persists tracking_info on the item', async () => {
    const res = await request(`/api/inventory/${harness.ids.inventory}/track`);
    expect(res.status).toBe(200);
    // No carrier credentials are configured in the test environment, so this
    // is a real end-to-end pass through refreshTracking's not_configured path
    // rather than a mocked shortcut. The fixture's tracking_number is USPS-formatted.
    expect(res.body.tracking_info).toMatchObject({ carrier: 'USPS', trackable: false, reason: 'not_configured' });
    expect(res.body.rate_limit).toMatchObject({ remaining: 9 });
    expect(harness.db.inventory.find(i => i.id === harness.ids.inventory).tracking_info).toMatchObject({ reason: 'not_configured' });
  });
});

describe('POST /api/sales/:id/track', () => {
  it('returns 400 when the sale has no tracking number', async () => {
    const res = await request(`/api/sales/${harness.ids.sale}/track`);
    expect(res.status).toBe(400);
  });

  it('checks the carrier and persists tracking_info on the sale', async () => {
    harness.db.sales.find(s => s.id === harness.ids.sale).tracking_number = '999999999999';
    const res = await request(`/api/sales/${harness.ids.sale}/track`);
    expect(res.status).toBe(200);
    expect(res.body.tracking_info).toMatchObject({ carrier: 'FedEx', trackable: false, reason: 'not_configured' });
  });
});

describe('tracking check rate limit', () => {
  it('shares one 10-per-hour bucket across inventory and sales checks for the same user', async () => {
    const first = await request(`/api/inventory/${harness.ids.inventory}/track`);
    expect(first.body.rate_limit.remaining).toBe(9);

    harness.db.sales.find(s => s.id === harness.ids.sale).tracking_number = '999999999999';
    const second = await request(`/api/sales/${harness.ids.sale}/track`);
    expect(second.body.rate_limit.remaining).toBe(8);
  });

  it('rejects the 11th check within the hour with 429 and a retry time', async () => {
    for (let i = 0; i < 10; i++) {
      const res = await request(`/api/inventory/${harness.ids.inventory}/track`);
      expect(res.status).toBe(200);
    }
    const eleventh = await request(`/api/inventory/${harness.ids.inventory}/track`);
    expect(eleventh.status).toBe(429);
    expect(eleventh.body.retryAfterSeconds).toBeGreaterThan(0);
    expect(Number(eleventh.retryAfter)).toBeGreaterThan(0);
  });
});

// A sale shipped in more than one box: each extra box has its own Check Status.
describe('POST /api/sales/:id/track with { box }', () => {
  const { refreshOneExtraBox } = require('../services/tracking');
  const SECOND_SALE = '99999999-9999-4999-8999-000000000003';
  const send = async (path, body) => {
    const response = await fetch(`${baseUrl}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  };
  const sale = () => harness.db.sales.find(s => s.id === harness.ids.sale);
  const boxed = (extra) => {
    Object.assign(sale(), { tracking_number: '999999999999', extra_tracking_numbers: ['1Z999AA10123456785', 'TBA337081833547'], workflow_status: 'OUTBOUND', ...extra });
    // Another item of the same sale, shipped in the same boxes.
    harness.db.sales.push({ ...sale(), id: SECOND_SALE, extra_tracking_info: { TBA337081833547: { trackable: true, status: 'In Transit' } } });
  };

  it('checks only that box and stores it on every sale with the same first box, keeping their other boxes', async () => {
    boxed();
    const res = await send(`/api/sales/${harness.ids.sale}/track`, { box: 'TBA337081833547' });
    expect(res.status).toBe(200);
    expect(res.body.box_info).toMatchObject({ carrier: 'Amazon', trackable: false, reason: 'not_configured' });
    expect(res.body.extra_tracking_info.TBA337081833547).toMatchObject({ reason: 'not_configured' });
    expect(res.body.rate_limit).toMatchObject({ remaining: 9 });
    // The first box was not checked.
    expect(sale().tracking_info ?? null).toBeNull();
    const other = harness.db.sales.find(s => s.id === SECOND_SALE);
    expect(other.extra_tracking_info.TBA337081833547).toMatchObject({ reason: 'not_configured' });
    expect(Object.keys(other.extra_tracking_info)).toEqual(['TBA337081833547']);
  });

  it('refuses a box that is not on the sale, without spending a check', async () => {
    boxed();
    const res = await send(`/api/sales/${harness.ids.sale}/track`, { box: 'NOT-ON-SALE' });
    expect(res.status).toBe(400);
    const blank = await send(`/api/sales/${harness.ids.sale}/track`, { box: '  ' });
    expect(blank.status).toBe(400);
    const next = await send(`/api/sales/${harness.ids.sale}/track`, { box: 'TBA337081833547' });
    expect(next.body.rate_limit.remaining).toBe(9);
  });

  it("can't check a box on another user's sale", async () => {
    boxed();
    harness.db.inventory.find(i => i.id === harness.ids.inventory).user_id = harness.ids.other;
    const res = await send(`/api/sales/${harness.ids.sale}/track`, { box: 'TBA337081833547' });
    expect(res.status).toBe(404);
    expect(sale().extra_tracking_info ?? null).toBeNull();
  });

  it('marks the sale delivered when the last box arrives and the first already has', async () => {
    const delivered = { trackable: true, status: 'Delivered' };
    boxed({ tracking_info: delivered, extra_tracking_info: { '1Z999AA10123456785': delivered } });
    const clients = { UPS: { isConfigured: () => true, trackByNumber: async () => ({ status: 'Delivered', events: [], deliveredAt: '2026-12-01T10:00:00Z' }) } };
    // The last box not yet delivered on the first sale is the UPS one... make it so.
    sale().extra_tracking_info = { TBA337081833547: delivered };
    const result = await refreshOneExtraBox({ prisma: harness.prisma, userId: harness.ids.user, sale: sale(), boxNumber: '1Z999AA10123456785', clients });
    expect(result.advanced.map(a => a.id)).toEqual([harness.ids.sale]);
    expect(sale().workflow_status).not.toBe('OUTBOUND');
    // The other item's TBA box is still in transit, so it stays shipped.
    expect(harness.db.sales.find(s => s.id === SECOND_SALE).workflow_status).toBe('OUTBOUND');
  });
});

// Carrier lookups are logged in Activity and respect a reverted delivery.
describe('carrier lookups and the Activity log', () => {
  const tracking = require('../services/tracking');
  const { clearDeliveryRevert } = require('../services/deliveryRevert');
  const NUMBER = '1Z999AA10123456784';
  const deliveredAnswer = { status: 'Delivered', events: [], deliveredAt: '2026-12-01T10:00:00Z' };
  const sale = () => harness.db.sales.find(s => s.id === harness.ids.sale);
  let realUps;
  let calls;

  beforeEach(() => {
    realUps = tracking.LIVE_CARRIERS.UPS;
    calls = [];
    tracking.LIVE_CARRIERS.UPS = { isConfigured: () => true, trackByNumber: async (n) => { calls.push(n); return deliveredAnswer; } };
    Object.assign(sale(), {
      tracking_number: NUMBER, workflow_status: 'OUTBOUND', workflow_type: 'STANDARD_MARKETPLACE', status: 'OUTBOUND',
      delivery_reverted_at: null, delivery_reverted_tracking: null, workflow_status_changed_at: null,
    });
  });
  afterEach(() => { tracking.LIVE_CARRIERS.UPS = realUps; });

  const postJson = async (path) => {
    const response = await fetch(`${baseUrl}${path}`, { method: 'POST' });
    return { status: response.status, body: await response.json() };
  };
  const getJson = async (path) => (await fetch(`${baseUrl}${path}`)).json();

  it('Check Status logs a delivered move with source web and Undo available', async () => {
    const res = await postJson(`/api/sales/${harness.ids.sale}/track`);
    expect(res.status).toBe(200);
    expect(sale().workflow_status).not.toBe('OUTBOUND');
    const activity = await getJson('/api/activity');
    const entry = (activity.entries || activity).find(e => e.kind === 'status' && e.record_id === harness.ids.sale);
    expect(entry).toMatchObject({ source: 'web', undo_state: 'available' });
    expect(entry.detail.action).toBe('mark_delivered');
    expect(entry.detail.reason).toEqual({
      kind: 'carrier', carrier: 'UPS', tracking_number: NUMBER, carrier_status: 'Delivered', delivered_at: '2026-12-01T10:00:00Z',
    });
  });

  it('pressing Check Status clears the mark and moves it', async () => {
    Object.assign(sale(), { delivery_reverted_at: new Date(), delivery_reverted_tracking: NUMBER });
    const res = await postJson(`/api/sales/${harness.ids.sale}/track`);
    expect(res.status).toBe(200);
    expect(sale().delivery_reverted_at).toBeNull();
    expect(sale().workflow_status).not.toBe('OUTBOUND');
  });

  it('a refused press (rate limit) leaves the mark alone', async () => {
    Object.assign(sale(), { delivery_reverted_at: new Date(), delivery_reverted_tracking: NUMBER });
    for (let i = 0; i < 10; i++) await postJson(`/api/inventory/${harness.ids.inventory}/track`);
    const refused = await postJson(`/api/sales/${harness.ids.sale}/track`);
    expect(refused.status).toBe(429);
    expect(sale().delivery_reverted_at).not.toBeNull();
  });

  it('automatic source leaves a reverted record and moves the rest', async () => {
    const inv = harness.db.inventory.find(i => i.id === harness.ids.inventory);
    Object.assign(inv, { tracking_number: NUMBER, receiving_status: 'INBOUND', delivery_reverted_at: null, delivery_reverted_tracking: null });
    Object.assign(sale(), { delivery_reverted_at: new Date(), delivery_reverted_tracking: NUMBER });
    const trackingInfo = { carrier: 'UPS', trackable: true, status: 'Delivered', events: [], deliveredAt: '2026-12-01T10:00:00Z', checkedAt: '2026-12-02T12:00:00Z' };
    await tracking.refreshSharedTracking({ prisma: harness.prisma, userId: harness.ids.user, trackingNumber: NUMBER, source: 'carrier', trackingInfo });
    expect(inv.receiving_status).toBe('ON_HAND');
    expect(sale().workflow_status).toBe('OUTBOUND');
    expect(sale().tracking_info).toMatchObject({ status: 'Delivered' });
    expect(calls).toEqual([]);
    const entries = harness.db.activityLog.filter(e => e.kind === 'status');
    expect(entries.map(e => e.source)).toEqual(['carrier']);
  });

  it('an automatic extra-box check does not move a reverted sale', async () => {
    const delivered = { trackable: true, status: 'Delivered' };
    Object.assign(sale(), {
      tracking_number: '999999999999', extra_tracking_numbers: [NUMBER], tracking_info: delivered,
      delivery_reverted_at: new Date(), delivery_reverted_tracking: '999999999999',
    });
    const clients = { UPS: { isConfigured: () => true, trackByNumber: async () => deliveredAnswer } };
    const result = await tracking.refreshOneExtraBox({ prisma: harness.prisma, userId: harness.ids.user, sale: sale(), boxNumber: NUMBER, clients, source: 'carrier' });
    expect(result.advanced).toEqual([]);
    expect(sale().workflow_status).toBe('OUTBOUND');
    // A press on the box itself (source web) moves it and logs it.
    const web = await tracking.refreshOneExtraBox({ prisma: harness.prisma, userId: harness.ids.user, sale: sale(), boxNumber: NUMBER, clients });
    expect(web.advanced).toHaveLength(1);
    const entry = harness.db.activityLog.find(e => e.kind === 'status');
    expect(entry).toMatchObject({ source: 'web' });
    expect(entry.detail.reason).toMatchObject({ kind: 'carrier', carrier: 'UPS', tracking_number: NUMBER });
  });

  it('clearDeliveryRevert clears rows stored with the number as typed or normalized', async () => {
    const mark = { delivery_reverted_at: new Date(), delivery_reverted_tracking: NUMBER };
    Object.assign(sale(), { ...mark, tracking_number: '1z 999aa10123456784' });
    const inv = harness.db.inventory.find(i => i.id === harness.ids.inventory);
    Object.assign(inv, { ...mark, tracking_number: NUMBER });
    await clearDeliveryRevert(harness.prisma, harness.ids.user, '1z 999aa10123456784');
    expect(sale().delivery_reverted_at).toBeNull();
    expect(inv.delivery_reverted_at).toBeNull();
  });
});
