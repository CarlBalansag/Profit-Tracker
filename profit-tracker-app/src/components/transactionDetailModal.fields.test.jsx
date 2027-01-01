import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toast } from 'sonner';
import TransactionDetailModal from './TransactionDetailModal';

// The Edit Transaction window shows a sale's tracking number, its extra boxes,
// what kind of sale it is and the payment received. Tracking is saved through
// the sale's own route (it moves a first number to Outbound and shares boxes
// across one sale); everything else still saves in one batch.

const mocks = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock('../hooks/useApi', () => ({
  useRefunds: () => ({ data: [], isLoading: false }),
  useRefundMutations: () => ({ add: { mutateAsync: vi.fn(), isPending: false }, remove: { mutateAsync: vi.fn(), isPending: false } }),
  apiFetch: mocks.apiFetch,
  useInvalidate: () => ({ all: vi.fn(), inventory: vi.fn(), sales: vi.fn(), dashboard: vi.fn(), todos: vi.fn() }),
  useProductNote: () => ({ data: null }),
  useProductNoteMutations: () => ({ upsert: { mutate: vi.fn() }, remove: { mutate: vi.fn() } }),
}));
vi.mock('./ProductNoteButton', () => ({ default: () => null }));
vi.mock('./RecordNoteButton', () => ({ default: () => null }));
vi.mock('./TransactionNotesPanel', () => ({ default: () => null }));
vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));

const sale = (extra = {}) => ({
  id: 'sale', quantity: 1, unit_price: 140, commission_fee: 0, sale_shipping: 0, status: 'SOLD',
  sale_date: '2026-11-20', workflow_type: 'CASHOUT', workflow_status: 'OUTBOUND',
  tracking_number: '551202675442', extra_tracking_numbers: ['TBA337081833547'], ...extra,
});
const purchase = (saleExtra) => ({
  id: 'purchase', product_name: 'Echo Dot', qty_purchased: 1, qty_on_hand: 0, unit_purchase_cost: 100,
  sales_tax: 0, shipping_cost_inbound: 0, fees: 0, gift_card_amount: 0, purchase_date: '2026-11-18',
  sales: [sale(saleExtra)],
});
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
const callsTo = (path) => mocks.apiFetch.mock.calls.filter(([url]) => url === path);

const openModal = async (saleExtra) => {
  mocks.apiFetch.mockResolvedValueOnce(json(purchase(saleExtra)));
  const onClose = vi.fn();
  render(<TransactionDetailModal row={{ rawId: 'purchase', status: 'SOLD' }} paymentMethods={[]} onClose={onClose} onSaved={vi.fn()} />);
  await waitFor(() => expect(screen.getByLabelText('Sale tracking number')).toBeInTheDocument());
  return onClose;
};
const save = () => fireEvent.click(screen.getByRole('button', { name: 'Update Transaction' }));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.apiFetch.mockResolvedValue(json({}));
});
afterEach(cleanup);

describe('Edit Transaction: sale tracking, boxes, type and payment', () => {
  it('shows the tracking number, each extra box and the sale type', async () => {
    await openModal();
    expect(screen.getByLabelText('Sale tracking number')).toHaveValue('551202675442');
    expect(screen.getByLabelText('Box 2 tracking number')).toHaveValue('TBA337081833547');
    expect(screen.getByText('Cash-out / instant payout')).toBeInTheDocument();
  });

  it('sends no tracking when it is unchanged', async () => {
    const onClose = await openModal();
    save();
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(callsTo('/api/inventory/purchase/transaction')).toHaveLength(1);
    expect(callsTo('/api/sales/sale')).toHaveLength(0);
    const sale = JSON.parse(callsTo('/api/inventory/purchase/transaction')[0][1].body).sales[0];
    expect(sale).not.toHaveProperty('tracking_number');
    expect(sale).not.toHaveProperty('extra_tracking_numbers');
  });

  // The sale's own entry in the one save (the server applies the tracking rules).
  const savedSale = () => JSON.parse(callsTo('/api/inventory/purchase/transaction')[0][1].body).sales[0];

  it('sends a changed number and boxes with the save, in one request', async () => {
    const onClose = await openModal();
    fireEvent.change(screen.getByLabelText('Sale tracking number'), { target: { value: '1Z999AA10123456784' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add another box' }));
    fireEvent.change(screen.getByLabelText('Box 3 tracking number'), { target: { value: ' 9400111899223344556677 ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Remove box 2' }));
    save();
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(callsTo('/api/sales/sale')).toHaveLength(0);
    expect(savedSale()).toMatchObject({ tracking_number: '1Z999AA10123456784', extra_tracking_numbers: ['9400111899223344556677'] });
  });

  it('sends a second carrier with its own box, and keeps it there when another box goes', async () => {
    const USPS = '9261290100000000000018';
    const onClose = await openModal({ extra_tracking_numbers: ['TBA337081833547', '387200000148'], handoff_tracking_numbers: ['', '', USPS] });
    expect(screen.getByLabelText("Second carrier's tracking number, box 3")).toHaveValue(USPS);
    fireEvent.click(screen.getByRole('button', { name: 'Remove box 2' }));
    save();
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(savedSale()).toMatchObject({ extra_tracking_numbers: ['387200000148'], handoff_tracking_numbers: ['', USPS] });
  });

  it('clearing the number clears the boxes too', async () => {
    await openModal();
    fireEvent.change(screen.getByLabelText('Sale tracking number'), { target: { value: '' } });
    expect(screen.queryByLabelText('Box 2 tracking number')).toBeNull();
    save();
    await waitFor(() => expect(callsTo('/api/inventory/purchase/transaction')).toHaveLength(1));
    expect(savedSale()).toMatchObject({ tracking_number: null, extra_tracking_numbers: [] });
  });

  it('stays open and says why when the tracking is refused (nothing is saved)', async () => {
    const onClose = await openModal({ tracking_number: null, extra_tracking_numbers: [] });
    mocks.apiFetch.mockImplementation(async (url) => (url === '/api/inventory/purchase/transaction'
      ? json({ error: 'A tracking number cannot be added to a sale that is not awaiting shipment' }, 400)
      : json({})));
    fireEvent.change(screen.getByLabelText('Sale tracking number'), { target: { value: '1Z999AA10123456784' } });
    save();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/A tracking number cannot be added/)));
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Sale tracking number')).toBeInTheDocument();
  });

  it('shows the payment received, which Mark Paid records', async () => {
    await openModal({ workflow_status: 'PAID', paid_at: '2026-11-28T12:00:00.000Z', paid_amount: '83.79', payout_account: 'Business Checking' });
    expect(screen.getByText(/\$83\.79/)).toBeInTheDocument();
    expect(screen.getByText(/into Business Checking/)).toBeInTheDocument();
  });
});

