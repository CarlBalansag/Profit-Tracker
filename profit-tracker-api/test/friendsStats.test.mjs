// The 30-day window and the sums behind the Friends screens. Pure functions:
// rows in, numbers out, no database.
import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const stats = require('../services/friendsStats');
const { decimal } = require('../services/decimalFinance');

const D = (n) => decimal(n);
let seq = 0;
const buy = ({ owner = 'a', product = 'PS5 Pro', units = 1, each = 100, store = 'Walmart', date = '2026-12-20', logged = null } = {}) => ({
  owner_id: owner,
  id: `b${++seq}`,
  product_name: product,
  units,
  total: D(each).times(units),
  store,
  date,
  logged_at: new Date(logged || `${date}T12:00:00Z`),
});
const sale = ({ owner = 'a', product = 'PS5 Pro', units = 1, each = 100, where = 'eBay', date = '2026-12-21', at = null, profit = 0, cost = null } = {}) => ({
  owner_id: owner,
  id: `s${++seq}`,
  product_name: product,
  units,
  unit_price: D(each),
  total: D(each).times(units),
  where,
  date,
  at: new Date(at || `${date}T12:00:00Z`),
  profit: D(profit),
  cost: D(cost == null ? D(each).times(units).minus(profit) : cost),
});
const ALL = Object.freeze({ buys: true, sales: true, profit: true });
const NOW = new Date('2026-12-22T15:00:00Z');

