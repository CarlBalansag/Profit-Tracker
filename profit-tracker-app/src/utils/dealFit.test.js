import { describe, expect, it } from 'vitest';
import { rankDeals } from './dealFit';

const deals = [
  { id: '1', name: 'Echo Show 8', retail: 34.99, items: [{ id: 'i1', name: 'Echo Show 8 Charcoal' }] },
  { id: '2', name: 'Echo Spot', retail: 33.0, items: [] },
  { id: '3', name: 'Fire TV Cube', retail: 79.99, items: [] },
];

describe('rankDeals', () => {
  it('lists an exact and a close fit first, and leaves out a price that does not fit', () => {
    const rows = rankDeals(deals, { total: 349.9, qty: 10, query: '' });
    expect(rows.map((r) => [r.deal.id, r.fit])).toEqual([['1', 'exact'], ['2', 'close']]);
    expect(rows[0].unit).toBeCloseTo(34.99, 2);
  });

  it('with a query lists every name match, fits first', () => {
    const rows = rankDeals(deals, { total: 349.9, qty: 10, query: 'ech' });
    expect(rows.map((r) => r.deal.id)).toEqual(['1', '2']);
    const none = rankDeals(deals, { total: 12, qty: 10, query: 'ech' });
    expect(none.map((r) => r.deal.name)).toEqual(['Echo Show 8', 'Echo Spot']);
    expect(none.every((r) => r.fit === null)).toBe(true);
  });

  it('matches every typed word, case-insensitively, on deal or item names', () => {
    expect(rankDeals(deals, { total: null, qty: null, query: 'SHOW char' }).map((r) => r.item?.id)).toEqual(['i1']);
    expect(rankDeals(deals, { total: null, qty: null, query: 'echo cube' })).toEqual([]);
  });

  it('has no fits without a quantity, query only', () => {
    expect(rankDeals(deals, { total: 349.9, qty: null, query: '' })).toEqual([]);
    const rows = rankDeals(deals, { total: 349.9, qty: null, query: 'fire' });
    expect(rows).toHaveLength(1);
    expect(rows[0].fit).toBeNull();
    expect(rows[0].unit).toBeNull();
  });

  it('caps an empty query at 8 and a query at 20', () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ id: `d${i}`, name: `Echo ${i}`, retail: 10, items: [] }));
    expect(rankDeals(many, { total: 100, qty: 10, query: '' })).toHaveLength(8);
    expect(rankDeals(many, { total: 100, qty: 10, query: 'echo' })).toHaveLength(20);
  });
});
