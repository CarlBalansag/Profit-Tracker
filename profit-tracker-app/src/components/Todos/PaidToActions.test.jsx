import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import TodoItem from './TodoItem';

const mocks = vi.hoisted(() => ({ apiFetch: vi.fn(), success: vi.fn(), error: vi.fn() }));
vi.mock('../../hooks/useApi', () => ({ apiFetch: mocks.apiFetch, useInvalidate: () => ({ all: vi.fn() }) }));
vi.mock('sonner', () => ({ toast: { success: mocks.success, error: mocks.error } }));
afterEach(() => { cleanup(); vi.clearAllMocks(); });

const entry = {
  key: 'paid-to:p1', type: 'paid_to', group: 'bookkeeping', urgency: 'info', count: 2,
  title: 'Fill "Paid to" on 2 past EB sales', detail: '→ Chase Debit · paid with no Paid to.',
  paid_to: { platform_id: 'p1', card_id: 'c1' }, link: null, actions: ['fill_all', 'review', 'dismiss'],
};
const reply = (body, status = 200) => new Response(JSON.stringify(body), { status });
const show = () => render(
  <QueryClientProvider client={new QueryClient()}>
    <MemoryRouter><ul><TodoItem entry={entry} busy={false} onAct={vi.fn()} onEdit={vi.fn()} /></ul></MemoryRouter>
  </QueryClientProvider>,
);

describe('the Fill Paid to To-Do', () => {
  it('Fill all fills every sale with the place\'s card', async () => {
    mocks.apiFetch.mockResolvedValueOnce(reply({ filled: 2, skipped: 0, activity_id: 'a1' }));
    show();
    fireEvent.click(screen.getByRole('button', { name: /Fill all/ }));
    await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledWith('/api/todos/paid-to/p1', expect.objectContaining({ method: 'POST', body: JSON.stringify({ all: true }) })));
    await waitFor(() => expect(mocks.success).toHaveBeenCalledWith('Filled 2 sales.', expect.anything()));
  });

  it('Look at each saves a card or a skip per sale', async () => {
    mocks.apiFetch.mockResolvedValueOnce(reply({
      platform: { id: 'p1', name: 'EB' }, card: { id: 'c1', name: 'Chase Debit' },
      cards: [{ id: 'c1', name: 'Chase Debit' }, { id: 'c2', name: 'Ally Debit' }], total: 3,
      sales: [
        { id: 's1', item: 'AirPods Pro', qty: 1, paid_at: '2026-10-05T12:00:00Z', paid_amount: 180 },
        { id: 's2', item: 'Echo Dot', qty: 2, paid_at: '2026-10-06T12:00:00Z', paid_amount: 40 },
        { id: 's3', item: 'Switch 2', qty: 1, paid_at: '2026-10-07T12:00:00Z', paid_amount: 430 },
      ],
    }));
    mocks.apiFetch.mockResolvedValueOnce(reply({ filled: 2, skipped: 1, activity_id: 'a2' }));
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Look at each' }));
    const dialog = await screen.findByRole('dialog', { name: 'Paid to: EB' });
    expect(within(dialog).getByLabelText(/Paid to for AirPods Pro/)).toHaveValue('c1');
    fireEvent.change(within(dialog).getByLabelText(/Paid to for Echo Dot/), { target: { value: 'c2' } });
    fireEvent.change(within(dialog).getByLabelText(/Paid to for Switch 2/), { target: { value: 'skip' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledTimes(2));
    const [, options] = mocks.apiFetch.mock.calls[1];
    expect(JSON.parse(options.body)).toEqual({
      fills: [{ sale_id: 's1', payment_method_id: 'c1' }, { sale_id: 's2', payment_method_id: 'c2' }],
      skip: ['s3'],
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(mocks.success).toHaveBeenCalledWith('Filled 2 sales, skipped 1.', expect.anything());
  });
});
