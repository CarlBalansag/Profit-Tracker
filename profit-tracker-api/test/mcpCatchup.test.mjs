// The MCP tools that catch an AI up with the app's newer features: a sale of
// several items, a receipt with several items, a status change for every item
// in one package, and which connected cash-outs take what is in stock.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const harness = require('../../qa/harness.cjs');
const { encryptKey } = require('../services/cashouts/crypto');
const ebAdapter = require('../services/cashouts/eb');
const { dealsCache, syncBlockedUntil } = require('../services/cashouts/service');
const { allocatedCost } = require('../services/decimalFinance');

const TEST_ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const { ids } = harness;

let server;
let baseUrl;
beforeAll(async () => {
  server = harness.app().listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});
afterAll(() => server.close());
beforeEach(() => {
  harness.reset();
  dealsCache.clear();
  syncBlockedUntil.clear();
  vi.restoreAllMocks();
  process.env.CASHOUT_KEY_ENCRYPTION_KEY = TEST_ENCRYPTION_KEY;
});
afterEach(() => { delete process.env.CASHOUT_KEY_ENCRYPTION_KEY; });

let nextId = 1;
async function callTool(name, args = {}) {
  const response = await fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method: 'tools/call', params: { name, arguments: args } }),
  });
  const payload = await response.json();
  if (payload.error) return { rpcError: payload.error };
  const text = payload.result.content?.[0]?.text;
  return { isError: payload.result.isError || false, data: text && !payload.result.isError ? JSON.parse(text) : text };
}

let seq = 0;
const uuid = () => `${String(++seq).padStart(8, '0')}-aaaa-4aaa-8aaa-aaaaaaaaaaaa`;

function addPurchase(fields = {}) {
  const inv = {
    id: uuid(), user_id: ids.user, product_name: 'QA Headphones', vendor_id: ids.vendor, payment_method_id: ids.card,
    unit_purchase_cost: 50, qty_purchased: 4, qty_on_hand: 4, sales_tax: 0, shipping_cost_inbound: 0, fees: 0,
    gift_card_amount: 0, cashback_earned: 0, status: 'PURCHASED', receiving_status: 'PURCHASED', tracking_number: null,
    purchase_date: new Date('2026-12-01T12:00:00Z'), created_at: new Date(), tax_exempt: false, refunded_amount: 0, refunded_qty: 0,
    ...fields,
  };
  harness.db.inventory.push(inv);
  return inv;
}

const activityFor = (action, recordType) => harness.db.activityLog.filter((a) => a.source === 'assistant' && a.record_type === recordType && a.kind === action);

