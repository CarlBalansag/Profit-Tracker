// The rebuilt Cash Flow page: owed vs due, the coverage line, card balances,
// and the money map, from GET /api/analytics/cashflow. The math is tested on
// the API side (cashFlowOverview.test.mjs); these check the page shows it.
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import CashFlow from './CashFlow';
import { cashFlowFixture, cashFlowPeriodFixture } from '../test/cashFlowFixture';

globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
globalThis.IntersectionObserver ??= class { observe() {} unobserve() {} disconnect() {} };

const mocks = vi.hoisted(() => ({ data: null, apiFetch: null, periodArgs: [] }));
vi.mock('../hooks/useApi', () => ({
  useCashFlow: () => ({ data: mocks.data, isLoading: false, isFetching: false, isLoadingError: false, refetch: vi.fn() }),
  useCashFlowPeriod: (...args) => { mocks.periodArgs.push(args); return { data: cashFlowPeriodFixture(), isFetching: false, refetch: vi.fn() }; },
  apiFetch: (...args) => mocks.apiFetch(...args),
  usePlatforms: () => ({ data: [{ id: 'v1', name: 'Store', accounts: [{ id: 'acc1' }, { id: 'acc2' }] }, { id: 'amz', name: 'Amazon', accounts: [{ id: 'a1' }, { id: 'a2' }] }, { id: 'bb', name: 'Best Buy', accounts: [{ id: 'b1' }] }] }),
}));
const res = (body, ok = true) => ({ ok, json: async () => structuredClone(body) });

const page = () => render(<MemoryRouter><CashFlow /></MemoryRouter>);

beforeEach(() => { localStorage.clear(); mocks.periodArgs = []; mocks.data = cashFlowFixture(); mocks.apiFetch = vi.fn(async () => res({ enabled: false })); });
afterEach(cleanup);

