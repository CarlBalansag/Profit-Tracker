import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import TodoItem from './TodoItem';
import { foldByType } from './todoMeta';

const mocks = vi.hoisted(() => ({ tracking: vi.fn(), success: vi.fn(), error: vi.fn() }));
vi.mock('../../hooks/useApi', () => ({
  useEmailOrderMutations: () => ({ tracking: { mutateAsync: mocks.tracking, isPending: false } }),
}));
vi.mock('sonner', () => ({ toast: { success: mocks.success, error: mocks.error } }));
afterEach(() => { cleanup(); vi.clearAllMocks(); });

const entry = {
  key: 'email-tracking:o1', type: 'email_add_tracking', group: 'purchases', urgency: 'soon', amount: null,
  title: 'Amazon Shipped · Add Tracking Number',
  detail: 'Order #111-2223334-5556667 · Amz One · 10 Electronics · CSG - LAS VEGAS, NV · arriving December 10',
  email_tracking: { order_id: 'o1' }, link: { kind: 'page', to: '/settings', state: { tab: 'email' } }, actions: ['snooze', 'dismiss'],
};
const show = () => render(<MemoryRouter><ul><TodoItem entry={entry} busy={false} onAct={vi.fn()} onEdit={vi.fn()} /></ul></MemoryRouter>);
const input = () => screen.getByLabelText(/Tracking number: Amazon Shipped/);
const save = () => screen.getByRole('button', { name: /Save tracking number/ });

describe('an Amazon shipped order asking for its tracking number on the To-Do', () => {
  it('shows the title and details, and saves the number on the order with a toast', async () => {
    mocks.tracking.mockResolvedValue({ updated: 1 });
    show();
    expect(screen.getByText('Amazon Shipped · Add Tracking Number')).toBeInTheDocument();
    expect(screen.getAllByText(/arriving December 10/).length).toBeGreaterThan(0);
    fireEvent.change(input(), { target: { value: '  1Z999AA10123456784 ' } });
    fireEvent.click(save());
    await waitFor(() => expect(mocks.tracking).toHaveBeenCalledWith({ id: 'o1', tracking_number: '1Z999AA10123456784' }));
    await waitFor(() => expect(mocks.success).toHaveBeenCalledWith('Tracking number saved. Undo it from Activity.'));
    expect(input()).toHaveValue('');
  });

  it('says how many purchases got it when the order has several', async () => {
    mocks.tracking.mockResolvedValue({ updated: 3 });
    show();
    fireEvent.change(input(), { target: { value: 'TBA123456789' } });
    fireEvent.click(save());
    await waitFor(() => expect(mocks.success).toHaveBeenCalledWith('Tracking number saved on 3 purchases. Undo it from Activity.'));
  });

  it('does not save an empty or blank number', () => {
    show();
    expect(save()).toBeDisabled();
    fireEvent.change(input(), { target: { value: '   ' } });
    expect(save()).toBeDisabled();
    fireEvent.submit(input().closest('form'));
    expect(mocks.tracking).not.toHaveBeenCalled();
  });

  it('keeps what was typed and shows the message when saving fails, so it can be retried', async () => {
    mocks.tracking.mockRejectedValueOnce(new Error('This order is not linked to a purchase.'));
    show();
    fireEvent.change(input(), { target: { value: '1Z999AA10123456784' } });
    fireEvent.click(save());
    await waitFor(() => expect(mocks.error).toHaveBeenCalledWith('This order is not linked to a purchase.'));
    expect(mocks.success).not.toHaveBeenCalled();
    expect(input()).toHaveValue('1Z999AA10123456784');
    mocks.tracking.mockResolvedValueOnce({ updated: 1 });
    fireEvent.click(save());
    await waitFor(() => expect(mocks.success).toHaveBeenCalled());
  });

  it('saves with Enter, the input is 16px on phones and the row wraps', async () => {
    mocks.tracking.mockResolvedValue({ updated: 1 });
    show();
    expect(input().className).toMatch(/\btext-base\b/);
    expect(input().className).toMatch(/sm:text-sm/);
    expect(input().closest('form').className).toMatch(/flex-wrap/);
    fireEvent.change(input(), { target: { value: '1Z999AA10123456784' } });
    fireEvent.submit(input().closest('form'));
    await waitFor(() => expect(mocks.tracking).toHaveBeenCalledTimes(1));
  });

  it('Open shows the order in a window with the tracking box; saving there closes it', async () => {
    mocks.tracking.mockResolvedValue({ updated: 1 });
    const full = { ...entry, headline: 'Order #111-2223334-5556667', email_tracking: {
      order_id: 'o1', order_number: '111-2223334-5556667', account: 'Amz One', items: '10× Echo Spot (2024 Release) - Black',
      cashout: 'LA', ship_to: 'CSG - LAS VEGAS, NV', arriving: 'December 10',
    } };
    render(<MemoryRouter><ul><TodoItem entry={full} busy={false} onAct={vi.fn()} onEdit={vi.fn()} /></ul></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: /^Open Amazon Shipped/ }));
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent('10× Echo Spot (2024 Release) - Black');
    expect(dialog).toHaveTextContent('LA (CSG - LAS VEGAS, NV)');
    expect(dialog).toHaveTextContent('#111-2223334-5556667');
    const box = screen.getAllByLabelText(/Tracking number: Amazon Shipped/).find((el) => dialog.contains(el));
    fireEvent.change(box, { target: { value: '1Z999AA10123456784' } });
    fireEvent.submit(box.closest('form'));
    await waitFor(() => expect(mocks.tracking).toHaveBeenCalledWith({ id: 'o1', tracking_number: '1Z999AA10123456784' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });
});

describe('folding To-Do rows', () => {
  it('folds by fold_key, so another store never joins New Amazon Purchase', () => {
    const add = (key, fold_key) => ({ key, type: 'email_add_purchase', fold_key, title: 't', detail: key });
    const rows = foldByType([add('a1', 'amazon_add'), add('a2', 'amazon_add'), add('a3', 'amazon_add'), add('b1', 'store_add:bestbuy'), add('b2', 'store_add:bestbuy')]);
    expect(rows.map((r) => (r.fold ? r.items.map((i) => i.key) : r.key))).toEqual([['a1', 'a2', 'a3'], 'b1', 'b2']);
  });
});
