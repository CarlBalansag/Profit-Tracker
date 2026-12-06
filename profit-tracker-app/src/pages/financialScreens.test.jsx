import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import AddSale from './AddSale';
import AddTransaction from './AddTransaction';
import Inventory from './Inventory';
import TransactionDetailModal from '../components/TransactionDetailModal';

const mocks = vi.hoisted(() => ({ apiFetch: vi.fn(), inventory: [], platforms: [], cards: [] }));
vi.mock('../hooks/useApi', () => ({
  useRefunds: () => ({ data: [], isLoading: false }),
  useRefundMutations: () => ({ add: { mutateAsync: vi.fn(), isPending: false }, remove: { mutateAsync: vi.fn(), isPending: false } }),
  apiFetch: mocks.apiFetch,
  useInventory: () => ({ data: mocks.inventory }),
  usePlatforms: () => ({ data: mocks.platforms }),
  usePaymentMethods: () => ({ data: mocks.cards }),
  useBuyers: () => ({ data: [] }),
  useProductNames: () => ({ data: [] }),
  useRecentTransaction: () => ({ data: null }),
  useProductNote: () => ({ data: null }),
  useProductNoteMutations: () => ({ upsert: { mutate: vi.fn() }, remove: { mutate: vi.fn() } }),
  useInvalidate: () => ({ all: vi.fn() }),
}));
vi.mock('../components/ProductNoteButton', () => ({ default: () => null }));
vi.mock('../components/RecordNoteButton', () => ({ default: () => null }));
vi.mock('../components/TransactionNotesPanel', () => ({ default: () => null }));

const purchase = {
  id: 'purchase', product_name: 'Fixture item', vendor_id: 'vendor', payment_method_id: 'card',
  qty_purchased: 2, qty_on_hand: 1, unit_purchase_cost: 100, sales_tax: 10, shipping_cost_inbound: 6,
  fees: 4, gift_card_amount: 20, purchase_date: '2026-09-01', vendor: { name: 'Vendor' },
  sales: [{ id: 'sale', quantity: 1, unit_price: 140, commission_fee: 10, sale_shipping: 8, status: 'SOLD', sale_date: '2026-09-02' }],
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.inventory = [purchase];
  mocks.platforms = [{ id: 'vendor', name: 'Vendor', type: 'Vendor' }];
  mocks.cards = [{ id: 'card', name: 'Card', default_cashback_rate: 2 }];
});
afterEach(cleanup);

