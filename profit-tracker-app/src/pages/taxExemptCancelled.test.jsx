// A cancelled order you were never charged for is not tax-exempt spend and
// owes no use tax (shared/finance.mjs countsAsPurchase).
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import TaxExempt from './TaxExempt';
import { apiFetch } from '../hooks/useApi';

vi.mock('../hooks/useApi', () => ({ apiFetch: vi.fn() }));
afterEach(cleanup);

const purchase = (extra) => ({
  product_name: 'Item', category: '', vendor: { name: 'Store' }, tax_exempt: true,
  unit_purchase_cost: 100, qty_purchased: 1, qty_on_hand: 1, sales_tax: 0, shipping_cost_inbound: 0,
  purchase_date: new Date().toISOString(), status: 'PURCHASED', ...extra,
});
const inventory = [
  purchase({ id: 'kept' }),
  purchase({ id: 'cancelled', product_name: 'Cancelled TV', unit_purchase_cost: 1000, sales_tax: 80, qty_on_hand: 0,
    cancelled_at: new Date().toISOString(), cancel_kind: 'not_charged' }),
];

const statValue = (label) => screen.getByText(label).closest('div').parentElement.textContent;

describe('Tax Exempt', () => {
  it('leaves a cancel you were not charged for out of spend and use tax', async () => {
    apiFetch.mockImplementation(async (path) => ({ ok: true, status: 200, json: async () => (path === '/api/inventory' ? inventory : []) }));
    render(<MemoryRouter><TaxExempt /></MemoryRouter>);
    await screen.findByText('Exempt Inv. Purchased');
    expect(statValue('Exempt Inv. Purchased')).toContain('$100.00');
    expect(statValue('Exempt Inv. Purchased')).not.toContain('$1,1');
    expect(statValue('Use Tax Due')).toContain('$0.00');
  });
});
