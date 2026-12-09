import { describe, expect, it } from 'vitest';
import { matchName, nameTokens, prepareCandidate, scoreMatch } from '../../../shared/stockMatch.mjs';
import { agoLabel, cashoutCandidates, dealState, hiddenKey, loadHidden, matchStockToDeals, matchStockToMarket, saveHidden, stockDealsSummary } from './stockDeals';

const cand = (names, ids = []) => prepareCandidate({ names, ids });

describe('shared stock matcher', () => {
  it('joins sizes to their unit and spells out short forms', () => {
    expect(nameTokens('Xbox Series S 512 GB')).toEqual(['xbox', 'series', 's', '512gb']);
    expect(nameTokens('PS5 Slim')).toEqual(['playstation', '5', 'slim']);
    expect(nameTokens('Laptop 15.6" FHD')).toEqual(['laptop', '15.6in', 'fhd']);
  });

  it('is sure when a model or UPC from the deal is in the item name', () => {
    expect(scoreMatch('IdeaPad Slim 3i 82XB00C2US', cand(['Lenovo laptop'], ['82XB00C2US']))).toMatchObject({ level: 'strong', how: 'id' });
    expect(scoreMatch('Earbuds MFHP4LL/A', cand(['Apple AirPods Pro 3 MFHP4LL/A']))).toMatchObject({ level: 'strong', how: 'model' });
  });

  it('matches by name, strongly when the item\'s words are all there', () => {
    expect(scoreMatch('AirPods Pro 3', cand(['Apple AirPods Pro 3']))).toMatchObject({ level: 'strong', how: 'name' });
    expect(scoreMatch('Nintendo Switch 2 Mario Kart Bundle', cand(['Nintendo Switch 2 + Mario Kart World Bundle']))?.level).toBe('strong');
  });

  it('does not match a different size, version or an accessory', () => {
    expect(scoreMatch('iPhone 16 256GB', cand(['Apple iPhone 16 128GB']))?.level).not.toBe('strong');
    expect(scoreMatch('AirPods Pro 3', cand(['Apple AirPods 4']))).toBeNull();
    expect(scoreMatch('PS5 Slim Disc', cand(['PlayStation 5 DualSense Wireless Controller']))?.level).not.toBe('strong');
    expect(scoreMatch('Echo Dot', cand(['Sony Headphones']))).toBeNull();
  });

  it('leaves out possible matches when a strong one exists', () => {
    const list = [
      { id: 'a', prepared: cand(['PlayStation 5 Disc Console Slim 1TB']) },
      { id: 'b', prepared: cand(['PlayStation 5 DualSense Controller']) },
    ];
    expect(matchName('PS5 Slim Disc', list).map((m) => m.candidate.id)).toEqual(['a']);
  });
});

const results = [{
  connection: { id: 'c1', provider: 'eb', displayName: 'EB' },
  deals: [
    { id: 'd1', name: 'Apple AirPods Pro 3', payout: 170, retail: 149, dealUrl: 'https://eb.example/d1', status: 'active', available: true, expiresAt: '2099-01-01T00:00:00Z', capacity: { pct: 40 },
      items: [{ id: 'i1', name: 'AirPods Pro 3', payout: 172, upcs: ['012345678905'] }] },
    { id: 'd2', name: 'Apple AirPods Pro 3 bundle', payout: 165, status: 'active', available: false, capacity: { full: true }, items: [] },
  ],
}, {
  connection: { id: 'c2', provider: 'p4d' },
  deals: [{ id: 'd3', name: 'Sony WH-1000XM5 Headphones', payout: 300, status: 'active', items: [{ id: 'i3', name: 'Sony WH-1000XM5 Headphones' }] }],
}];

const groups = [
  { product_name: 'AirPods Pro 3', totalQty: 3, totalCost: 450 },
  { product_name: 'Nothing Matches This', totalQty: 1, totalCost: 10 },
];

