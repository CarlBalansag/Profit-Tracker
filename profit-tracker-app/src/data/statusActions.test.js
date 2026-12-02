import { describe, expect, it } from 'vitest';
import { fieldsForAction, quickStatusOptions } from './statusActions';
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
