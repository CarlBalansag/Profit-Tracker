// ElectronicsBuyer's /v1/api is retired in favor of /v2/api, where prices
// moved from the deal to each line item. Every EB call must use v2, and a
// deal whose items pay differently must keep each item's own price.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';

const require = createRequire(import.meta.url);
const ebAdapter = require('../services/cashouts/eb');
const { presentDeal } = require('../services/cashouts/dealPresenter');

const sampleFixture = JSON.parse(fs.readFileSync(path.resolve(__dirname, 'fixtures/eb-deals.json'), 'utf8'));

function stubFetch(body = sampleFixture, status = 200) {
  const fetchMock = vi.fn().mockImplementation(async () => ({
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    json: async () => body,
  }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('ElectronicsBuyer API version', () => {
  it('sends every deal, commitment and tracking call to /v2/api', async () => {
    const fetchMock = stubFetch();
    await ebAdapter.testKey('key');
    await ebAdapter.fetchDeals('key');
    await ebAdapter.listCommits('key', { dealId: 5213, limit: 100 });
    await ebAdapter.getCommit('key', 'c-1');
    await ebAdapter.createCommit('key', { itemId: 10331, quantity: 2 });
    await ebAdapter.updateCommit('key', 'c-1', { quantity: 3 });
    await ebAdapter.deleteCommit('key', 'c-1');
    await ebAdapter.submitTracking('key', { trackingCodes: ['1Z1'], description: 'x' });
    await ebAdapter.listTrackingSubmissions('key', { limit: 10 });

    const calls = fetchMock.mock.calls.map(([url, init]) => `${init.method} ${url}`);
    expect(calls).toEqual([
      'GET https://api.electronicsbuyer.gg/v2/api/deals?limit=1',
      'GET https://api.electronicsbuyer.gg/v2/api/deals?limit=100',
      'GET https://api.electronicsbuyer.gg/v2/api/commits?limit=100&deal_id=5213',
      'GET https://api.electronicsbuyer.gg/v2/api/commits/c-1',
      'POST https://api.electronicsbuyer.gg/v2/api/commits',
      'PATCH https://api.electronicsbuyer.gg/v2/api/commits/c-1',
      'DELETE https://api.electronicsbuyer.gg/v2/api/commits/c-1',
      'POST https://api.electronicsbuyer.gg/v2/api/tracking',
      'GET https://api.electronicsbuyer.gg/v2/api/tracking?limit=10',
    ]);
  });
});

describe('ElectronicsBuyer v2 prices', () => {
  it('reads prices from each item and gives the deal the same price when there is one item', async () => {
    stubFetch();
    const deals = await ebAdapter.fetchDeals('key');
    const fireTv = deals.find((d) => d.id === '5230');
    expect(fireTv).toMatchObject({ retail: 14.99, payout: 16, profitMargin: 6.74 });
    expect(fireTv.items).toHaveLength(1);
    expect(fireTv.items[0]).toMatchObject({ id: '10353', retail: 14.99, payout: 16, profitMargin: 6.74 });
  });

  it("keeps each item's own price and gives the deal its best-paying item's", async () => {
    stubFetch();
    const deals = await ebAdapter.fetchDeals('key');
    const mixed = deals.find((d) => d.id === '5213');
    expect(mixed.items.map((i) => [i.id, i.payout, i.retail])).toEqual([['10331', 1140, 899.99], ['10332', 1135, 899.99]]);
    expect(mixed).toMatchObject({ payout: 1140, retail: 899.99 });
  });

  it("takes the deal's retail from the best-paying item even when it isn't listed first", () => {
    const deal = ebAdapter.normalizeDeal({
      id: 7, name: 'Laptop', status: 'active',
      items: [
        { id: 1, name: 'Silver', retail: 500, payout: 520, profit_margin: 4 },
        { id: 2, name: 'Black', retail: 550, payout: 600, profit_margin: 9.09 },
      ],
    });
    expect(deal).toMatchObject({ payout: 600, retail: 550, profitMargin: 9.09 });
    expect(deal.items.map((i) => i.payout)).toEqual([520, 600]);
  });

  it('gives a deal with no items no price, not an error', () => {
    const deal = ebAdapter.normalizeDeal({ id: 8, name: 'Empty', status: 'active', items: [] });
    expect(deal).toMatchObject({ payout: 0, retail: null, profitMargin: 0, items: [] });
  });

  it('reads prices sent as numeric strings', () => {
    const deal = ebAdapter.normalizeDeal({ id: 9, name: 'S', items: [{ id: 1, retail: '10.50', payout: '12', profit_margin: '14.29' }] });
    expect(deal.items[0]).toMatchObject({ retail: 10.5, payout: 12, profitMargin: 14.29 });
    expect(deal).toMatchObject({ retail: 10.5, payout: 12 });
  });
});

describe('MCP deal output', () => {
  const conn = { displayName: 'EB', provider: 'eb' };

  it("lists each item's own payout, retail and spread", async () => {
    stubFetch();
    const deals = await ebAdapter.fetchDeals('key');
    const shown = presentDeal(deals.find((d) => d.id === '5213'), conn);
    expect(shown.payout).toBe(1140);
    expect(shown.items.map((i) => [i.item_id, i.payout, i.retail, i.spread_vs_retail.amount])).toEqual([
      ['10331', 1140, 899.99, 240.01],
      ['10332', 1135, 899.99, 235.01],
    ]);
  });

  it("uses the deal's price for items that have none of their own (LA, Points4Days)", () => {
    const shown = presentDeal({ id: 'la-1', name: 'TV', payout: 300, retail: 250, status: 'active', items: [{ id: 'a', name: 'TV' }] }, conn);
    expect(shown.items[0]).toMatchObject({ payout: 300, retail: 250, spread_vs_retail: { amount: 50, pct: 20 } });
  });
});
