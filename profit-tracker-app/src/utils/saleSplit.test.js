import { describe, expect, it } from 'vitest';
import { costWeights, lineTotalsFromEach, splitSaleAmounts, unitPricesFromTotal } from './saleSplit';

// An inventory batch costing `each` per unit (no tax, shipping or fees).
const item = (each, qty = 10) => ({ unit_purchase_cost: each, qty_purchased: qty, sales_tax: 0, shipping_cost_inbound: 0, fees: 0 });
const line = (each, quantity = 1, unit_price = '') => ({ item: item(each), quantity, unit_price });
const sumCents = (xs) => Math.round(xs.reduce((a, b) => a + b, 0) * 100);

describe('saleSplit', () => {
  it('shares one total out by what each item cost', () => {
    const lines = [line(100), line(300)];
    expect(costWeights(lines)).toEqual([100, 300]);
    expect(unitPricesFromTotal(500, lines)).toEqual({ unitPrices: [125, 375], lineTotals: [125, 375], total: 500 });
  });

  it('counts each line’s units, and splits by units when any item has no cost recorded', () => {
    expect(costWeights([line(50, 2), line(100, 1)])).toEqual([100, 100]);
    expect(costWeights([line(0, 2), line(0, 1)])).toEqual([2, 1]);
    // A $0-cost item would otherwise get none of the price.
    expect(costWeights([line(0, 1), line(300, 1)])).toEqual([1, 1]);
    expect(unitPricesFromTotal(250, [line(0, 1), line(300, 1)]).unitPrices).toEqual([125, 125]);
  });

  it('always adds back up to the total when a line has a single unit', () => {
    const lines = [line(10, 3), line(10, 1), line(7, 2)];
    for (const total of [100, 99.99, 0.07, 1234.56]) {
      const out = unitPricesFromTotal(total, lines);
      expect(out.total).toBe(total);
      expect(sumCents(out.lineTotals)).toBe(Math.round(total * 100));
      // Whole cents.
      out.unitPrices.forEach((u) => expect(Math.abs(u * 100 - Math.round(u * 100))).toBeLessThan(1e-6));
    }
  });

  it('says what it really adds to when every line has several units and cents are left over', () => {
    const out = unitPricesFromTotal(100, [line(10, 3), line(10, 3)]);
    expect(out.unitPrices).toEqual([16.67, 16.67]);
    expect(out.total).toBe(100.02);
  });

  it('a price for each item', () => {
    expect(lineTotalsFromEach([line(1, 2, '19.99'), line(1, 1, '5')])).toEqual([39.98, 5]);
  });

  it('shares fees, label and tax by each item’s share of the price, to the cent', () => {
    const parts = splitSaleAmounts([100, 200], { commission_fee: 10, sale_shipping: '0.01', sale_tax_collected: '' });
    expect(parts).toEqual([
      { commission_fee: 3.33, sale_shipping: 0, sale_tax_collected: 0 },
      { commission_fee: 6.67, sale_shipping: 0.01, sale_tax_collected: 0 },
    ]);
  });
});
