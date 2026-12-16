import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import Inventory from './Inventory';

// Inventory On Hand: a purchase's status is changed in place with the same
// dropdown + apply control the Statuses board uses, on the table and the
// phone cards alike.

const mocks = vi.hoisted(() => ({
  inventory: [],
  phone: false,
  apiFetch: vi.fn(),
  invalidate: vi.fn(),
  toastWithUndo: vi.fn(),
}));

vi.mock('../hooks/useApi', () => ({
  useInventory: () => ({ data: mocks.inventory, isLoading: false, refetch: vi.fn() }),
  apiFetch: mocks.apiFetch,
  useInvalidate: () => ({
    inventory: mocks.invalidate, sales: mocks.invalidate, dashboard: mocks.invalidate, all: mocks.invalidate, todos: mocks.invalidate,
  }),
}));
vi.mock('../hooks/useMatchMedia', () => ({ useMatchMedia: () => mocks.phone }));
vi.mock('../utils/undoToast', () => ({ toastWithUndo: mocks.toastWithUndo }));
vi.mock('../components/ProductNoteButton', () => ({ default: () => null }));
vi.mock('../components/RecordNoteButton', () => ({ default: () => null }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const CORRECT = { action: 'correct_status', label: 'Correct Receiving Step', requiresForm: true, destructive: false, secondary: true };
const CANCEL = { action: 'cancel', label: 'Cancel Purchase', requiresForm: true, destructive: true, secondary: true };

const purchase = (overrides = {}) => ({
  id: 'inv1', product_name: 'Widget', category: 'Toys', status: 'PURCHASED', receiving_status: 'PURCHASED',
  purchase_date: '2026-11-20T00:00:00.000Z', qty_purchased: 2, qty_on_hand: 2, unit_purchase_cost: 10,
  allowed_actions: [CORRECT, CANCEL],
  ...overrides,
});

const renderPage = () => render(<MemoryRouter><Inventory /></MemoryRouter>);
const statusSelects = () => screen.queryAllByRole('combobox', { name: 'Change receiving status' });
const optionValues = (select) => Array.from(select.options).map((option) => option.value);

beforeEach(() => {
  mocks.inventory = [];
  mocks.phone = false;
  mocks.apiFetch.mockResolvedValue(new Response(JSON.stringify({ id: 'inv1', activity_id: 'act1', allowed_actions: [] })));
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe.each([['desktop table', false], ['phone cards', true]])('Inventory status change (%s)', (_name, phone) => {
  beforeEach(() => { mocks.phone = phone; });

  it('offers only the purchase arrival statuses (Cancel stays its own action)', () => {
    mocks.inventory = [purchase()];
    renderPage();
    const [select] = statusSelects();
    expect(select.value).toBe('PURCHASED');
    expect(optionValues(select)).toEqual(['PRE_ORDER', 'PURCHASED', 'INBOUND', 'ON_HAND']);
    expect(optionValues(select)).not.toContain('CANCELLED');
  });

  it('writes only on Apply, through the purchase action endpoint, then refreshes and offers Undo', async () => {
    mocks.inventory = [purchase()];
    renderPage();
    const [select] = statusSelects();
    fireEvent.change(select, { target: { value: 'ON_HAND' } });
    expect(mocks.apiFetch).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Apply status change' }));
    await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledTimes(1));
    const [path, init] = mocks.apiFetch.mock.calls[0];
    expect(path).toBe('/api/inventory/inv1/actions/correct_status');
    expect(JSON.parse(init.body)).toEqual({ receiving_status: 'ON_HAND' });
    await waitFor(() => expect(mocks.toastWithUndo).toHaveBeenCalledWith('Status change — done.', 'act1', mocks.invalidate));
    expect(mocks.invalidate).toHaveBeenCalled();
  });

  it('keeps the read-only badge when the server does not allow a correction', () => {
    mocks.inventory = [purchase({ allowed_actions: [CANCEL], status: 'DELIVERED' })];
    renderPage();
    expect(statusSelects()).toHaveLength(0);
    expect(screen.getByText('Delivered')).toBeTruthy();
  });

  it('gives each batch of a product its own control once the group is opened', () => {
    mocks.inventory = [
      purchase({ id: 'inv1', receiving_status: 'PURCHASED' }),
      purchase({ id: 'inv2', receiving_status: 'INBOUND', purchase_date: '2026-11-10T00:00:00.000Z' }),
    ];
    renderPage();
    expect(statusSelects()).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Show batches for Widget' }));
    expect(statusSelects().map((select) => select.value)).toEqual(['PURCHASED', 'INBOUND']);
  });
});
