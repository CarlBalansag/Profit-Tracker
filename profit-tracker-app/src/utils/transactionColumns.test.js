import { describe, expect, it } from 'vitest';
import {
  ALL_COLUMNS, DEFAULT_COLS, COLS_MIGRATED_KEY, ORDER_KEY, VISIBLE_KEY,
  loadColumnOrder, loadVisibleCols, mergeColumnOrder, rowTrackingNumbers,
} from './transactionColumns';

const store = (values) => ({ getItem: (key) => (key in values ? values[key] : null) });

describe('saved visible columns', () => {
  it('starts with the defaults, every new column off', () => {
    const cols = loadVisibleCols(store({}));
    expect(cols).toEqual(DEFAULT_COLS);
    for (const key of ['account', 'orderNumber', 'buyer', 'paid', 'notes', 'unitCost']) expect(cols[key]).toBe(false);
    expect(cols.product).toBe(true);
  });

  it('keeps an older saved choice and adds the new columns switched off', () => {
    const saved = { date: true, product: true, vendor: false, platform: true, qty: true, cost: true, sale: true, profit: true, status: true };
    const cols = loadVisibleCols(store({ [VISIBLE_KEY]: JSON.stringify(saved), [COLS_MIGRATED_KEY]: '1' }));
    expect(cols.vendor).toBe(false);
    expect(cols.platform).toBe(true);
    expect(cols.account).toBe(false);
    expect(Object.keys(cols).sort()).toEqual(ALL_COLUMNS.map(c => c.key).sort());
  });

  it('treats the old saved all-on set as nobody choosing', () => {
    const allOn = Object.fromEntries(['date', 'product', 'vendor', 'platform', 'qty', 'cost', 'sale', 'commission', 'profit', 'cashback', 'payment', 'status', 'retail', 'tax', 'shipping', 'category', 'tracking'].map(k => [k, true]));
    expect(loadVisibleCols(store({ [VISIBLE_KEY]: JSON.stringify(allOn) }))).toEqual(DEFAULT_COLS);
  });

  it('falls back to the defaults on a broken saved value', () => {
    expect(loadVisibleCols(store({ [VISIBLE_KEY]: '{oops' }))).toEqual(DEFAULT_COLS);
    expect(loadVisibleCols(store({ [VISIBLE_KEY]: '[1,2]' }))).toEqual(DEFAULT_COLS);
  });
});

describe('saved column order', () => {
  it('is the full list when nothing is saved', () => {
    expect(loadColumnOrder(store({}))).toEqual(ALL_COLUMNS.map(c => c.key));
  });

  it("keeps a saved order and puts columns it didn't know after their neighbour", () => {
    const saved = ['product', 'date', 'vendor', 'platform', 'qty', 'cost', 'sale', 'commission', 'profit', 'cashback', 'payment', 'status', 'retail', 'tax', 'shipping', 'category', 'tracking'];
    const order = mergeColumnOrder(saved);
    expect(order.slice(0, 2)).toEqual(['product', 'date']);
    expect(order.indexOf('account')).toBe(order.indexOf('vendor') + 1);
    expect(order.indexOf('orderNumber')).toBe(order.indexOf('account') + 1);
    expect(order.indexOf('notes')).toBe(order.indexOf('tracking') + 1);
    expect([...order].sort()).toEqual(ALL_COLUMNS.map(c => c.key).sort());
  });

  it('drops unknown and repeated keys', () => {
    const order = loadColumnOrder(store({ [ORDER_KEY]: JSON.stringify(['gone', 'date', 'date', 'product']) }));
    expect(order).not.toContain('gone');
    expect(order.filter(k => k === 'date')).toHaveLength(1);
    expect(order).toHaveLength(ALL_COLUMNS.length);
  });
});

describe('row tracking', () => {
  it('is the inbound number on a buy and the outbound numbers on a sale', () => {
    expect(rowTrackingNumbers({ isSale: false, tracking_number: 'IN1', saleTracking: 'OUT1' })).toEqual(['IN1']);
    expect(rowTrackingNumbers({ isSale: true, tracking_number: 'IN1', saleTracking: 'OUT1', extraSaleTracking: ['OUT2'] })).toEqual(['OUT1', 'OUT2']);
    expect(rowTrackingNumbers({ isSale: true, tracking_number: 'IN1' })).toEqual([]);
  });
});