describe('financial screen regression', () => {
  it('allocates purchase fees and cashback in Add Transaction partial-sale preview', () => {
    localStorage.setItem('add_transaction_draft', JSON.stringify({
      ts: Date.now(),
      data: { ...purchase, qty_sold: 1, sale_price: 140, commission_fee: 10, sale_shipping: 8, sale_tab: 'marketplace' },
    }));
    render(<MemoryRouter><AddTransaction /></MemoryRouter>);
    fireEvent.click(screen.getByRole('switch', { name: /Has this item been sold/ }));
    expect(screen.getByText('+$24.00')).toBeTruthy();
    expect(screen.getByText(/Includes \$2.00 cashback/)).toBeTruthy();
    expect(screen.queryByText('Include tax in cashback')).toBeNull();
    localStorage.clear();
  });

  it('lets Add Transaction override either the cashback rate or amount', () => {
    localStorage.clear();
    render(<MemoryRouter><AddTransaction /></MemoryRouter>);
    fireEvent.change(document.querySelector('input[name="unit_purchase_cost"]'), { target: { value: '100' } });
    fireEvent.change(document.querySelector('select[name="payment_method_id"]'), { target: { name: 'payment_method_id', value: 'card' } });

    const rateInput = screen.getByLabelText('Cashback Rate %');
    const amountInput = screen.getByLabelText('Cashback Amount');
    expect(rateInput.readOnly).toBe(false);
    expect(amountInput.readOnly).toBe(false);
    expect(Number(rateInput.value)).toBe(2);
    expect(Number(amountInput.value)).toBe(2);

    fireEvent.change(rateInput, { target: { value: '5' } });
    expect(Number(amountInput.value)).toBe(5);

    fireEvent.change(amountInput, { target: { value: '7' } });
    expect(Number(rateInput.value)).toBe(7);
  });

  it('describes a points card in points while saving the same dollar value', () => {
    localStorage.clear();
    // 2x at 1.5 cents = 3% in dollars.
    mocks.cards = [{ id: 'card', name: 'Blue Business Plus', reward_type: 'points', points_base_rate: 2, point_value_cents: 1.5, default_cashback_rate: 3, rewards_label: 'Membership Rewards points' }];
    render(<MemoryRouter><AddTransaction /></MemoryRouter>);
    fireEvent.change(document.querySelector('input[name="unit_purchase_cost"]'), { target: { value: '100' } });
    fireEvent.change(document.querySelector('select[name="payment_method_id"]'), { target: { name: 'payment_method_id', value: 'card' } });

    expect(screen.queryByLabelText('Cashback Rate %')).toBeNull();
    expect(Number(screen.getByLabelText('Points Value %').value)).toBe(3);
    expect(Number(screen.getByLabelText('Points Value').value)).toBe(3);
    expect(screen.getByText('2x Membership Rewards points × 1.5¢ ≈ 3%')).toBeTruthy();
    expect(screen.getByText('≈ 200 pts')).toBeTruthy();
  });

  it('shows allocated remaining purchase value on Inventory', () => {
    render(<MemoryRouter><Inventory /></MemoryRouter>);
    expect(screen.getAllByText('$100.00').length).toBe(2);
    expect(screen.queryByText('$120.00')).toBeNull();
  });

  it('includes purchase fees in Add Sale profit preview', () => {
    render(<MemoryRouter><AddSale /></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: /Fixture item/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Open sale' }));
    const fill = (name, value) => fireEvent.change(document.querySelector(`input[name="${name}"]`), { target: { value } });
    fill('unit_price', '140');
    fill('commission_fee', '10');
    fill('sale_shipping', '8');
    expect(screen.getAllByText('+$22.00').length).toBeGreaterThan(0);
    expect(screen.queryByText('+$24.00')).toBeNull();
  });

  it('uses sold cost and sold cashback for partial-sale editor summary, not full-batch cost', async () => {
    mocks.apiFetch.mockResolvedValue(new Response(JSON.stringify(purchase), { status: 200 }));
    render(<TransactionDetailModal row={{ rawId: 'purchase', status: 'SOLD' }} platforms={mocks.platforms}
      paymentMethods={mocks.cards} onClose={vi.fn()} onSaved={vi.fn()} />);
    await waitFor(() => expect(screen.getByText('Realized Profit + Cashback')).toBeTruthy());
    expect(screen.getAllByText('+$24.00').length).toBeGreaterThan(0);
    expect(screen.queryByText('-$74.00')).toBeNull();
    expect(screen.getByText(/Includes \$2.00 sold-unit cashback/)).toBeTruthy();
  });

  it('lets the expanded transaction editor override cashback and saves both values', async () => {
    mocks.apiFetch
      .mockResolvedValueOnce(new Response(JSON.stringify(purchase), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(purchase), { status: 200 }));
    render(<TransactionDetailModal row={{ rawId: 'purchase', status: 'SOLD' }} platforms={mocks.platforms}
      paymentMethods={mocks.cards} onClose={vi.fn()} onSaved={vi.fn()} />);
    await waitFor(() => expect(screen.getByText('Payment & Cashback')).toBeTruthy());

    const rateInput = screen.getByLabelText('Cashback %');
    const amountInput = screen.getByLabelText('Cashback $');
    fireEvent.change(rateInput, { target: { value: '5' } });
    expect(Number(amountInput.value)).toBe(10);
    fireEvent.click(screen.getByRole('button', { name: 'Update Transaction' }));

    await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledTimes(2));
    const body = JSON.parse(mocks.apiFetch.mock.calls[1][1].body);
    expect(body.inventory.cashback_rate).toBe(5);
    expect(body.inventory.cashback_earned).toBe(10);
  });

  it('excludes a cancelled sale from the editor realized profit summary', async () => {
    mocks.apiFetch.mockResolvedValue(new Response(JSON.stringify({ ...purchase, sales: [{ ...purchase.sales[0], status: 'CANCELLED' }] }), { status: 200 }));
    render(<TransactionDetailModal row={{ rawId: 'purchase', status: 'SOLD' }} platforms={mocks.platforms}
      paymentMethods={mocks.cards} onClose={vi.fn()} onSaved={vi.fn()} />);
    await waitFor(() => expect(screen.getByText('Realized Profit + Cashback')).toBeTruthy());
    expect(screen.getAllByText('+$0.00').length).toBeGreaterThan(0);
  });

  // A sale voided through a status-workflow action endpoint carries the
  // exclusion on workflow_status; the legacy `status` the UI reads can still
  // say SOLD. The summary must exclude it just the same.
  it('excludes a sale whose workflow_status says cancelled while the legacy status says SOLD', async () => {
    const voided = { ...purchase.sales[0], status: 'SOLD', workflow_status: 'CANCELLED' };
    mocks.apiFetch.mockResolvedValue(new Response(JSON.stringify({ ...purchase, sales: [voided] }), { status: 200 }));
    render(<TransactionDetailModal row={{ rawId: 'purchase', status: 'SOLD' }} platforms={mocks.platforms}
      paymentMethods={mocks.cards} onClose={vi.fn()} onSaved={vi.fn()} />);
    await waitFor(() => expect(screen.getByText('Realized Profit + Cashback')).toBeTruthy());
    expect(screen.getAllByText('+$0.00').length).toBeGreaterThan(0);
  });
});
