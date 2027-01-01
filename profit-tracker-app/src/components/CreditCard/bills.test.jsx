import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { localToday } from '../../utils/returnWindow';
import { buildCards } from '../../utils/cardWallet';
import BillPanel from './BillPanel';
import BillsSummary from './BillsSummary';

const mocks = vi.hoisted(() => ({ pay: vi.fn(), remove: vi.fn(), setBill: vi.fn(), toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock('../../hooks/useApi', () => ({
  useCardBillMutations: () => ({ pay: { mutateAsync: mocks.pay }, remove: { mutateAsync: mocks.remove }, setBill: { mutateAsync: mocks.setBill } }),
  usePaymentMethods: () => ({ data: [{ id: 'chk', type: 'Debit', name: 'QA Checking' }, { id: 'a', type: 'Credit', name: 'Alpha' }] }),
  refreshCardBills: vi.fn(), apiFetch: vi.fn(),
}));
vi.mock('sonner', () => ({ toast: mocks.toast }));

const bill = (over = {}) => ({
  payment_method_id: 'a', card_name: 'Alpha', last4: '1005', due_date: '2027-01-23', statement_close_date: '2026-12-29',
  statement_balance: 500, minimum_due: 25, reselling_net_to_pay: 300, reselling_paid: 100, reselling_remaining: 200, personal_paid: 0, unallocated_paid: 50,
  personal_remainder: 200, amount_paid: 150, remaining_due: 350, status: 'partial', marked_paid_in_todo: false, notes: null,
  payments: [{ id: 'p1', amount: 100, date: '2026-12-20', allocation: 'reselling', paid_from_account: 'QA Checking', external_id: 'x1', notes: null }, { id: 'p2', amount: 50, date: '2026-12-21', allocation: null, paid_from_account: null, external_id: null, notes: 'half' }],
  ...over,
});
const show = (...bills) => render(<QueryClientProvider client={new QueryClient()}><BillPanel card={{ id: 'a', name: 'Alpha', closeDay: 29, dueDay: 23, bills }} /></QueryClientProvider>);
const click = (name) => fireEvent.click(screen.getByRole('button', { name }));
const type = (label, value) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.pay.mockResolvedValue({ already_recorded: false, activity_id: 'act', bill: { status: 'partial' } });
  mocks.setBill.mockResolvedValue({ activity_id: 'act' });
  mocks.remove.mockResolvedValue({ activity_id: 'act' });
});
afterEach(cleanup);

describe('a bill', () => {
  it('shows what is paid, what is left and what each payment was for', () => {
    show(bill());
    expect(screen.getByText('Closes Dec 29 · Due Jan 23')).toBeInTheDocument();
    expect(screen.getByText('$150.00 paid · $350.00 left of $500.00')).toBeInTheDocument();
    expect(screen.getByText('Partial')).toBeInTheDocument();
    expect(screen.getByRole('img')).toHaveAccessibleName(/Reselling \$100\.00, Mixed or not said \$50\.00/);
    click('2 payments');
    expect(screen.getByText('from QA Checking · ref x1')).toBeInTheDocument();
  });
  it('$0, credit, unknown balance and unconfigured each say so', () => {
    const none = { payments: [], amount_paid: 0, reselling_paid: 0, unallocated_paid: 0, minimum_due: null, personal_remainder: null };
    show(bill({ ...none, statement_balance: 0, remaining_due: 0, status: 'paid', due_date: '2027-01-01' }));
    expect(screen.getByText('Statement $0 — nothing due Jan 1')).toBeInTheDocument();
    expect(screen.getByText('$0 Statement')).toBeInTheDocument();
    expect(screen.queryByRole('img')).toBeNull();
    cleanup();
    show(bill({ ...none, statement_balance: -501.23, remaining_due: -501.23, status: 'paid' }));
    expect(screen.getByText('-$501.23 credit')).toBeInTheDocument();
    cleanup();
    show(bill({ ...none, statement_balance: null, remaining_due: null, status: 'unpaid' }));
    expect(screen.getByText(/Statement not set — showing Reselling Net to Pay only/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Set statement' })).toBeInTheDocument();
    cleanup();
    show(bill({ ...none, statement_balance: null, remaining_due: null, due_date: null, statement_close_date: null, reselling_net_to_pay: null, status: 'unconfigured' }));
    expect(screen.getByText('Unconfigured')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Record payment/ })).toBeNull();
  });
  it('says what was already in the statement and what moved to the next one', () => {
    show(bill({ paid_before_close: 80, reselling_moved_on: 120, payments: [{ id: 'p1', amount: 80, date: '2026-12-20', allocation: 'reselling', in_statement_balance: true }] }));
    expect(screen.getByText('Paid before it closed').nextSibling).toHaveTextContent('$80.00');
    expect(screen.getByText('On the next statement').nextSibling).toHaveTextContent('$120.00');
    click('1 payment');
    expect(screen.getByText(/already in its balance/)).toBeInTheDocument();
  });
  it('removes any payment, with Undo', async () => {
    show(bill());
    click('2 payments');
    click(/Remove the \$100\.00 payment/);
    await waitFor(() => expect(mocks.toast.success).toHaveBeenCalledWith('Removed the $100.00 payment.', expect.objectContaining({ action: expect.anything() })));
    expect(mocks.remove).toHaveBeenCalledWith('p1');
  });
});

describe('Record payment', () => {
  it('fills an amount in one tap and saves to that bill', async () => {
    show(bill());
    click(/Record payment/);
    click('Remaining due $350.00');
    expect(screen.getByLabelText('Amount')).toHaveValue(350);
    click('Reselling share $200.00');
    expect(screen.getByLabelText('What it covered')).toHaveValue('reselling');
    type(/Paid from/, 'Some Bank');
    type(/Bank transaction ID/, 'tx-9');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Record payment' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(mocks.pay).toHaveBeenCalledWith({ payment_method_id: 'a', due_date: '2027-01-23', amount: 200, date: localToday(), paid_from_account: 'Some Bank', allocation: 'reselling', external_id: 'tx-9', notes: null });
  });
  it('refuses $0 and keeps what was typed when the save fails', async () => {
    mocks.pay.mockRejectedValue(new Error('offline'));
    show(bill());
    click(/Record payment/);
    const save = within(screen.getByRole('dialog')).getByRole('button', { name: 'Record payment' });
    fireEvent.click(save);
    expect(screen.getByRole('alert')).toHaveTextContent('Enter an amount above $0.');
    type('Amount', '1.15');
    fireEvent.click(save);
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('offline'));
    expect(screen.getByLabelText('Amount')).toHaveValue(1.15);
  });
  it('says when the bank line was already recorded', async () => {
    mocks.pay.mockResolvedValue({ already_recorded: true, bill: { status: 'partial' } });
    show(bill());
    click(/Record payment/);
    type('Amount', '10');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Record payment' }));
    await waitFor(() => expect(mocks.toast.info).toHaveBeenCalled());
    expect(mocks.toast.success).not.toHaveBeenCalled();
  });
});

