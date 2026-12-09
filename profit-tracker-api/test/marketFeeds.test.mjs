import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const harness = require('../../qa/harness.cjs');
const { parseJsonBoard, parseEmbeddedBoard, groupKeyFromHost } = require('../services/marketFeeds/parse.js');
const market = require('../services/marketFeeds/index.js');

// Made-up boards in each board's shape (no real data).
const jsonBoard = {
  updated: 1796851009000,
  deals: {
    'model:MX123LL/A,upc:012345678905': [
      { title: 'Sample Earbuds Pro 3', retailPrice: 149, groupPrice: 160, isAvailable: true, source: 'sellerspeed:points4days.com', url: 'https://www.points4days.com/deal/1', productList: [{ name: 'Sample Earbuds Pro 3 White', image: 'https://img.example/1.jpg' }] },
      { title: 'Sample Earbuds Pro 3', retailPrice: 149, groupPrice: 158.5, isAvailable: true, source: 'sellerspeed:portal.examplegroup.com', url: 'https://portal.examplegroup.com/d' },
      { title: 'bad row', groupPrice: 'n/a', source: 'sellerspeed:x.com' },
    ],
    'upc:099999999999': [
      { title: 'Sample Console Slim', retailPrice: 499, groupPrice: 505, isAvailable: false, source: 'sellerspeed:www.bfmr.com', url: 'javascript:alert(1)' },
    ],
  },
};

function flightPage(payload) {
  const flight = `0:["$","div",null,${JSON.stringify(payload)}]`;
  return `<html><body><script>self.__next_f.push([1,${JSON.stringify(flight)}])</script></body></html>`;
}
const embeddedBoard = {
  board: {
    meta: { updated: 1796850227421.758 },
    deals: [
      { id: 'd1', title: 'Sample Earbuds Pro 3 {white}', upc: '012345678905', model: null, retailPrice: 149, offers: [
        { group: 'points4days', price: 161, available: true, url: '/go/v1.x', expiresAt: '2026-12-25T04:59:59Z', capacity: { pct: 45.6, full: false, total: 4000, committed: 1824 } },
        { group: 'cashoutkings', price: 155, available: true, url: '/go/v1.y', expiresAt: null, capacity: null },
      ] },
      { id: 'd2', title: 'Sample Speaker', upc: null, model: null, retailPrice: 50, offers: [] },
    ],
  },
  status: { groups: [{ slug: 'points4days', name: 'Points 4 Days' }, { slug: 'cashoutkings', name: 'Cashout Kings' }] },
};

describe('board parsers', () => {
  it('reads the JSON board, skipping bad offers and unsafe links', () => {
    const board = parseJsonBoard(JSON.stringify(jsonBoard));
    expect(board.updatedAt).toBe('2026-12-09T21:16:49.000Z');
    expect(board.products).toHaveLength(2);
    const [earbuds, consoleItem] = board.products;
    expect(earbuds).toMatchObject({ upc: '012345678905', model: 'MX123LL/A', retail: 149, image: 'https://img.example/1.jpg' });
    expect(earbuds.offers.map((o) => [o.group, o.payout])).toEqual([['points4days', 160], ['examplegroup', 158.5]]);
    expect(earbuds.names).toContain('Sample Earbuds Pro 3 White');
    expect(consoleItem.offers[0]).toMatchObject({ group: 'bfmr', available: false, url: null });
  });

  it('reads the board embedded in a page, keeping no redirect links', () => {
    const board = parseEmbeddedBoard(flightPage(embeddedBoard));
    expect(board.groupNames).toEqual({ points4days: 'Points 4 Days', cashoutkings: 'Cashout Kings' });
    expect(board.products).toHaveLength(1);
    expect(board.products[0].title).toBe('Sample Earbuds Pro 3 {white}');
    expect(board.products[0].offers[0]).toMatchObject({ group: 'points4days', payout: 161, url: null, expiresAt: '2026-12-25T04:59:59.000Z', capacity: { pct: 45.6, total: 4000, committed: 1824, full: false } });
  });

  it('fails clearly when a board changes format', () => {
    expect(() => parseJsonBoard('{"nope":1}')).toThrow(/unexpected format/);
    expect(() => parseEmbeddedBoard('<html>no data</html>')).toThrow(/unexpected format/);
  });

  it('turns group hosts into shared keys', () => {
    expect(groupKeyFromHost('sellerspeed:portal.miamibuyinggroup.com')).toBe('miamibuyinggroup');
    expect(groupKeyFromHost('www.bfmr.com')).toBe('bfmr');
  });
});

