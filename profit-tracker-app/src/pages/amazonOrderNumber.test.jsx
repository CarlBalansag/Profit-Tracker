// Add Transaction: when the store is Amazon and email automation is on, the
// Order Number field says Required, and the server's refusal shows under it.
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import AddTransaction from './AddTransaction';

const MESSAGE = 'Amazon purchases need the order number (Your Orders > order details, e.g. 111-1234567-1234567) because email automation reads your Amazon emails.';
const mocks = vi.hoisted(() => ({ apiFetch: vi.fn(), state: { accounts: [], automation: {} } }));
vi.mock('../hooks/useApi', () => ({
  apiFetch: mocks.apiFetch,
  usePlatforms: () => ({ data: [{ id: 'amz', name: 'Amazon', type: 'Vendor' }, { id: 'bb', name: 'Best Buy', type: 'Vendor' }] }),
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
const pickStore = (id) => fireEvent.change(document.querySelector('select[name="vendor_id"]'), { target: { name: 'vendor_id', value: id } });

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  mocks.state.accounts = [{ id: 'e1', status: 'active' }];
  mocks.state.automation = { enabledStores: ['amazon'] };
  mocks.apiFetch.mockImplementation((url) => {
    if (url === '/api/email/accounts') return Promise.resolve(json(mocks.state.accounts));
    if (url === '/api/email/automation') return Promise.resolve(json(mocks.state.automation));
    if (url === '/api/inventory') return Promise.resolve(json({ error: MESSAGE }, 400));
    return Promise.resolve(json({}));
  });
});
afterEach(cleanup);

describe('AddTransaction Amazon order number', () => {
  it('AddTransaction shows the Amazon order number error under the field', async () => {
    render(<MemoryRouter><AddTransaction /></MemoryRouter>);
    fireEvent.change(named('product_name'), { target: { name: 'product_name', value: 'Echo Dot' } });
    fireEvent.change(named('unit_purchase_cost'), { target: { name: 'unit_purchase_cost', value: '20' } });
    pickStore('amz');
    expect(await screen.findByText('Required')).toBeInTheDocument();
    fireEvent.submit(named('order_number').closest('form'));
    const error = await screen.findByText(MESSAGE, { selector: 'p' });
    expect(error).toHaveClass('pt-field-error');
    expect(named('order_number').closest('div.relative').parentElement).toContainElement(error);
    // Typing a number clears it.
    fireEvent.change(named('order_number'), { target: { name: 'order_number', value: '111-1234567-1234567' } });
    expect(screen.queryByText(MESSAGE, { selector: 'p' })).not.toBeInTheDocument();
  });

  it('shows nothing extra for another store, with no email connected, or with Amazon switched off', async () => {
    render(<MemoryRouter><AddTransaction /></MemoryRouter>);
    pickStore('bb');
    expect(screen.queryByText('Required')).not.toBeInTheDocument();
    expect(mocks.apiFetch).not.toHaveBeenCalledWith('/api/email/accounts');
    cleanup();

    mocks.state.accounts = [];
    render(<MemoryRouter><AddTransaction /></MemoryRouter>);
    pickStore('amz');
    await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledWith('/api/email/accounts'));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText('Required')).not.toBeInTheDocument();
    cleanup();

    mocks.state.accounts = [{ id: 'e1', status: 'disconnected' }];
    render(<MemoryRouter><AddTransaction /></MemoryRouter>);
    pickStore('amz');
    await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledWith('/api/email/accounts'));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText('Required')).not.toBeInTheDocument();
    cleanup();

    mocks.state.accounts = [{ id: 'e1', status: 'error' }];
    mocks.state.automation = { enabledStores: [] };
    render(<MemoryRouter><AddTransaction /></MemoryRouter>);
    pickStore('amz');
    await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledWith('/api/email/automation'));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText('Required')).not.toBeInTheDocument();
  });
});