describe('Cash Flow page', () => {
  it('shows Sold, Paid to you, Owed to you and Spent with the change from the period before', () => {
    page();
    const tile = (name) => screen.getByText(name, { selector: 'span' }).closest('.card');
    expect(tile('Sold')).toHaveTextContent('$1,250.00');
    expect(tile('Sold')).toHaveTextContent('4 sales · after fees');
    expect(tile('Sold')).toHaveTextContent('▲ $250 vs previous 30 days');
    expect(tile('Paid to you')).toHaveTextContent('3 payouts received');
    expect(tile('Paid to you')).toHaveTextContent('Same as previous 30 days');
    expect(tile('Spent')).toHaveTextContent('$1,450 buys · $150 expenses');
    expect(tile('Spent')).toHaveTextContent('▼ $300 vs previous 30 days');
    expect(tile('Owed to you')).toHaveTextContent('$96 more on the way');
    expect(screen.queryByText('Tied up now')).toBeNull();
    expect(screen.queryByText('Net this month')).toBeNull();
  });

  it('switches the tiles range and remembers it', () => {
    page();
    expect(mocks.periodArgs.at(-1)[0]).toBe('30 Days');
    fireEvent.click(screen.getByRole('button', { name: 'YTD' }));
    expect(mocks.periodArgs.at(-1)[0]).toBe('YTD');
    expect(screen.getByRole('button', { name: 'YTD' })).toHaveAttribute('aria-pressed', 'true');
    expect(JSON.parse(localStorage.getItem('pt-cashflow-range')).date).toBe('YTD');
    cleanup();
    page();
    expect(mocks.periodArgs.at(-1)[0]).toBe('YTD');
  });

  it('lists who owes you, flags the late one, and opens to the sales inside', () => {
    page();
    const row = screen.getByRole('button', { name: /eBay Buyer/ });
    expect(within(row).getByText('Late 16d')).toBeInTheDocument();
    expect(row).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(row);
    expect(row).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('Lego Set')).toBeInTheDocument();
    expect(screen.getByText('· short-paid', { exact: false })).toBeInTheDocument();
  });

  describe.each([['desktop', false], ['phone', true]])('store account on owed items (%s)', (_name, phone) => {
    beforeEach(() => { vi.stubGlobal('matchMedia', () => ({ matches: phone, addEventListener() {}, removeEventListener() {} })); });
    afterEach(() => vi.unstubAllGlobals());

    it('shows the account next to the item name, and nothing extra without one', () => {
      const [group] = cashFlowFixture().owed;
      const [lego, jordan] = group.items;
      mocks.data = cashFlowFixture({ owed: [{ ...group, items: [{ ...lego, account: 'Business Prime', storeId: 'amz' }, { ...jordan, account: null }] }] });
      const { container } = page();
      fireEvent.click(screen.getByRole('button', { name: /eBay Buyer/ }));
      const rows = [...container.querySelectorAll(phone ? 'li' : 'tbody tr')];
      expect(rows).toHaveLength(2);
      expect(rows[0]).toHaveTextContent('Lego Set · Business Prime');
      expect(rows[1]).toHaveTextContent('Jordan 4 · short-paid');
      expect(container.querySelectorAll('[data-store-account]')).toHaveLength(1);
    });
  });

  it('shows each upcoming card bill and whether payouts cover it', () => {
    page();
    expect(screen.getByText('Short $224.00')).toBeInTheDocument();
    expect(screen.getByText(/\$296\.00 expected in payouts by then, against \$520\.00/)).toBeInTheDocument();
    expect(screen.getByText(/falls short of/)).toBeInTheDocument();
  });

  it('says covered when what you are owed covers the next 30 days of bills', () => {
    mocks.data = cashFlowFixture({
      summary: { ...cashFlowFixture().summary, billsDue30: 100, coverageGap: 196 },
      coverage: [{ ...cashFlowFixture().coverage[0], amount: 100, billsSoFar: 100, covered: true, gap: 196 }],
    });
    page();
    expect(screen.getAllByText('Covered').length).toBeGreaterThan(0);
    expect(screen.getByText(/covers the next 30 days/)).toBeInTheDocument();
  });

  it('calls a balance below zero a credit', () => {
    mocks.data = cashFlowFixture({ cards: [{ ...cashFlowFixture().cards[0], balance: -42.5, currentCycle: -42.5, utilizationPct: 0 }] });
    page();
    expect(screen.getByText('$42.50 credit')).toBeInTheDocument();
    expect(screen.queryByText(/of \$5,000\.00/)).not.toBeInTheDocument();
  });

  it('shows card balance against its limit', () => {
    page();
    expect(screen.getByText(/of \$5,000\.00 · 10%/)).toBeInTheDocument();
  });

  it('asks for card dates when no card has them', () => {
    mocks.data = cashFlowFixture({ coverage: [], cards: [{ ...cashFlowFixture().cards[0], hasDates: false }] });
    page();
    expect(screen.getByText(/Add statement close and due days/)).toBeInTheDocument();
  });

  it('lists sales not taken in yet under On the way, with their step and no late pill', () => {
    page();
    expect(screen.getByRole('heading', { name: /On the way/ })).toBeInTheDocument();
    const row = screen.getByRole('button', { name: /EB Cashout/ });
    expect(row).toHaveTextContent('$96.00');
    expect(row).not.toHaveTextContent(/Late|On time|Due soon/);
    fireEvent.click(row);
    expect(screen.getByText('Echo Dot')).toBeInTheDocument();
    expect(screen.getByText('Not scanned in yet')).toBeInTheDocument();
    expect(screen.getByText(/Moves to Owed to you once it is scanned in/)).toBeInTheDocument();
    expect(screen.getByText(/What you're owed/, { selector: 'span' })).toHaveTextContent("What you're owed, plus $96.00 on the way, falls short of");
  });

  it('says nothing is owed yet when everything unpaid is on the way', () => {
    mocks.data = cashFlowFixture({ owed: [], summary: { ...cashFlowFixture().summary, owedTotal: 0, owedCount: 0, lateCount: 0 } });
    page();
    expect(screen.getByText('Nothing owed yet. Everything unpaid is still on the way.')).toBeInTheDocument();
  });

  it('says so when every sale is paid', () => {
    mocks.data = cashFlowFixture({ owed: [], onTheWay: [], summary: { ...cashFlowFixture().summary, owedTotal: 0, owedCount: 0, lateCount: 0, onTheWay: 0 } });
    page();
    expect(screen.getByText('Every sale has been paid.')).toBeInTheDocument();
    expect(screen.getByText('Nothing waiting')).toBeInTheDocument();
  });

  it('describes the money map for screen readers', () => {
    page();
    expect(screen.getByRole('img', { name: /Put in \$1,040: \$312 in stock, \$96 sold and on the way, \$200 waiting for payout, \$400 paid back/ })).toBeInTheDocument();
  });
});

describe('Cash Flow: tax reserve', () => {
  it('is not on Cash Flow (it lives in Schedule C) and loads no tax data', async () => {
    mocks.apiFetch = vi.fn(async () => res({ enabled: true }));
    page();
    await Promise.resolve(); await Promise.resolve();
    expect(screen.queryByText(/Tax reserve/)).toBeNull();
    expect(mocks.apiFetch.mock.calls.filter(([path]) => /\/api\/(tax|schedule-c|preferences\/schedule-c)/.test(path))).toHaveLength(0);
  });
});
