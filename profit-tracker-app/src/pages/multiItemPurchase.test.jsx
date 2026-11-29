// Add Transaction with several items on one receipt: the shared details are
// typed once, the receipt's tax is split by price, and every item is sent in
// one batch save. One item still saves the old way.
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import AddTransaction from './AddTransaction';

const mocks = vi.hoisted(() => ({ apiFetch: vi.fn(), upsertNote: vi.fn() }));
vi.mock('../hooks/useApi', () => ({
  apiFetch: mocks.apiFetch,
  usePlatforms: () => ({ data: [{ id: 'v1', name: 'Best Buy', type: 'Vendor' }] }),
  usePaymentMethods: () => ({ data: [] }),
  useBuyers: () => ({ data: [] }),
  useProductNames: () => ({ data: ['JBL Speaker - Black'] }),
  useRecentTransaction: () => ({ data: null }),
  useProductNote: () => ({ data: null }),
  useProductNoteMutations: () => ({ upsert: { mutate: mocks.upsertNote }, remove: { mutate: vi.fn() } }),
  useInvalidate: () => ({ all: vi.fn() }),
}));

const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
const named = (name) => document.querySelector(`input[name="${name}"]`);
const type = (el, value) => fireEvent.change(el, { target: { name: el.name, value } });
const batchBody = () => JSON.parse(mocks.apiFetch.mock.calls.find(([url]) => url === '/api/inventory/batch')[1].body);

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  mocks.apiFetch.mockImplementation((url) => Promise.resolve(url === '/api/inventory/batch'
    ? json({ items: [{ id: 'a' }, { id: 'b' }], activity_id: 'act' })
    : json({ id: 'new' })));
});
afterEach(cleanup);

describe('Add Transaction: several items on one receipt', () => {
  it('duplicates item 1 for another color, splits the tax by price, and saves both together', async () => {
    render(<MemoryRouter><AddTransaction /></MemoryRouter>);
    type(named('product_name'), 'JBL Speaker - Black');
    type(named('unit_purchase_cost'), '60');
    fireEvent.change(document.querySelector('select[name="vendor_id"]'), { target: { name: 'vendor_id', value: 'v1' } });
    type(named('order_number'), 'R-77');
    fireEvent.change(document.querySelector('textarea[name="note"]'), { target: { name: 'note', value: 'Check comps' } });

    fireEvent.click(screen.getByRole('button', { name: /Same item, another color/ }));
    const item2 = screen.getByTestId('receipt-item');
    expect(within(item2).getByText('Item 2')).toBeInTheDocument();
    const name2 = within(item2).getByRole('combobox', { name: /Product Name/ });
    expect(name2).toHaveValue('JBL Speaker - Black');
    fireEvent.change(name2, { target: { value: 'JBL Speaker - White' } });
    fireEvent.change(within(item2).getByRole('spinbutton', { name: /Unit Price/ }), { target: { value: '20' } });
    fireEvent.change(within(item2).getByRole('spinbutton', { name: /Quantity/ }), { target: { value: '2' } });

    // Tax is for the whole receipt now, and visible on phones too.
    type(screen.getByLabelText('Tax (whole receipt)'), '8.00');
    expect(screen.queryByText('Has this item been sold?')).not.toBeInTheDocument();
    const split = screen.getByTestId('receipt-split');
    expect(within(split).getByText('$64.80')).toBeInTheDocument();
    expect(within(split).getByText('$43.20')).toBeInTheDocument();

    fireEvent.submit(named('order_number').closest('form'));
    await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledWith('/api/inventory/batch', expect.anything()));
    const { items } = batchBody();
    expect(items).toHaveLength(2);
    expect(items.map((i) => [i.product_name, Number(i.unit_purchase_cost), i.qty_purchased, i.sales_tax]))
      .toEqual([['JBL Speaker - Black', 60, 1, 4.8], ['JBL Speaker - White', 20, 2, 3.2]]);
    expect(items.every((i) => i.vendor_id === 'v1' && i.order_number === 'R-77')).toBe(true);
    expect(items[0]).not.toHaveProperty('extra_items');
    expect(mocks.apiFetch).not.toHaveBeenCalledWith('/api/inventory', expect.anything());
    await waitFor(() => expect(mocks.upsertNote).toHaveBeenCalledWith({ note: 'Check comps' }));
  });

  it('goes back to a single purchase when the extra item is removed', async () => {
    render(<MemoryRouter><AddTransaction /></MemoryRouter>);
    type(named('product_name'), 'Solo item');
    fireEvent.click(screen.getByRole('button', { name: /Add another item/ }));
    expect(screen.getByText('Items on this receipt')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Remove item 2' }));
    expect(screen.getByText('Product Information')).toBeInTheDocument();
    expect(screen.getByText('Has this item been sold?')).toBeInTheDocument();
    fireEvent.submit(named('product_name').closest('form'));
    await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledWith('/api/inventory', expect.anything()));
    const body = JSON.parse(mocks.apiFetch.mock.calls.find(([url]) => url === '/api/inventory')[1].body);
    expect(body.product_name).toBe('Solo item');
    expect(body).not.toHaveProperty('extra_items');
  });

  it('keeps the extra items in the saved draft', () => {
    const { unmount } = render(<MemoryRouter><AddTransaction /></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: /Add another item/ }));
    fireEvent.change(within(screen.getByTestId('receipt-item')).getByRole('combobox', { name: /Product Name/ }), { target: { value: 'Draft line' } });
    unmount();
    render(<MemoryRouter><AddTransaction /></MemoryRouter>);
    expect(within(screen.getByTestId('receipt-item')).getByRole('combobox', { name: /Product Name/ })).toHaveValue('Draft line');
  });
});
