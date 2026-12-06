import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import Transactions from './Transactions';
import AddSale from './AddSale';
import TransactionDetailModal from '../components/TransactionDetailModal';

// Cancelled, Returned and Disputed are actions, not labels: picking one in a
// status dropdown opens the action that does the work (and asks what it
// needs), and never saves the label by itself.

const mocks = vi.hoisted(() => ({ fetch: vi.fn(), invalidate: vi.fn(), error: vi.fn(), inventory: [] }));

globalThis.ResizeObserver ??= class { observe() {} disconnect() {} };
vi.mock('../hooks/useApi', () => {
  const invalidate = { all: mocks.invalidate, inventory: mocks.invalidate, sales: mocks.invalidate, dashboard: mocks.invalidate };
  return {
    useInventory: () => ({ data: mocks.inventory }),
    usePlatforms: () => ({ data: [{ id: 'vendor', name: 'Store', type: 'Vendor' }, { id: 'market', name: 'Market', type: 'Marketplace' }] }),
    usePaymentMethods: () => ({ data: [{ id: 'card', name: 'Card' }] }),
    useBuyers: () => ({ data: [] }),
    useProductNote: () => ({ data: null }),
    useProductNoteMutations: () => ({ upsert: { mutate: vi.fn() }, remove: { mutate: vi.fn() } }),
    useInvalidate: () => invalidate,
    apiFetch: mocks.fetch,
  };
});
vi.mock('../context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1', username: 'Test' } }) }));
vi.mock('../components/ProductNoteButton', () => ({ default: () => null }));
vi.mock('../components/RecordNoteButton', () => ({ default: () => null }));
vi.mock('../components/RefundsPanel', () => ({ default: () => <p>Refunds panel</p> }));
vi.mock('../components/TransactionNotesPanel', () => ({ default: () => null }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: mocks.error } }));

const act = (action, label, flags = {}) => ({ action, label, requiresForm: false, destructive: false, secondary: true, ...flags });

const saleRecord = {
  id: 'sale', inventory_id: 'purchase', quantity: 2, unit_price: 150, commission_fee: 15, status: 'SOLD',
  workflow_status: 'AWAITING_SHIPMENT', workflow_type: 'STANDARD_MARKETPLACE', platform_id: 'market',
  platform: { name: 'Market' }, payout_date: null, refunded_qty: 0, restored_qty: 0,
  allowed_actions: [
    act('cancel_sale', 'Cancel Sale', { destructive: true }),
    act('report_dispute', 'Report Dispute', { destructive: true }),
    act('correct_status', 'Correct Workflow Step', { requiresForm: true }),
  ],
};

const purchaseRecord = (extra = {}) => ({
  id: 'purchase', product_name: 'Fixture', qty_purchased: 5, qty_on_hand: 3, unit_purchase_cost: 100,
  sales_tax: 0, shipping_cost_inbound: 0, fees: 0, gift_card_amount: 0, status: 'On Hand', receiving_status: 'ON_HAND',
  vendor_id: 'vendor', payment_method_id: 'card', vendor: { name: 'Store' }, payment_method: { name: 'Card' },
  purchase_date: '2026-11-01', refunds: [],
  allowed_actions: [act('correct_status', 'Correct Receiving Step', { requiresForm: true })],
  sales: [saleRecord],
  ...extra,
});

beforeEach(() => {
  localStorage.clear();
  mocks.inventory = [purchaseRecord()];
  mocks.fetch.mockResolvedValue(new Response('{}'));
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

const editRow = (label) => {
  render(<MemoryRouter><Transactions /></MemoryRouter>);
  const row = screen.getAllByText(label, { exact: true }).find((node) => node.closest('tr')).closest('tr');
  fireEvent.click(within(row).getByRole('button', { name: 'Edit row' }));
  return row;
};

describe('Transactions status dropdown', () => {
  it('choosing Cancelled on a sale opens Cancel Sale and sends nothing yet', () => {
    const row = editRow('SALE');
    fireEvent.change(within(row).getByRole('combobox', { name: 'Status' }), { target: { value: 'CANCELLED' } });
    const dialog = screen.getByRole('dialog', { name: 'Cancel Sale' });
    expect(dialog).toHaveTextContent('2 units will be restored to inventory');
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it('confirming runs the real action', async () => {
    const row = editRow('SALE');
    fireEvent.change(within(row).getByRole('combobox', { name: 'Status' }), { target: { value: 'CANCELLED' } });
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Cancel Sale' })).getByRole('button', { name: 'Cancel Sale' }));
    await waitFor(() => expect(mocks.fetch).toHaveBeenCalledOnce());
    expect(mocks.fetch.mock.calls[0][0]).toBe('/api/sales/sale/actions/cancel_sale');
  });

  it('a purchase can no longer be marked Disputed', () => {
    const row = editRow('BUY');
    const options = within(within(row).getByRole('combobox', { name: 'Status' })).getAllByRole('option').map((o) => o.value);
    expect(options).not.toContain('DISPUTED');
  });

  it('choosing Returned on a purchase opens the refund form', () => {
    const row = editRow('BUY');
    fireEvent.change(within(row).getByRole('combobox', { name: 'Status' }), { target: { value: 'RETURNED' } });
    expect(screen.getByRole('dialog', { name: /refund/i })).toBeInTheDocument();
    expect(mocks.fetch).not.toHaveBeenCalled();
  });
});

describe('cancelled purchases', () => {
  const notCharged = () => purchaseRecord({
    qty_on_hand: 0, cancelled_at: '2026-11-02T12:00:00Z', cancel_kind: 'not_charged', status: 'CANCELLED', sales: [],
  });

  it('shows Cancelled on Transactions', () => {
    mocks.inventory = [notCharged()];
    render(<MemoryRouter><Transactions /></MemoryRouter>);
    const row = screen.getAllByText('BUY', { exact: true }).find((node) => node.closest('tr')).closest('tr');
    expect(within(row).getByText('Cancelled')).toBeInTheDocument();
  });

  it('an old cancel still holding stock is left out of Record Sale', () => {
    mocks.inventory = [
      purchaseRecord({ id: 'kept', product_name: 'Kept item', sales: [] }),
      purchaseRecord({ id: 'old', product_name: 'Old cancel', cancelled_at: '2026-10-01T12:00:00Z', sales: [] }),
    ];
    render(<MemoryRouter><AddSale /></MemoryRouter>);
    const list = screen.getByRole('list', { name: 'In-stock items' });
    expect(within(list).getByText('Kept item')).toBeInTheDocument();
    expect(within(list).queryByText('Old cancel')).toBeNull();
  });
});

describe('detail window status', () => {
  it('choosing Returned on the purchase opens the refund form', async () => {
    mocks.fetch.mockResolvedValue(new Response(JSON.stringify(purchaseRecord())));
    render(<TransactionDetailModal row={{ rawId: 'purchase', status: 'On Hand' }} onClose={() => {}} onSaved={() => {}} />);
    const select = await screen.findByRole('combobox', { name: 'Status' });
    fireEvent.change(select, { target: { value: 'RETURNED' } });
    expect(screen.getByRole('dialog', { name: /refund/i })).toBeInTheDocument();
  });
});
