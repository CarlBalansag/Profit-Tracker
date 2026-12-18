// A store you buy from (Vendor) can be marked "Tax-exempt purchases": new
// purchases there start exempt (MCP add_purchase when tax_exempt is left out),
// and switching it never rewrites sales the way it does on a cash-out group.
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
beforeEach(() => harness.reset());

const request = async (method, path, body) => {
  const res = await fetch(baseUrl + path, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
};
let nextId = 1;
async function callTool(name, args = {}) {
  const response = await fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method: 'tools/call', params: { name, arguments: args } }),
  });
  const { result } = await response.json();
  return { isError: Boolean(result.isError), data: result.isError ? result.content[0].text : JSON.parse(result.content[0].text) };
}
const vendor = () => harness.db.platform.find((p) => p.id === ids.vendor);
const purchase = (id) => harness.db.inventory.find((row) => row.id === id);
const base = { item: 'Echo Dot', qty: 1, unit_cost: 25, store: 'QA Store', card_used: 'QA Credit Card', purchase_date: '2026-12-01' };

describe('store "Tax-exempt purchases" switch', () => {
  it('saves on create and edit, and keeps the other store fields', async () => {
    const made = await request('POST', '/api/platforms', { name: 'Best Buy', type: 'Vendor', tax_exempt_place: true });
    expect(made.status).toBe(200);
    expect(made.body.tax_exempt_place).toBe(true);
    vendor().notes = 'keep me';
    const off = await request('PUT', `/api/platforms/${ids.vendor}`, { tax_exempt_place: true });
    expect(off.status).toBe(200);
    expect(vendor().tax_exempt_place).toBe(true);
    expect(vendor().notes).toBe('keep me');
  });

  it('on a store you buy from, never rewrites sales', async () => {
    harness.db.sales[0].platform_id = ids.vendor;
    const res = await request('PUT', `/api/platforms/${ids.vendor}`, { tax_exempt_place: true });
    expect(res.status).toBe(200);
    expect(res.body._salesUpdated).toBe(0);
    expect(harness.db.sales[0]).toMatchObject({ taxable: true, customer_tax_exempt: false });
  });

  it('on a place you sell to, still marks its sales exempt', async () => {
    const res = await request('PUT', `/api/platforms/${ids.platform}`, { tax_exempt_place: true });
    expect(res.body._salesUpdated).toBe(1);
    expect(harness.db.sales[0]).toMatchObject({ taxable: false, customer_tax_exempt: true, exemption_type: 'Resale' });
  });
});

describe('MCP add_purchase', () => {
  it('uses the store setting when tax_exempt is left out', async () => {
    expect((await callTool('add_purchase', base)).data.tax_exempt).toBe(false);
    vendor().tax_exempt_place = true;
    const res = await callTool('add_purchase', base);
    expect(res.isError).toBe(false);
    expect(res.data.tax_exempt).toBe(true);
    expect(purchase(res.data.id).tax_exempt).toBe(true);
  });

  it('an explicit tax_exempt wins over the store setting', async () => {
    vendor().tax_exempt_place = true;
    expect((await callTool('add_purchase', { ...base, tax_exempt: false })).data.tax_exempt).toBe(false);
    vendor().tax_exempt_place = false;
    expect((await callTool('add_purchase', { ...base, tax_exempt: true })).data.tax_exempt).toBe(true);
  });

  it('a new store made by the call starts not exempt', async () => {
    const res = await callTool('add_purchase', { ...base, store: 'Brand New Store' });
    expect(res.data.tax_exempt).toBe(false);
  });
});

describe('MCP add_multi_item_purchase', () => {
  const receipt = { items: [{ item: 'Echo Dot', qty: 1, unit_cost: 25 }, { item: 'Fire TV Stick', qty: 1, unit_cost: 40 }], store: 'QA Store', card_used: 'QA Credit Card', purchase_date: '2026-12-01' };

  it('starts every item exempt when the store is marked, and not exempt otherwise', async () => {
    const plain = await callTool('add_multi_item_purchase', receipt);
    expect(plain.data.items.map((i) => purchase(i.id).tax_exempt)).toEqual([false, false]);
    vendor().tax_exempt_place = true;
    const marked = await callTool('add_multi_item_purchase', receipt);
    expect(marked.isError).toBe(false);
    expect(marked.data.items.map((i) => purchase(i.id).tax_exempt)).toEqual([true, true]);
  });

  it('an explicit tax_exempt wins over the store setting', async () => {
    vendor().tax_exempt_place = true;
    const res = await callTool('add_multi_item_purchase', { ...receipt, tax_exempt: false });
    expect(res.data.items.map((i) => purchase(i.id).tax_exempt)).toEqual([false, false]);
  });
});