describe('merging boards', () => {
  it('merges the same UPC into one product, one offer per group', () => {
    const merged = market.mergeBoards([parseJsonBoard(jsonBoard), parseEmbeddedBoard(flightPage(embeddedBoard))]);
    const earbuds = merged.products.find((p) => p.upc === '012345678905');
    expect(earbuds.offers.map((o) => [o.group, o.payout])).toEqual([['points4days', 161], ['examplegroup', 158.5], ['cashoutkings', 155]]);
    // Higher payout kept, the JSON board's group link filled in.
    expect(earbuds.offers[0]).toMatchObject({ url: 'https://www.points4days.com/deal/1', expiresAt: '2026-12-25T04:59:59.000Z' });
    expect(merged.groupNames.points4days).toBe('Points 4 Days');
  });
});

describe('reading boards', () => {
  beforeEach(() => market._resetCache());

  const okFetch = (body) => vi.fn(async () => ({ ok: true, status: 200, text: async () => body }));

  it('reads a board once per 30 minutes, with a plain client name', async () => {
    const feed = market.FEEDS[0];
    const fetchImpl = okFetch(JSON.stringify(jsonBoard));
    const now = Date.now();
    const first = await market.readFeed(feed, { fetchImpl, now });
    await market.readFeed(feed, { fetchImpl, now: now + 29 * 60 * 1000 });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0][1].headers['User-Agent']).toMatch(/^ProfitTracker\//);
    expect(first.data.products).toHaveLength(2);
    await market.readFeed(feed, { fetchImpl, now: now + 31 * 60 * 1000 });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('shares one read between requests made at the same time', async () => {
    const fetchImpl = okFetch(JSON.stringify(jsonBoard));
    await Promise.all([market.readFeed(market.FEEDS[0], { fetchImpl }), market.readFeed(market.FEEDS[0], { fetchImpl })]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('keeps the last good copy when a read fails, and waits before retrying', async () => {
    const feed = market.FEEDS[0];
    const now = Date.now();
    await market.readFeed(feed, { fetchImpl: okFetch(JSON.stringify(jsonBoard)), now });
    const failing = vi.fn(async () => ({ ok: false, status: 503, text: async () => '' }));
    const after = await market.readFeed(feed, { fetchImpl: failing, now: now + 31 * 60 * 1000 });
    expect(after.error).toMatch(/503/);
    expect(after.data.products).toHaveLength(2);
    await market.readFeed(feed, { fetchImpl: failing, now: now + 33 * 60 * 1000 });
    expect(failing).toHaveBeenCalledTimes(1);
  });
});

describe('GET /api/cashouts/market/stock', () => {
  let server;
  let baseUrl;
  const realFetch = globalThis.fetch;
  beforeAll(async () => {
    server = harness.app().listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
    globalThis.fetch = async (url, init) => {
      if (String(url).endsWith('/deals.json')) return { ok: true, status: 200, text: async () => JSON.stringify(jsonBoard) };
      if (/^https:\/\/deals\./.test(String(url))) return { ok: true, status: 200, text: async () => flightPage(embeddedBoard) };
      return realFetch(url, init);
    };
  });
  afterAll(() => { globalThis.fetch = realFetch; server.close(); });
  beforeEach(() => { harness.reset(); market._resetCache(); });

  it('matches the signed-in user\'s stock to other groups\' offers', async () => {
    harness.db.inventory.push(
      { ...harness.db.inventory[0], id: 'inv-earbuds-1', product_name: 'Sample Earbuds Pro 3', qty_on_hand: 2 },
      { ...harness.db.inventory[0], id: 'inv-earbuds-2', product_name: 'Sample Earbuds Pro 3', qty_on_hand: 1 },
      { ...harness.db.inventory[0], id: 'inv-sold', product_name: 'Sample Console Slim', qty_on_hand: 0 },
      { ...harness.db.inventory[0], id: 'inv-other', user_id: harness.ids.other, product_name: 'Sample Console Slim', qty_on_hand: 4 },
    );
    harness.db.cashoutConnection.push({ id: 'conn-1', user_id: harness.ids.user, provider: 'p4d' });
    const res = await realFetch(`${baseUrl}/api/cashouts/market/stock`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.feeds.map((f) => [f.id, f.ok, f.products])).toEqual([['tbs', true, 2], ['resellflo', true, 1]]);
    // Only this user's items still in stock, each once.
    expect(body.items.map((i) => i.product_name)).toEqual(['Sample Earbuds Pro 3']);
    expect(body.items[0].matches[0]).toMatchObject({ upc: '012345678905', level: 'strong' });
    expect(body.connectedGroups).toEqual(['points4days']);
  });

  it('still answers when both boards fail', async () => {
    globalThis.fetch = async (url, init) => (/dapper|resellflo/.test(String(url)) ? { ok: false, status: 403, text: async () => '' } : realFetch(url, init));
    const res = await realFetch(`${baseUrl}/api/cashouts/market/stock`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.feeds.every((f) => !f.ok && /403/.test(f.error))).toBe(true);
    expect(body.items).toEqual([]);
  });
});
