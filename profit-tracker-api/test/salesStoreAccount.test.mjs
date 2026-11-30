// GET /api/sales carries the purchase's store and store account, so Outbound
// cards on the Statuses board can say which account an item was bought on.
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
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

const listSales = async () => {
  const response = await fetch(`${baseUrl}/api/sales`);
  expect(response.status).toBe(200);
  return response.json();
};

it('includes the purchase store and its own store account on each sale', async () => {
  harness.db.account.push({ id: 'acct-cb', user_id: harness.ids.user, platform_id: harness.ids.vendor, name: 'CBAmazon' });
  harness.db.inventory[0].account_id = 'acct-cb';

  const [sale] = await listSales();
  expect(sale.inventory.vendor).toEqual({ id: harness.ids.vendor, name: 'QA Store' });
  expect(sale.inventory.account).toEqual({ id: 'acct-cb', name: 'CBAmazon' });
  expect(sale.inventory.product_name).toBe('QA Multi-unit Sneaker');
});

it('never shows another user\'s account, and null when the purchase has none', async () => {
  const [plain] = await listSales();
  expect(plain.inventory.account).toBeNull();

  harness.db.account.push({ id: 'acct-other', user_id: harness.ids.other, platform_id: harness.ids.foreign, name: 'PRIVATE' });
  harness.db.inventory[0].account_id = 'acct-other';
  const [sale] = await listSales();
  expect(sale.inventory.account).toBeNull();
});