describe('add_multi_item_sale', () => {
  it('saves one sale of several items: one group, fees and label split by price, stock taken, one Undo', async () => {
    const headphones = addPurchase();
    const before = harness.db.activityLog.length;
    const { isError, data } = await callTool('add_multi_item_sale', {
      items: [
        { inventory_id: ids.inventory, qty: 1, sale_price: 100 },
        { inventory_id: headphones.id, qty: 2, sale_price: 50 },
      ],
      platform: 'QA Marketplace', sale_date: '2026-12-10', fees: 10.01, shipping: 7, tracking_number: '1ZGROUP0000001',
    });
    expect(isError).toBe(false);
    expect(data.items).toHaveLength(2);
    expect(data.sale_group_id).toEqual(expect.any(String));
    const saved = harness.db.sales.filter((s) => s.sale_group_id === data.sale_group_id);
    expect(saved.map((s) => [s.inventory_id, s.quantity, s.unit_price, s.commission_fee, s.sale_shipping])).toEqual([
      [ids.inventory, 1, 100, 5.01, 3.5],
      [headphones.id, 2, 50, 5, 3.5],
    ]);
    expect(saved.every((s) => s.tracking_number === '1ZGROUP0000001')).toBe(true);
    expect(harness.db.inventory.find((i) => i.id === ids.inventory).qty_on_hand).toBe(2);
    expect(headphones.qty_on_hand).toBe(2);
    expect(harness.db.activityLog.length - before).toBe(1);
    expect(data.activity_id).toEqual(expect.any(String));
  });

  it('sent twice with one request_id saves one group and takes the stock once', async () => {
    const headphones = addPurchase();
    const sale = {
      items: [{ inventory_id: ids.inventory, qty: 1, sale_price: 100 }, { inventory_id: headphones.id, qty: 2, sale_price: 50 }],
      platform: 'QA Marketplace', sale_date: '2026-12-10', request_id: '5b1f0c7e-1111-4111-8111-111111111111',
    };
    const stockBefore = harness.db.inventory.find((i) => i.id === ids.inventory).qty_on_hand;
    const first = await callTool('add_multi_item_sale', sale);
    const second = await callTool('add_multi_item_sale', sale);
    expect(first.isError).toBe(false);
    expect(second.data).toMatchObject({ sale_group_id: first.data.sale_group_id, repeated: true });
    expect(harness.db.sales.filter((s) => s.sale_group_id === first.data.sale_group_id)).toHaveLength(2);
    expect(harness.db.inventory.find((i) => i.id === ids.inventory).qty_on_hand).toBe(stockBefore - 1);
    expect(headphones.qty_on_hand).toBe(2);
  });

  it('saves nothing when one item lacks the stock', async () => {
    const headphones = addPurchase({ qty_on_hand: 1 });
    const sales = harness.db.sales.length;
    const { isError, data } = await callTool('add_multi_item_sale', {
      items: [{ inventory_id: ids.inventory, qty: 1, sale_price: 100 }, { inventory_id: headphones.id, qty: 2, sale_price: 50 }],
      platform: 'QA Marketplace', sale_date: '2026-12-10',
    });
    expect(isError).toBe(true);
    expect(data).toMatch(/quantity on hand/i);
    expect(harness.db.sales.length).toBe(sales);
    expect(harness.db.inventory.find((i) => i.id === ids.inventory).qty_on_hand).toBe(3);
  });

  it('refuses the same purchase twice and a purchase that is not the user\'s', async () => {
    const twice = await callTool('add_multi_item_sale', {
      items: [{ inventory_id: ids.inventory, qty: 1, sale_price: 100 }, { inventory_id: ids.inventory, qty: 1, sale_price: 100 }],
      platform: 'QA Marketplace', sale_date: '2026-12-10',
    });
    expect(twice.isError).toBe(true);
    expect(twice.data).toMatch(/twice/);
    const theirs = addPurchase({ user_id: ids.other });
    const foreign = await callTool('add_multi_item_sale', {
      items: [{ inventory_id: ids.inventory, qty: 1, sale_price: 100 }, { inventory_id: theirs.id, qty: 1, sale_price: 100 }],
      platform: 'QA Marketplace', sale_date: '2026-12-10',
    });
    expect(foreign.isError).toBe(true);
    expect(theirs.qty_on_hand).toBe(4);
  });

  it('needs at least two items', async () => {
    const { rpcError, isError } = await callTool('add_multi_item_sale', {
      items: [{ inventory_id: ids.inventory, qty: 1, sale_price: 100 }], platform: 'QA Marketplace', sale_date: '2026-12-10',
    });
    expect(rpcError || isError).toBeTruthy();
  });
});

describe('add_multi_item_purchase', () => {
  it('saves one receipt: shared store, card and date, tax and shipping split by subtotal, one Undo', async () => {
    const before = harness.db.activityLog.length;
    const { isError, data } = await callTool('add_multi_item_purchase', {
      items: [{ item: 'Echo Dot', qty: 2, unit_cost: 30 }, { item: 'Fire TV Stick', qty: 1, unit_cost: 40 }],
      store: 'QA Store', card_used: 'QA Credit Card', purchase_date: '2026-12-12', sales_tax: 10, shipping: 0.01,
    });
    expect(isError).toBe(false);
    expect(data.items.map((i) => [i.item, i.qty, i.unit_cost, i.sales_tax, i.shipping])).toEqual([
      ['Echo Dot', 2, 30, 6, 0.01],
      ['Fire TV Stick', 1, 40, 4, 0],
    ]);
    const saved = data.items.map((i) => harness.db.inventory.find((inv) => inv.id === i.id));
    expect(saved.every((inv) => inv.vendor_id === ids.vendor && inv.payment_method_id === ids.card && inv.qty_on_hand === inv.qty_purchased)).toBe(true);
    expect(harness.db.activityLog.length - before).toBe(1);
  });

  it('saves nothing for an unknown card, and adds no store', async () => {
    const purchases = harness.db.inventory.length;
    const stores = harness.db.platform.length;
    const { isError, data } = await callTool('add_multi_item_purchase', {
      items: [{ item: 'A', qty: 1, unit_cost: 1 }, { item: 'B', qty: 1, unit_cost: 1 }],
      store: 'Brand New Store', card_used: 'No Such Card', purchase_date: '2026-12-12',
    });
    expect(isError).toBe(true);
    expect(data).toMatch(/card|payment/i);
    expect(harness.db.inventory.length).toBe(purchases);
    expect(harness.db.platform.length).toBe(stores);
  });
});

