import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import Transactions from './Transactions';

const mocks = vi.hoisted(() => ({ fetch: vi.fn(), invalidate: vi.fn(), error: vi.fn(), inventory: [] }));

const purchase = {
  id: 'purchase', product_name: 'Fixture', qty_purchased: 5, qty_on_hand: 3, unit_purchase_cost: 100,
  sales_tax: 40, shipping_cost_inbound: 20, fees: 10, gift_card_amount: 50, status: 'PURCHASED',
  vendor_id: 'vendor', payment_method_id: 'card', vendor: { name: 'Store' }, payment_method: { name: 'Card' },
  sales: [{ id: 'sale', quantity: 2, unit_price: 150, commission_fee: 15, status: 'SOLD', platform_id: 'market', platform: { name: 'Market' }, payout_date: null }],
};

// jsdom has no ResizeObserver; Transactions.jsx uses one purely to size a scroll shadow.
globalThis.ResizeObserver ??= class { observe() {} disconnect() {} };
vi.mock('../hooks/useApi', () => ({
  useInventory: () => ({ data: mocks.inventory }),
  usePlatforms: () => ({ data: [{ id: 'vendor', name: 'Store', type: 'Vendor' }, { id: 'market', name: 'Market', type: 'Marketplace' }] }),
  usePaymentMethods: () => ({ data: [{ id: 'card', name: 'Card' }] }),
  useBuyers: () => ({ data: [] }),
  useInvalidate: () => ({ all: mocks.invalidate }),
  apiFetch: mocks.fetch,
}));
vi.mock('../context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1', username: 'Test' } }) }));
vi.mock('../components/ProductNoteButton', () => ({ default: () => null }));
vi.mock('../components/RecordNoteButton', () => ({ default: () => null }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: mocks.error } }));

beforeEach(() => { mocks.fetch.mockResolvedValue(new Response('{}')); mocks.inventory = [purchase]; localStorage.clear(); });
afterEach(() => { cleanup(); vi.clearAllMocks(); });

const open = (index) => {
  render(<MemoryRouter><Transactions /></MemoryRouter>);
  const row = screen.getAllByText(index === 1 ? 'BUY' : 'SALE', { exact: true }).find((node) => node.closest('tr')).closest('tr');
  fireEvent.click(within(row).getByRole('button', { name: 'Edit row' }));
};

const save = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  await waitFor(() => expect(mocks.fetch).toHaveBeenCalledOnce());
  return JSON.parse(mocks.fetch.mock.calls[0][1].body);
};

describe('inline transaction edits', () => {
  it('preserves full purchased quantity when saving an unchanged remaining BUY row', async () => {
    open(1);
    const body = await save();
    expect(body.inventory).toMatchObject({ qty_purchased: 5, unit_purchase_cost: 100, vendor_id: 'vendor', payment_method_id: 'card' });
    expect(body.sales).toEqual([]);
    expect(body.newSale).toBeUndefined();
    expect(mocks.fetch.mock.calls[0][0]).toBe('/api/inventory/purchase/transaction');
  });

  it('saves the BUY quantity as the number bought', async () => {
    open(1);
    fireEvent.change(screen.getAllByRole('spinbutton')[0], { target: { value: '6' } });
    expect((await save()).inventory.qty_purchased).toBe(6);
  });

  it('refuses a BUY quantity below the units already sold', async () => {
    open(1);
    fireEvent.change(screen.getAllByRole('spinbutton')[0], { target: { value: '1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(mocks.fetch).not.toHaveBeenCalled();
    expect(mocks.error).toHaveBeenCalledWith("Quantity can't be less than 2: that many are already sold or sent back.");
  });

  it('saves an existing SALE and its purchase relationships in one request and keeps a failed draft', async () => {
    mocks.fetch.mockResolvedValue(new Response(JSON.stringify({ error: 'Save rejected' }), { status: 400 }));
    open(0);
    const body = await save();
    expect(body.sales[0]).toMatchObject({ id: 'sale', quantity: 2, unit_price: 150, platform_id: 'market', payout_date: null });
    expect(body.inventory).toMatchObject({ vendor_id: 'vendor', payment_method_id: 'card' });
    await waitFor(() => expect(mocks.error).toHaveBeenCalledWith('Transaction update failed: Save rejected'));
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeTruthy();
    expect(mocks.invalidate).not.toHaveBeenCalled();
  });

  // A status changed elsewhere while the row was open (Mark Paid, a cash-out
  // sync, a purchase marked received) must survive a save that left it alone.
  describe('statuses', () => {
    const cashout = () => {
      mocks.inventory = [{
        ...purchase, status: 'SHIPPED_IN', receiving_status: 'INBOUND',
        sales: [{ ...purchase.sales[0], workflow_type: 'CASHOUT', workflow_status: 'WAITING_FOR_PAYMENT' }],
      }];
    };

    it('sends no sale status when it was left alone', async () => {
      cashout();
      open(0);
      const sale = (await save()).sales[0];
      expect(sale).not.toHaveProperty('workflow_status');
      expect(sale).not.toHaveProperty('status');
    });

    it('sends a sale step picked in the row', async () => {
      cashout();
      open(0);
      fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'SCANNED_IN' } });
      expect((await save()).sales[0].workflow_status).toBe('SCANNED_IN');
    });

    it('sends an old-style sale status only when it was changed', async () => {
      open(0);
      expect((await save()).sales[0]).not.toHaveProperty('status');
      cleanup();
      mocks.fetch.mockClear();
      open(0);
      fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'SHIPPED_OUT' } });
      expect((await save()).sales[0].status).toBe('SHIPPED_OUT');
    });

    it('sends no purchase status when it was left alone', async () => {
      cashout();
      open(1);
      expect((await save()).inventory).not.toHaveProperty('status');
    });

    it('sends a purchase status picked in the row', async () => {
      cashout();
      open(1);
      fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'On Hand' } });
      expect((await save()).inventory.status).toBe('On Hand');
    });
  });

  it('rejects fractional quantities before a request', async () => {
    open(1);
    fireEvent.change(screen.getAllByRole('spinbutton')[0], { target: { value: '1.5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(mocks.fetch).not.toHaveBeenCalled();
    expect(mocks.error).toHaveBeenCalledWith('Quantity must be a whole number above zero.');
  });
});
