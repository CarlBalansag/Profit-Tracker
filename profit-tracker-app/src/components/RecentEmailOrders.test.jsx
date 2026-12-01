// The "Recent Amazon orders" picker in Add Transaction: shown only when the
// store is Amazon and email is on; picking fills the form like the To-Do does.
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import AddTransaction from '../pages/AddTransaction';
import RecentEmailOrders from './RecentEmailOrders';

const mocks = vi.hoisted(() => ({ apiFetch: vi.fn(), platforms: [] }));
vi.mock('../hooks/useApi', () => ({
  apiFetch: mocks.apiFetch,
  usePlatforms: () => ({ data: mocks.platforms }),
  usePaymentMethods: () => ({ data: [] }),
  useBuyers: () => ({ data: [] }),
  useProductNames: () => ({ data: [] }),
  useRecentTransaction: () => ({ data: null }),
  useProductNote: () => ({ data: null }),
  useProductNoteMutations: () => ({ upsert: { mutate: vi.fn() }, remove: { mutate: vi.fn() } }),
  useInvalidate: () => ({ all: vi.fn() }),
}));

const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
const ORDER = {
  order_id: 'o1', order_number: '111-1234567-1234567', purchase_date: '2026-11-28', first_seen: '2026-11-28T15:00:00.000Z',
  vendor_id: 'amz', account_id: 'a1', qty: 3, total: '349.90', ship: 'Nick - SACRAMENTO, CA', ship_to: 'SACRAMENTO, CA', cashout_connection_id: null,
  items: [{ name: 'Jewelry', quantity: 3, category: true }],
};
const ORDER2 = { ...ORDER, order_id: 'o2', order_number: '111-7777777-7777777', total: '20.00', qty: 1, items: [{ name: 'Toys', quantity: 1, category: true }], account_id: null };
let recent;
const route = (url) => {
  if (url === '/api/email/accounts') return json([{ id: 'e1', status: 'active' }]);
  if (url === '/api/email/automation') return json({ enabledStores: ['amazon'] });
  if (url.startsWith('/api/email/orders/recent')) return json(recent);
  return json({});
};

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  recent = [ORDER, ORDER2];
  mocks.platforms = [{ id: 'amz', name: 'Amazon', type: 'Vendor', accounts: [{ id: 'a1', name: 'Main Amazon', email: 'a@example.com' }] }];
  mocks.apiFetch.mockImplementation((url) => Promise.resolve(route(url)));
});
afterEach(cleanup);

describe('RecentEmailOrders', () => {
  it('is a collapsed row with the count, and expands to one card per order', async () => {
    const onPick = vi.fn();
    render(<RecentEmailOrders merchant="amazon" onPick={onPick} />);
    const toggle = await screen.findByRole('button', { name: /Recent Amazon orders \(2\)/ });
    expect(screen.queryByText('Nick - SACRAMENTO, CA')).not.toBeInTheDocument();
    fireEvent.click(toggle);
    expect(screen.getAllByRole('button', { name: /Use order/ })).toHaveLength(2);
    expect(screen.getByText('$349.90')).toBeInTheDocument();
    expect(screen.getByText(/3 Jewelry/)).toBeInTheDocument();
    // The name and the city, so a cash-out or personal ship-to is told apart.
    expect(screen.getAllByText("Ship to Nick - SACRAMENTO, CA")[0]).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: /Use order/ })[0]);
    expect(onPick).toHaveBeenCalledWith(ORDER);
  });

  it('shows nothing when there are no recent orders or the request fails', async () => {
    recent = [];
    const { container, rerender } = render(<RecentEmailOrders merchant="amazon" onPick={() => {}} />);
    await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
    mocks.apiFetch.mockImplementation(() => Promise.resolve(json({ error: 'x' }, 500)));
    rerender(<RecentEmailOrders merchant="walmart" onPick={() => {}} />);
    await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledTimes(2));
    expect(container).toBeEmptyDOMElement();
  });
});

describe('Recent orders in Add Transaction', () => {
  const pickVendor = (id) => fireEvent.change(document.querySelector('select[name="vendor_id"]'), { target: { name: 'vendor_id', value: id } });

  it('picking an order fills the Order # and marks it From email', async () => {
    render(<MemoryRouter><AddTransaction /></MemoryRouter>);
    expect(screen.queryByText(/Recent Amazon orders/)).not.toBeInTheDocument();
    pickVendor('amz');
    fireEvent.click(await screen.findByRole('button', { name: /Recent Amazon orders \(2\)/ }));
    fireEvent.click(screen.getAllByRole('button', { name: /Use order/ })[0]);
    expect(document.querySelector('input[name="order_number"]')).toHaveValue('111-1234567-1234567');
    expect(document.querySelector('input[name="purchase_date"]')).toHaveValue('2026-11-28');
    expect(document.querySelector('select[name="account_id"]')).toHaveValue('a1');
    expect(screen.getByText('Email total: $349.90 for 3')).toBeInTheDocument();
    expect(screen.getAllByText('From email').length).toBeGreaterThanOrEqual(4);
  });

  it('picking a second order replaces the first one fill and its marks', async () => {
    render(<MemoryRouter><AddTransaction /></MemoryRouter>);
    pickVendor('amz');
    fireEvent.click(await screen.findByRole('button', { name: /Recent Amazon orders/ }));
    fireEvent.click(screen.getAllByRole('button', { name: /Use order/ })[0]);
    fireEvent.click(screen.getByRole('button', { name: /Recent Amazon orders/ }));
    fireEvent.click(screen.getAllByRole('button', { name: /Use order/ })[1]);
    expect(document.querySelector('input[name="order_number"]')).toHaveValue('111-7777777-7777777');
    expect(screen.getByText('Email total: $20.00 for 1')).toBeInTheDocument();
    expect(document.querySelector('select[name="account_id"]')).toHaveValue('');
  });

  it('picking an order without a quantity clears the last pick quantity and its mark', async () => {
    recent = [{ ...ORDER, qty: 10 }, { ...ORDER2, qty: null, order_number: null }];
    render(<MemoryRouter><AddTransaction /></MemoryRouter>);
    pickVendor('amz');
    fireEvent.click(await screen.findByRole('button', { name: /Recent Amazon orders/ }));
    fireEvent.click(screen.getAllByRole('button', { name: /Use order/ })[0]);
    const qty = () => screen.getByRole('button', { name: 'More (quantity)' }).parentElement.querySelector('input');
    expect(qty()).toHaveValue(10);
    fireEvent.click(screen.getByRole('button', { name: /Recent Amazon orders/ }));
    fireEvent.click(screen.getAllByRole('button', { name: /Use order/ })[1]);
    expect(qty()).toHaveValue(1);
    expect(document.querySelector('input[name="order_number"]')).toHaveValue('');
    expect(screen.getAllByText('From email').length).toBeLessThan(4);
  });

  it('is not shown for another store, or when no email is connected', async () => {
    mocks.platforms = [...mocks.platforms, { id: 'bb', name: 'Best Buy', type: 'Vendor' }];
    const { unmount } = render(<MemoryRouter><AddTransaction /></MemoryRouter>);
    pickVendor('bb');
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByText(/Recent Amazon orders/)).not.toBeInTheDocument();
    unmount();
    mocks.apiFetch.mockImplementation((url) => Promise.resolve(url === '/api/email/accounts' ? json([]) : route(url)));
    render(<MemoryRouter><AddTransaction /></MemoryRouter>);
    pickVendor('amz');
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByText(/Recent Amazon orders/)).not.toBeInTheDocument();
  });
});
