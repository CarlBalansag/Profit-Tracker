// Add Transaction: sale fields typed and then hidden by switching "sold" off
// are never sent, and the request says whether a sale goes with the purchase.
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import AddTransaction from './AddTransaction';

const mocks = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock('../hooks/useApi', () => ({
  apiFetch: mocks.apiFetch,
  usePlatforms: () => ({ data: [{ id: 'v1', name: 'Best Buy', type: 'Vendor' }, { id: 'c1', name: 'Group', type: 'Cashout' }] }),
  usePaymentMethods: () => ({ data: [] }),
  useBuyers: () => ({ data: [] }),
  useProductNames: () => ({ data: [] }),
  useRecentTransaction: () => ({ data: null }),
  useProductNote: () => ({ data: null }),
  useProductNoteMutations: () => ({ upsert: { mutate: vi.fn() }, remove: { mutate: vi.fn() } }),
  useInvalidate: () => ({ all: vi.fn() }),
}));

const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
const named = (name) => document.querySelector(`input[name="${name}"]`);
const type = (el, value) => fireEvent.change(el, { target: { name: el.name, value } });
const soldSwitch = () => screen.getByRole('switch', { name: /Has this item been sold/ });
const sentBody = () => JSON.parse(mocks.apiFetch.mock.calls.find(([url]) => url === '/api/inventory')[1].body);

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  mocks.apiFetch.mockImplementation(() => Promise.resolve(json({ id: 'new' })));
});
afterEach(cleanup);

describe('Add Transaction hidden sale', () => {
  it('a sale price typed and then switched off is not sent', async () => {
    render(<MemoryRouter><AddTransaction /></MemoryRouter>);
    type(named('product_name'), 'Speaker');
    type(named('unit_purchase_cost'), '50');
    fireEvent.click(soldSwitch());
    type(named('sale_price'), '80');
    fireEvent.click(soldSwitch());
    expect(soldSwitch()).toHaveAttribute('aria-checked', 'false');
    fireEvent.submit(named('product_name').closest('form'));
    await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledWith('/api/inventory', expect.anything()));
    const body = sentBody();
    expect(body.has_sale).toBe(false);
    expect(body).not.toHaveProperty('sale_price');
    expect(body).not.toHaveProperty('cashout_platform_id');
  });

  it('sends has_sale true with the sale when sold is on', async () => {
    render(<MemoryRouter><AddTransaction /></MemoryRouter>);
    type(named('product_name'), 'Speaker');
    type(named('unit_purchase_cost'), '50');
    fireEvent.click(soldSwitch());
    type(named('sale_price'), '80');
    fireEvent.submit(named('product_name').closest('form'));
    await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledWith('/api/inventory', expect.anything()));
    const body = sentBody();
    expect(body.has_sale).toBe(true);
    expect(body.sale_price).toBe('80');
  });
});
