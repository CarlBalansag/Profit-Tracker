import { describe, expect, it } from 'vitest';
import { lineTotalsFromEach, splitSaleAmounts, takeFromBatches } from './saleSplit';

const batch = (id, onHand) => ({ id, qty_on_hand: onHand });

describe('saleSplit', () => {
  it('takes units from the oldest batches first, only the batches it needs', () => {
    const batches = [batch('old', 2), batch('mid', 4), batch('new', 6)];
    expect(takeFromBatches(batches, 1).map((r) => [r.item.id, r.quantity])).toEqual([['old', 1]]);
    expect(takeFromBatches(batches, 5).map((r) => [r.item.id, r.quantity])).toEqual([['old', 2], ['mid', 3]]);
    expect(takeFromBatches(batches, 12).map((r) => [r.item.id, r.quantity])).toEqual([['old', 2], ['mid', 4], ['new', 6]]);
    expect(takeFromBatches([batch('empty', 0), batch('b', 3)], 2).map((r) => r.item.id)).toEqual(['b']);
  });

  it('a price for each item', () => {
    expect(lineTotalsFromEach([{ quantity: 2, unit_price: '19.99' }, { quantity: 1, unit_price: '5' }])).toEqual([39.98, 5]);
  });

  it('shares fees, label and tax by each item’s share of the price, to the cent', () => {
    const parts = splitSaleAmounts([100, 200], { commission_fee: 10, sale_shipping: '0.01', sale_tax_collected: '' });
    expect(parts).toEqual([
      { commission_fee: 3.33, sale_shipping: 0, sale_tax_collected: 0 },
      { commission_fee: 6.67, sale_shipping: 0.01, sale_tax_collected: 0 },
    ]);
  });
});
