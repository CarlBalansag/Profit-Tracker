// One box, two tracking numbers: FedEx takes it part of the way, USPS delivers.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const harness = require('../../qa/harness.cjs');
const { cleanTracking, cleanBoxes, boxesPatch } = require('../services/saleTracking');
const { refreshSharedTracking, refreshExtraBoxes, refreshOneExtraBox, extraBoxesDelivered } = require('../services/tracking');
const { normalizeStatus } = require('../services/carriers/fedex');
const { normalizeStatus: upsStatus } = require('../services/carriers/ups');
const { loadCandidateUnits } = require('../services/cashouts/receivedSync');
const { ids } = harness;

const FEDEX = '387200000148';
const FEDEX2 = '387200000149';
const USPS = '9261290100000000000018';
const USPS2 = '9261290100000000000019';
const SECOND = '99999999-9999-4999-8999-000000000002';

let server; let baseUrl;
beforeAll(async () => {
  server = harness.app().listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});
afterAll(() => server.close());
beforeEach(() => {
  harness.reset();
  harness.db.inventory.push({ ...harness.db.inventory[0], id: SECOND, product_name: 'QA Second Item', qty_purchased: 2, qty_on_hand: 2 });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

const send = async (method, path, body) => {
  const response = await fetch(`${baseUrl}${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: response.status, body: await response.json() };
};
const mcp = async (name, args) => {
  const response = await fetch(`${baseUrl}/mcp`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  });
  const { result } = await response.json();
  return { isError: result.isError || false, text: result.content[0].text };
};
const sale = (id = ids.sale) => harness.db.sales.find((s) => s.id === id);
const base = { platform_id: ids.platform, sale_date: '2026-12-22', quantity: 1, unit_price: '50.00' };

describe('saving a box with two numbers', () => {
  it('drops the spaces a label prints, and leaves other text alone', () => {
    expect(cleanTracking(' 3872 0000 0148 ')).toBe(FEDEX);
    expect(cleanTracking('9261 2901 0000 0000 0000 18')).toBe(USPS);
    expect(cleanTracking('local pick up')).toBe('local pick up');
    expect(cleanTracking('  ')).toBeNull();
  });

  it('keeps each second number with its own box when blanks and repeats are left out', () => {
    expect(cleanBoxes(FEDEX, ['', FEDEX, FEDEX2], [USPS, 'x', 'y', USPS2])).toEqual({
      extra_tracking_numbers: [FEDEX2], handoff_tracking_numbers: [USPS, USPS2],
    });
    expect(cleanBoxes(FEDEX, [FEDEX2], ['', USPS2]).handoff_tracking_numbers).toEqual(['', USPS2]);
    expect(cleanBoxes(FEDEX, [], ['']).handoff_tracking_numbers).toEqual([]);
    expect(cleanBoxes(FEDEX, [], ['3872 0000 0148']).handoff_tracking_numbers).toEqual([]);
    expect(cleanBoxes(null, [], [USPS]).handoff_tracking_numbers).toEqual([]);
  });

  it('a number moved from "Box 2" to the second number stops being a box', () => {
    expect(cleanBoxes(FEDEX, [USPS], [USPS])).toEqual({ extra_tracking_numbers: [], handoff_tracking_numbers: [USPS] });
  });

  it('an edit that sends no second numbers keeps them with their boxes', () => {
    const existing = { tracking_number: FEDEX, extra_tracking_numbers: [FEDEX2, 'C1'], handoff_tracking_numbers: [USPS, USPS2] };
    expect(boxesPatch(existing, {})).toEqual({});
    expect(boxesPatch(existing, { extra_tracking_numbers: ['C1', FEDEX2] }).handoff_tracking_numbers).toEqual([USPS, '', USPS2]);
    expect(boxesPatch(existing, { extra_tracking_numbers: ['C1'] }).handoff_tracking_numbers).toEqual([USPS]);
    expect(boxesPatch(existing, { extra_tracking_numbers: ['387200000140', 'C1'] }).handoff_tracking_numbers).toEqual([USPS, USPS2]);
    expect(boxesPatch(existing, { tracking_number: '387200000141' })).toEqual({ handoff_tracking_numbers: [USPS, USPS2] });
    expect(boxesPatch(existing, { tracking_number: null }).handoff_tracking_numbers).toEqual(['', USPS2]);
  });

  it('a box moved to first place brings its own second number', () => {
    const existing = { tracking_number: FEDEX, extra_tracking_numbers: [FEDEX2], handoff_tracking_numbers: [USPS, USPS2] };
    expect(boxesPatch(existing, { tracking_number: FEDEX2 })).toEqual({ extra_tracking_numbers: [], handoff_tracking_numbers: [USPS2] });
  });

  it('says what to change when the second number is already the first box, and saves nothing', async () => {
    Object.assign(sale(), { tracking_number: USPS, extra_tracking_numbers: [FEDEX], handoff_tracking_numbers: [] });
    const res = await send('PUT', `/api/sales/${ids.sale}`, { handoff_tracking_numbers: ['', USPS] });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/already this sale's first tracking number/);
    expect(sale()).toMatchObject({ tracking_number: USPS, extra_tracking_numbers: [FEDEX], handoff_tracking_numbers: [] });
    const made = await send('POST', '/api/sales', { ...base, inventory_id: ids.inventory, tracking_number: USPS, extra_tracking_numbers: [FEDEX], handoff_tracking_numbers: ['', USPS] });
    expect(made.status).toBe(400);
  });

  it('Record Sale saves it on every item, an edit changes it on every item, and one Undo puts it back', async () => {
    const boxes = { tracking_number: '3872 0000 0148', handoff_tracking_numbers: ['9261 2901 0000 0000 0000 18'] };
    const res = await send('POST', '/api/sales/batch', { items: [{ ...base, ...boxes, inventory_id: ids.inventory }, { ...base, ...boxes, inventory_id: SECOND }] });
    expect(res.status).toBe(200);
    const made = harness.db.sales.filter((s) => s.sale_group_id === res.body.sale_group_id).map((s) => s.id);
    expect(made.map((id) => [sale(id).tracking_number, sale(id).handoff_tracking_numbers])).toEqual([[FEDEX, [USPS]], [FEDEX, [USPS]]]);
    const edited = await send('PUT', `/api/sales/${made[0]}`, { handoff_tracking_numbers: [USPS2] });
    expect(edited.status).toBe(200);
    expect(made.map((id) => sale(id).handoff_tracking_numbers)).toEqual([[USPS2], [USPS2]]);
    expect((await send('POST', `/api/activity/${edited.body.activity_id}/undo`, {})).status).toBe(200);
    expect(made.map((id) => sale(id).handoff_tracking_numbers)).toEqual([[USPS], [USPS]]);
  });
});

describe('checking a box with two numbers', () => {
  const client = (answer) => ({
    isConfigured: () => true,
    trackByNumber: vi.fn(async (n) => {
      const a = typeof answer === 'function' ? answer(n) : answer;
      if (a instanceof Error) throw a;
      return { events: [], deliveredAt: null, estimatedDelivery: null, ...a };
    }),
  });
  const ship = (extra = {}) => Object.assign(sale(), {
    tracking_number: FEDEX, extra_tracking_numbers: [], handoff_tracking_numbers: [USPS], extra_tracking_info: null,
    workflow_type: 'STANDARD_MARKETPLACE', workflow_status: 'OUTBOUND', status: 'OUTBOUND', ...extra,
  });
  const check = (clients, extra = {}) => refreshSharedTracking({ prisma: harness.prisma, userId: ids.user, trackingNumber: FEDEX, clients, ...extra });

  it('FedEx "delivered" to USPS is still on the way', () => {
    expect(normalizeStatus('Delivered')).toBe('Delivered');
    expect(normalizeStatus('Delivered to USPS facility')).toBe('In Transit');
    expect(normalizeStatus('Delivered to the Post Office')).toBe('In Transit');
  });

  it('telling USPS about the box means it is moving; UPS handing over is not delivery', () => {
    expect(normalizeStatus('Shipment information sent to U.S. Postal Service')).toBe('In Transit');
    expect(normalizeStatus('Shipment information sent to FedEx')).toBe('Pre-Transit');
    expect(upsStatus('Delivered to Local Post Office')).toBe('In Transit');
    expect(upsStatus('DELIVERED')).toBe('Delivered');
  });

  it('does not ask USPS before FedEx has the box', async () => {
    ship();
    const usps = client({ status: 'Pre-Transit' });
    await check({ FedEx: client({ status: 'Pre-Transit' }), USPS: usps });
    expect(usps.trackByNumber).not.toHaveBeenCalled();
  });

  it('USPS delivering it delivers the sale, and Activity names USPS', async () => {
    ship();
    const res = await check({ FedEx: client({ status: 'In Transit' }), USPS: client({ status: 'Delivered', deliveredAt: '2026-12-28T18:00:00.000Z' }) });
    expect(res.advanced).toHaveLength(1);
    expect(sale().workflow_status).not.toBe('OUTBOUND');
    expect(sale().extra_tracking_info[USPS]).toMatchObject({ status: 'Delivered' });
    expect(harness.db.activityLog.at(-1).detail.reason).toMatchObject({ carrier: 'USPS', tracking_number: USPS });
  });

  it('FedEx saying Delivered is enough when USPS will not answer', async () => {
    ship({ extra_tracking_info: { [USPS]: { trackable: false, reason: 'restricted' } } });
    const res = await check({ FedEx: client({ status: 'Delivered' }), USPS: client(Object.assign(new Error('no'), { restricted: true })) });
    expect(res.advanced).toHaveLength(1);
  });

  it('a refusal keeps the sale on the way, and only the user\'s own check asks again', async () => {
    ship();
    const usps = client(Object.assign(new Error('no'), { restricted: true }));
    const clients = { FedEx: client({ status: 'In Transit' }), USPS: usps };
    expect((await check(clients, { source: 'carrier' })).advanced).toHaveLength(0);
    expect(sale().extra_tracking_info[USPS]).toMatchObject({ reason: 'restricted' });
    await check(clients, { source: 'carrier' });
    expect(usps.trackByNumber).toHaveBeenCalledTimes(1);
    await check(clients);
    expect(usps.trackByNumber).toHaveBeenCalledTimes(2);
  });

  it('a failed USPS check does not replace its last real answer', async () => {
    ship({ extra_tracking_info: { [USPS]: { trackable: true, status: 'Out for Delivery' } } });
    await check({ FedEx: client({ status: 'In Transit' }), USPS: client(new Error('down')) });
    expect(sale().extra_tracking_info[USPS]).toMatchObject({ status: 'Out for Delivery' });
  });

  it('a second box can change carrier too', async () => {
    ship({ extra_tracking_numbers: [FEDEX2], handoff_tracking_numbers: ['', USPS2], tracking_info: { trackable: true, status: 'Delivered' } });
    const clients = { FedEx: client({ status: 'In Transit' }), USPS: client({ status: 'Delivered' }) };
    const info = await refreshExtraBoxes(harness.prisma, ids.user, sale(), clients);
    expect(extraBoxesDelivered({ ...sale(), extra_tracking_info: info })).toBe(true);
    sale().extra_tracking_info = null;
    const one = await refreshOneExtraBox({ prisma: harness.prisma, userId: ids.user, sale: sale(), boxNumber: FEDEX2, clients });
    expect(one.advanced).toHaveLength(1);
    expect(harness.db.activityLog.at(-1).detail.reason).toMatchObject({ tracking_number: USPS2 });
  });
});

describe('finding and setting it elsewhere', () => {
  const ship = () => Object.assign(sale(), { tracking_number: FEDEX, extra_tracking_numbers: [], handoff_tracking_numbers: [USPS], voided_at: null, workflow_type: 'CASHOUT', workflow_status: 'OUTBOUND' });

  it('P4D received items match the sale by its USPS number', async () => {
    ship();
    const units = await loadCandidateUnits(ids.user, [USPS], harness.prisma);
    expect(units.get(USPS).flatMap((u) => u.saleIds)).toEqual([ids.sale]);
  });

  it('an AI sets it with update_sale, and changes the package by either number', async () => {
    Object.assign(ship(), { handoff_tracking_numbers: [] });
    const set = await mcp('update_sale', { sale_id: ids.sale, handoff_tracking_number: '9261 2901 0000 0000 0000 18' });
    expect(JSON.parse(set.text)).toMatchObject({ tracking_number: FEDEX, handoff_tracking_number: USPS });
    const moved = await mcp('change_status_by_tracking', { tracking_number: USPS, kind: 'sale', status: 'DELIVERED_TO_PROVIDER' });
    expect(moved.isError).toBe(false);
    expect(sale().workflow_status).toBe('DELIVERED_TO_PROVIDER');
    const cleared = await mcp('update_sale', { sale_id: ids.sale, handoff_tracking_number: '' });
    expect(JSON.parse(cleared.text).handoff_tracking_number).toBeNull();
  });

  it('an AI changes it on every item of the sale, and one Undo puts it back', async () => {
    const boxes = { tracking_number: FEDEX, extra_tracking_numbers: [USPS] };
    const res = await send('POST', '/api/sales/batch', { items: [{ ...base, ...boxes, inventory_id: ids.inventory }, { ...base, ...boxes, inventory_id: SECOND }] });
    const made = harness.db.sales.filter((s) => s.sale_group_id === res.body.sale_group_id).map((s) => s.id);
    const state = () => made.map((id) => [sale(id).extra_tracking_numbers, sale(id).handoff_tracking_numbers]);
    const set = JSON.parse((await mcp('update_sale', { sale_id: made[0], handoff_tracking_number: USPS })).text);
    expect(state()).toEqual([[[], [USPS]], [[], [USPS]]]);
    expect((await send('POST', `/api/activity/${set.activity_id}/undo`, {})).status).toBe(200);
    expect(state()).toEqual([[[USPS], []], [[USPS], []]]);
  });

  it('refuses a second number on a sale with no first one', async () => {
    Object.assign(ship(), { tracking_number: null, handoff_tracking_numbers: [] });
    expect((await mcp('update_sale', { sale_id: ids.sale, handoff_tracking_number: USPS })).isError).toBe(true);
  });
});
