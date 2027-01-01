import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import CreditCard from './CreditCard';

globalThis.ResizeObserver ??= class { observe() {} disconnect() {} };

const mocks = vi.hoisted(() => ({ dashboard: null, ledger: null, paid: null, methods: null, bills: null, monthBills: {}, mutateAsync: vi.fn(), pay: vi.fn(), remove: vi.fn(), setBill: vi.fn(), toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock('../hooks/useApi', () => ({
  useCardBills: (month) => ({ data: month ? mocks.monthBills[month] : mocks.bills }),
  useCardBillMutations: () => ({ pay: { mutateAsync: mocks.pay }, remove: { mutateAsync: mocks.remove }, setBill: { mutateAsync: mocks.setBill } }),
  refreshCardBills: vi.fn(),
  useCreditCard: () => ({ data: mocks.dashboard, isLoading: false }),
  useCardLedger: () => ({ data: mocks.ledger }),
  useCashFlow: () => ({ data: undefined }), // the due-soon banner
  usePaymentMethods: () => ({ data: mocks.methods }),
  usePaidBills: () => ({ data: mocks.paid }),
  useCardFaces: () => ({ data: { cards: [] } }),
  usePlatforms: () => ({ data: [{ id: 'v', type: 'Vendor', name: 'Best Buy' }] }),
  useTodos: () => ({}),
  useTodoState: () => ({ mutateAsync: mocks.mutateAsync, isPending: false }),
  apiFetch: vi.fn(),
}));
vi.mock('sonner', () => ({ toast: mocks.toast }));

const card = (id, name, over = {}) => ({
  id, name, last4: '1234', rewardType: 'cashback', totalSpend: 100, cashbackEarned: 4, totalLosses: 0, cashbackToRedeem: 0, cashbackToKeep: 4,
  uncoveredLoss: 0, amountToPay: 100, txnCount: 1, statement_close_day: 4, due_day: 1, credit_limit: 1000, min_payment_pct: 2,
  items: [{ id: `i-${id}`, saleId: null, product: `Item on ${name}`, cost: 100, cashback: 4, status: 'PURCHASED', revenue: null, netPnl: null, lossAmount: 0, lossToRedeem: 0, cashbackRate: 4 }],
  ...over,
});
const dueDate = () => {
  const now = new Date();
  const d = now.getDate() === 1 ? now : new Date(now.getFullYear(), now.getMonth() + 1, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
};
const ledger = (over = {}) => ({
  statement: null, current_cycle: { start_date: '2026-11-05', end_date: '2026-12-04', reselling_spend: 50 },
  last_cycle: { start_date: '2026-10-05', end_date: '2026-11-04', due_date: dueDate(), reselling_unpaid: 200 },
  est_reselling_balance: 250, unallocated_payments: 0, assumes_past_paid: false, limit_status: 'ok', limit_left: 750, utilization_pct: 25, ...over,
});
const alpha = (over) => { mocks.dashboard.cards[0].ledger = ledger(over); };
const method = (id, rates = []) => ({ id, type: 'Credit', name: id, reward_type: 'cashback', default_cashback_rate: 1, category_rates: rates });

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  mocks.mutateAsync.mockResolvedValue({});
  mocks.dashboard = { month: '2026-11', summary: { totalAmountToPay: 200, totalCashbackToKeep: 8 }, cards: [card('a', 'Alpha'), card('b', 'Beta', { amountToPay: 55.5, due_day: null })] };
  mocks.ledger = null;
  alpha();
  mocks.methods = [method('a'), method('b', [{ store: 'Best Buy', rate: 5 }])];
  mocks.paid = { bills: [] };
  mocks.bills = undefined;
  mocks.monthBills = {};
});
afterEach(cleanup);

const open = () => render(<QueryClientProvider client={new QueryClient()}><MemoryRouter><CreditCard /></MemoryRouter></QueryClientProvider>);
const view = (name) => fireEvent.click(within(screen.getByRole('group', { name: 'View' })).getByRole('button', { name }));

describe('Credit Card views', () => {
  it('opens on the wallet and remembers another view and sort', () => {
    const first = open();
    expect(screen.getByRole('list', { name: 'Your cards' })).toBeInTheDocument();
    view('Rows');
    fireEvent.change(screen.getByLabelText(/Sort/), { target: { value: 'name' } });
    first.unmount();
    open();
    expect(within(screen.getByRole('group', { name: 'View' })).getByRole('button', { name: 'Rows' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByLabelText(/Sort/)).toHaveValue('name');
  });
  it('shows orders not charged yet apart from the balance, only when there are any', () => {
    alpha({ uncharged_reselling_total: 210, uncharged_count: 2 });
    mocks.ledger = { summary: mocks.dashboard.cards[0].ledger, cycles: [], uncharged: [{ inventory_id: 'u', name: 'Preordered Console', date: '2026-11-20', amount: 210 }] };
    open();
    expect(screen.getByText('Not charged yet: $210.00')).toBeInTheDocument();
    view('Rows');
    const row = screen.getByRole('button', { name: /Alpha/, expanded: false });
    expect(row).toHaveTextContent('$210.00 not charged yet');
    fireEvent.click(row);
    const fact = screen.getByText('Not charged yet').closest('.cc-fact');
    expect(fact).toHaveTextContent('$210.00');
    expect(fact).toHaveTextContent('2 orders, charged when shipped');
    fireEvent.click(screen.getByRole('button', { name: /Every charge behind/ }));
    expect(within(screen.getByRole('region', { name: 'Not charged yet' })).getByText('Preordered Console')).toBeInTheDocument();
    cleanup();
    alpha();
    mocks.ledger = null;
    open();
    expect(screen.queryByText(/Not charged yet/i)).not.toBeInTheDocument();
  });
  it('reorders the wallet from the keyboard and keeps the order', () => {
    const first = open();
    fireEvent.keyDown(screen.getByRole('button', { name: /^Alpha/ }), { key: 'ArrowDown', altKey: true });
    first.unmount();
    expect(JSON.parse(localStorage.getItem('credit_card_page')).order).toEqual(['b', 'a']);
  });
  it('shows the chosen card\'s purchases', () => {
    open();
    expect(screen.getByRole('region', { name: 'Purchases on Alpha' })).toBeInTheDocument();
    view('Rows');
    fireEvent.click(screen.getByRole('button', { name: /Beta/, expanded: false }));
    const panel = screen.getByRole('region', { name: 'Purchases on Beta' });
    expect(within(panel).getByText('Item on Beta')).toBeInTheDocument();
  });
  it('opens a tile in a dialog that closes with Escape', () => {
    open();
    view('Tiles');
    fireEvent.click(screen.getByRole('button', { name: /View details.*Beta/ }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('Net to pay · ', { exact: false })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });
  it('finds the best card for a store, and clears', () => {
    open();
    view('Rows');
    const input = screen.getByLabelText('Best card for a store');
    fireEvent.change(input, { target: { value: 'best buy' } });
    expect(screen.getByRole('status')).toHaveTextContent('Beta earns the most at best buy: 5%');
    expect(screen.getAllByRole('button', { expanded: false })[0]).toHaveTextContent('Beta');
    fireEvent.change(input, { target: { value: 'Nowhere' } });
    expect(screen.getByRole('status')).toHaveTextContent('Every card earns the same at Nowhere: 1%');
    fireEvent.click(screen.getByRole('button', { name: 'Clear the store' }));
    expect(screen.queryByRole('status')).toBeNull();
  });
});

describe('paying a bill', () => {
  const details = () => { view('Rows'); fireEvent.click(screen.getByRole('button', { name: /Alpha/, expanded: false })); };
  it('marks it paid with the to-do list\'s own key, with Undo', async () => {
    open();
    details();
    expect(screen.getAllByText(/Pay next · est\. \$200\.00/).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: /Mark paid/ }));
    expect(mocks.mutateAsync).toHaveBeenCalledWith({ key: `card-due:a:${dueDate()}`, action: 'done' });
    await waitFor(() => expect(mocks.toast.success).toHaveBeenCalledWith('Marked paid.', expect.anything()));
    mocks.toast.success.mock.calls[0][1].action.onClick();
    expect(mocks.mutateAsync).toHaveBeenLastCalledWith({ key: `card-due:a:${dueDate()}`, action: 'restore' });
  });
  it('says so when the save fails', async () => {
    mocks.mutateAsync.mockRejectedValue(new Error('offline'));
    open();
    details();
    fireEvent.click(screen.getByRole('button', { name: /Mark paid/ }));
    await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith('Could not save: offline'));
  });
  it('shows a paid bill as paid', () => {
    mocks.paid = { bills: [{ card_id: 'a', due_date: dueDate() }] };
    alpha({ last_cycle: { ...ledger().last_cycle, reselling_unpaid: 0 }, est_reselling_balance: 50 });
    open();
    details();
    expect(screen.queryByText(/Pay next/)).toBeNull();
    expect(screen.queryByRole('button', { name: /Mark paid/ })).toBeNull();
    expect(screen.getByRole('button', { name: /Not paid yet/ })).toBeInTheDocument();
    expect(screen.getByText('Est. reselling balance', { selector: '.cc-fact dt' }).nextSibling).toHaveTextContent('$50.00');
  });
  it('calls a balance below zero a credit', () => {
    alpha({ last_cycle: null, est_reselling_balance: -42.5 });
    open();
    details();
    expect(screen.getByText('Est. reselling balance', { selector: '.cc-fact dt' }).nextSibling).toHaveTextContent('$42.50 credit');
    expect(screen.queryByRole('button', { name: /Mark paid/ })).toBeNull();
  });
  it('offers nothing to pay on a card with no due day', () => {
    open();
    view('Rows');
    fireEvent.click(screen.getByRole('button', { name: /Beta/, expanded: false }));
    expect(screen.queryByRole('button', { name: /Mark paid/ })).toBeNull();
  });
});

describe('what the numbers are called', () => {
  const details = () => { view('Rows'); fireEvent.click(screen.getByRole('button', { name: /Alpha/, expanded: false })); };
  const fact = (label) => screen.getByText(label, { selector: '.cc-fact dt' }).nextSibling;
  it('keeps the entered statement apart from the reselling figures', () => {
    alpha({ statement: { due_date: '2026-12-01', close_date: '2026-11-04', balance: 2000, amount_paid: 500, remaining_due: 1500, paid: false } });
    open();
    details();
    expect(fact('Statement due')).toHaveTextContent('$1,500.00due Dec 1 · $500.00 of $2,000.00 paid');
    expect(fact('Current cycle reselling')).toHaveTextContent('$50.00Nov 5 – Dec 4');
    expect(fact('Est. reselling balance')).toHaveTextContent('$250.00');
    expect(screen.queryByText('Balance today')).toBeNull();
    // Every label has a value behind it.
    for (const dd of document.querySelectorAll('.cc-fact dd')) expect(dd).not.toBeEmptyDOMElement();
  });
  it('says a statement was not entered instead of showing $0', () => {
    open();
    view('Tiles');
    expect(screen.getAllByText('Not entered').length).toBeGreaterThan(0);
  });
  it.each([
    [{ balance: 300, amount_paid: 300, remaining_due: 0 }, 'Paidstatement $300.00'],
    [{ balance: 0, amount_paid: 0, remaining_due: 0 }, '$0.00nothing due'],
    [{ balance: -20, amount_paid: 0, remaining_due: -20 }, '$20.00 creditstatement $20.00 credit'],
  ])('words a settled, $0 or credit statement (%o)', (amounts, text) => {
    alpha({ statement: { due_date: '2026-12-01', close_date: '2026-11-04', paid: true, ...amounts } });
    open();
    details();
    expect(fact('Statement due')).toHaveTextContent(text);
  });
  it('shows the server\'s total, and says why the balance is what it is', () => {
    mocks.dashboard.summary.totalResellingBalance = 612.34;
    alpha({ unallocated_payments: 40, assumes_past_paid: true });
    const first = open();
    expect(screen.getByText('today, not paid yet').closest('div')).toHaveTextContent('$612.34');
    details();
    expect(fact('Est. reselling balance')).toHaveTextContent('$40.00 in payments isn\'t marked reselling, so it isn\'t taken off');
    first.unmount();
    alpha({ assumes_past_paid: true });
    open();
    details();
    expect(fact('Est. reselling balance')).toHaveTextContent('older statements counted as paid');
  });
  it('has a clean state for a missing limit and one that looks mistyped', () => {
    mocks.dashboard.cards[0].credit_limit = 5;
    alpha({ limit_status: 'check', limit_left: null, utilization_pct: null });
    open();
    details();
    expect(fact('Credit limit')).toHaveTextContent('Check limitsaved as $5.00');
    expect(screen.queryByRole('img', { name: /Utilization/ })).toBeNull();
    expect(screen.queryByText('Est. available credit')).toBeNull();
    view('Tiles');
    expect(screen.getByRole('img', { name: 'Check limit' })).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'No limit set' })).toBeInTheDocument();
  });
  it('lists every charge and payment by cycle, older ones on request', () => {
    const cycle = (n, over = {}) => ({
      start_date: `2026-0${n}-05`, end_date: `2026-0${n + 1}-04`, due_date: `2026-0${n + 2}-01`, state: 'closed', carried_in: 0, charges: 100, credits: 0, credit_used_before: 0,
      statement_balance: null, moved_on: 0, refunded_after: 0, settled: 100, settled_by: 'assumed', left: 0, rows: [], payments: [], ...over,
    });
    mocks.ledger = { summary: ledger({ assumes_past_paid: true }), cycles: [
      cycle(7, { state: 'open', charges: 80, credits: 30, settled: 0, settled_by: null, left: 50, rows: [
        { kind: 'purchase', id: 'x', date: '2026-07-06', name: 'Made-up item', amount: 55, parts: { items: 50, tax: 5 } },
        { kind: 'expense', id: 'y', date: '2026-07-07', name: 'Boxes', amount: 25 }, { kind: 'refund', id: 'z', date: '2026-07-08', name: 'Made-up item', amount: -30 }] }),
      cycle(6, { settled: 0, settled_by: null, left: 200, statement_balance: 900, payments: [{ id: 'p', amount: 40, date: '2026-07-10', due_date: '2026-08-01', allocation: 'mixed', paid_from_account: 'QA Checking', in_statement: false }] }),
      cycle(5), cycle(4)] };
    open();
    details();
    fireEvent.click(screen.getByRole('button', { name: 'Every charge behind these numbers' }));
    const now = screen.getByRole('region', { name: 'Jul 5 – Aug 4 cycle' });
    expect(now).toHaveTextContent('items $50.00 · tax $5.00');
    expect(now).toHaveTextContent('Expense · Jul 7');
    expect(now).toHaveTextContent('−$30.00');
    expect(screen.getByRole('region', { name: 'Jun 5 – Jul 4 cycle' })).toHaveTextContent('MixedJul 10 · from QA Checking · for the bill due Aug 1');
    expect(screen.getAllByText('Assumed paid').length).toBeGreaterThan(0);
    // Only the reselling part: the $900 statement can still be owed.
    expect(screen.getAllByText('Reselling left to pay').length).toBeGreaterThan(0);
    expect(screen.queryByRole('region', { name: 'Apr 5 – May 4 cycle' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show 1 older' }));
    expect(screen.getByRole('region', { name: 'Apr 5 – May 4 cycle' })).toBeInTheDocument();
  });
});

describe('states', () => {
  it('explains an empty wallet', () => {
    mocks.dashboard = { month: '2026-11', summary: {}, cards: [] };
    open();
    expect(screen.getByText('No credit cards set up')).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'View' })).toBeNull();
  });
  it('works before the other data arrives', () => {
    delete mocks.dashboard.cards[0].ledger; mocks.methods = undefined; mocks.paid = undefined;
    open();
    expect(screen.getAllByText('Alpha').length).toBeGreaterThan(0);
    for (const name of ['Deck', 'Rows', 'Tiles', 'Wallet']) view(name);
    expect(screen.getByRole('list', { name: 'Your cards' })).toBeInTheDocument();
  });
  it('links to the card settings', () => {
    open();
    view('Rows');
    fireEvent.click(screen.getByRole('button', { name: /Alpha/, expanded: false }));
    expect(screen.getByRole('link', { name: 'Edit card' })).toHaveAttribute('href', '/settings');
  });
});

