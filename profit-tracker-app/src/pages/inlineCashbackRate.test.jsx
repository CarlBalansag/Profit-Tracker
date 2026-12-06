import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import Transactions from './Transactions';

const mocks = vi.hoisted(() => ({ fetch: vi.fn(), invalidate: vi.fn(), purchase: null }));

const basePurchase = {
  id: 'purchase', product_name: 'Fixture', qty_purchased: 1, qty_on_hand: 1, unit_purchase_cost: 100,
  sales_tax: 0, shipping_cost_inbound: 0, fees: 0, gift_card_amount: 0, status: 'PURCHASED',
  vendor_id: 'vendor', payment_method_id: 'card', vendor: { name: 'Store' }, payment_method: { name: 'Card' },
  cashback_rate: 2, cashback_earned: 2, sales: [],
};

globalThis.ResizeObserver ??= class { observe() {} disconnect() {} };
vi.mock('../hooks/useApi', () => ({
  useInventory: () => ({ data: [mocks.purchase] }),
  usePlatforms: () => ({ data: [{ id: 'vendor', name: 'Store', type: 'Vendor' }, { id: 'grocer', name: 'Grocer', type: 'Vendor' }] }),
  usePaymentMethods: () => ({ data: [
    { id: 'card', name: 'Card', default_cashback_rate: 2, category_rates: [] },
    { id: 'card2', name: 'Other Card', default_cashback_rate: 3, category_rates: [{ store: 'Grocer', rate: 6 }] },
  ] }),
  useBuyers: () => ({ data: [] }),
  useInvalidate: () => ({ all: mocks.invalidate }),
  apiFetch: mocks.fetch,
}));
vi.mock('../context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1', username: 'Test' } }) }));
vi.mock('../components/ProductNoteButton', () => ({ default: () => null }));
vi.mock('../components/RecordNoteButton', () => ({ default: () => null }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

// The Payment column is optional; show it (with one column off, so it isn't
// read as the old all-on default).
const shownColumns = Object.fromEntries(['date', 'product', 'vendor', 'qty', 'cost', 'sale', 'profit', 'payment', 'status'].map(key => [key, true]));
beforeEach(() => {
  mocks.purchase = { ...basePurchase };
  mocks.fetch.mockResolvedValue(new Response('{}'));
  localStorage.clear();
  localStorage.setItem('txn_visible_cols', JSON.stringify({ ...shownColumns, tracking: false }));
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

const openBuyRow = () => {
  render(<MemoryRouter><Transactions /></MemoryRouter>);
  const row = screen.getAllByText('BUY', { exact: true }).find((node) => node.closest('tr')).closest('tr');
  fireEvent.click(within(row).getByRole('button', { name: 'Edit row' }));
};
const save = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  await waitFor(() => expect(mocks.fetch).toHaveBeenCalledOnce());
  return JSON.parse(mocks.fetch.mock.calls[0][1].body);
};

describe('inline card or store change updates a saved cashback rate', () => {
  it('a new card takes that card\'s rate', async () => {
    openBuyRow();
    fireEvent.change(screen.getByRole('combobox', { name: 'Payment method' }), { target: { value: 'card2' } });
    expect((await save()).inventory.cashback_rate).toBe(3);
  });

  it('a new store takes the card\'s rate at that store', async () => {
    mocks.purchase = { ...basePurchase, payment_method_id: 'card2', payment_method: { name: 'Other Card' }, cashback_rate: 3 };
    openBuyRow();
    fireEvent.change(screen.getByRole('combobox', { name: 'Select vendor...' }), { target: { value: 'grocer' } });
    expect((await save()).inventory.cashback_rate).toBe(6);
  });

  it('sends no rate when the card and store are unchanged', async () => {
    openBuyRow();
    expect((await save()).inventory.cashback_rate).toBeUndefined();
  });

  it('leaves a purchase with no saved rate dynamic', async () => {
    mocks.purchase = { ...basePurchase, cashback_rate: null };
    openBuyRow();
    fireEvent.change(screen.getByRole('combobox', { name: 'Payment method' }), { target: { value: 'card2' } });
    expect((await save()).inventory.cashback_rate).toBeUndefined();
  });
});
