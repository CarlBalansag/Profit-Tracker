// The Dashboard's per-workflow Status Pipeline (Cash-out / Marketplace):
// units, money and items in each step, built from the dashboard's own
// mode/date-filtered sales.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { buildWorkflowPipelines, ITEMS_PER_STAGE } = require('../services/workflowPipeline');
const harness = require('../../qa/harness.cjs');

const cashoutPlatform = { id: 'p-eb', name: 'EB', type: 'Cashout', workflow_preset: 'CASHOUT' };
const ebay = { id: 'p-ebay', name: 'eBay', type: 'Marketplace', workflow_preset: 'STANDARD_MARKETPLACE' };
let n = 0;
const sale = (fields = {}) => ({
  id: `s${++n}`,
  inventory_id: `i${n}`,
  inventory: { product_name: `Item ${n}` },
  platform: cashoutPlatform,
  quantity: 1,
  refunded_qty: 0,
  unit_price: 100,
  sale_date: '2026-11-01',
  ...fields,
});
const stage = (pipeline, status) => pipeline.stages.find((s) => s.status === status);

describe('buildWorkflowPipelines', () => {
  it('lists every Cash-out step in order, with units, money and items in each', () => {
    const { cashout } = buildWorkflowPipelines([
      sale({ workflow_status: 'OUTBOUND', quantity: 3, unit_price: 480, workflow_status_changed_at: '2026-11-10' }),
      sale({ workflow_status: 'OUTBOUND', quantity: 1, unit_price: 99.99, workflow_status_changed_at: '2026-11-12' }),
      sale({ workflow_status: 'PAID' }),
    ]);
    expect(cashout.stages.map((s) => s.status)).toEqual([
      'AWAITING_SHIPMENT', 'OUTBOUND', 'DELIVERED_TO_PROVIDER', 'SCANNED_IN', 'WAITING_FOR_PAYMENT', 'PAID',
    ]);
    const outbound = stage(cashout, 'OUTBOUND');
    expect(outbound).toMatchObject({ count: 4, value: 1539.99, itemCount: 2 });
    // Longest waiting first: the one to chase.
    expect(outbound.items.map((i) => i.value)).toEqual([1440, 99.99]);
    expect(outbound.items[1]).toMatchObject({ party: 'EB', quantity: 1, value: 99.99 });
    expect(stage(cashout, 'PAID').count).toBe(1);
    expect(stage(cashout, 'SCANNED_IN')).toMatchObject({ count: 0, value: 0, items: [] });
  });

  it('with a date range, keeps every sale still in progress and only Completed sales paid in the range', () => {
    const range = { completedFrom: new Date('2026-11-24T00:00:00Z'), completedTo: new Date('2026-12-01T00:00:00Z') };
    const { cashout } = buildWorkflowPipelines([
      sale({ workflow_status: 'WAITING_FOR_PAYMENT', sale_date: '2026-10-01' }), // sold long before: still shows
      sale({ workflow_status: 'PAID', sale_date: '2026-10-01', paid_at: '2026-11-28T12:00:00Z', unit_price: 300 }), // paid in range
      sale({ workflow_status: 'PAID', sale_date: '2026-11-25', paid_at: '2026-11-02T12:00:00Z' }), // paid before the range
      sale({ workflow_status: 'PAID', sale_date: '2026-11-26' }), // no paid date: when it sold
    ], [], null, range);
    expect(stage(cashout, 'WAITING_FOR_PAYMENT').count).toBe(1);
    const paid = stage(cashout, 'PAID');
    expect(paid).toMatchObject({ count: 2, value: 400 });
    // Completed lists newest first, dated by when it was paid.
    expect(paid.items.map((i) => i.since)).toEqual(['2026-11-28T12:00:00Z', '2026-11-26']);
  });

  it('totals the money on its way: waiting for payment, late payouts, owed and inbound', () => {
    const now = new Date('2026-12-02T12:00:00Z');
    const { all, cashout } = buildWorkflowPipelines([
      // Waiting 10 days: late. Payout is price less fees.
      sale({ workflow_status: 'WAITING_FOR_PAYMENT', unit_price: 200, commission_fee: 20, workflow_status_changed_at: '2026-11-22T12:00:00Z' }),
      // Waiting 3 days: not late.
      sale({ workflow_status: 'WAITING_FOR_PAYMENT', quantity: 2, unit_price: 50, workflow_status_changed_at: '2026-11-29T12:00:00Z' }),
      // Not shipped yet: on the way, not owed (as on Cash Flow).
      sale({ workflow_status: 'AWAITING_SHIPMENT', unit_price: 75, platform: ebay }),
      // Scanned in by the provider: taken in, so owed.
      sale({ workflow_status: 'SCANNED_IN', unit_price: 60 }),
      // Paid: none of these.
      sale({ workflow_status: 'PAID', paid_at: '2026-11-30T12:00:00Z' }),
    ], [
      { id: 'inv-a', product_name: 'On the way', qty_on_hand: 2, qty_purchased: 2, unit_purchase_cost: 150, receiving_status: 'INBOUND' },
      { id: 'inv-b', product_name: 'Here', qty_on_hand: 1, qty_purchased: 1, unit_purchase_cost: 40, receiving_status: 'ON_HAND' },
    ], null, { now });
    expect(all.totals).toEqual({
      waitingForPayment: { value: 280, units: 3 },
      latePayouts: { value: 180, units: 1 },
      owedToYou: { value: 340, units: 4 },
      inbound: { value: 300, units: 2 },
    });
    // A Cash-out view leaves out the marketplace sale. Inbound is stock on its
    // way to you, whatever it will be sold through.
    expect(cashout.totals.owedToYou).toEqual({ value: 340, units: 4 });
    expect(cashout.totals.inbound).toEqual({ value: 300, units: 2 });
  });

  it('keeps Cash-out and Marketplace sales apart by the platform sold to, like the dashboard filter', () => {
    const { cashout, marketplace } = buildWorkflowPipelines([
      sale({ workflow_status: 'AWAITING_SHIPMENT' }),
      sale({ platform: ebay, workflow_status: 'AWAITING_SHIPMENT', unit_price: 50 }),
      sale({ platform: null, workflow_status: 'AWAITING_SHIPMENT', unit_price: 7 }), // no platform: Marketplace
    ]);
    expect(stage(cashout, 'AWAITING_SHIPMENT')).toMatchObject({ count: 1, value: 100 });
    expect(stage(marketplace, 'AWAITING_SHIPMENT')).toMatchObject({ count: 2, value: 57 });
  });

  it('counts a cash-out sale under Cash-out even when it carries the standard-marketplace workflow', () => {
    // How most older cash-out sales are stored: platform preset unset, the
    // sale's workflow_type left at the standard-marketplace default.
    const noPreset = { ...cashoutPlatform, workflow_preset: null };
    const { cashout, marketplace } = buildWorkflowPipelines([
      sale({ platform: noPreset, workflow_type: 'STANDARD_MARKETPLACE', workflow_status: 'PAID' }),
      sale({ platform: noPreset, workflow_type: 'STANDARD_MARKETPLACE', workflow_status: 'WAITING_FOR_PAYMENT' }),
      sale({ platform: noPreset, workflow_type: null, workflow_status: null, status: 'SHIPPED_OUT' }),
    ]);
    expect(stage(cashout, 'PAID').count).toBe(1);
    expect(stage(cashout, 'WAITING_FOR_PAYMENT').count).toBe(1);
    expect(stage(cashout, 'OUTBOUND').count).toBe(1);
    expect(marketplace.stages.reduce((sum, s) => sum + s.count, 0)).toBe(0);
  });

  it('says on each item what its status can be changed to: stock, or the sale’s own cash-out or marketplace path', () => {
    const noPreset = { ...cashoutPlatform, workflow_preset: null };
    const { all } = buildWorkflowPipelines([
      sale({ platform: noPreset, workflow_type: 'STANDARD_MARKETPLACE', workflow_status: 'OUTBOUND' }),
      sale({ platform: ebay, workflow_type: 'AUTH_MARKETPLACE', workflow_status: 'AWAITING_SHIPMENT', unit_price: 90 }),
    ], [{ id: 'inv9', product_name: 'Echo Spot', qty_on_hand: 2, qty_purchased: 2, unit_purchase_cost: 35, receiving_status: 'PRE_ORDER' }]);
    // An older cash-out sale stored with the marketplace default still gets the cash-out steps.
    expect(stage(all, 'OUTBOUND').items[0]).toMatchObject({ kind: 'cashout', workflow: 'CASHOUT', status: 'OUTBOUND' });
    expect(stage(all, 'AWAITING_SHIPMENT').items[0]).toMatchObject({ kind: 'marketplace', workflow: 'AUTH_MARKETPLACE', status: 'AWAITING_SHIPMENT', unitPrice: 90 });
    expect(stage(all, 'PRE_ORDER').items[0]).toMatchObject({ kind: 'stock', status: 'PRE_ORDER', inventoryId: 'inv9' });
  });

  it('places a row from before the status workflow by its legacy status', () => {
    const { cashout, marketplace } = buildWorkflowPipelines([
      sale({ status: 'SOLD', workflow_status: null }),
      sale({ status: 'SHIPPED_OUT', workflow_status: null }),
      sale({ platform: ebay, status: 'PAID', workflow_status: null }),
    ]);
    expect(stage(cashout, 'AWAITING_SHIPMENT').count).toBe(1);
    expect(stage(cashout, 'OUTBOUND').count).toBe(1);
    expect(stage(marketplace, 'PAID').count).toBe(1);
  });

  it('leaves out cancelled, returned and disputed sales, and units the buyer returned', () => {
    const { cashout } = buildWorkflowPipelines([
      sale({ workflow_status: 'CANCELLED' }),
      sale({ workflow_status: 'RETURNED' }),
      sale({ workflow_status: 'OUTBOUND', quantity: 3, refunded_qty: 1, unit_price: 10 }),
      sale({ workflow_status: 'OUTBOUND', quantity: 2, refunded_qty: 2 }),
    ]);
    const total = cashout.stages.reduce((sum, s) => sum + s.count, 0);
    expect(total).toBe(2);
    expect(stage(cashout, 'OUTBOUND')).toMatchObject({ count: 2, value: 20, itemCount: 1 });
  });

  it('shows Marketplace\'s authentication and handoff steps only when something is in them', () => {
    expect(buildWorkflowPipelines([]).marketplace.stages.map((s) => s.status))
      .toEqual(['AWAITING_SHIPMENT', 'OUTBOUND', 'WAITING_FOR_PAYMENT', 'PAID']);
    const { marketplace } = buildWorkflowPipelines([
      sale({ platform: { ...ebay, workflow_preset: 'AUTH_MARKETPLACE' }, workflow_status: 'AUTHENTICATING' }),
    ]);
    expect(marketplace.stages.map((s) => s.status)).toContain('AUTHENTICATING');
    expect(marketplace.stages.map((s) => s.status)).not.toContain('HANDED_OVER');
  });

  it('puts everything in the All view: unsold stock at cost first, then both kinds of sales', () => {
    const stock = [
      { id: 'inv-a', product_name: 'Switch 2', receiving_status: 'ON_HAND', qty_on_hand: 3, qty_purchased: 4, unit_purchase_cost: 400, vendor: { name: 'Best Buy' } },
      { id: 'inv-b', product_name: 'Old row', status: 'SHIPPED_IN', qty_on_hand: 1, qty_purchased: 1, unit_purchase_cost: 50 }, // legacy status
      { id: 'inv-c', product_name: 'Sold out', receiving_status: 'ON_HAND', qty_on_hand: 0, qty_purchased: 2, unit_purchase_cost: 10 },
    ];
    const { all, cashout } = buildWorkflowPipelines([
      sale({ workflow_status: 'SCANNED_IN' }),
      sale({ platform: ebay, workflow_status: 'OUTBOUND', unit_price: 60 }),
    ], stock);

    expect(all.stages.map((s) => s.status).slice(0, 3)).toEqual(['PURCHASED', 'INBOUND', 'ON_HAND']);
    expect(stage(all, 'ON_HAND')).toMatchObject({ count: 3, value: 1200, itemCount: 1 });
    expect(stage(all, 'ON_HAND').items[0]).toMatchObject({ name: 'Switch 2', party: 'Best Buy', quantity: 3 });
    expect(stage(all, 'INBOUND').count).toBe(1);
    expect(stage(all, 'SCANNED_IN').count).toBe(1); // a Cash-out step
    expect(stage(all, 'OUTBOUND')).toMatchObject({ count: 1, value: 60 }); // a Marketplace sale
    // Stock is only in All.
    expect(cashout.stages.map((s) => s.status)).not.toContain('ON_HAND');
  });

  it("hides All's rarely used steps until something is in them", () => {
    const statuses = buildWorkflowPipelines([], []).all.stages.map((s) => s.status);
    expect(statuses).not.toContain('PRE_ORDER');
    expect(statuses).not.toContain('AUTHENTICATING');
    expect(statuses).toContain('SCANNED_IN');
  });

  it('lists at most a page of items per step, while the count and value cover them all', () => {
    const many = Array.from({ length: ITEMS_PER_STAGE + 5 }, () => sale({ workflow_status: 'PAID' }));
    const paid = stage(buildWorkflowPipelines(many).cashout, 'PAID');
    expect(paid.items).toHaveLength(ITEMS_PER_STAGE);
    expect(paid.itemCount).toBe(ITEMS_PER_STAGE + 5);
    expect(paid.count).toBe(ITEMS_PER_STAGE + 5);
    expect(paid.value).toBe((ITEMS_PER_STAGE + 5) * 100);
  });
});

