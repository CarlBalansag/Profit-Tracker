// Amazon's 2026 order emails: blocks of "Arriving …", count + category,
// "<name> - CITY, ST", order number and total. Fixtures are scrubbed copies of
// the real layout (fake names, addresses and order numbers).
import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';

const require = createRequire(import.meta.url);
const { parseSource, extractEmail } = require('../services/email/extract/index.js');
const { amazonBlocks } = require('../services/email/extract/merchants.js');

const read = async (name) => {
  const parsed = await parseSource(fs.readFileSync(new URL(`./fixtures/amazon/${name}.eml`, import.meta.url)));
  return { parsed, r: extractEmail({ merchant: 'amazon', ...parsed }) };
};

describe('Amazon 2026 emails', () => {
  it('reads an order email: order number past the invisible mark, category, ship-to, arrival, recipient', async () => {
    const { parsed, r } = await read('ordered');
    expect(parsed.to).toEqual(['amz1@example.com']);
    expect(r).toMatchObject({
      kind: 'order', order_number: '111-0000001-0000001', total: '349.90',
      items: [{ name: 'Electronics', quantity: 10, category: true }],
      ship_name: 'CSG', ship_to: 'BEAR, DE', arriving: 'Thursday', recipient: 'amz1@example.com', parts: null,
    });
  });

  it('reads every order in one email as parts; the top level is the first order', async () => {
    const { r } = await read('ordered-two-orders');
    expect(r.parts).toHaveLength(2);
    expect(r.parts[0]).toMatchObject({ order_number: '111-0000001-0000001', total: '349.90', ship_to: 'BEAR, DE' });
    expect(r.parts[1]).toMatchObject({ order_number: '111-0000002-0000002', total: '279.92', ship_to: 'SAMPLETOWN, CA', arriving: 'Friday', items: [{ name: 'Electronics', quantity: 2 }] });
    expect(r).toMatchObject({ order_number: r.parts[0].order_number, total: r.parts[0].total, ship_to: r.parts[0].ship_to, ship_name: r.parts[0].ship_name, arriving: r.parts[0].arriving, items: r.parts[0].items });
  });

  it('merges one order shipped in two blocks into one, counts summed', async () => {
    const { r } = await read('ordered-two-shipments');
    expect(r.parts).toBeNull();
    expect(r.order_number).toBe('111-0000003-0000003');
    expect(r.items).toEqual([{ name: 'Electronics', quantity: 8, category: true }]);
  });

  it('reads a shipped email: "1 item: Category", total, arrival, no tracking number', async () => {
    const { r } = await read('shipped');
    expect(r).toMatchObject({ kind: 'shipped', total: '427.21', arriving: 'December 10', tracking_numbers: [], ship_name: 'Testy', ship_to: 'SAMPLETOWN, CA' });
    expect(r.items).toEqual([{ name: 'Inspection Tools', quantity: 1, category: true }]);
  });

  it('reads a delivered email: no total, no arrival', async () => {
    const { r } = await read('delivered');
    expect(r).toMatchObject({ kind: 'delivered', total: null, arriving: null, order_number: '111-0000005-0000005', ship_name: 'CSG' });
    expect(r.items).toEqual([expect.objectContaining({ name: 'Electronics', quantity: 2 })]);
  });

  it('reads a cancelled email with a count and no "items" word', async () => {
    const { r } = await read('cancelled');
    expect(r).toMatchObject({ kind: 'cancelled', ship_name: 'Car', ship_to: 'SACRAMENTO, CA' });
    expect(r.items).toEqual([{ name: 'Smart Speakers', quantity: 8, category: true }]);
  });

  it('amazonBlocks finds nothing in a text without blocks', () => {
    expect(amazonBlocks('Thanks for your order.\nOrder # 112-1234567-7654321')).toEqual([]);
  });
});
