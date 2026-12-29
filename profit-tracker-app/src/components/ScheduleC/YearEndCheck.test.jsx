import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { YearEndCheck } from './YearEndCheck';
import { TaxMethods } from './TaxMethods';

const { apiFetch, invalidate, undo } = vi.hoisted(() => ({ apiFetch: vi.fn(), undo: vi.fn(), invalidate: { inventory: vi.fn(), sales: vi.fn(), dashboard: vi.fn(), todos: vi.fn() } }));
vi.mock('../../hooks/useApi', () => ({ apiFetch, useInvalidate: () => invalidate }));
vi.mock('../../utils/undoToast', () => ({ toastWithUndo: undo }));

const ok = (data) => ({ ok: true, json: async () => structuredClone(data) });
const line = (key, over = {}) => ({ key, count: 0, amount: '0.00', uncertain: 0, records: [], ...over });
const sale = (id, name, over = {}) => ({ sale_id: id, inventory_id: `i-${id}`, name, sold: '2026-11-02', amount: '90.00', ...over });
const check = () => ({ year: 2026, state: 'ended', as_of: '2026-12-31', lines: [
  line('paid_no_date', { count: 1, amount: '90.00', records: [sale('s1', 'Console')] }),
  line('paid_no_amount', { count: 1, amount: '55.00', records: [sale('s2', 'Shoe', { paid: '2026-11-09', amount: '55.00' })] }),
  line('delivered_no_date', { count: 1, amount: '80.00', records: [sale('s3', 'Lego', { amount: '80.00' })] }),
  line('unreviewed_expenses', { count: 1, amount: '12.00', records: [{ expense_id: 'e1', name: 'Tape', paid: null, amount: '12.00' }] }),
  line('unpaid', { count: 1, amount: '70.00', uncertain: 2, records: [sale('s4', 'Hat', { amount: '70.00' })] }),
  line('paid_later'),
  line('inventory', { count: 3, amount: '30.00', start: '10.00', records: [{ inventory_id: 'i9', name: 'Cable', units: 3, amount: '30.00' }] }),
] });
let data; let writes; const onShow = vi.fn(); const onChanged = vi.fn();
beforeEach(() => {
  vi.clearAllMocks(); data = check(); writes = [];
  apiFetch.mockImplementation(async (path, options) => {
    if (options?.method) { writes.push([options.method, path, JSON.parse(options.body)]); return ok({ activity_id: 'act-1' }); }
    return ok(data);
  });
});
afterEach(cleanup);
const mount = (year = 2026) => render(<MemoryRouter><YearEndCheck year={year} onShow={onShow} onChanged={onChanged} /></MemoryRouter>);

