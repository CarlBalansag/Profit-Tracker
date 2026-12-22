import { describe, expect, it } from 'vitest';
import { purchaseRow, saleRow } from './transactionRow';
import { buildSearchIndex, matchHint, matchRow, parseSearch } from './transactionSearch';

const sale = {
  id: 's1', quantity: 1, unit_price: 37.49, sale_date: '2026-12-10T12:00:00.000Z', status: 'SOLD',
  workflow_type: 'STANDARD_MARKETPLACE', platform_id: 'ebay', platform: { name: 'eBay', type: 'Marketplace' },
  buyer: { name: 'Jordan Lee' }, tracking_number: 'TBA0001', extra_tracking_numbers: ['TBA0002'],
  commission_fee: 0, sale_shipping: 0,
};
const inv = {
  id: 'p1', product_name: 'Pokémon 151 Booster Bundle', purchase_date: '2026-12-01T12:00:00.000Z',
  qty_purchased: 1, qty_on_hand: 0, unit_purchase_cost: 49.99, sales_tax: 0, shipping_cost_inbound: 0,
  vendor_id: 'bby', vendor: { name: 'Best Buy' }, payment_method_id: 'visa', payment_method: { name: 'Visa' },
  status: 'SOLD', order_number: 'BBY01-806512345', tracking_number: '1Z999AA10123456784',
  notes: 'Gift for Sam', refunded_amount: 0, refunded_qty: 0, sales: [sale],
};
const buy = purchaseRow(inv);
const sold = saleRow(inv, sale);

const hits = (row, query) => matchRow(buildSearchIndex(row), parseSearch(query));
const nothingShown = () => false;
const hint = (row, query, isShown = nothingShown) => matchHint(hits(row, query), isShown);

describe('transaction search', () => {
  it('matches the store on the purchase and its sale', () => {
    expect(hits(buy, 'best buy')).toBeTruthy();
    expect(hits(sold, 'best buy')).toBeTruthy();
  });

  it('every word must match somewhere, accents ignored', () => {
    expect(hits(buy, 'best buy pokemon')).toBeTruthy();
    expect(hits(buy, 'BEST buy Pokémon')).toBeTruthy();
    expect(hits(buy, 'best buy zelda')).toBeNull();
  });

  it('tracking matches however it is typed', () => {
    for (const row of [buy, sold]) {
      expect(hits(row, '1Z 999 AA1 0123 4567 84')).toBeTruthy();
      expect(hits(row, '1z999-aa1')).toBeTruthy();
    }
  });

  it("a sale's own tracking finds only the sale", () => {
    expect(hits(sold, 'tba0001')).toBeTruthy();
    expect(hits(sold, 'TBA0002')).toBeTruthy();
    expect(hits(buy, 'tba0001')).toBeNull();
    expect(hits(buy, 'TBA0002')).toBeNull();
  });

  it('finds the order #, buyer, notes, payment and status', () => {
    expect(hits(buy, 'bby01806512345')).toBeTruthy();
    expect(hits(sold, 'BBY01 806512345')).toBeTruthy();
    expect(hits(sold, 'jordan')).toBeTruthy();
    expect(hits(buy, 'jordan')).toBeNull();
    expect(hits(buy, 'gift for sam')).toBeTruthy();
    expect(hits(buy, 'visa')).toBeTruthy();
    expect(hits(sold, 'ebay')).toBeTruthy();
    expect(hits(sold, 'sold')).toBeTruthy();
  });

  it('amounts match exactly, and only with a . or $', () => {
    expect(hits(buy, '49.99')).toBeTruthy();
    expect(hits(buy, '$49.99')).toBeTruthy();
    expect(hits(buy, '49')).toBeNull();
    expect(hits(buy, '49.9')).toBeNull();
    expect(hits(sold, '37.49')).toBeTruthy();
    const pricey = purchaseRow({ ...inv, id: 'p2', unit_purchase_cost: 1299.99, sales: [] });
    expect(hits(pricey, '1,299.99')).toBeTruthy();
  });

  it('a losing sale is found by the size of its loss', () => {
    expect(sold.profit).toBeCloseTo(-12.5);
    expect(hits(sold, '12.50')).toBeTruthy();
    expect(hits(sold, '-12.50')).toBeTruthy();
  });

  it('blank and odd queries', () => {
    expect(parseSearch('')).toBeNull();
    expect(parseSearch('   ')).toBeNull();
    for (const query of ['-', '$', 'c++', '(white)', 'a*b', '[', '\\']) {
      expect(() => hits(buy, query)).not.toThrow();
    }
    expect(hits(purchaseRow({ ...inv, product_name: 'Fire TV (White) c++' }), '(white) c++')).toBeTruthy();
  });

  it('rows with missing data still build and match', () => {
    const bare = purchaseRow({
      id: 'p3', product_name: 'Mystery Box', purchase_date: '2026-12-01T12:00:00.000Z', qty_purchased: 1,
      qty_on_hand: 1, unit_purchase_cost: 10, sales_tax: 0, shipping_cost_inbound: 0, sales: [],
    });
    expect(() => buildSearchIndex(bare)).not.toThrow();
    expect(hits(bare, 'mystery')).toBeTruthy();
    const bareSale = saleRow({ ...inv, vendor: null, tracking_number: null, notes: null }, { id: 's9', quantity: 1, unit_price: 5, status: 'SOLD' });
    expect(() => buildSearchIndex(bareSale)).not.toThrow();
    expect(hits(bareSale, 'pokemon')).toBeTruthy();
  });

  it('says nothing when a visible field matched', () => {
    expect(hint(buy, 'best buy', (col) => col === 'vendor')).toBeNull();
  });

  it('names the hidden field that matched', () => {
    expect(hint(buy, '1z999')).toBe('Tracking 1Z999AA10123456784');
    expect(hint(sold, '1z999', (col) => col === 'tracking')).toBe('Purchase tracking 1Z999AA10123456784');
    expect(hint(sold, 'jordan tba0001')).toBe('Buyer Jordan Lee · Tracking TBA0001');
  });

  it('lists at most two fields and cuts long values', () => {
    expect(hint(sold, 'jordan tba0001 sam')).toBe('Buyer Jordan Lee · Tracking TBA0001');
    const note = 'Bought for the holiday bundle, return if the box arrives dented';
    const noted = purchaseRow({ ...inv, notes: note });
    expect(hint(noted, 'holiday')).toBe(`Notes ${note.slice(0, 39)}…`);
  });
});