describe('choosing a month', () => {
  const totals = (billed) => ({ total_statement_balance: billed, total_credits: 0, total_reselling_net_to_pay: 0, total_reselling_remaining: 0, total_amount_paid: 0, total_remaining_due: billed, percent_paid: 0, count_paid: 0, count_partial: 0, count_unpaid: 1, count_unconfigured: 0, count_without_balance: 0 });
  const bill = (due_date, balance) => ({ payment_method_id: 'a', card_name: 'Alpha', due_date, statement_close_date: null, statement_balance: balance, minimum_due: null, reselling_net_to_pay: 0, reselling_paid: 0, reselling_remaining: 0, personal_paid: 0, unallocated_paid: 0, personal_remainder: balance, amount_paid: 0, remaining_due: balance, status: 'unpaid', marked_paid_in_todo: false, notes: null, payments: [] });
  // The page goes by the person's own day, so late on a month's last evening it isn't UTC's month yet.
  const monthAgo = () => { const d = new Date(); return new Date(Date.UTC(d.getFullYear(), d.getMonth() - 1, 1)); };
  const details = () => { view('Rows'); fireEvent.click(screen.getByRole('button', { name: /Alpha/, expanded: false })); };
  const strip = () => screen.getByRole('region', { name: 'Card bills' });

  it('shows that month\'s bills and totals, and the next bill again on the way back', () => {
    const past = monthAgo();
    mocks.bills = { bills: [bill(dueDate(), 321)], totals: totals(321) };
    mocks.monthBills = { [past.toISOString().slice(0, 7)]: { bills: [bill(`${past.toISOString().slice(0, 7)}-01`, 777)], totals: totals(777) } };
    open();
    details();
    expect(within(strip()).getByText(/Next bill on each card/)).toBeInTheDocument();
    expect(screen.getByText('$0.00 paid · $321.00 left of $321.00')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Previous month' }));
    const label = past.toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
    expect(within(strip()).getByText(`Due in ${label} · 1 unpaid`)).toBeInTheDocument();
    expect(within(strip()).getAllByText('$777.00')).toHaveLength(2);
    expect(screen.getByText('$0.00 paid · $777.00 left of $777.00')).toBeInTheDocument();
    expect(screen.queryByText('$0.00 paid · $321.00 left of $321.00')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Next month' }));
    expect(screen.getByText('$0.00 paid · $321.00 left of $321.00')).toBeInTheDocument();
  });

  it('never shows the next bill under a past month that is still loading', () => {
    mocks.bills = { bills: [bill(dueDate(), 321)], totals: totals(321) };
    open();
    details();
    fireEvent.click(screen.getByRole('button', { name: 'Previous month' }));
    expect(screen.queryByRole('region', { name: 'Card bills' })).toBeNull();
    expect(screen.queryByText('$0.00 paid · $321.00 left of $321.00')).toBeNull();
  });
});
