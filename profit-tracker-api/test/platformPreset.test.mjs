// A cashout platform uses the cash-out steps: creating one (single, bulk or
// MCP add_platform) sets workflow_preset CASHOUT, a new sale there gets the
// CASHOUT workflow, and changing the type away from Cashout clears it.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const harness = require('../../qa/harness.cjs');
const { presetForType } = require('../services/statusTransitions.js');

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
  return JSON.parse(result.content[0].text);
}
const platformRow = (id) => harness.db.platform.find((p) => p.id === id);

describe('presetForType', () => {
  it('is CASHOUT for Cashout and null otherwise', () => {
    expect(presetForType('Cashout')).toBe('CASHOUT');
    for (const type of ['Marketplace', 'Vendor', 'retail', '', null, undefined]) expect(presetForType(type)).toBeNull();
  });
});

describe('cashout platforms get the cash-out steps', () => {
  it('single create', async () => {
    const cashout = await request('POST', '/api/platforms', { name: 'QA Cash', type: 'Cashout' });
    expect(cashout.status).toBe(200);
    expect(platformRow(cashout.body.id).workflow_preset).toBe('CASHOUT');
    const market = await request('POST', '/api/platforms', { name: 'QA Market 2', type: 'Marketplace' });
    expect(platformRow(market.body.id).workflow_preset).toBeNull();
  });

  it('bulk create', async () => {
    const res = await request('POST', '/api/platforms/batch', { vendors: [{ name: 'Bulk Cash', type: 'Cashout' }, { name: 'Bulk Store', type: 'Vendor' }] });
    expect(res.status).toBe(200);
    const byName = Object.fromEntries(res.body.map((p) => [p.name, platformRow(p.id).workflow_preset]));
    expect(byName).toEqual({ 'Bulk Cash': 'CASHOUT', 'Bulk Store': null });
  });

  it('MCP add_platform', async () => {
    const created = await callTool('add_platform', { name: 'MCP Cash', type: 'Cashout' });
    expect(platformRow(created.id).workflow_preset).toBe('CASHOUT');
    const market = await callTool('add_platform', { name: 'MCP Market', type: 'Marketplace' });
    expect(platformRow(market.id).workflow_preset ?? null).toBeNull();
  });

  it('a new sale there takes the CASHOUT workflow', async () => {
    const cashout = await request('POST', '/api/platforms', { name: 'QA Cash', type: 'Cashout' });
    const sale = await request('POST', '/api/sales', { inventory_id: harness.ids.inventory, platform_id: cashout.body.id, quantity: 1, unit_price: 150 });
    expect(sale.status).toBe(200);
    const row = harness.db.sales.find((s) => s.id === sale.body.id);
    expect(row.workflow_type).toBe('CASHOUT');
  });

  it('update: changing the type sets or clears it; other edits leave it', async () => {
    const created = await request('POST', '/api/platforms', { name: 'QA Cash', type: 'Cashout' });
    const id = created.body.id;
    await request('PUT', `/api/platforms/${id}`, { notes: 'just a note' });
    expect(platformRow(id).workflow_preset).toBe('CASHOUT');
    await request('PUT', `/api/platforms/${id}`, { type: 'Marketplace' });
    expect(platformRow(id).workflow_preset).toBeNull();
    await request('PUT', `/api/platforms/${id}`, { type: 'Cashout' });
    expect(platformRow(id).workflow_preset).toBe('CASHOUT');
  });

  it('update: a non-cashout preset is kept when the type changes between non-cashout types', async () => {
    const created = await request('POST', '/api/platforms', { name: 'QA Auth', type: 'Marketplace' });
    const id = created.body.id;
    platformRow(id).workflow_preset = 'AUTH_MARKETPLACE';
    await request('PUT', `/api/platforms/${id}`, { type: 'Vendor' });
    expect(platformRow(id).workflow_preset).toBe('AUTH_MARKETPLACE');
  });
});
