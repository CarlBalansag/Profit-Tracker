import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import TodoItem from './TodoItem';

const mocks = vi.hoisted(() => ({ addPurchase: vi.fn(), addExpense: vi.fn(), dismiss: vi.fn(), refresh: vi.fn(), apiFetch: vi.fn(), success: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock('../../hooks/useApi', () => ({
  apiFetch: mocks.apiFetch,
  useEmailOrderMutations: () => ({
    payCheck: { mutateAsync: vi.fn(), isPending: false },
    declineCheck: { mutateAsync: vi.fn(), isPending: false },
    dismiss: { mutateAsync: mocks.dismiss, isPending: false },
    refresh: mocks.refresh,
  }),
  useEmailRuleMutations: () => ({
    addExpense: { mutateAsync: mocks.addExpense, isPending: false },
    addPurchase: { mutateAsync: mocks.addPurchase, isPending: false },
  }),
}));
vi.mock('sonner', () => ({ toast: { success: mocks.success, error: mocks.error, info: mocks.info } }));
afterEach(() => { cleanup(); vi.clearAllMocks(); });

const PREFILL = { order_id: 'o1', order_number: '111-1234567-1234567', purchase_date: '2026-11-28', vendor_id: 'amz', account_id: 'a1', qty: 10, total: '349.90', ship: 'Nick - SACRAMENTO, CA', cashout_connection_id: null };
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
const Where = () => { const l = useLocation(); return <div data-testid="where">{l.pathname}|{JSON.stringify(l.state)}</div>; };
const show = (entry) => render(
  <MemoryRouter initialEntries={['/todos']}>
    <Routes>
      <Route path="/todos" element={<TodoItem entry={entry} />} />
      <Route path="/add-transaction" element={<Where />} />
    </Routes>
  </MemoryRouter>,
);
const base = { group: 'purchases', urgency: 'info', actions: ['snooze', 'dismiss'], link: { kind: 'page', to: '/settings' }, type: 'email_add_purchase' };
const amazon = (cashout = null) => ({ ...base, key: 'email-add:o1', title: 'New Amazon Purchase', detail: 'Order #111-1234567-1234567', email_order: { id: 'o1', kind: 'purchase', merchant: 'amazon', cashout_connection_id: cashout } });

describe('New Amazon Purchase To-Do', () => {
  it('shows Log purchase and Personal, not Add purchase', () => {
    show(amazon());
    expect(screen.getByRole('button', { name: /^Log purchase:/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Personal:/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Add purchase/ })).not.toBeInTheDocument();
  });

  it('Log purchase opens Add Transaction with the email prefill', async () => {
    mocks.apiFetch.mockResolvedValue(json(PREFILL));
    show(amazon());
    fireEvent.click(screen.getByRole('button', { name: /^Log purchase:/ }));
    const where = await screen.findByTestId('where');
    expect(mocks.apiFetch).toHaveBeenCalledWith('/api/email/orders/o1/prefill');
    expect(where.textContent).toBe(`/add-transaction|${JSON.stringify({ emailPrefill: PREFILL })}`);
    expect(mocks.addPurchase).not.toHaveBeenCalled();
  });

  it('says why when the prefill cannot be loaded and stays on the To-Do', async () => {
    mocks.apiFetch.mockResolvedValue(json({ error: 'Order not found.' }, 404));
    show(amazon());
    fireEvent.click(screen.getByRole('button', { name: /^Log purchase:/ }));
    await waitFor(() => expect(mocks.error).toHaveBeenCalledWith('Order not found.'));
    expect(screen.queryByTestId('where')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Log purchase:/ })).toBeEnabled();
  });

  it('an order already logged (409) says so briefly, refreshes the To-Do and opens nothing', async () => {
    mocks.apiFetch.mockResolvedValue(json({ error: 'This order is already logged.' }, 409));
    show(amazon());
    fireEvent.click(screen.getByRole('button', { name: /^Log purchase:/ }));
    await waitFor(() => expect(mocks.info).toHaveBeenCalledWith('Already logged.'));
    expect(mocks.refresh).toHaveBeenCalled();
    expect(mocks.error).not.toHaveBeenCalled();
    expect(screen.queryByTestId('where')).not.toBeInTheDocument();
  });

  it('Personal sets the order aside', async () => {
    mocks.dismiss.mockResolvedValue({});
    show(amazon());
    fireEvent.click(screen.getByRole('button', { name: /^Personal:/ }));
    await waitFor(() => expect(mocks.dismiss).toHaveBeenCalledWith({ id: 'o1' }));
  });

  it('other stores keep Add purchase and Personal', () => {
    show({ ...base, key: 'email-add:o3', title: 'Add this Target order as a purchase?', email_order: { id: 'o3', kind: 'purchase', merchant: 'target' } });
    expect(screen.getByRole('button', { name: /^Add purchase:/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Log purchase/ })).not.toBeInTheDocument();
  });
});
