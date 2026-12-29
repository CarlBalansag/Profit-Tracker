import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import GroupStatusChange from './GroupStatusChange';
import { groupStatusPlan, normalizeTracking } from '../../data/groupStatusChange';

const mocks = vi.hoisted(() => ({ apiFetch: vi.fn(), invalidate: vi.fn(), todos: vi.fn(), success: vi.fn(), error: vi.fn() }));

vi.mock('../../hooks/useApi', () => ({
  apiFetch: mocks.apiFetch,
  useInvalidate: () => ({ inventory: mocks.invalidate, sales: mocks.invalidate, dashboard: mocks.invalidate, todos: mocks.todos, all: mocks.invalidate }),
}));
vi.mock('sonner', () => ({ toast: Object.assign(mocks.success, { success: mocks.success, error: mocks.error }) }));

const correct = { action: 'correct_status', label: 'Correct Workflow Step', requiresForm: true, destructive: false, secondary: true };
const sale = (id, overrides = {}) => ({
  id, __kind: 'sale', workflow_type: 'CASHOUT', workflow_status: 'OUTBOUND', quantity: 1,
  tracking_number: 'TRACK1', inventory: { product_name: `Item ${id}` }, allowed_actions: [correct], ...overrides,
});

beforeEach(() => {
  mocks.apiFetch.mockResolvedValue(new Response(JSON.stringify({ changed: ['a', 'b'], skipped: [{ id: 'c' }], activity_id: 'act1' })));
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('groupStatusPlan', () => {
  it('changes the items that can take the status and says why the others stay', () => {
    const records = [
      sale('a'),
      sale('b', { workflow_status: 'DELIVERED_TO_PROVIDER' }),
      sale('c', { workflow_type: 'STANDARD_MARKETPLACE' }),
      sale('d', { allowed_actions: [] }),
    ];
    const plan = groupStatusPlan(records, 'sale', 'DELIVERED_TO_PROVIDER');
    expect(plan.change.map((r) => r.id)).toEqual(['a']);
    expect(plan.skip.map((s) => [s.record.id, s.reason])).toEqual([
      ['b', 'Already in that status'],
      ['c', 'This kind of sale has no "Delivered to Provider" step'],
      ['d', "Its status can't be changed from here"],
    ]);
  });

  it('skips a cancelled purchase', () => {
    const purchase = { id: 'p', receiving_status: 'INBOUND', cancelled_at: '2026-12-01', allowed_actions: [correct] };
    expect(groupStatusPlan([purchase], 'inventory', 'ON_HAND').skip[0].reason).toMatch(/cancelled/);
  });

  it('matches tracking numbers upper-cased without spaces', () => {
    expect(normalizeTracking(' 1z 999aa1 ')).toBe('1Z999AA1');
    expect(normalizeTracking(null)).toBe('');
  });
});

describe('GroupStatusChange', () => {
  it('renders nothing for a single item or without a tracking number', () => {
    const { container, rerender } = render(<GroupStatusChange records={[sale('a')]} kind="sale" trackingNumber="TRACK1" />);
    expect(container.innerHTML).toBe('');
    rerender(<GroupStatusChange records={[sale('a'), sale('b')]} kind="sale" trackingNumber={null} />);
    expect(container.innerHTML).toBe('');
  });

  it('never offers Cancelled, Returned or Disputed', () => {
    render(<GroupStatusChange records={[sale('a'), sale('b')]} kind="sale" trackingNumber="TRACK1" />);
    const labels = within(screen.getByRole('combobox')).getAllByRole('option').map((o) => o.textContent);
    expect(labels).toContain('Delivered to Provider');
    for (const label of ['Cancelled', 'Returned', 'Disputed']) expect(labels).not.toContain(label);
  });

  it('confirms before changing, lists what stays, and sends one request with every id', async () => {
    const records = [sale('a'), sale('b'), sale('c', { workflow_status: 'SCANNED_IN' })];
    render(<GroupStatusChange records={records} kind="sale" trackingNumber="TRACK1" />);
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'SCANNED_IN' } });
    // Picking only arms it.
    expect(mocks.apiFetch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Change all to Scanned In' }));

    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('heading').textContent).toBe('Change 2 items with this tracking to Scanned In?');
    expect(within(dialog).getByText('Item c')).toBeTruthy();
    expect(within(dialog).getByText('Already in that status')).toBeTruthy();

    fireEvent.click(within(dialog).getByRole('button', { name: /Change 2/ }));
    await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledTimes(1));
    const [path, options] = mocks.apiFetch.mock.calls[0];
    expect(path).toBe('/api/sales/tracking-status');
    expect(JSON.parse(options.body)).toEqual({ tracking_number: 'TRACK1', ids: ['a', 'b', 'c'], status: 'SCANNED_IN' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(mocks.success).toHaveBeenCalledWith('2 items changed to Scanned In, 1 left as they were.', expect.objectContaining({ action: expect.any(Object) }));
  });

  // A new status can finish a To-Do, so the list and its badges ask again.
  it('refreshes the To-Do list after the change', async () => {
    render(<GroupStatusChange records={[sale('a'), sale('b')]} kind="sale" trackingNumber="TRACK1" />);
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'SCANNED_IN' } });
    fireEvent.click(screen.getByRole('button', { name: 'Change all to Scanned In' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /Change 2/ }));
    await waitFor(() => expect(mocks.todos).toHaveBeenCalled());
  });

  it('"Go back" sends nothing', () => {
    render(<GroupStatusChange records={[sale('a'), sale('b')]} kind="sale" trackingNumber="TRACK1" />);
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'SCANNED_IN' } });
    fireEvent.click(screen.getByRole('button', { name: 'Change all to Scanned In' }));
    fireEvent.click(screen.getByRole('button', { name: 'Go back' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(mocks.apiFetch).not.toHaveBeenCalled();
  });

  it('shows the server error and keeps the dialog open to retry', async () => {
    mocks.apiFetch.mockResolvedValue(new Response(JSON.stringify({ error: '"Item a" changed while saving. Reload and try again.' }), { status: 409 }));
    render(<GroupStatusChange records={[sale('a'), sale('b')]} kind="sale" trackingNumber="TRACK1" />);
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'SCANNED_IN' } });
    fireEvent.click(screen.getByRole('button', { name: 'Change all to Scanned In' }));
    fireEvent.click(screen.getByRole('button', { name: /Change 2/ }));
    await waitFor(() => expect(mocks.error).toHaveBeenCalledWith(expect.stringMatching(/changed while saving/)));
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('Paid opens the payment form with the package total, and sends one payout', async () => {
    const records = [
      sale('a', { unit_price: 10.1, commission_fee: 0.2 }),
      sale('b', { unit_price: 20.2 }),
      sale('c', { unit_price: 5, paid_at: '2026-12-01', paid_amount: 5 }),
    ];
    render(<GroupStatusChange records={records} kind="sale" trackingNumber="TRACK1" />);
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'PAID' } });
    fireEvent.click(screen.getByRole('button', { name: 'Change all to Paid' }));
    const dialog = screen.getByRole('dialog', { name: 'Mark Paid' });
    expect(dialog.textContent).toContain('One payout for 2 sales with this tracking, split between them. 1 stays as it is.');
    expect(within(dialog).getByLabelText('Amount received').value).toBe('30.10');
    fireEvent.change(within(dialog).getByLabelText('Payment date'), { target: { value: '2026-12-20' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Record Payment' }));
    await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledTimes(1));
    expect(JSON.parse(mocks.apiFetch.mock.calls[0][1].body)).toEqual({
      tracking_number: 'TRACK1', ids: ['a', 'b', 'c'], status: 'PAID', paid_date: '2026-12-20', amount: '30.10', reference: null,
    });
  });

  it('uses the purchase route for purchases', async () => {
    const purchase = (id) => ({ id, receiving_status: 'INBOUND', product_name: id, allowed_actions: [correct] });
    render(<GroupStatusChange records={[purchase('p1'), purchase('p2')]} kind="inventory" trackingNumber="TRACK1" />);
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'ON_HAND' } });
    fireEvent.click(screen.getByRole('button', { name: /Change all to/ }));
    fireEvent.click(screen.getByRole('button', { name: /Change 2/ }));
    await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledWith('/api/inventory/tracking-status', expect.any(Object)));
  });
});
