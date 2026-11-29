import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import TodoItem from './TodoItem';

const mocks = vi.hoisted(() => ({ payCheck: vi.fn(), declineCheck: vi.fn(), addExpense: vi.fn(), addPurchase: vi.fn(), dismiss: vi.fn(), success: vi.fn(), error: vi.fn() }));
vi.mock('../../hooks/useApi', () => ({
  useEmailOrderMutations: () => ({
    payCheck: { mutateAsync: mocks.payCheck, isPending: false },
    declineCheck: { mutateAsync: mocks.declineCheck, isPending: false },
    dismiss: { mutateAsync: mocks.dismiss, isPending: false },
  }),
  useEmailRuleMutations: () => ({
    addExpense: { mutateAsync: mocks.addExpense, isPending: false },
    addPurchase: { mutateAsync: mocks.addPurchase, isPending: false },
  }),
}));
vi.mock('sonner', () => ({ toast: { success: mocks.success, error: mocks.error } }));
afterEach(() => { cleanup(); vi.clearAllMocks(); });

const show = (entry) => render(<MemoryRouter><TodoItem entry={entry} /></MemoryRouter>);
const base = { group: 'cashout', urgency: 'soon', actions: ['snooze', 'dismiss'], link: { kind: 'page', to: '/settings' } };

describe('email To-Dos that add or pay money', () => {
  it('a cash-out check asks before marking its sales paid', async () => {
    mocks.payCheck.mockResolvedValue({ paid: 2 });
    show({ ...base, key: 'email-check_paid:o1', type: 'email_check_paid', amount: 250, title: 'Mark these 2 sales paid from Points4Days check #77?',
      detail: 'Acme Widget, Gadget Max · Their receipts add up to the check.', email_check: { order_id: 'o1' } });
    fireEvent.click(screen.getByRole('button', { name: /^Mark paid: Mark these 2 sales paid/ }));
    await waitFor(() => expect(mocks.payCheck).toHaveBeenCalledWith('o1'));
    expect(mocks.success).toHaveBeenCalledWith('Marked 2 sales paid. Undo it from Activity.');

    fireEvent.click(screen.getByRole('button', { name: /^Not these:/ }));
    await waitFor(() => expect(mocks.declineCheck).toHaveBeenCalledWith('o1'));
  });

  it('a check that no longer adds up says why', async () => {
    mocks.payCheck.mockRejectedValue(new Error('Some of these sales changed since the check came in (paid or moved). Mark them paid from the sale instead.'));
    show({ ...base, key: 'email-check_paid:o1', type: 'email_check_paid', title: 'Mark this sale paid from Points4Days check #9?', email_check: { order_id: 'o1' } });
    fireEvent.click(screen.getByRole('button', { name: /^Mark paid:/ }));
    await waitFor(() => expect(mocks.error).toHaveBeenCalledWith(expect.stringMatching(/changed since the check came in/)));
  });

  it('a receipt from an expense store asks: Add expense or Skip', async () => {
    mocks.addExpense.mockResolvedValue({ expense_id: 'e1' });
    mocks.dismiss.mockResolvedValue({});
    show({ ...base, group: 'bookkeeping', key: 'email-add-expense:o2', type: 'email_add_expense', amount: 14.37, title: 'Add this Pirate Ship receipt as an expense?', email_order: { id: 'o2', kind: 'expense' } });
    expect(screen.queryByRole('button', { name: /^Add purchase/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Add expense:/ }));
    await waitFor(() => expect(mocks.addExpense).toHaveBeenCalledWith('o2'));
    expect(mocks.success).toHaveBeenCalledWith('Added as an expense');
    fireEvent.click(screen.getByRole('button', { name: /^Skip:/ }));
    await waitFor(() => expect(mocks.dismiss).toHaveBeenCalledWith({ id: 'o2' }));
  });

  it('a store order still asks: Add purchase or Personal', () => {
    show({ ...base, group: 'purchases', key: 'email-add:o3', type: 'email_add_purchase', title: 'Add this Target order as a purchase?', email_order: { id: 'o3', kind: 'purchase' } });
    expect(screen.getByRole('button', { name: /^Add purchase:/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Personal:/ })).toBeInTheDocument();
  });
});
