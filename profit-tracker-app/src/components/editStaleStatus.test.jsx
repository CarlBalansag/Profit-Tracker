import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import TransactionDetailModal from './TransactionDetailModal';

// The Edit Transaction window sends a status only when it was changed in the
// window. A status changed elsewhere while it was open (Mark Paid, a cash-out
// sync, a dispute, a purchase marked received) must survive a save that only
// edits something else.

const mocks = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock('../hooks/useApi', () => ({
  apiFetch: mocks.fetch,
  useInvalidate: () => ({ all: vi.fn() }),
  useRefunds: () => ({ data: [], isLoading: false }),
  useRefundMutations: () => ({ add: { mutateAsync: vi.fn(), isPending: false }, remove: { mutateAsync: vi.fn(), isPending: false } }),
}));
vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));
vi.mock('./TransactionNotesPanel', () => ({ default: () => null }));

const purchase = {
  id: 'purchase', product_name: 'Echo Dot', qty_purchased: 1, qty_on_hand: 0, unit_purchase_cost: 100,
  sales_tax: 0, shipping_cost_inbound: 0, fees: 0, gift_card_amount: 0, purchase_date: '2026-11-18',
  status: 'SHIPPED_IN', receiving_status: 'INBOUND',
  sales: [{
    id: 'sale', quantity: 1, unit_price: 140, commission_fee: 0, sale_shipping: 0, status: 'SOLD',
    sale_date: '2026-11-20', workflow_type: 'CASHOUT', workflow_status: 'WAITING_FOR_PAYMENT',
  }],
};
const json = (body) => new Response(JSON.stringify(body), { status: 200 });

const openAndSave = async (edit, loaded = purchase) => {
  mocks.fetch.mockResolvedValueOnce(json(loaded));
  render(<TransactionDetailModal row={{ rawId: 'purchase', saleId: 'sale' }} onClose={vi.fn()} onSaved={vi.fn()} />);
  await waitFor(() => expect(screen.getByDisplayValue('Echo Dot')).toBeTruthy());
  edit();
  fireEvent.click(screen.getByRole('button', { name: 'Update Transaction' }));
  await waitFor(() => expect(mocks.fetch).toHaveBeenCalledTimes(2));
  return JSON.parse(mocks.fetch.mock.calls[1][1].body);
};

beforeEach(() => { mocks.fetch.mockResolvedValue(json({})); });
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('Edit Transaction: statuses changed elsewhere', () => {
  it('sends no status when only another field was edited', async () => {
    const payload = await openAndSave(() => {
      fireEvent.change(screen.getByDisplayValue('Echo Dot'), { target: { value: 'Echo Dot 5th gen' } });
    });
    expect(payload.inventory.product_name).toBe('Echo Dot 5th gen');
    expect(payload.inventory).not.toHaveProperty('status');
    expect(payload.sales[0]).not.toHaveProperty('workflow_status');
    expect(payload.sales[0]).not.toHaveProperty('status');
  });

  it('sends a status picked in the window', async () => {
    const payload = await openAndSave(() => {
      fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'On Hand' } });
      fireEvent.change(screen.getByLabelText('Sale Status'), { target: { value: 'SCANNED_IN' } });
    });
    expect(payload.inventory.status).toBe('On Hand');
    expect(payload.sales[0].workflow_status).toBe('SCANNED_IN');
    expect(payload.sales[0]).not.toHaveProperty('status');
  });

  // A sale from before Statuses steps edits its old status column instead.
  const legacy = { ...purchase, sales: [{ ...purchase.sales[0], workflow_type: null, workflow_status: null }] };

  it('sends no old-style sale status when it was left alone', async () => {
    const payload = await openAndSave(() => {}, legacy);
    expect(payload.sales[0]).not.toHaveProperty('status');
    expect(payload.sales[0]).not.toHaveProperty('workflow_status');
  });

  it('sends an old-style sale status picked in the window', async () => {
    const payload = await openAndSave(() => {
      fireEvent.change(screen.getByLabelText('Sale Status'), { target: { value: 'SHIPPED_OUT' } });
    }, legacy);
    expect(payload.sales[0].status).toBe('SHIPPED_OUT');
  });
});