describe('change_status_by_tracking', () => {
  it('moves every purchase in one package at once, with one Undo', async () => {
    const a = addPurchase({ tracking_number: '1Z PKG 0001' });
    const b = addPurchase({ tracking_number: '1zpkg0001', product_name: 'QA Speaker' });
    const other = addPurchase({ tracking_number: '1ZOTHER' });
    const before = harness.db.activityLog.length;
    const { isError, data } = await callTool('change_status_by_tracking', { tracking_number: '1ZPKG0001', kind: 'purchase', status: 'INBOUND' });
    expect(isError).toBe(false);
    expect(data.changed.sort()).toEqual([a.id, b.id].sort());
    expect(data.skipped).toEqual([]);
    expect([a.receiving_status, b.receiving_status, other.receiving_status]).toEqual(['INBOUND', 'INBOUND', 'PURCHASED']);
    expect(harness.db.activityLog.length - before).toBe(1);
    expect(data.activity_id).toEqual(expect.any(String));
  });

  it('reports items that can\'t take the status and leaves them alone', async () => {
    const a = addPurchase({ tracking_number: '1ZPKG0002' });
    const b = addPurchase({ tracking_number: '1ZPKG0002', receiving_status: 'INBOUND' });
    const { data } = await callTool('change_status_by_tracking', { tracking_number: '1ZPKG0002', kind: 'purchase', status: 'INBOUND' });
    expect(data.changed).toEqual([a.id]);
    expect(data.skipped).toEqual([{ id: b.id, item: 'QA Headphones', reason: 'Already in that status' }]);
  });

  it('never marks sales paid, and says when nothing has the number', async () => {
    harness.db.sales[0].tracking_number = '1ZSOLD0001';
    const paid = await callTool('change_status_by_tracking', { tracking_number: '1ZSOLD0001', kind: 'sale', status: 'PAID' });
    expect(paid.isError).toBe(true);
    expect(paid.data).toMatch(/mark_sale_paid/);
    const none = await callTool('change_status_by_tracking', { tracking_number: '1ZNOTHING', kind: 'purchase', status: 'INBOUND' });
    expect(none.isError).toBe(true);
    expect(none.data).toMatch(/No purchase has tracking number/);
  });

  it('leaves a paid sale alone when its box moves', async () => {
    const paid = harness.db.sales[0];
    Object.assign(paid, { tracking_number: '1ZBOX0001', workflow_type: 'CASHOUT', workflow_status: 'PAID', paid_at: new Date('2026-12-01T12:00:00Z') });
    const open = { ...paid, id: uuid(), workflow_status: 'OUTBOUND', paid_at: null };
    harness.db.sales.push(open);
    const { data } = await callTool('change_status_by_tracking', { tracking_number: '1ZBOX0001', kind: 'sale', status: 'DELIVERED_TO_PROVIDER' });
    expect(data.changed).toEqual([open.id]);
    expect(data.skipped).toEqual([{ id: paid.id, item: 'QA Multi-unit Sneaker', reason: 'Already paid. Change it on its own card if it is wrong.' }]);
    expect(paid.workflow_status).toBe('PAID');
  });

  it('refuses a package too big to change at once instead of leaving some out', async () => {
    for (let i = 0; i < 201; i++) addPurchase({ tracking_number: '1ZHUGE' });
    const { isError, data } = await callTool('change_status_by_tracking', { tracking_number: '1ZHUGE', kind: 'purchase', status: 'INBOUND' });
    expect(isError).toBe(true);
    expect(data).toMatch(/201 purchases/);
    expect(harness.db.inventory.filter((i) => i.receiving_status === 'INBOUND')).toEqual([]);
  });

  it('never touches another user\'s package', async () => {
    const theirs = addPurchase({ user_id: ids.other, tracking_number: '1ZTHEIRS' });
    const { isError } = await callTool('change_status_by_tracking', { tracking_number: '1ZTHEIRS', kind: 'purchase', status: 'INBOUND' });
    expect(isError).toBe(true);
    expect(theirs.receiving_status).toBe('PURCHASED');
  });
});