describe('My cash-outs rows', () => {
  it('lists each deal taking an item with profit against its cost, open deals first', () => {
    const rows = matchStockToDeals(groups, cashoutCandidates(results));
    expect(rows).toHaveLength(1);
    const [row] = rows;
    expect(row).toMatchObject({ name: 'AirPods Pro 3', qty: 3, unitCost: 150, best: 66 });
    expect(row.offers.map((o) => [o.id, o.state, o.payout, o.profit, o.totalProfit])).toEqual([
      ['c1:d1', 'Open', 172, 22, 66],
      ['c1:d2', 'Full', 165, 15, 45],
    ]);
    expect(row.offers[0]).toMatchObject({ cashout: 'EB', dealUrl: 'https://eb.example/d1', level: 'strong' });
  });

  it('adds ROI, the gap to retail, the best deal and a summary', () => {
    const rows = matchStockToDeals([{ ...groups[0], oldestDays: 12 }], cashoutCandidates(results));
    const [open, full] = rows[0].offers;
    expect(open).toMatchObject({ roi: 14.7, overRetail: 23, isBest: true });
    expect(full).toMatchObject({ roi: 10, overRetail: null, isBest: false });
    expect(rows[0]).toMatchObject({ totalCost: 450, daysHeld: 12, bestRoi: 14.7 });
    expect(stockDealsSummary(rows)).toEqual({ products: 1, units: 3, cost: 450, profit: 66, closedOnly: 0 });
  });

  it('names a cash-out without a display name by its provider', () => {
    expect(cashoutCandidates(results).find((c) => c.connectionId === 'c2').cashout).toBe('P4D');
  });

  it('hides a match the user said is not this product', () => {
    const rows = matchStockToDeals(groups, cashoutCandidates(results), new Set([hiddenKey('AirPods Pro 3', 'c1:d1')]));
    expect(rows[0].offers.map((o) => o.id)).toEqual(['c1:d2']);
    expect(rows[0].best).toBeNull();
  });

  it('describes deal states', () => {
    expect(dealState({ status: 'active', capacity: { full: true } })).toBe('Full');
    expect(dealState({ status: 'active', available: true, capacity: { locked: true } })).toBe('Locked');
    expect(dealState({ status: 'active', expiresAt: '2000-01-01T00:00:00Z' })).toBe('Closed');
  });
});

describe('Other cash-outs rows', () => {
  const data = {
    items: [{ product_name: 'AirPods Pro 3', matches: [{ id: '12345678905', title: 'Apple AirPods Pro 3', upc: '012345678905', retail: 149, level: 'strong',
      offers: [{ group: 'points4days', payout: 160, available: true }, { group: 'bfmr', payout: 152, available: false }] }] }],
    groupNames: { points4days: 'Points 4 Days' },
    connectedGroups: ['points4days'],
  };

  it('adds group names, the connected flag and profit per offer', () => {
    const [row] = matchStockToMarket(groups, data);
    expect(row.best).toBe(30);
    expect(row.products[0].offers.map((o) => [o.name, o.connected, o.profit, o.totalProfit])).toEqual([
      ['Points 4 Days', true, 10, 30],
      ['bfmr', false, 2, 6],
    ]);
  });

  it('drops a hidden product and items with no data', () => {
    expect(matchStockToMarket(groups, data, new Set([hiddenKey('AirPods Pro 3', '12345678905')]))).toEqual([]);
    expect(matchStockToMarket(groups, undefined)).toEqual([]);
  });
});

describe('helpers', () => {
  it('keeps hidden matches in storage and survives bad storage', () => {
    const store = new Map();
    const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
    saveHidden(new Set(['a::1']), storage);
    expect([...loadHidden(storage)]).toEqual(['a::1']);
    expect(loadHidden({ getItem: () => '{bad' }).size).toBe(0);
  });

  it('says how long ago', () => {
    const now = Date.parse('2026-12-09T12:00:00Z');
    expect(agoLabel('2026-12-09T11:48:00Z', now)).toBe('12 min ago');
    expect(agoLabel('2026-12-09T09:00:00Z', now)).toBe('3 h ago');
    expect(agoLabel(null, now)).toBeNull();
  });
});