describe('Edit statement', () => {
  const save = () => fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Save' }));
  it('sends only what changed', async () => {
    show(bill());
    click('Edit statement');
    type('Statement balance', '0');
    save();
    await waitFor(() => expect(mocks.setBill).toHaveBeenCalledWith({ payment_method_id: 'a', due_date: '2027-01-23', statement_balance: 0 }));
  });
  it('a corrected due day moves the saved bill instead of leaving a second one', async () => {
    show(bill());
    click('Edit statement');
    type('Due day', '5');
    expect(screen.getByLabelText('Due').value).toMatch(/-05$/);
    save();
    await waitFor(() => expect(mocks.setBill).toHaveBeenCalledWith(expect.objectContaining({ due_day: 5, from_due_date: '2027-01-23' })));
  });
  it('retyping the due day never walks the bill to another month', async () => {
    show(bill());
    click('Edit statement');
    for (const value of ['2', '28', '2', '23']) type('Due day', value);
    expect(screen.getByLabelText('Due')).toHaveValue('2027-01-23');
    expect(screen.getByLabelText('Closes')).toHaveValue('2026-12-29');
    type('Statement balance', '600');
    save();
    await waitFor(() => expect(mocks.setBill).toHaveBeenCalledWith({ payment_method_id: 'a', due_date: '2027-01-23', statement_balance: 600 }));
  });
  it('saves the closing date it shows after the due day moved past a saved one', async () => {
    show(bill({ statement_close_date: '2026-12-27' }));
    click('Edit statement');
    type('Due day', '20');
    expect(screen.getByLabelText('Closes')).toHaveValue('2026-12-29');
    save();
    await waitFor(() => expect(mocks.setBill).toHaveBeenCalledWith(expect.objectContaining({ due_day: 20, statement_close_date: null })));
  });
  it('a paid bill offers no minimum, and says extra money becomes a credit', () => {
    show(bill({ remaining_due: 0, amount_paid: 500, reselling_remaining: 0, status: 'paid' }));
    click('Record payment');
    expect(screen.queryByRole('button', { name: /Minimum due/ })).toBeNull();
    type('Amount', '20');
    expect(screen.getByText(/\$20\.00 more than what is left/)).toBeInTheDocument();
  });
  it('sets up an unconfigured card', async () => {
    show(bill({ due_date: null, statement_close_date: null, statement_balance: null, minimum_due: null, payments: [], remaining_due: null, amount_paid: 0, status: 'unconfigured' }));
    click('Set up billing days');
    type('Due day', '31');
    save();
    await waitFor(() => expect(mocks.setBill).toHaveBeenCalledWith(expect.objectContaining({ due_day: 31, due_date: expect.stringMatching(/-(28|29|30|31)$/) })));
    expect(mocks.setBill.mock.calls[0][0]).not.toHaveProperty('from_due_date');
  });
});

