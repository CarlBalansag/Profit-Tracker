// Edit Transaction: marking an order charged, and leaving it alone.
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import TransactionDetailModal from './TransactionDetailModal';
import { localToday } from '../utils/returnWindow';

const mocks = vi.hoisted(() => ({ apiFetch: vi.fn(), refundChanged: null }));
vi.mock('../hooks/useApi', () => ({
  useRefunds: () => ({ data: [], isLoading: false }),
  useRefundMutations: () => ({ add: { mutateAsync: vi.fn(), isPending: false }, remove: { mutateAsync: vi.fn(), isPending: false } }),
  apiFetch: mocks.apiFetch,
  useInvalidate: () => ({ all: vi.fn() }),
  useProductNote: () => ({ data: null }),
  useProductNoteMutations: () => ({ upsert: { mutate: vi.fn() }, remove: { mutate: vi.fn() } }),
}));
vi.mock('./ProductNoteButton', () => ({ default: () => null }));
vi.mock('./RefundsPanel', () => ({ default: ({ kind, onChanged }) => { if (kind === 'purchase') mocks.refundChanged = onChanged; return null; } }));
vi.mock('./RecordNoteButton', () => ({ default: () => null }));
vi.mock('./TransactionNotesPanel', () => ({ default: () => null }));

const CARDS = [{ id: 'cc', name: 'Visa', type: 'Credit' }, { id: 'dc', name: 'Checking', type: 'Debit' }];
const json = (body) => new Response(JSON.stringify(body), { status: 200 });
const open = async (extra = {}, cards = CARDS) => {
  mocks.apiFetch.mockResolvedValueOnce(json({
    id: 'p', product_name: 'Console', qty_purchased: 1, qty_on_hand: 1, unit_purchase_cost: 100, sales_tax: 0, shipping_cost_inbound: 0, fees: 0,
    gift_card_amount: 0, purchase_date: '2026-12-01T12:00:00.000Z', payment_method_id: 'cc', receiving_status: 'PURCHASED', status: 'PURCHASED',
    not_charged_yet: true, card_charged_date: null, sales: [], ...extra,
  }));
  render(<TransactionDetailModal row={{ rawId: 'p', status: 'PURCHASED' }} paymentMethods={cards} onClose={vi.fn()} onSaved={vi.fn()} />);
  await waitFor(() => expect(screen.getByLabelText('Tracking Number')).toBeInTheDocument());
};
const box = () => screen.queryByRole('checkbox', { name: 'Not charged yet' });
const sent = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'Update Transaction' }));
  await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledWith('/api/inventory/p/transaction', expect.anything()));
  return JSON.parse(mocks.apiFetch.mock.calls.find(([url]) => url === '/api/inventory/p/transaction')[1].body).inventory;
};

beforeEach(() => { vi.clearAllMocks(); mocks.apiFetch.mockResolvedValue(json({})); });
afterEach(cleanup);

describe('Edit Transaction: Not charged yet', () => {
  it('an edit that leaves it alone sends neither field', async () => {
    await open();
    expect(box()).toBeChecked();
    const body = await sent();
    expect(body).not.toHaveProperty('not_charged_yet');
    expect(body).not.toHaveProperty('card_charged_date');
  });

  it('unticking fills in today, which can be changed', async () => {
    await open();
    fireEvent.click(box());
    const date = screen.getByLabelText('Card charged on (optional)');
    expect(date).toHaveValue(localToday());
    fireEvent.change(date, { target: { value: '2026-12-05' } });
    expect(await sent()).toMatchObject({ not_charged_yet: false, card_charged_date: '2026-12-05' });
  });

  it('adding tracking hides the box and marks it charged', async () => {
    await open();
    fireEvent.change(screen.getByLabelText('Tracking Number'), { target: { value: '1Z999AA10123456784' } });
    expect(box()).toBeNull();
    // No date: the server uses today, or the day it was charged meanwhile.
    const body = await sent();
    expect(body.not_charged_yet).toBe(false);
    expect(body).not.toHaveProperty('card_charged_date');
  });

  it.each([
    ['waiting', {}],
    ['charged later', { not_charged_yet: false, card_charged_date: '2026-12-05T12:00:00.000Z' }],
  ])('an order %s is left alone while the cards have not loaded', async (_, extra) => {
    await open(extra, []);
    const body = await sent();
    expect(body).not.toHaveProperty('not_charged_yet');
    expect(body).not.toHaveProperty('card_charged_date');
  });

  it('knows a credit card from the purchase itself', async () => {
    await open({ payment_method: CARDS[0] }, []);
    expect(box()).toBeChecked();
  });

  it('a refund recorded in the open window keeps the charge it made', async () => {
    await open();
    mocks.apiFetch.mockResolvedValueOnce(json({ refunded_amount: 5, refunded_qty: 0, qty_on_hand: 1, not_charged_yet: false, card_charged_date: '2026-12-08T12:00:00.000Z', sales: [] }));
    await act(() => mocks.refundChanged());
    expect(box()).toBeNull();
    expect(screen.getByLabelText('Card charged on (optional)')).toHaveValue('2026-12-08');
    const body = await sent();
    expect(body).not.toHaveProperty('not_charged_yet');
    expect(body).not.toHaveProperty('card_charged_date');
  });

  it.each([
    ['is on hand', { receiving_status: 'ON_HAND', not_charged_yet: false }],
    ['was cancelled', { cancelled_at: '2026-12-03T00:00:00.000Z', not_charged_yet: false }],
    ['was refunded in part', { refunded_amount: 5, not_charged_yet: false }],
    ['is on a debit card', { payment_method_id: 'dc', not_charged_yet: false }],
  ])('has no box when the order %s', async (_, extra) => {
    await open(extra);
    expect(box()).toBeNull();
  });
});
