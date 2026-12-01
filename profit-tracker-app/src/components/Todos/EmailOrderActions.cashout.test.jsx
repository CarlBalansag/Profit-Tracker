import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import TodoItem from './TodoItem';

const PREFILL = {
  order_id: 'o1', order_number: '111-1234567-1234567', purchase_date: '2026-11-28', first_seen: '2026-11-28T18:00:00Z',
  vendor_id: 'amz', account_id: 'a1', qty: 10, total: '349.90', ship: 'CSG - BEAR, DE', cashout_connection_id: 'c1',
};
const conn = { id: 'c1', provider: 'eb', displayName: 'EB' };
const dealsData = { results: [{ connection: conn, deals: [
  { id: '1', name: 'Echo Show 8', retail: 34.99, payout: 40, items: [{ id: 'i1', name: 'Echo Show 8 Charcoal' }] },
  { id: '2', name: 'Echo Spot', retail: 33.0, payout: 38, items: [{ id: 'i2', name: 'Echo Spot Black' }] },
  { id: '3', name: 'Fire TV Cube', retail: 79.99, payout: 90, items: [] },
] }] };
const platforms = [
  { id: 'amz', name: 'Amazon', type: 'Vendor', accounts: [{ id: 'a1', name: 'Nick' }] },
  { id: 'g-eb', name: 'EB', type: 'Cashout' },
  { id: 'g-ef', name: 'EarnFromBuying', type: 'Cashout' },
];

