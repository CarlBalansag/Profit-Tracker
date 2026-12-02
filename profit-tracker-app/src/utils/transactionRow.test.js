import { describe, expect, it } from 'vitest';
import { findTransactionRow, purchaseRow, saleKind, saleRow, transactionRow } from './transactionRow';

const inv = {
  id: 'inv1', product_name: 'Echo Dot', purchase_date: '2026-11-20T12:00:00.000Z',
  qty_purchased: 4, qty_on_hand: 2, unit_purchase_cost: 20, sales_tax: 8, shipping_cost_inbound: 4,
  vendor_id: 'v1', vendor: { name: 'Store' }, payment_method_id: 'pm1', payment_method: { name: 'Visa' },
  status: 'ON_HAND', receiving_status: 'ON_HAND', order_number: 'A-1', refunded_amount: 0, refunded_qty: 0,
  sales: [
    { id: 's1', quantity: 1, unit_price: 40, sale_date: '2026-11-22T12:00:00.000Z', status: 'SOLD', workflow_type: 'CASHOUT', workflow_status: 'OUTBOUND', platform_id: 'p1', platform: { name: 'EB', type: 'Cashout' }, commission_fee: 0, sale_shipping: 0 },
    { id: 's2', quantity: 1, unit_price: 45, sale_date: '2026-11-23T12:00:00.000Z', status: 'SOLD', workflow_type: 'STANDARD_MARKETPLACE', platform: { name: 'Market', type: 'Marketplace' }, commission_fee: 3, sale_shipping: 2, sale_group_id: 'g1' },
  ],
};

describe('transaction rows', () => {
  it('builds the purchase row Transactions lists', () => {
    const row = purchaseRow(inv);
    expect(row).toMatchObject({
      id: 'inv1_unsold', rawId: 'inv1', saleId: null, isSale: false,
      product: 'Echo Dot', vendor: 'Store', qty: 4, payment: 'Visa', orderNumber: 'A-1', status: 'ON_HAND',
    });
    // Tax and inbound shipping are part of the cost.
    expect(row.cost).toBeCloseTo(92);
  });

  it('builds a sale row with its share of tax and shipping', () => {
    const row = saleRow(inv, inv.sales[1]);
    expect(row).toMatchObject({
      id: 's2', rawId: 'inv1', saleId: 's2', isSale: true, platform: 'Market',
      qty: 1, sale: 45, fees: 5, saleGroupId: 'g1', saleKind: 'marketplace',
    });
    expect(row.tax).toBeCloseTo(2);
    expect(row.shipping).toBeCloseTo(1);
  });

  it('tells cashout, local and marketplace sales apart', () => {
    expect(saleKind(inv.sales[0])).toBe('cashout');
    expect(saleKind({ workflow_type: 'DIRECT_LOCAL' })).toBe('local');
    expect(saleKind({ platform: { type: 'Cashout' } })).toBe('cashout');
    expect(saleKind({})).toBe('marketplace');
  });

  it('opens the exact sale asked for, or the purchase', () => {
    expect(transactionRow(inv, 's1')).toMatchObject({ saleId: 's1', isSale: true });
    expect(transactionRow(inv)).toMatchObject({ saleId: null, isSale: false });
    // A sale the purchase no longer has falls back to the purchase.
    expect(transactionRow(inv, 'gone')).toMatchObject({ rawId: 'inv1', isSale: false });
    expect(transactionRow(null, 's1')).toBeNull();
  });

  it('finds the row in the shared inventory list', () => {
    const other = { ...inv, id: 'inv2', product_name: 'Other', sales: [] };
    expect(findTransactionRow([other, inv], { inventoryId: 'inv1', saleId: 's2' })).toMatchObject({ rawId: 'inv1', saleId: 's2', product: 'Echo Dot' });
    expect(findTransactionRow([other], { inventoryId: 'inv1' })).toBeNull();
    expect(findTransactionRow(undefined, { inventoryId: 'inv1' })).toBeNull();
    expect(findTransactionRow([inv], {})).toBeNull();
  });
});

describe('a cancelled purchase on Transactions', () => {
  const bought = { id: 'c1', product_name: 'Cancelled thing', qty_purchased: 2, qty_on_hand: 0, unit_purchase_cost: 38.05, cashback_rate: 5, status: 'INBOUND', receiving_status: 'INBOUND', sales: [] };

  it('one you were not charged for shows as Cancelled and counts no cost or cashback', () => {
    const row = purchaseRow({ ...bought, cancelled_at: '2026-12-01T12:00:00Z', cancel_kind: 'not_charged' });
    expect(row.displayStatus).toBe('CANCELLED');
    expect(row.cost).toBe(0);
    expect(row.cashback).toBe(0);
  });

  it('one you were charged for shows as Cancelled and keeps its cost', () => {
    const row = purchaseRow({ ...bought, cancelled_at: '2026-12-01T12:00:00Z', cancel_kind: 'refunded' });
    expect(row.displayStatus).toBe('CANCELLED');
    expect(row.cost).toBeGreaterThan(0);
  });
});
