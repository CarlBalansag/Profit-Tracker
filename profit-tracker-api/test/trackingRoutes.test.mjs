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