const mocks = vi.hoisted(() => ({ apiFetch: vi.fn(), logPurchase: vi.fn() }));
vi.mock('../../hooks/useApi', () => ({
  apiFetch: mocks.apiFetch,
  useEmailOrderMutations: () => ({ dismiss: { mutateAsync: vi.fn(), isPending: false } }),
  useEmailRuleMutations: () => ({ addExpense: { mutateAsync: vi.fn(), isPending: false }, addPurchase: { mutateAsync: vi.fn(), isPending: false } }),
  useCashoutDeals: () => ({ data: dealsData, isLoading: false, error: null }),
  useCashoutProviders: () => ({ data: [{ id: 'eb', name: 'ElectronicsBuyer' }] }),
  useCashoutMutations: () => ({ logPurchase: { mutateAsync: mocks.logPurchase, isPending: false } }),
  useCashoutCommitments: () => ({ data: [] }),
  usePlatforms: () => ({ data: platforms }),
  usePaymentMethods: () => ({ data: [{ id: 'card-1', name: 'QA Card' }] }),
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));
afterEach(() => { cleanup(); vi.clearAllMocks(); });

const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
const route = (url) => {
  if (String(url).includes('/prefill')) return json(PREFILL);
  if (String(url).includes('/api/email/accounts')) return json([{ status: 'active' }]);
  if (String(url).includes('/api/email/automation')) return json({ enabledStores: ['amazon'] });
  return json({});
};
const Where = () => { const l = useLocation(); return <div data-testid="where">{l.pathname}|{JSON.stringify(l.state)}</div>; };
const entry = { key: 'email-add:o1', group: 'purchases', urgency: 'info', actions: ['snooze', 'dismiss'], link: { kind: 'page', to: '/settings' }, type: 'email_add_purchase', title: 'New Amazon Purchase', detail: 'Order #111', email_order: { id: 'o1', kind: 'purchase', merchant: 'amazon', cashout_connection_id: 'c1' } };
const show = () => render(
  <MemoryRouter initialEntries={['/todos']}>
    <Routes>
      <Route path="/todos" element={<TodoItem entry={entry} />} />
      <Route path="/add-transaction" element={<Where />} />
    </Routes>
  </MemoryRouter>,
);
const open = async () => {
  mocks.apiFetch.mockImplementation(async (url) => route(url));
  show();
  fireEvent.click(screen.getByRole('button', { name: /^Log purchase:/ }));
  return screen.findByRole('combobox');
};

describe('Log purchase on a cash-out Amazon order', () => {
  it('opens the cash-out window with the search box focused and the order number filled', async () => {
    const box = await open();
    expect(screen.getByRole('dialog', { name: 'Log Purchase' })).toBeInTheDocument();
    await waitFor(() => expect(box).toHaveFocus());
    await new Promise((r) => setTimeout(r, 50));
    expect(box).toHaveFocus();
    expect(screen.getByText(/111-1234567-1234567/)).toBeInTheDocument();
    expect(screen.queryByTestId('where')).not.toBeInTheDocument();
  });

  it('picking a deal opens the form with the email fields filled and marked, then saves with the order number', async () => {
    mocks.logPurchase.mockResolvedValue({ commitPending: true });
    const box = await open();
    fireEvent.change(box, { target: { value: 'Ech' } });
    fireEvent.click(await screen.findByText('Echo Spot Black'));
    const form = await screen.findByRole('dialog', { name: 'Log Purchase' });
    expect(within(form).getByLabelText(/Order number/)).toHaveValue('111-1234567-1234567');
    expect(within(form).getByLabelText(/^Quantity/)).toHaveValue(10);
    expect(within(form).getByLabelText(/^Purchase date/)).toHaveValue('2026-11-28');
    expect(within(form).getByLabelText(/^Store/)).toHaveValue('amz');
    expect(within(form).getAllByRole('img', { name: 'From email' }).length).toBeGreaterThanOrEqual(5);
    // Editing a field drops its mark.
    const before = within(form).getAllByRole('img', { name: 'From email' }).length;
    fireEvent.change(within(form).getByLabelText(/^Quantity/), { target: { value: '9' } });
    expect(within(form).getAllByRole('img', { name: 'From email' })).toHaveLength(before - 1);
    fireEvent.change(within(form).getByLabelText(/Payment method/), { target: { value: 'card-1' } });
    fireEvent.click(within(form).getByRole('button', { name: /^Log Purchase$/ }));
    await waitFor(() => expect(mocks.logPurchase).toHaveBeenCalled());
    expect(mocks.logPurchase.mock.calls[0][0]).toMatchObject({
      connectionId: 'c1', deal_id: '2', item_id: 'i2', order_number: '111-1234567-1234567', quantity: 9, vendor_id: 'amz', account_id: 'a1',
    });
  });

  it('asks which product was bought for the cash-out, and Sold to starts on the group the server matched', async () => {
    mocks.apiFetch.mockImplementation(async (url) => (String(url).includes('/prefill') ? json({ ...PREFILL, cashout_name: 'LA', cashout_platform_id: 'g-ef' }) : route(url)));
    show();
    fireEvent.click(screen.getByRole('button', { name: /^Log purchase:/ }));
    const box = await screen.findByRole('combobox');
    expect(screen.getByText('Which product did you buy for LA?')).toBeInTheDocument();
    fireEvent.change(box, { target: { value: 'spot' } });
    fireEvent.click(await screen.findByText('Echo Spot Black'));
    const form = await screen.findByRole('dialog', { name: 'Log Purchase' });
    expect(within(form).getByLabelText('Sold to')).toHaveValue('g-ef');
  });

  it('requires the order number for Amazon', async () => {
    const box = await open();
    fireEvent.change(box, { target: { value: 'spot' } });
    fireEvent.click(await screen.findByText('Echo Spot Black'));
    const form = await screen.findByRole('dialog', { name: 'Log Purchase' });
    await waitFor(() => expect(within(form).getByText('Required')).toBeInTheDocument());
    fireEvent.change(within(form).getByLabelText(/Order number/), { target: { value: '' } });
    fireEvent.change(within(form).getByLabelText(/Payment method/), { target: { value: 'card-1' } });
    fireEvent.click(within(form).getByRole('button', { name: /^Log Purchase$/ }));
    expect(await within(form).findByRole('alert')).toHaveTextContent('Enter the Amazon order number.');
    expect(mocks.logPurchase).not.toHaveBeenCalled();
  });

  it('"Use the regular form instead" goes to Add Transaction with the same prefill', async () => {
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Use the regular form instead' }));
    const where = await screen.findByTestId('where');
    expect(where.textContent).toBe(`/add-transaction|${JSON.stringify({ emailPrefill: PREFILL })}`);
  });

  it('offers the email price per unit without filling it, and Use this fills and marks it', async () => {
    const box = await open();
    fireEvent.change(box, { target: { value: 'spot' } });
    fireEvent.click(await screen.findByText('Echo Spot Black'));
    const form = await screen.findByRole('dialog', { name: 'Log Purchase' });
    expect(within(form).getByLabelText(/^Unit cost/)).toHaveValue(33);
    expect(within(form).getByText('Email: $349.90 for 10 = $34.99 each')).toBeInTheDocument();
    const marks = () => within(form).getAllByRole('img', { name: 'From email' }).length;
    const before = marks();
    fireEvent.click(within(form).getByRole('button', { name: 'Use this' }));
    expect(within(form).getByLabelText(/^Unit cost/)).toHaveValue(34.99);
    expect(marks()).toBe(before + 1);
  });

  it('Change product goes back to the search, keeping the email fields', async () => {
    const box = await open();
    fireEvent.change(box, { target: { value: 'spot' } });
    fireEvent.click(await screen.findByText('Echo Spot Black'));
    fireEvent.click(await screen.findByRole('button', { name: 'Change product' }));
    const again = await screen.findByRole('combobox');
    fireEvent.change(again, { target: { value: 'show' } });
    fireEvent.click(await screen.findByText('Echo Show 8 Charcoal'));
    const form = await screen.findByRole('dialog', { name: 'Log Purchase' });
    expect(within(form).getByLabelText(/Order number/)).toHaveValue('111-1234567-1234567');
    expect(within(form).getByLabelText(/^Quantity/)).toHaveValue(10);
    expect(within(form).getByLabelText(/^Store/)).toHaveValue('amz');
  });
});