describe('Edit Transaction: picking Paid', () => {
  it('opens the payment form instead of saving the label', async () => {
    await openModal({ workflow_status: 'WAITING_FOR_PAYMENT', allowed_actions: [{ action: 'correct_status' }] });
    fireEvent.change(screen.getByLabelText('Sale Status'), { target: { value: 'PAID' } });
    const dialog = await screen.findByRole('dialog', { name: 'Mark Paid' });
    expect(dialog).toBeInTheDocument();
    expect(screen.getByLabelText('Amount received')).toHaveValue(140);
    expect(screen.getByLabelText('Sale Status')).toHaveValue('WAITING_FOR_PAYMENT');
    expect(callsTo('/api/inventory/purchase/transaction')).toHaveLength(0);
  });
});

describe('Edit Transaction: recording a payment with other edits waiting', () => {
  const waiting = { workflow_status: 'WAITING_FOR_PAYMENT', allowed_actions: [{ action: 'correct_status' }] };
  const paid = { workflow_status: 'PAID', status: 'PAID', paid_at: '2026-12-20T12:00:00.000Z', paid_amount: '140' };
  const pay = async () => {
    mocks.apiFetch.mockImplementation(async (url, options) => (url === '/api/inventory/purchase' && !options?.method
      ? json(purchase(paid)) : json({ id: 'sale', ...paid })));
    fireEvent.change(screen.getByLabelText('Sale Status'), { target: { value: 'PAID' } });
    fireEvent.change(await screen.findByLabelText('Payment date'), { target: { value: '2026-12-20' } });
    fireEvent.click(screen.getByRole('button', { name: 'Record Payment' }));
    await waitFor(() => expect(screen.getByLabelText('Sale Status')).toHaveValue('PAID'));
  };

  it('keeps them, shows the payment, and saves them with Update', async () => {
    const onClose = await openModal(waiting);
    fireEvent.change(screen.getByPlaceholderText('Product name'), { target: { value: 'Echo Dot Max' } });
    fireEvent.change(screen.getByLabelText('Box 2 tracking number'), { target: { value: '387200000148' } });
    await pay();
    expect(screen.getByPlaceholderText('Product name')).toHaveValue('Echo Dot Max');
    expect(screen.getByLabelText('Box 2 tracking number')).toHaveValue('387200000148');
    expect(screen.getByText(/· \$140\.00/)).toBeInTheDocument();
    save();
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const body = JSON.parse(callsTo('/api/inventory/purchase/transaction')[0][1].body);
    expect(body.inventory.product_name).toBe('Echo Dot Max');
    expect(body.sales[0].extra_tracking_numbers).toEqual(['387200000148']);
    // The payment is already saved: Update must not send a status over it.
    expect(body.sales[0]).not.toHaveProperty('workflow_status');
  });

  it('the payment wins over a different step picked before it', async () => {
    const onClose = await openModal(waiting);
    fireEvent.change(screen.getByLabelText('Sale Status'), { target: { value: 'SCANNED_IN' } });
    await pay();
    save();
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(JSON.parse(callsTo('/api/inventory/purchase/transaction')[0][1].body).sales[0]).not.toHaveProperty('workflow_status');
  });

  it('Escape closes only the payment form', async () => {
    const onClose = await openModal(waiting);
    fireEvent.change(screen.getByLabelText('Sale Status'), { target: { value: 'PAID' } });
    await screen.findByRole('dialog', { name: 'Mark Paid' });
    fireEvent.keyDown(document.body, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Mark Paid' })).toBeNull());
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
