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

const create = async (body) => {
  const response = await fetch(`${baseUrl}/api/inventory`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: response.status, body: await response.json() };
};

// Add Transaction once sent the sale fields of a switched-off "sold" toggle;
// the server now records a sale only when the request says has_sale: true.
describe('POST /api/inventory hidden sale', () => {
  it('ignores sale_price without has_sale', async () => {
    const salesBefore = harness.db.sales.length;
    const res = await create({ product_name: 'Hidden', qty_purchased: 2, unit_purchase_cost: 10, sale_price: 30, qty_sold: 1 });
    expect(res.status).toBe(200);
    expect(harness.db.sales).toHaveLength(salesBefore);
    const row = harness.db.inventory.find((i) => i.id === res.body.id);
    expect(row.qty_on_hand).toBe(2);
  });

  it('ignores sale_price when has_sale is false', async () => {
    const salesBefore = harness.db.sales.length;
    const res = await create({ product_name: 'Off', qty_purchased: 1, sale_price: 30, has_sale: false });
    expect(res.status).toBe(200);
    expect(harness.db.sales).toHaveLength(salesBefore);
  });

  it('creates the sale with has_sale true', async () => {
    const salesBefore = harness.db.sales.length;
    const res = await create({ product_name: 'Sold', qty_purchased: 2, unit_purchase_cost: 10, sale_price: 30, qty_sold: 1, has_sale: true });
    expect(res.status).toBe(200);
    expect(harness.db.sales).toHaveLength(salesBefore + 1);
    expect(harness.db.sales.at(-1).inventory_id).toBe(res.body.id);
    expect(harness.db.inventory.find((i) => i.id === res.body.id).qty_on_hand).toBe(1);
  });
});
