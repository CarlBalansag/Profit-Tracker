import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import Cashouts from './Cashouts';

const mocks = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock('../../hooks/useApi', () => ({
  apiFetch: mocks.apiFetch,
  useInvalidate: () => ({ platforms: vi.fn() }),
  usePaymentMethods: () => ({ data: [{ id: 'd1', name: 'Payout Debit', type: 'Debit' }], isLoading: false }),
}));
vi.mock('./CashoutIntegrations', () => ({ CashoutIntegrations: () => null }));
vi.mock('./MergeCashoutGroups', () => ({ MergeCashoutGroups: () => null }));
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('Add Cashout Group', () => {
  it('sends the Paid to card picked in the window', async () => {
    mocks.apiFetch.mockResolvedValueOnce(new Response(JSON.stringify([]), { status: 200 }));
    render(<QueryClientProvider client={new QueryClient()}><Cashouts /></QueryClientProvider>);
    fireEvent.click(await screen.findByRole('button', { name: /Custom/ }));
    expect(await screen.findByText('Add Cashout Group')).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText('e.g. POINTS4DAYS...'), { target: { value: 'New Group' } });
    fireEvent.change(screen.getByLabelText('Paid to'), { target: { value: 'd1' } });
    mocks.apiFetch.mockResolvedValueOnce(new Response(JSON.stringify({ id: 'g9', name: 'New Group', type: 'Cashout' }), { status: 200 }));
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledWith('/api/platforms', expect.objectContaining({ method: 'POST' })));
    expect(JSON.parse(mocks.apiFetch.mock.calls.at(-1)[1].body)).toMatchObject({ name: 'New Group', type: 'Cashout', payout_payment_method_id: 'd1' });
  });
});