describe('YearEndCheck', () => {
  it('shows only the lines with something on them, as of December 31', async () => {
    mount();
    expect(await screen.findByText(/1 paid sale has no payment date/)).toBeTruthy();
    expect(screen.getByText(/as it stood at the end of Dec 31, 2026/)).toBeTruthy();
    expect(screen.getByText(/1 sale not paid on December 31, 2026/)).toBeTruthy();
    expect(screen.getByText(/2 more sales can.t be told/)).toBeTruthy();
    expect(screen.getByText(/3 units in stock at the end of 2026/)).toBeTruthy();
    expect(screen.queryByText(/paid after 2026/)).toBeNull();
    expect(apiFetch.mock.calls[0][0]).toMatch(/year=2026&today=\d{4}-\d{2}-\d{2}$/);
  });

  it('adds a missing payment, keeping the date already recorded', async () => {
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Add payment for Shoe' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Add payment' }));
    expect(dialog.getByLabelText('Payment date').value).toBe('2026-11-09');
    fireEvent.change(dialog.getByLabelText('Amount received'), { target: { value: '54.5' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Record Payment' }));
    await waitFor(() => expect(writes).toEqual([['POST', '/api/sales/mark-paid-batch', { sale_ids: ['s2'], payout_date: '2026-11-09', payout_amount: '54.50' }]]));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(invalidate.sales).toHaveBeenCalled();
  });

  it('never fills in a payment date that isn’t recorded', async () => {
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Add payment for Console' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Add payment' }));
    expect(dialog.getByLabelText('Payment date').value).toBe('');
    expect(dialog.getByRole('button', { name: 'Record Payment' }).disabled).toBe(true);
  });

  it('adds a delivery date with Undo', async () => {
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Add delivery date for Lego' }));
    const input = screen.getByLabelText('Delivery date for Lego');
    expect(input.min).toBe('2026-11-02');
    fireEvent.change(input, { target: { value: '2026-11-06' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(writes).toEqual([['PUT', expect.stringMatching(/^\/api\/sales\/s3\?today=\d{4}-\d\d-\d\d$/), { delivered_at: '2026-11-06' }]]));
    await waitFor(() => expect(undo).toHaveBeenCalledWith('Delivery date saved.', 'act-1', expect.any(Function)));
  });

  it('opens expenses on the worksheet', async () => {
    mount();
    await screen.findByText(/1 expense to review/);
    fireEvent.click(screen.getByRole('button', { name: 'Open on the Worksheet' }));
    expect(onShow).toHaveBeenCalledWith('pending');
  });

  it('handles a clean year, a future year and a failed load', async () => {
    data = { year: 2026, state: 'open', as_of: '2026-12-28', lines: [line('unpaid')] };
    mount(); expect(await screen.findByText('Nothing to fix.')).toBeTruthy(); cleanup();
    data = { year: 2030, state: 'future', as_of: null, lines: [] };
    mount(2030); expect(await screen.findByText(/2030 hasn.t started yet/)).toBeTruthy(); cleanup();
    apiFetch.mockRejectedValueOnce(new Error('Offline'));
    mount(); expect((await screen.findByRole('alert')).textContent).toBe('Offline');
    data = check(); fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText(/1 paid sale has no payment date/)).toBeTruthy();
  });
});

describe('TaxMethods', () => {
  const none = { count: 0, amount: '0.00' };
  const m = (key, over) => ({ key, receipts: '100.00', returns: '0.00', cogs: '40.00', expenses: '0.00', profit: '60.00', moved_out: none, moved_in: none, uncertain: none, short: '0.00', if_all_arrive: null, ...over });
  const methods = () => ({ year: 2026, current: 'sale_date', methods: [m('sale_date'), m('accrual_delivery'),
    m('cash_delivery', { profit: '-40.00', moved_out: { count: 1, amount: '100.00' }, uncertain: { count: 1, amount: '9.00' }, if_all_arrive: { count: 1, profit: '-80.00' } }),
    m('cash_with_payment', { moved_out: { count: 1, amount: '100.00' } })] });

  it('marks the method in use and says what moves for the others', () => {
    const onShowCheck = vi.fn();
    render(<TaxMethods data={methods()} onShowCheck={onShowCheck} />);
    expect(screen.getAllByRole('listitem')).toHaveLength(4);
    expect(within(screen.getAllByRole('listitem')[0]).getByText('Used now')).toBeTruthy();
    expect(screen.getAllByText('Used now')).toHaveLength(1);
    expect(screen.getByText(/1 sale \(\$100\.00\) leaves 2026, because sales count the day you were paid/)).toBeTruthy();
    expect(screen.getByText(/If the sale still on its way arrives/)).toBeTruthy();
    expect(screen.getByText('Comparison only')).toBeTruthy();
    expect(screen.getByText(/-\$40\.00/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'See the Year-end check' }));
    expect(onShowCheck).toHaveBeenCalled();
  });

  it('says when a buyer paid less than the price', () => {
    const data = methods(); data.methods[2].short = '40.00'; data.methods[1].short = '40.00';
    render(<TaxMethods data={data} />);
    expect(screen.getAllByText(/\$40\.00 short/)).toHaveLength(1);
  });

  it('shows nothing when the server sent no comparison', () => {
    const { container } = render(<TaxMethods data={undefined} />);
    expect(container.textContent).toBe('');
  });
});
