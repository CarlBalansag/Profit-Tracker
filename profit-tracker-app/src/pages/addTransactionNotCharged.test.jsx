// Add Transaction: "Not charged yet" shows only for a credit card order that
// hasn't shipped, and is saved only while it shows.
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import AddTransaction from './AddTransaction';

const mocks = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock('../hooks/useApi', () => ({
  apiFetch: mocks.apiFetch,
  usePlatforms: () => ({ data: [{ id: 'v1', name: 'Best Buy', type: 'Vendor' }] }),
  usePaymentMethods: () => ({ data: [{ id: 'cc', name: 'Visa', type: 'Credit' }, { id: 'dc', name: 'Checking', type: 'Debit' }] }),
  useBuyers: () => ({ data: [] }),
  useProductNames: () => ({ data: [] }),
  useRecentTransaction: () => ({ data: null }),
  useProductNote: () => ({ data: null }),
  useProductNoteMutations: () => ({ upsert: { mutate: vi.fn() }, remove: { mutate: vi.fn() } }),
  useInvalidate: () => ({ all: vi.fn() }),
}));

const json = (body) => new Response(JSON.stringify(body), { status: 200 });
const named = (name) => document.querySelector(`[name="${name}"]`);
const type = (name, value) => fireEvent.change(named(name), { target: { name, value } });
const box = () => screen.queryByRole('checkbox', { name: 'Not charged yet' });
const saved = async () => {
  type('product_name', 'Console');
  fireEvent.submit(named('product_name').closest('form'));
  await waitFor(() => expect(mocks.apiFetch.mock.calls.some(([url]) => url === '/api/inventory')).toBe(true));
  return JSON.parse(mocks.apiFetch.mock.calls.find(([url]) => url === '/api/inventory')[1].body);
};

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  mocks.apiFetch.mockImplementation(() => Promise.resolve(json({ id: 'new' })));
  render(<MemoryRouter><AddTransaction /></MemoryRouter>);
});
afterEach(cleanup);

describe('Add Transaction: Not charged yet', () => {
  it('shows for a credit card before shipping only', () => {
    expect(box()).toBeNull();
    type('payment_method_id', 'dc');
    expect(box()).toBeNull();
    type('payment_method_id', 'cc');
    expect(box()).not.toBeChecked();
    type('status', 'Pre Order');
    expect(box()).toBeInTheDocument();
    type('status', 'DELIVERED');
    expect(box()).toBeNull();
    type('status', 'PURCHASED');
    type('tracking_number', '1Z999AA10123456784');
    expect(box()).toBeNull();
  });

  it('saves the tick', async () => {
    type('payment_method_id', 'cc');
    fireEvent.click(box());
    expect(await saved()).toMatchObject({ not_charged_yet: true, card_charged_date: null });
  });

  it('saves it off when the order turned out to have shipped', async () => {
    type('payment_method_id', 'cc');
    fireEvent.click(box());
    type('status', 'SHIPPED_IN');
    expect(await saved()).toMatchObject({ not_charged_yet: false, card_charged_date: null });
  });

  it('saves a different charge date', async () => {
    type('payment_method_id', 'cc');
    fireEvent.change(screen.getByLabelText('Card charged on (optional)'), { target: { value: '2026-12-02' } });
    expect(await saved()).toMatchObject({ not_charged_yet: false, card_charged_date: '2026-12-02' });
  });
});

describe('Add Transaction: several items on one receipt', () => {
  it('saves Not charged yet on every item', async () => {
    type('payment_method_id', 'cc');
    fireEvent.click(box());
    type('product_name', 'Console');
    type('unit_purchase_cost', '100');
    fireEvent.click(screen.getByRole('button', { name: 'Same item, another color' }));
    fireEvent.submit(named('payment_method_id').closest('form'));
    await waitFor(() => expect(mocks.apiFetch.mock.calls.some(([url]) => url === '/api/inventory/batch')).toBe(true));
    const { items } = JSON.parse(mocks.apiFetch.mock.calls.find(([url]) => url === '/api/inventory/batch')[1].body);
    expect(items).toHaveLength(2);
    for (const item of items) expect(item).toMatchObject({ not_charged_yet: true, card_charged_date: null });
  });
});
