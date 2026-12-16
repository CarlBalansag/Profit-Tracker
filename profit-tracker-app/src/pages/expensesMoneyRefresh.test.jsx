// Expense saves change the totals on the Dashboard, Cash Flow, Credit Card
// and Goals, which keep their numbers for 10 minutes (and on disk). Each
// save, and the Undo on its toast, marks them out of date.
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import Expenses from './Expenses';

const mocks = vi.hoisted(() => ({ apiFetch: vi.fn(), success: vi.fn() }));
vi.mock('../hooks/useApi', () => ({
  apiFetch: mocks.apiFetch,
  usePaymentMethods: () => ({ data: [] }),
}));
vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: mocks.success }) }));

const MONEY_KEYS = [
  ['dashboard', 'all', 'This Month'],
  ['dashboard', 'cashflow', 'v2'],
  ['creditcard', '2026-12'],
  ['goals', 'progress'],
];
const json = (body) => ({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) });
const thisMonth = `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, '0')}-15T12:00:00.000Z`;

let qc;
const freshMoney = () => { for (const key of MONEY_KEYS) qc.setQueryData(key, { cached: true }); };
const moneyStale = () => MONEY_KEYS.every((key) => qc.getQueryState(key)?.isInvalidated === true);
const moneyFresh = () => MONEY_KEYS.every((key) => qc.getQueryState(key)?.isInvalidated === false);

beforeEach(() => {
  qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  freshMoney();
  mocks.apiFetch.mockImplementation(async (path, opts = {}) => {
    if (opts.method) return json({ id: 'exp-new', activity_id: 'act-1', success: true });
    if (path === '/api/expenses') return json([{ id: 'exp-1', name: 'Bubble mailers', amount: 20, date: thisMonth, category: 'OTHER', payment_method: null }]);
    if (path === '/api/recurring-expenses') return json([{ id: 'rec-1', name: 'Proxy plan', amount: 30, frequency: 'MONTHLY', start_date: thisMonth, active: true }]);
    return json([]);
  });
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

const renderPage = async () => {
  render(<QueryClientProvider client={qc}><MemoryRouter><Expenses /></MemoryRouter></QueryClientProvider>);
  await screen.findAllByText('Bubble mailers');
};
const undoFromToast = async () => {
  const withUndo = mocks.success.mock.calls.findLast(([, options]) => options?.action?.label === 'Undo');
  expect(withUndo).toBeTruthy();
  freshMoney();
  await withUndo[1].action.onClick();
};

describe('Expenses: money views refresh', () => {
  it('after adding an expense, and after its Undo', async () => {
    await renderPage();
    fireEvent.click(screen.getAllByRole('button', { name: /Add Expense/ })[0]);
    fireEvent.change(await screen.findByPlaceholderText('e.g. Bubble mailers'), { target: { value: 'Tape' } });
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '6.50' } });
    expect(moneyFresh()).toBe(true);
    fireEvent.click(screen.getAllByRole('button', { name: 'Add Expense' }).at(-1));
    await waitFor(() => expect(moneyStale()).toBe(true));

    await undoFromToast();
    expect(mocks.apiFetch).toHaveBeenCalledWith('/api/activity/act-1/undo', { method: 'POST' });
    await waitFor(() => expect(moneyStale()).toBe(true));
  });

  it('after editing an expense', async () => {
    await renderPage();
    fireEvent.click(screen.getAllByTitle('Edit').at(-1));
    fireEvent.click(await screen.findByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledWith('/api/expenses/exp-1', expect.objectContaining({ method: 'PUT' })));
    await waitFor(() => expect(moneyStale()).toBe(true));
  });

  it('after deleting an expense, and after its Undo', async () => {
    await renderPage();
    fireEvent.click(screen.getAllByTitle('Delete').at(-1));
    fireEvent.click(await screen.findByText('Delete', { selector: 'button' }));
    await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledWith('/api/expenses/exp-1', expect.objectContaining({ method: 'DELETE' })));
    await waitFor(() => expect(moneyStale()).toBe(true));

    await undoFromToast();
    await waitFor(() => expect(moneyStale()).toBe(true));
  });

  it('after deleting a recurring expense (it removes the expenses it made)', async () => {
    await renderPage();
    fireEvent.click(screen.getAllByTitle('Delete')[0]);
    expect(await screen.findByText('Delete recurring expense?')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Delete', { selector: 'button' }));
    await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledWith('/api/recurring-expenses/rec-1', expect.objectContaining({ method: 'DELETE' })));
    await waitFor(() => expect(moneyStale()).toBe(true));
  });

  it('not after a save that fails', async () => {
    mocks.apiFetch.mockImplementation(async (path, opts = {}) => {
      if (opts.method) return { ok: false, status: 500, json: async () => ({ error: 'Server down' }) };
      if (path === '/api/expenses') return json([{ id: 'exp-1', name: 'Bubble mailers', amount: 20, date: thisMonth, category: 'OTHER', payment_method: null }]);
      return json([]);
    });
    await renderPage();
    fireEvent.click(screen.getAllByTitle('Delete').at(-1));
    fireEvent.click(await screen.findByText('Delete', { selector: 'button' }));
    await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledWith('/api/expenses/exp-1', expect.objectContaining({ method: 'DELETE' })));
    expect(moneyFresh()).toBe(true);
  });
});
