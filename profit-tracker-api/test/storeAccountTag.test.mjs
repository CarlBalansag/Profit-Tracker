// The store account a purchase was bought on is shown next to the item's name
// (only when the store has several accounts, which the app decides). The API
// sends it with each item on the Dashboard, on the card's net-to-pay list and
// in the Status Pipeline, and must never send an account the user doesn't own.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const harness = require('../../qa/harness.cjs');
const { accountTag } = require('../services/storeAccounts');
const { ids } = harness;

const MINE = '99999999-9999-4999-8999-0000000000a1';
const NOT_MINE = '99999999-9999-4999-8999-0000000000a2';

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
  harness.db.account.push(
    { id: MINE, user_id: ids.user, platform_id: ids.vendor, name: 'Business Prime', status: 'Active' },
    { id: NOT_MINE, user_id: ids.other, platform_id: ids.vendor, name: 'Someone Elses Login', status: 'Active' },
  );
});

const get = async (path) => {
  const response = await fetch(`${baseUrl}${path}`);
  expect(response.status, path).toBe(200);
  return response.json();
};
const inventory = () => harness.db.inventory[0];

describe('accountTag', () => {
  it('gives the account name and the store of a purchase', () => {
    expect(accountTag({ vendor_id: 'v1', account: { id: 'a', name: 'Main', user_id: 'u1' } }, 'u1')).toEqual({ account: 'Main', storeId: 'v1' });
  });
  it('gives no account name for an account that is not the signed-in user\'s', () => {
    expect(accountTag({ vendor_id: 'v1', account: { id: 'a', name: 'Secret', user_id: 'u2' } }, 'u1')).toEqual({ account: null, storeId: 'v1' });
  });
  it('gives nulls when the purchase has no account or store', () => {
    expect(accountTag({}, 'u1')).toEqual({ account: null, storeId: null });
    expect(accountTag(undefined, 'u1')).toEqual({ account: null, storeId: null });
  });
  it('never carries the account\'s login details', () => {
    const tag = accountTag({ vendor_id: 'v1', account: { id: 'a', name: 'Main', user_id: 'u1', email: 'x@y.z' } }, 'u1');
    expect(Object.keys(tag).sort()).toEqual(['account', 'storeId']);
  });
});

describe('the account on each screen', () => {
  it('Dashboard sale lines and Status Pipeline items carry the account and store', async () => {
    inventory().account_id = MINE;
    const body = await get('/api/analytics/dashboard?mode=All&date=All%20Time');
    const line = body.cashFlowTransactions.find((t) => t.id === ids.sale);
    expect(line).toMatchObject({ account: 'Business Prime', storeId: ids.vendor });
    const items = body.workflowPipelines.marketplace.stages.flatMap((s) => s.items);
    expect(items.find((i) => i.saleId === ids.sale)).toMatchObject({ account: 'Business Prime', storeId: ids.vendor });
  });

  it('unsold stock in the Status Pipeline carries its account too', async () => {
    inventory().account_id = MINE;
    const body = await get('/api/analytics/dashboard?mode=All&date=All%20Time');
    const stock = body.workflowPipelines.all.stages.flatMap((s) => s.items).filter((i) => i.kind === 'stock');
    expect(stock.find((i) => i.inventoryId === inventory().id)).toMatchObject({ account: 'Business Prime', storeId: ids.vendor });
  });

  it('shows no account name when the purchase\'s account belongs to someone else', async () => {
    inventory().account_id = NOT_MINE;
    const body = await get('/api/analytics/dashboard?mode=All&date=All%20Time');
    const line = body.cashFlowTransactions.find((t) => t.id === ids.sale);
    expect(line.account).toBeNull();
    expect(JSON.stringify(body)).not.toContain('Someone Elses Login');
  });

  it('the card\'s net-to-pay list carries the account on sold and unsold lines', async () => {
    inventory().account_id = MINE;
    const card = (await get('/api/creditcard/dashboard?month=2026-09')).cards.find((c) => c.id === ids.card);
    // The fixture's purchase has a sold part and an unsold part.
    expect(card.items.map((i) => i.saleId !== null).sort()).toEqual([false, true]);
    for (const item of card.items) expect(item).toMatchObject({ account: 'Business Prime', storeId: ids.vendor });
  });
});