describe('list_stock_cashout_matches', () => {
  const futureIso = (days) => new Date(Date.now() + days * 86400000).toISOString();
  const connect = () => harness.db.cashoutConnection.push({
    id: 'conn-1', user_id: ids.user, provider: 'eb', display_name: 'EB Primary', encrypted_key: encryptKey('live_test_key_1234'),
    key_last4: '1234', status: 'active', platform_id: null, last_synced_at: new Date(Date.now() - 120000), last_error: null,
    created_at: new Date(), updated_at: new Date(),
  });
  const deal = (fields = {}) => ({
    id: 'd1', provider: 'eb', name: 'QA Multi-unit Sneaker', imageUrl: null, retail: 180, payout: 200, expiresAt: futureIso(5),
    status: 'active', notes: '', avgRemainingPercentage: 50,
    items: [{ id: 'i1', name: 'QA Multi-unit Sneaker', condition: 'new', upcs: [], vendorLimit: 10, remainingPercentage: 50, purchaseLinks: [] }],
    ...fields,
  });

  it('lists what a connected cash-out pays for each item in stock, with profit on its cost', async () => {
    connect();
    vi.spyOn(ebAdapter, 'fetchDeals').mockResolvedValue([deal()]);
    const { isError, data } = await callTool('list_stock_cashout_matches', {});
    expect(isError).toBe(false);
    const inv = harness.db.inventory[0];
    const unitCost = Math.round((Number(allocatedCost(inv, 3)) / 3) * 100) / 100;
    expect(data.items).toEqual([expect.objectContaining({
      item: 'QA Multi-unit Sneaker', qty_in_stock: 3, unit_cost: unitCost,
      best_total_profit: Math.round((200 - Number(allocatedCost(inv, 3)) / 3) * 3 * 100) / 100,
      offers: [expect.objectContaining({
        cashout: 'EB Primary', deal_id: 'd1', payout: 200, state: 'Open', match: 'strong',
        profit_per_unit: Math.round((200 - Number(allocatedCost(inv, 3)) / 3) * 100) / 100,
      })],
    })]);
  });

  it('shows a closed deal but never counts it as the best', async () => {
    connect();
    vi.spyOn(ebAdapter, 'fetchDeals').mockResolvedValue([deal({ expiresAt: futureIso(-1) })]);
    const { data } = await callTool('list_stock_cashout_matches', {});
    expect(data.items[0].offers[0].state).toBe('Closed');
    expect(data.items[0].best_total_profit).toBe(null);
  });

  it('a locked deal is not counted as open', async () => {
    connect();
    vi.spyOn(ebAdapter, 'fetchDeals').mockResolvedValue([deal({ capacity: { pct: 40, locked: true } })]);
    const { data } = await callTool('list_stock_cashout_matches', {});
    expect(data.items[0].offers[0].state).toBe('Locked');
    expect(data.items[0].best_total_profit).toBe(null);
  });

  it('leaves out sold-out stock and works with no cash-out connected', async () => {
    const none = await callTool('list_stock_cashout_matches', {});
    expect(none.data.items).toEqual([]);
    connect();
    harness.db.inventory[0].qty_on_hand = 0;
    vi.spyOn(ebAdapter, 'fetchDeals').mockResolvedValue([deal()]);
    expect((await callTool('list_stock_cashout_matches', {})).data.items).toEqual([]);
  });
});
