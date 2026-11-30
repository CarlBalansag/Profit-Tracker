import { describe, expect, it } from 'vitest';
import { purchaseSoldState, purchaseDisplayStatus, partlySoldText } from './purchaseSold';

const buy = (over = {}) => ({ qty_purchased: 3, qty_on_hand: 3, refunded_qty: 0, sales: [], ...over });
const sale = (quantity, over = {}) => ({ quantity, refunded_qty: 0, restored_qty: 0, status: 'SOLD', workflow_status: 'PAID', ...over });

describe('purchaseSoldState', () => {
  it('is null with no sales', () => {
    expect(purchaseSoldState(buy())).toBeNull();
    expect(purchaseDisplayStatus(buy(), 'PURCHASED')).toBe('PURCHASED');
    expect(partlySoldText(buy())).toBe('');
  });

  it('reads Sold once none are left, whatever the stored status', () => {
    const inv = buy({ qty_on_hand: 0, sales: [sale(2), sale(1)] });
    expect(purchaseSoldState(inv)).toEqual({ sold: 3, of: 3, soldOut: true });
    expect(purchaseDisplayStatus(inv, 'PURCHASED')).toBe('SOLD');
    expect(purchaseDisplayStatus(inv, 'On Hand')).toBe('SOLD');
    expect(partlySoldText(inv)).toBe('');
  });

  it('says "2 of 3 sold" for a partly sold purchase and keeps its status', () => {
    const inv = buy({ qty_on_hand: 1, sales: [sale(2)] });
    expect(partlySoldText(inv)).toBe('2 of 3 sold');
    expect(purchaseDisplayStatus(inv, 'On Hand')).toBe('On Hand');
  });

  it('leaves out cancelled sales and units put back in stock', () => {
    const cancelled = buy({ qty_on_hand: 3, sales: [sale(3, { workflow_status: 'CANCELLED', restored_qty: 3 })] });
    expect(purchaseSoldState(cancelled)).toBeNull();
    const returned = buy({ qty_on_hand: 2, sales: [sale(2, { restored_qty: 1 })] });
    expect(partlySoldText(returned)).toBe('1 of 3 sold');
  });

  it('is not Sold when every unit went back to the store', () => {
    const inv = buy({ qty_on_hand: 0, refunded_qty: 3 });
    expect(purchaseDisplayStatus(inv, 'PURCHASED')).toBe('PURCHASED');
  });

  it('counts against units kept after store returns', () => {
    const inv = buy({ qty_purchased: 6, refunded_qty: 1, qty_on_hand: 3, sales: [sale(2)] });
    expect(partlySoldText(inv)).toBe('2 of 5 sold');
  });
});

describe('purchase arrival status', () => {
  it('shows the arrival status, not the old status column', async () => {
    const { purchaseArrivalStatus, purchaseEditStatus, statusKey } = await import('./purchaseSold');
    const m18 = { status: 'PURCHASED', receiving_status: 'ON_HAND' };
    expect(purchaseArrivalStatus(m18)).toBe('ON_HAND');
    expect(purchaseEditStatus(m18)).toBe('On Hand');
    expect(purchaseEditStatus({ status: 'SHIPPED_IN', receiving_status: 'INBOUND' })).toBe('SHIPPED_IN');
    expect(purchaseArrivalStatus({ status: 'DELIVERED', receiving_status: null })).toBe('DELIVERED');
    expect(statusKey('On Hand')).toBe(statusKey('ON_HAND'));
    expect(statusKey('SHIPPED_IN')).toBe(statusKey('INBOUND'));
    expect(statusKey('Pre Order')).toBe(statusKey('PRE_ORDER'));
  });
});