describe('friendsStats', () => {
  it('windowFor covers today and the 29 days before', () => {
    const win = stats.windowFor(null, NOW);
    expect(win.today).toBe('2026-12-22');
    expect(win.from).toBe('2026-11-23');
    expect(win.from7).toBe('2026-12-16');
    expect(win.to).toBe('2026-12-22');
    expect(win.days).toHaveLength(30);
    expect(win.days[0]).toBe('2026-11-23');
    expect(win.days[29]).toBe('2026-12-22');
    expect(win.start.toISOString()).toBe('2026-11-23T00:00:00.000Z');
    expect(win.end.toISOString()).toBe('2026-12-23T00:00:00.000Z');
  });

  it('windowFor takes the viewer’s day only within a day of the server', () => {
    expect(stats.windowFor('2026-12-21', NOW).today).toBe('2026-12-21');
    expect(stats.windowFor('2026-12-23', NOW).today).toBe('2026-12-23');
    expect(stats.windowFor('2026-12-23', NOW).end.toISOString()).toBe('2026-12-24T00:00:00.000Z');
    for (const bad of ['2026-12-24', '2026-12-20', '2026-02-30', 'soon']) {
      expect(stats.windowFor(bad, NOW).today).toBe('2026-12-22');
    }
  });

  it('productKey ignores case and extra spaces', () => {
    expect(stats.productKey('  PS5   Pro ')).toBe('ps5 pro');
    expect(stats.productKey(null)).toBe('');
  });

  it('summarize adds up buys and sales, with nulls for what isn’t shared', () => {
    const buys = [buy({ units: 2, each: 40 }), buy({ units: 1, each: 100 })];
    const sales = [sale({ units: 1, each: 70, profit: 30, cost: 40 }), sale({ units: 2, each: 100, profit: -20, cost: 220 })];
    expect(stats.summarize(buys, sales, ALL)).toEqual({ units_bought: 3, spent: 180, units_sold: 3, sales: 270, profit: 10, roi: 3.8 });
    expect(stats.summarize(buys, sales, { buys: false, sales: true, profit: false }))
      .toEqual({ units_bought: null, spent: null, units_sold: 3, sales: 270, profit: null, roi: null });
    expect(stats.summarize(buys, [], ALL).roi).toBe(0);
  });

  it('latestOf, mostBought and lastActive', () => {
    const buys = [
      buy({ product: 'PS5 Pro', units: 3, store: 'Walmart', date: '2026-12-20' }),
      buy({ product: 'Switch', units: 1, store: 'Target', date: '2026-12-21' }),
    ];
    const sales = [sale({ product: 'PS5 Pro', date: '2026-12-22', at: '2026-12-22T09:00:00Z' })];
    expect(stats.latestOf(buys, sales)).toEqual({ kind: 'sale', product_name: 'PS5 Pro', date: '2026-12-22' });
    expect(stats.latestOf(buys, [])).toEqual({ kind: 'buy', product_name: 'Switch', date: '2026-12-21' });
    expect(stats.mostBought(buys)).toEqual({ product_name: 'PS5 Pro', units: 3, store: 'Walmart' });
    expect(stats.lastActive(buys, sales)).toBe('2026-12-22T09:00:00.000Z');
    expect(stats.latestOf([], [])).toBeNull();
    expect(stats.mostBought([])).toBeNull();
    expect(stats.lastActive([], [])).toBeNull();
  });

  it('dailySeries puts each day’s numbers on its day', () => {
    const days = ['2026-12-20', '2026-12-21', '2026-12-22'];
    const buys = [buy({ units: 1, each: 90, date: '2026-12-21' })];
    const sales = [sale({ units: 1, each: 120, profit: 25, date: '2026-12-22' })];
    expect(stats.dailySeries(days, buys, sales, ALL)).toEqual([
      { date: '2026-12-20', spent: 0, sales: 0, profit: 0 },
      { date: '2026-12-21', spent: 90, sales: 0, profit: 0 },
      { date: '2026-12-22', spent: 0, sales: 120, profit: 25 },
    ]);
    const noProfit = stats.dailySeries(days, buys, sales, { buys: true, sales: true, profit: false });
    expect(noProfit.map((d) => d.profit)).toEqual([null, null, null]);
    expect(noProfit[2].sales).toBe(120);
  });

  it('placeTotals keeps the top five and folds the rest into Other', () => {
    const rows = [['A', 70], ['B', 60], ['C', 50], ['D', 40], ['E', 30], ['F', 20], ['G', 10], ['A', 5]]
      .map(([name, value]) => ({ name, value: D(value) }));
    const out = stats.placeTotals(rows);
    expect(out).toHaveLength(6);
    expect(out[0]).toEqual({ name: 'A', value: 75 });
    expect(out[5]).toEqual({ name: 'Other', value: 30 });
    const five = stats.placeTotals(rows.slice(0, 5).concat({ name: '', value: D(1) }), 6);
    expect(five.map((r) => r.name)).toEqual(['A', 'B', 'C', 'D', 'E', 'Unknown']);
  });

  it('topProducts groups spellings and sorts by profit only when profit is shared', () => {
    const buys = [
      buy({ product: 'PS5 Pro', units: 2, each: 450 }),
      buy({ product: 'ps5  pro', units: 1, each: 420 }),
      buy({ product: 'Switch', units: 5, each: 300 }),
    ];
    const sales = [
      sale({ product: 'PS5 Pro', units: 1, each: 560, profit: 110 }),
      sale({ product: 'Switch', units: 1, each: 320, profit: 10 }),
    ];
    const shared = stats.topProducts(buys, sales, ALL);
    expect(shared.sort).toBe('profit');
    expect(shared.rows[0]).toMatchObject({ product_name: 'PS5 Pro', units_bought: 3, avg_paid: 440, units_sold: 1, avg_sold: 560, profit: 110 });
    const hidden = stats.topProducts(buys, sales, { buys: true, sales: true, profit: false });
    expect(hidden.sort).toBe('units');
    expect(hidden.rows[0].product_name).toBe('Switch');
    expect(hidden.rows.every((r) => r.profit === null)).toBe(true);
    const salesOnly = stats.topProducts([], sales, { buys: false, sales: true, profit: false });
    expect(salesOnly.rows.every((r) => r.units_bought === null && r.avg_paid === null)).toBe(true);
  });

  it('bestFlips keeps each sale apart by its id, even same product, day and price', () => {
    const twins = [sale({ each: 150, profit: 50, cost: 100 }), sale({ each: 150, profit: 50, cost: 100 })];
    const flips = stats.bestFlips(twins);
    expect(flips.map((f) => f.id)).toEqual(twins.map((t) => t.id));
  });

  it('bestFlips ranks single sales by ROI and skips free stock', () => {
    const sales = [20, 50, 10, 80].map((pct) => sale({ each: 100 + pct, profit: pct, cost: 100 }))
      .concat(sale({ each: 50, profit: 50, cost: 0 }));
    const flips = stats.bestFlips(sales);
    expect(flips.map((f) => f.roi)).toEqual([80, 50, 20]);
    expect(flips[0]).toMatchObject({ product_name: 'PS5 Pro', quantity: 1, unit_price: 180, where: 'eBay', profit: 80 });
  });

  it('bothBought compares average prices on shared products', () => {
    const mine = [buy({ product: 'PS5 Pro', units: 1, each: 430 })];
    const theirs = [buy({ product: 'ps5 pro', units: 2, each: 450 }), buy({ product: 'Switch', units: 1, each: 300 })];
    expect(stats.bothBought(mine, theirs)).toEqual([{ product_name: 'ps5 pro', you_paid: 430, they_paid: 450 }]);
    expect(stats.bothBought([], theirs)).toEqual([]);
  });

  it('buyingItems shows each friend’s side, hiding what they don’t share', () => {
    const people = [
      { owner_id: 'm', handle: 'maya', display_name: 'Maya', shares: ALL },
      { owner_id: 'j', handle: 'jordan', display_name: 'Jordan', shares: ALL },
      { owner_id: 's', handle: 'sam', display_name: 'Sam', shares: { buys: false, sales: true, profit: false } },
      { owner_id: 'd', handle: 'dev', display_name: 'Dev', shares: ALL },
    ];
    const buys = [
      buy({ owner: 'm', units: 2, each: 450 }),
      buy({ owner: 'm', units: 1, each: 470 }),
      buy({ owner: 'j', units: 1, each: 440 }),
      buy({ owner: 'j', units: 9, each: 300, date: '2026-11-01' }),
      buy({ owner: 'd', product: 'Switch', units: 3, each: 300 }),
    ];
    const sales = [
      sale({ owner: 'm', units: 1, each: 560, profit: 100 }),
      sale({ owner: 's', units: 1, each: 580, profit: 90 }),
    ];
    const items = stats.buyingItems(people, buys, sales, '2026-11-23');
    expect(items.map((i) => i.product_name)).toEqual(['PS5 Pro', 'Switch']);
    expect(items[0]).toMatchObject({ buyers: 2, units_bought: 4, avg_paid: 452.5, avg_sold: 570, spread: 117.5 });
    const maya = items[0].people.find((p) => p.handle === 'maya');
    expect(maya.bought).toEqual({ units: 3, avg_each: 456.67, total: 1370, mixed_prices: true });
    expect(maya.sold).toEqual({ units: 1, avg_each: 560, total: 560, mixed_prices: false });
    expect(maya.profit).toBe(100);
    const sam = items[0].people.find((p) => p.handle === 'sam');
    expect(sam.bought).toBeNull();
    expect(sam.sold.units).toBe(1);
    expect(sam.profit).toBeNull();
    const jordan = items[0].people.find((p) => p.handle === 'jordan');
    expect(jordan.sold).toEqual({ units: 0, avg_each: null, total: 0, mixed_prices: false });
    expect(jordan.profit).toBeNull();
    expect(items[0].people.map((p) => p.handle)).toEqual(['maya', 'jordan', 'sam']);
    expect(items[1]).toMatchObject({ product_name: 'Switch', avg_sold: null, spread: null });
  });

  it('trendLines keeps the eight best and names the rest', () => {
    const days = ['2026-12-21', '2026-12-22'];
    const people = Array.from({ length: 10 }, (_, i) => ({
      owner_id: `p${i}`, handle: `h${i}`, display_name: `Person ${i}`, color: (i % 8) + 1,
      shares: i === 9 ? { buys: true, sales: true, profit: false } : ALL,
    }));
    const sales = people.map((p, i) => sale({ owner: p.owner_id, profit: (i + 1) * 10, date: '2026-12-22' }));
    const out = stats.trendLines(people, sales, days);
    expect(out.lines).toHaveLength(8);
    expect(out.lines[0]).toMatchObject({ handle: 'h8', daily: [0, 90] });
    expect(out.left_out).toEqual([{ handle: 'h0', display_name: 'Person 0' }]);
    expect(out.lines.some((l) => l.handle === 'h9')).toBe(false);
  });

  it('colours follow name order and never repeat on the trend', () => {
    const names = ['Ava', 'Ben', 'Cal', 'Dee', 'Eli', 'Fay', 'Gus', 'Hal', 'Ivy'];
    const people = names.map((n, i) => ({ owner_id: `p${i}`, handle: n.toLowerCase(), display_name: n, shares: ALL }));
    const colors = stats.colorsFor(people.slice().reverse());
    expect(colors.get('p0')).toBe(1);
    expect(colors.get('p7')).toBe(8);
    expect(colors.get('p8')).toBe(1);
    const coloured = people.map((p) => ({ ...p, color: colors.get(p.owner_id) }));
    // Ivy (colour 1) earns the most; Ava (also colour 1) less, so Ava moves to a free colour.
    const sales = [sale({ owner: 'p8', profit: 500, date: '2026-12-22' }), sale({ owner: 'p0', profit: 100, date: '2026-12-22' })];
    const out = stats.trendLines(coloured.filter((p) => ['p0', 'p8', 'p1'].includes(p.owner_id)), sales, ['2026-12-22']);
    const byHandle = Object.fromEntries(out.lines.map((l) => [l.handle, l.color]));
    expect(byHandle.ivy).toBe(1);
    expect(byHandle.ben).toBe(2);
    expect(byHandle.ava).toBe(3);
  });

  it('rankRows sorts by profit, then name', () => {
    const rows = [{ display_name: 'Bo', profit: 5 }, { display_name: 'Al', profit: 5 }, { display_name: 'Cy', profit: 9 }];
    expect(stats.rankRows(rows).map((r) => r.display_name)).toEqual(['Cy', 'Al', 'Bo']);
  });
});
