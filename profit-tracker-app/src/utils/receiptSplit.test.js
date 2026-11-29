import { describe, expect, it } from 'vitest';
import { splitByWeight, splitReceipt } from './receiptSplit';

const sum = (xs) => Math.round(xs.reduce((a, b) => a + b, 0) * 100) / 100;

describe('splitByWeight', () => {
  it('splits by price and always adds back up to the total', () => {
    expect(splitByWeight(8.25, [49.99, 49.99])).toEqual([4.13, 4.12]);
    expect(splitByWeight(10, [30, 70])).toEqual([3, 7]);
    const odd = splitByWeight(0.1, [1, 1, 1]);
    expect(sum(odd)).toBe(0.1);
    expect(odd).toEqual([0.04, 0.03, 0.03]);
    expect(sum(splitByWeight(17.37, [12.99, 3.5, 104.25, 0.01]))).toBe(17.37);
  });

  it('handles nothing to split, one item, and all-free items', () => {
    expect(splitByWeight(0, [10, 20])).toEqual([0, 0]);
    expect(splitByWeight('', [10, 20])).toEqual([0, 0]);
    expect(splitByWeight(5.55, [10])).toEqual([5.55]);
    expect(splitByWeight(3, [0, 0, 0])).toEqual([1, 1, 1]);
    expect(splitByWeight(3, [])).toEqual([]);
  });
});

describe('splitReceipt', () => {
  it('gives each item its share of tax, shipping, fees, gift card and cashback', () => {
    const lines = [
      { product_name: 'Speaker - Black', unit_purchase_cost: '60', qty_purchased: 1 },
      { product_name: 'Speaker - White', unit_purchase_cost: '20', qty_purchased: 2 },
    ];
    const rows = splitReceipt(lines, { sales_tax: '8.00', shipping_cost_inbound: '', fees: '1', gift_card_amount: '10', gift_card_cost: '9' }, 2);
    expect(rows.map((r) => r.sales_tax)).toEqual([4.8, 3.2]);
    expect(rows.map((r) => r.fees)).toEqual([0.6, 0.4]);
    expect(rows.map((r) => r.gift_card_amount)).toEqual([6, 4]);
    expect(rows.map((r) => r.gift_card_cost)).toEqual([5.4, 3.6]);
    expect(rows.map((r) => r.shipping_cost_inbound)).toEqual([0, 0]);
    expect(sum(rows.map((r) => r.cashback_earned))).toBe(2);
    expect(rows.map((r) => r.line_cost)).toEqual([59.4, 39.6]);
    expect(rows[1].product_name).toBe('Speaker - White');
  });

  it('leaves the gift card cost empty when it was not entered', () => {
    const rows = splitReceipt([{ unit_purchase_cost: 5, qty_purchased: 1 }, { unit_purchase_cost: 5, qty_purchased: 1 }],
      { sales_tax: 1, gift_card_amount: 4, gift_card_cost: '' });
    expect(rows.map((r) => r.gift_card_cost)).toEqual([null, null]);
    expect(rows.map((r) => r.cashback_earned)).toEqual([0, 0]);
  });
});