describe('the strip on top', () => {
  it('adds the cards up and says what is missing', () => {
    render(<BillsSummary totals={{ total_statement_balance: 800, total_credits: 50, total_reselling_net_to_pay: 300, total_reselling_remaining: 100, total_amount_paid: 264, total_remaining_due: 536, percent_paid: 33, count_paid: 1, count_partial: 1, count_unpaid: 1, count_assumed_paid: 2, count_nothing_owed: 1, count_unconfigured: 2, count_without_balance: 3 }} />);
    expect(screen.getByRole('img', { name: '33% paid off' })).toBeInTheDocument();
    expect(screen.getByText(/1 paid · 1 partial · 1 unpaid · 2 assumed paid · 1 with no reselling owed · 2 unconfigured/)).toBeInTheDocument();
    expect(screen.getByText('1 statement not set')).toBeInTheDocument();
    expect(screen.getByText('plus $50.00 in credits')).toBeInTheDocument();
  });
});

describe('the card itself', () => {
  const now = new Date(2026, 11, 24);
  const build = (b) => buildCards({ dashboard: { cards: [{ id: 'a', name: 'Alpha', due_day: 23, statement_close_day: 29, ledger: { est_reselling_balance: 250, last_cycle: { due_date: '2027-01-23', reselling_unpaid: 200 } } }] }, bills: b && [b], now })[0];
  it('uses the saved statement over the estimate', () => {
    expect(build(null)).toMatchObject({ bill: 200, billPaid: false });
    expect(build(bill())).toMatchObject({ bill: 350, billKnown: true, billPaid: false, balance: 250 });
    expect(build(bill({ statement_balance: 0, remaining_due: 0, status: 'paid', marked_paid_in_todo: true }))).toMatchObject({ bill: null, billPaid: true, canUnmark: false, payNext: false });
  });
  it('offers to unmark only a mark made by hand', () => {
    expect(build(bill({ status: 'paid', marked_paid_in_todo: true, remaining_due: 350 }))).toMatchObject({ billPaid: true, canUnmark: true });
    expect(build(bill({ status: 'paid', marked_paid_in_todo: true, remaining_due: 0 }))).toMatchObject({ canUnmark: false });
    // A bill for another due date says nothing about the next one.
    expect(build(bill({ due_date: '2026-12-23', status: 'paid' }))).toMatchObject({ bill: 200, billPaid: false, balance: 250, nextBill: null });
  });
});

it('offers the reselling payment that clears the balance when cashback covered a loss', async () => {
  show(bill({ reselling_remaining: 396, reselling_to_settle: 400, remaining_due: 500 }));
  click('Record payment');
  click('Reselling share $400.00');
  const dialog = screen.getByRole('dialog');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Record payment' }));
  await waitFor(() => expect(mocks.pay).toHaveBeenCalledWith(expect.objectContaining({ amount: 400, allocation: 'reselling' })));
});
