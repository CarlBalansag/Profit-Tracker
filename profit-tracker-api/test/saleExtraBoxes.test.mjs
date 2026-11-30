// One sale shipped in several boxes: tracking numbers beyond the first are
// stored on every item of the sale, and the sale only counts as delivered
// once every box is.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const harness = require('../../qa/harness.cjs');
const { extraBoxesDelivered } = require('../services/tracking');
const { ids } = harness;
const db = new Proxy({}, { get: (_t, key) => harness.db[key] });

let server;
let baseUrl;
beforeAll(async () => {
  server = harness.app().listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});
afterAll(() => server.close());

const SECOND = '99999999-9999-4999-8999-000000000002';
beforeEach(() => {
  harness.reset();
  db.inventory.push({ ...db.inventory[0], id: SECOND, product_name: 'QA Second Item', qty_purchased: 2, qty_on_hand: 2 });
});

const send = async (method, path, body) => {
  const response = await fetch(`${baseUrl}${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: response.status, body: await response.json() };
};
const base = { platform_id: ids.platform, sale_date: '2026-11-29', quantity: 1, unit_price: '50.00' };

describe('more boxes on one sale', () => {
  it('a sale of several items stores every box on each item, leaving out blanks and repeats of the first', async () => {
    const boxes = { tracking_number: '1Z999AA10123456784', extra_tracking_numbers: ['1Z999AA10123456785', ' ', '1z999aa10123456784', '1Z999AA10123456785'] };
    const res = await send('POST', '/api/sales/batch', { items: [{ ...base, ...boxes, inventory_id: ids.inventory }, { ...base, ...boxes, inventory_id: SECOND }] });
    expect(res.status).toBe(200);
    const made = db.sales.filter((s) => s.sale_group_id === res.body.sale_group_id);
    expect(made.map((s) => [s.tracking_number, s.extra_tracking_numbers])).toEqual([
      ['1Z999AA10123456784', ['1Z999AA10123456785']],
      ['1Z999AA10123456784', ['1Z999AA10123456785']],
    ]);
    // Shipped as soon as the first box has a number.
    expect(made.every((s) => s.workflow_status === 'OUTBOUND')).toBe(true);
  });

  it('refuses items of one sale with different boxes', async () => {
    const res = await send('POST', '/api/sales/batch', { items: [
      { ...base, inventory_id: ids.inventory, tracking_number: 'A1', extra_tracking_numbers: ['B1'] },
      { ...base, inventory_id: SECOND, tracking_number: 'A1', extra_tracking_numbers: ['B2'] },
    ] });
    expect(res.status).toBe(400);
  });

  it('a one-item sale and an edit can set the boxes', async () => {
    const made = await send('POST', '/api/sales', { ...base, inventory_id: ids.inventory, tracking_number: 'A1', extra_tracking_numbers: ['B1', 'C1'] });
    expect(made.status).toBe(200);
    const id = made.body.id || made.body.sale?.id;
    expect(db.sales.find((s) => s.id === id).extra_tracking_numbers).toEqual(['B1', 'C1']);
    const edited = await send('PUT', `/api/sales/${id}`, { extra_tracking_numbers: ['C1'] });
    expect(edited.status).toBe(200);
    expect(db.sales.find((s) => s.id === id).extra_tracking_numbers).toEqual(['C1']);
  });

  it('changing the boxes on one item of a sale changes them on the rest, and one Undo puts them back', async () => {
    const boxes = { tracking_number: 'A1', extra_tracking_numbers: ['B1'] };
    const res = await send('POST', '/api/sales/batch', { items: [{ ...base, ...boxes, inventory_id: ids.inventory }, { ...base, ...boxes, inventory_id: SECOND }] });
    const [first, second] = db.sales.filter((s) => s.sale_group_id === res.body.sale_group_id);
    const edited = await send('PUT', `/api/sales/${first.id}`, { extra_tracking_numbers: ['B1', 'C1'] });
    expect(edited.status).toBe(200);
    expect([first, second].map((s) => db.sales.find((x) => x.id === s.id).extra_tracking_numbers)).toEqual([['B1', 'C1'], ['B1', 'C1']]);
    const undo = await send('POST', `/api/activity/${edited.body.activity_id}/undo`, {});
    expect(undo.status).toBe(200);
    expect([first, second].map((s) => db.sales.find((x) => x.id === s.id).extra_tracking_numbers)).toEqual([['B1'], ['B1']]);
  });

  it('counts as delivered only when every extra box is', () => {
    const delivered = { trackable: true, status: 'Delivered' };
    expect(extraBoxesDelivered({ extra_tracking_numbers: [] })).toBe(true);
    expect(extraBoxesDelivered({ extra_tracking_numbers: ['B1', 'C1'], extra_tracking_info: { B1: delivered } })).toBe(false);
    expect(extraBoxesDelivered({ extra_tracking_numbers: ['B1', 'C1'], extra_tracking_info: { B1: delivered, C1: { trackable: true, status: 'In transit' } } })).toBe(false);
    expect(extraBoxesDelivered({ extra_tracking_numbers: ['B1', 'C1'], extra_tracking_info: { B1: delivered, C1: delivered } })).toBe(true);
  });
});
