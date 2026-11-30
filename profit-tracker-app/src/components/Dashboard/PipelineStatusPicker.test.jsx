import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import PipelineStatusPicker from './PipelineStatusPicker';

const mocks = vi.hoisted(() => ({ runAction: vi.fn(), apiFetch: vi.fn(), all: vi.fn(), toastWithUndo: vi.fn(), error: vi.fn(), kind: null }));
vi.mock('../../hooks/useRecordActions', () => ({
  useRecordActions: ({ kind, record }) => { mocks.kind = [kind, record.id]; return { runAction: mocks.runAction, loading: false }; },
}));
vi.mock('../../hooks/useApi', () => ({ apiFetch: mocks.apiFetch, useInvalidate: () => ({ all: mocks.all }) }));
vi.mock('../../utils/undoToast', () => ({ toastWithUndo: mocks.toastWithUndo }));
vi.mock('sonner', () => ({ toast: { error: mocks.error } }));

const stock = { id: 'inventory-i1', inventoryId: 'i1', kind: 'stock', status: 'PRE_ORDER', name: 'Echo Spot', quantity: 2, value: 70 };
const cashout = { id: 'sale-s1', saleId: 's1', inventoryId: 'i2', kind: 'cashout', workflow: 'CASHOUT', status: 'AWAITING_SHIPMENT', name: 'PS5 Pro', party: 'EB', quantity: 1, value: 480 };
const market = { ...cashout, id: 'sale-s2', saleId: 's2', kind: 'marketplace', workflow: 'STANDARD_MARKETPLACE', party: 'Tradepost', name: 'Switch 2', value: 450 };

const optionsOf = () => within(screen.getByRole('combobox')).getAllByRole('option').map((o) => o.textContent);
const save = () => screen.getByRole('button', { name: /^Save status of/ });
const todayText = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

beforeEach(() => { mocks.runAction.mockResolvedValue({ id: 'x' }); });
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('PipelineStatusPicker', () => {
  it('unsold stock: the stock steps, then the two sold steps that open Record Sale', async () => {
    const onNavigate = vi.fn();
    render(<PipelineStatusPicker item={stock} onNavigate={onNavigate} />);
    expect(mocks.kind).toEqual(['inventory', 'i1']);
    expect(optionsOf()).toEqual(['Pre-order', 'Purchased', 'Inbound', 'On Hand', 'Sold — Waiting to Ship (record sale)', 'Completed (record sale)']);
    // Nothing to save until a different status is picked.
    expect(save()).toBeDisabled();

    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'ON_HAND' } });
    fireEvent.click(save());
    await waitFor(() => expect(mocks.runAction).toHaveBeenCalledWith('correct_status', { receiving_status: 'ON_HAND' }, { label: 'Echo Spot ×2 moved to On Hand' }));

    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'PAID' } });
    fireEvent.click(save());
    expect(onNavigate).toHaveBeenCalledWith('/add-sale', { state: { inventoryId: 'i1' } });
  });

  it('a cash-out sale gets only the cash-out steps, saved with its workflow', async () => {
    render(<PipelineStatusPicker item={cashout} />);
    expect(mocks.kind).toEqual(['sale', 's1']);
    expect(optionsOf()).toEqual(['Sold — Waiting to Ship', 'Outbound', 'Delivered to Provider', 'Scanned In', 'Waiting for Payment', 'Completed']);
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'SCANNED_IN' } });
    fireEvent.click(save());
    await waitFor(() => expect(mocks.runAction).toHaveBeenCalledWith('correct_status', { workflow_status: 'SCANNED_IN', workflow_type: 'CASHOUT' }, expect.anything()));
  });

  it('a marketplace sale gets the marketplace steps', () => {
    render(<PipelineStatusPicker item={market} />);
    expect(optionsOf()).toEqual(['Sold — Waiting to Ship', 'Outbound', 'Waiting for Payment', 'Completed']);
  });

  it('Completed asks first: what it sold for and to whom, and the paid date (today); then pays it', async () => {
    mocks.apiFetch.mockResolvedValue({ ok: true, json: async () => ({ id: 's2', activity_id: 'a9' }) });
    render(<PipelineStatusPicker item={market} />);
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'PAID' } });
    fireEvent.click(save());
    const dialog = screen.getByRole('dialog', { name: 'Mark as completed?' });
    expect(dialog).toHaveTextContent('Switch 2 sold to Tradepost for $450.00.');
    const date = within(dialog).getByLabelText('Paid on');
    expect(date).toHaveValue(todayText());
    fireEvent.change(date, { target: { value: '2026-11-20' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Completed' }));
    await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledWith('/api/sales/s2/complete', expect.objectContaining({ method: 'POST', body: JSON.stringify({ paid_date: '2026-11-20' }) })));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(mocks.toastWithUndo).toHaveBeenCalledWith('Switch 2 marked completed — done.', 'a9', mocks.all);
  });

  it('cancelling Completed changes nothing and puts the dropdown back', () => {
    render(<PipelineStatusPicker item={market} />);
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'PAID' } });
    fireEvent.click(save());
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(mocks.apiFetch).not.toHaveBeenCalled();
    expect(screen.getByRole('combobox')).toHaveValue('AWAITING_SHIPMENT');
  });

  it('a refused Completed shows why and keeps the window open', async () => {
    mocks.apiFetch.mockResolvedValue({ ok: false, status: 409, json: async () => ({ error: 'Sale(s) not eligible' }) });
    render(<PipelineStatusPicker item={market} />);
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'PAID' } });
    fireEvent.click(save());
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Completed' }));
    await waitFor(() => expect(mocks.error).toHaveBeenCalledWith('Could not mark it completed: Sale(s) not eligible'));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });
});
