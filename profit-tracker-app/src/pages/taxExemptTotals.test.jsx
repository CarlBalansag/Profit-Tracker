// Tax Exempt keeps two groups apart: what came from purchases bought tax
// exempt, and sales that weren't taxed. A sale can be in one, both or neither.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import TaxExempt from './TaxExempt';
import { apiFetch } from '../hooks/useApi';

vi.mock('../hooks/useApi', () => ({ apiFetch: vi.fn() }));
afterEach(cleanup);

const purchase = (extra) => ({
  category: '', vendor: { name: 'Store' }, tax_exempt: true, unit_purchase_cost: 100, qty_purchased: 1,
  qty_on_hand: 0, sales_tax: 0, shipping_cost_inbound: 0, refunded_amount: 0, refunded_qty: 0,
  purchase_date: '2026-11-10T12:00:00Z', status: 'PURCHASED', ...extra,
});
const sale = (inventory, extra) => ({
  id: `sale-${inventory.id}`, inventory, inventory_id: inventory.id, platform: { name: 'Group' }, quantity: 1,
  unit_price: 150, commission_fee: 0, sale_shipping: 0, sale_tax_collected: 0, taxable: false,
  customer_tax_exempt: true, sale_date: '2026-11-20T12:00:00Z', ...extra,
});

// Exempt both ways, exempt only when bought, exempt only when sold, neither.
const both = purchase({ id: 'both', product_name: 'Both', unit_purchase_cost: 100, qty_purchased: 2, shipping_cost_inbound: 5 });
const bought = purchase({ id: 'bought', product_name: 'Bought only', unit_purchase_cost: 200 });
const sold = purchase({ id: 'sold', product_name: 'Sold only', unit_purchase_cost: 1000, tax_exempt: false });
const neither = purchase({ id: 'neither', product_name: 'Neither', unit_purchase_cost: 7000, tax_exempt: false });
// Sent back to the store. The API sends the refund as a string or a number.
const refunded = purchase({ id: 'refunded', product_name: 'Returned kit', unit_purchase_cost: 199, qty_purchased: 3, refunded_amount: '597.00', refunded_qty: 3 });
const uncharged = purchase({ id: 'uncharged', product_name: 'Uncharged', unit_purchase_cost: 5000, cancel_kind: 'not_charged' });

const inventory = [both, bought, sold, neither, refunded, uncharged];
const sales = [
  sale(both, { quantity: 2, unit_price: 150, commission_fee: 3, sale_shipping: 7 }),
  sale(bought, { unit_price: 260, taxable: true, customer_tax_exempt: false }),
  sale(sold, { unit_price: 1300, commission_fee: 50 }),
  sale(neither, { unit_price: 9000, taxable: true, customer_tax_exempt: false }),
];

const load = async (inv = inventory, sold_ = sales) => {
  apiFetch.mockImplementation(async (path) => ({ ok: true, status: 200, json: async () => (path === '/api/inventory' ? inv : sold_) }));
  render(<MemoryRouter><TaxExempt /></MemoryRouter>);
  await screen.findByRole('region', { name: 'Bought tax exempt' });
};
const section = (name) => within(screen.getByRole('region', { name }));
const card = (name, label) => section(name).getByText(label).closest('.card').textContent;

describe('Tax Exempt totals', () => {
  beforeEach(() => apiFetch.mockReset());

  it('counts only items bought tax exempt in the purchase totals', async () => {
    await load();
    const bt = (label) => card('Bought tax exempt', label);
    expect(bt('Revenue')).toContain('$560.00'); // 300 + 260, not the 1300 sale
    expect(bt('Revenue')).toContain('2 sales');
    expect(bt('Cost of Items Sold')).toContain('$400.00');
    expect(bt('Fees & Shipping')).toContain('−$10.00');
    expect(bt('Profit')).toContain('$150.00');
  });

  it('takes store refunds off the spend and shows what was refunded', async () => {
    await load();
    // 205 + 200 + (597 - 597); the uncharged cancel never counts.
    const spent = card('Bought tax exempt', 'Spent');
    expect(spent).toContain('$405.00');
    expect(spent).toContain('$1,002.00 before $597.00 refunded');
  });

  it('counts only non-taxable sales in the sales totals', async () => {
    await load();
    const st = (label) => card('Sold tax exempt', label);
    expect(st('Revenue')).toContain('$1,600.00'); // 300 + 1300
    expect(st('Sales')).toContain('2');
    expect(st('Sales')).toContain('1 also bought tax exempt');
    expect(st('Share of All Sales')).toContain('50.0%');
  });

  it('shows the same spend under the purchase list as on the card', async () => {
    await load();
    const table = screen.getByRole('table');
    expect(within(table).getByText('Total Spend').closest('tr').textContent).toContain('$405.00');
    expect(within(table).getByText('Returned kit').closest('tr').textContent).toContain('$597.00 refunded');
    expect(within(table).getByText('Uncharged').closest('tr').textContent).toContain('Not charged');
  });

  it('says which sales came from an exempt purchase', async () => {
    await load();
    fireEvent.click(screen.getByRole('button', { name: /^Sales\s*\d/ }));
    const table = screen.getByRole('table');
    const boughtExempt = (name) => within(table).getByText(name).closest('tr').querySelector('[data-label="Bought Exempt"]').textContent;
    expect(boughtExempt('Both')).toBe('Yes');
    expect(boughtExempt('Sold only')).toBe('No');
    expect(within(table).queryByText('Neither')).toBeNull();
  });

  it('filters both groups by year', async () => {
    await load();
    fireEvent.change(screen.getByLabelText('Filter by year'), { target: { value: '2026' } });
    expect(card('Bought tax exempt', 'Revenue')).toContain('$560.00');
    fireEvent.change(screen.getByLabelText('Filter by quarter'), { target: { value: '1' } });
    expect(card('Bought tax exempt', 'Spent')).toContain('$0.00');
    expect(card('Bought tax exempt', 'Revenue')).toContain('$0.00');
    expect(card('Sold tax exempt', 'Revenue')).toContain('$0.00');
  });

  it('shows zeros with nothing recorded', async () => {
    await load([], []);
    expect(card('Bought tax exempt', 'Spent')).toContain('$0.00');
    expect(card('Sold tax exempt', 'Share of All Sales')).toContain('0.0%');
  });
});