describe('GET /api/analytics/dashboard workflowPipelines', () => {
  let server;
  let baseUrl;
  beforeAll(async () => {
    server = harness.app().listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });
  beforeEach(() => harness.reset());
  afterAll(() => server.close());

  it('returns both workflow pipelines, built from the dashboard\'s own sales', async () => {
    const res = await fetch(`${baseUrl}/api/analytics/dashboard?mode=All&date=All%20Time`);
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(Object.keys(body.workflowPipelines)).toEqual(['all', 'cashout', 'marketplace']);
    const units = (pipeline) => pipeline.stages.reduce((sum, s) => sum + s.count, 0);
    // The fixture's one sale is a 2-unit marketplace sale.
    expect(units(body.workflowPipelines.marketplace)).toBe(2);
    expect(units(body.workflowPipelines.cashout)).toBe(0);
    // All also counts the fixture's unsold stock (All mode only).
    expect(units(body.workflowPipelines.all)).toBeGreaterThan(2);
    const filtered = await (await fetch(`${baseUrl}/api/analytics/dashboard?mode=Marketplace&date=All%20Time`)).json();
    expect(units(filtered.workflowPipelines.all)).toBe(2);
  });

  it('sends the money on its way with the stats, inbound stock in every mode', async () => {
    const keys = ['waitingForPayment', 'latePayouts', 'owedToYou', 'inbound'];
    const all = await (await fetch(`${baseUrl}/api/analytics/dashboard?mode=All&date=All%20Time`)).json();
    const cashout = await (await fetch(`${baseUrl}/api/analytics/dashboard?mode=Cashout&date=All%20Time`)).json();
    for (const key of keys) expect(all.stats[key]).toEqual({ value: expect.any(Number), units: expect.any(Number) });
    expect(cashout.stats.owedToYou).toEqual({ value: 0, units: 0 });
    expect(cashout.stats.inbound).toEqual(all.stats.inbound);
  });
});
