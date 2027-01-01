import { describe, expect, it } from 'vitest';
import { actionForStatus, expectedAmount, fieldsForAction, needsPayment, opensDialog, quickStatusOptions } from './statusActions';
import { correctableSaleStatuses } from './statusWorkflow';

// The server refuses reopening a sale whose units a cancel/void/return already
// put back (statusTransitions.reopensRestoredSale), so neither status picker
// offers a status that would be refused.
describe('sale status options after units were restored', () => {
  const restored = { workflow_type: 'STANDARD_MARKETPLACE', workflow_status: 'CANCELLED', restored_qty: 2 };
  const statusField = (record) => fieldsForAction('correct_status', 'sale', record)[0];

  // Every unit back in stock: nothing that counts is allowed, and Cancelled,
  // Returned and Disputed only come from their own actions.
  it('offers nothing once every unit is back', () => {
    expect(quickStatusOptions('sale', { ...restored, quantity: 2 })).toEqual([]);
    expect(statusField({ ...restored, quantity: 2 }).options).toEqual([]);
  });

  it('keeps the full list when nothing was restored, or the buyer kept some', () => {
    const full = correctableSaleStatuses('STANDARD_MARKETPLACE');
    expect(quickStatusOptions('sale', { ...restored, restored_qty: 0 })).toEqual(full);
    expect(quickStatusOptions('sale', { ...restored, quantity: 3 })).toEqual(full);
    // The correction form leaves out the three action statuses.
    expect(statusField({ workflow_type: 'STANDARD_MARKETPLACE', workflow_status: 'PAID' }).options)
      .toEqual(full.filter((s) => !['CANCELLED', 'RETURNED', 'DISPUTED'].includes(s)));
  });
});

describe('Paid needs the payment', () => {
  const waiting = { workflow_status: 'WAITING_FOR_PAYMENT', unit_price: 50, quantity: 2, commission_fee: 5, sale_shipping: 0, allowed_actions: [{ action: 'correct_status' }] };

  it('asks for it on an unpaid sale, and never on a purchase or an already paid sale', () => {
    expect(needsPayment('sale', waiting, 'PAID')).toBe(true);
    expect(needsPayment('sale', waiting, 'COMPLETED')).toBe(true);
    expect(needsPayment('sale', { ...waiting, paid_at: '2026-12-01' }, 'PAID')).toBe(true); // date, no amount
    expect(needsPayment('sale', { ...waiting, paid_at: '2026-12-01', paid_amount: 0 }, 'PAID')).toBe(false);
    expect(needsPayment('sale', { workflow_status: 'PAID' }, 'PAID')).toBe(false);
    expect(needsPayment('inventory', waiting, 'PAID')).toBe(false);
    expect(opensDialog('sale', waiting, 'SCANNED_IN')).toBe(false);
    expect(opensDialog('sale', waiting, 'RETURNED')).toBe(true);
  });

  it('opens the payment form, or says why it can’t', () => {
    expect(actionForStatus('sale', waiting, 'PAID')).toMatchObject({ payment: true });
    expect(actionForStatus('sale', { ...waiting, allowed_actions: [] }, 'PAID').unavailable).toMatch(/can't be marked paid/);
    expect(actionForStatus('sale', waiting, 'SCANNED_IN')).toBeNull();
  });

  it('starts the amount at the expected payout, and leaves it empty when there is none', () => {
    expect(expectedAmount(waiting)).toBe('95.00');
    expect(expectedAmount({ ...waiting, commission_fee: 100 })).toBe('');
    expect(expectedAmount(null)).toBe('');
  });

  it('the correction form shows the payment fields only with Paid', () => {
    const field = (name) => fieldsForAction('correct_status', 'sale', { ...waiting, workflow_type: 'CASHOUT' }).find((f) => f.name === name);
    for (const name of ['paid_date', 'amount']) {
      expect(field(name).showWhen({ workflow_status: 'PAID' })).toBe(true);
      expect(field(name).showWhen({ workflow_status: 'SCANNED_IN' })).toBe(false);
      expect(field(name).required).toBe(true);
    }
  });
});
