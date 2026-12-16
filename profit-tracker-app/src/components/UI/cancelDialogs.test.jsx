import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import ContextualActions from './ContextualActions';
import MoreActionsMenu from './MoreActionsMenu';
import TodoItem from '../Todos/TodoItem';

// Cancel asks whether the store charged you; Mark Return Received asks what
// you gave the buyer back when they kept some units; a review To-Do offers its
// answers as buttons.

const mocks = vi.hoisted(() => ({ apiFetch: vi.fn(), invalidate: vi.fn(), success: vi.fn(), error: vi.fn() }));
vi.mock('../../hooks/useApi', () => ({
  apiFetch: mocks.apiFetch,
  useInvalidate: () => ({ all: mocks.invalidate, inventory: mocks.invalidate, sales: mocks.invalidate, dashboard: mocks.invalidate, todos: mocks.invalidate }),
}));
vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { success: mocks.success, error: mocks.error }) }));
vi.mock('../RefundsPanel', () => ({ default: () => <p>Refunds panel</p> }));

const act = (action, label, flags = {}) => ({ action, label, requiresForm: false, destructive: false, secondary: false, ...flags });
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
const bodyOf = (call) => JSON.parse(call[1].body);

const wrap = (ui) => render(
  <QueryClientProvider client={new QueryClient()}><MemoryRouter>{ui}</MemoryRouter></QueryClientProvider>,
);

beforeEach(() => { mocks.apiFetch.mockResolvedValue(json({ id: 'x', activity_id: 'a1' })); });
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('Cancel asks whether you were charged', () => {
  const purchase = {
    id: 'inv1', receiving_status: 'PRE_ORDER', qty_purchased: 2, qty_on_hand: 2,
    allowed_actions: [act('cancel', 'Cancel', { destructive: true })],
  };

  it('offers both answers', () => {
    wrap(<ContextualActions record={purchase} kind="inventory" />);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    const dialog = screen.getByRole('dialog', { name: 'Cancel purchase' });
    expect(within(dialog).getByRole('button', { name: "I wasn't charged" })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'I was charged — record the refund' })).toBeInTheDocument();
  });

  it("I wasn't charged sends charged: false", async () => {
    wrap(<ContextualActions record={purchase} kind="inventory" />);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: "I wasn't charged" }));
    await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledOnce());
    expect(mocks.apiFetch.mock.calls[0][0]).toBe('/api/inventory/inv1/actions/cancel');
    expect(bodyOf(mocks.apiFetch.mock.calls[0])).toEqual({ charged: false });
  });

  it('I was charged sends charged: true', async () => {
    wrap(<ContextualActions record={purchase} kind="inventory" />);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'I was charged — record the refund' }));
    await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledOnce());
    expect(bodyOf(mocks.apiFetch.mock.calls[0])).toEqual({ charged: true });
  });

  it('the More menu asks the same', async () => {
    wrap(<MoreActionsMenu record={{ ...purchase, allowed_actions: [act('cancel', 'Cancel', { destructive: true, secondary: true })] }} kind="inventory" />);
    fireEvent.click(screen.getByRole('button', { name: /more actions/i }));
    fireEvent.click(screen.getByRole('menuitem', { name: /^Cancel/ }));
    fireEvent.click(screen.getByRole('button', { name: "I wasn't charged" }));
    await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledOnce());
    expect(bodyOf(mocks.apiFetch.mock.calls[0])).toEqual({ charged: false });
  });
});

describe('Mark Return Received', () => {
  const sale = {
    id: 'sale1', quantity: 2, unit_price: 150, refunded_qty: 0, restored_qty: 0, workflow_status: 'RETURN_IN_PROGRESS',
    allowed_actions: [act('mark_returned', 'Mark Return Received', { requiresForm: true, destructive: true })],
  };
  const openForm = () => {
    wrap(<ContextualActions record={sale} kind="sale" />);
    fireEvent.click(screen.getByRole('button', { name: 'Mark Return Received…' }));
    return screen.getByRole('dialog', { name: 'Mark Return Received' });
  };

  it('a full return asks no refund', () => {
    const dialog = openForm();
    expect(within(dialog).getByLabelText('Quantity received back')).toHaveValue(2);
    expect(within(dialog).queryByLabelText('Refund to buyer ($)')).toBeNull();
  });

  it('a partial return sends the refund, defaulting to the price of the units back', async () => {
    const dialog = openForm();
    fireEvent.change(within(dialog).getByLabelText('Quantity received back'), { target: { value: '1' } });
    expect(within(dialog).getByLabelText('Refund to buyer ($)')).toHaveValue(150);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledOnce());
    expect(bodyOf(mocks.apiFetch.mock.calls[0])).toEqual({ quantity: 1, refund_amount: 150 });
  });
});

describe('review To-Do', () => {
  const entry = {
    key: 'review-cancel:inv1', type: 'status_review', group: 'bookkeeping', urgency: 'soon',
    title: 'Cancelled order: were you charged?', detail: 'Fixture · marked Cancelled but never settled.',
    link: { kind: 'transaction', inventoryId: 'inv1', saleId: null },
    choices: [{ id: 'not_charged', label: "Wasn't charged" }, { id: 'charged', label: 'Charged, then refunded' }],
    actions: ['snooze', 'dismiss'],
  };

  it('shows one button per answer and posts the one picked', async () => {
    wrap(<ul><TodoItem entry={entry} onAct={() => {}} onEdit={() => {}} /></ul>);
    expect(screen.getByRole('button', { name: /Charged, then refunded/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Wasn't charged/ }));
    await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledOnce());
    expect(mocks.apiFetch.mock.calls[0][0]).toBe('/api/todos/status-review/review-cancel%3Ainv1');
    expect(bodyOf(mocks.apiFetch.mock.calls[0])).toEqual({ choice: 'not_charged' });
  });

  it('Record the refund opens the refund form for the purchase', async () => {
    const returned = {
      ...entry, key: 'review-returned:inv1', choices: [{ id: 'record_refund', label: 'Record the refund' }, { id: 'not_returned', label: "It wasn't returned" }],
    };
    mocks.apiFetch.mockImplementation(async (url) => (url.startsWith('/api/todos')
      ? json({ open: 'refund_form', activity_id: null })
      : json({ id: 'inv1', product_name: 'Fixture', qty_on_hand: 1 })));
    wrap(<ul><TodoItem entry={returned} onAct={() => {}} onEdit={() => {}} /></ul>);
    fireEvent.click(screen.getByRole('button', { name: /Record the refund/ }));
    expect(await screen.findByRole('dialog', { name: /refund/i })).toBeInTheDocument();
  });
});
