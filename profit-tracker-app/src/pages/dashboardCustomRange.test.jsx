import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import Dashboard from './Dashboard';
import { DEFAULT_DASHBOARD_SETTINGS } from '../data/dashboardRegistry';
import { quickRanges, rangeLabel } from '../utils/dateRange';

globalThis.ResizeObserver ??= class { observe() {} disconnect() {} };

const data = {
  stats: { totalCost: 100, totalRevenue: 200, profit: 100, soldCost: 100, grossProfit: 100, unitsSold: 1, inventoryValue: 0, totalCashback: 0, totalTax: 0, roi: 100 },
  recentTransactions: [],
  pipelineCounts: {},
  workflowPipelines: { all: { stages: [] }, cashout: { stages: [] }, marketplace: { stages: [] } },
  topCards: [],
};

let uiStyle = 'premium';
let dashboardArgs = [];

vi.mock('../hooks/useApi', () => ({
  useDashboard: (...args) => { dashboardArgs = args; return { data, isLoading: false, isError: false, refetch: vi.fn(), isPlaceholderData: false }; },
  useGoals: () => ({ data: [] }),
  useTodos: () => ({ data: undefined }),
  useTodoCount: () => 0,
  useNavTodos: () => undefined,
  useNavTodosQuery: () => ({ data: undefined }),
  useNavCashFlow: () => undefined,
  useNavCashFlowQuery: () => ({ data: undefined }),
  // The Notes button loads the note; nothing saved here.
  apiFetch: () => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ note: { body: '', updated_at: null } }) }),
}));
vi.mock('../context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1', username: 'Test' } }) }));
vi.mock('../hooks/useUiPreferences', () => ({ useUiPreferences: () => ({ preferences: { style: uiStyle } }) }));
vi.mock('../hooks/useDashboardSettings', () => ({
  useDashboardSettings: () => ({ settings: DEFAULT_DASHBOARD_SETTINGS, saveSettings: vi.fn() }),
}));
vi.mock('../components/Dashboard/ProfitCostTrendChart', () => ({ default: () => null }));
vi.mock('../components/Dashboard/MonthlyProfitSpendChart', () => ({ default: () => null }));
const navigateSpy = vi.fn();
vi.mock('react-router-dom', async (importOriginal) => ({ ...(await importOriginal()), useNavigate: () => navigateSpy }));

const mount = (style = 'premium') => {
  uiStyle = style;
  return render(<MemoryRouter><Dashboard /></MemoryRouter>);
};
const customButton = () => screen.getByRole('button', { name: /^Custom|Nov|Oct/ });
const picker = () => screen.getByRole('dialog', { name: 'Custom range' });
const day = (name) => within(picker()).getByRole('button', { name });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 10, 30, 10, 0)); // Nov 30, 2026, local time
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  localStorage.clear();
  navigateSpy.mockClear();
});

describe('Dashboard Custom date range', () => {
  it('shows a Custom button after All Time that opens the calendar', () => {
    mount();
    const group = screen.getByRole('group', { name: 'Date range' });
    const labels = within(group).getAllByRole('button').map((b) => b.textContent.trim());
    expect(labels).toEqual(['7 Days', '30 Days', 'YTD', 'All Time', 'Custom']);
    fireEvent.click(customButton());
    expect(picker()).toBeInTheDocument();
    expect(within(picker()).getByText('November 2026')).toBeInTheDocument();
  });

  it('picks a start and end day, applies it, and asks for those days', () => {
    mount();
    fireEvent.click(customButton());
    fireEvent.click(day('November 3, 2026'));
    expect(screen.getByTestId('range-summary')).toHaveTextContent('Nov 3 – pick an end day');
    fireEvent.click(day('November 18, 2026'));
    expect(screen.getByTestId('range-summary')).toHaveTextContent('Nov 3 – Nov 18');
    fireEvent.click(within(picker()).getByRole('button', { name: 'Apply' }));

    expect(screen.queryByRole('dialog', { name: 'Custom range' })).not.toBeInTheDocument();
    expect(dashboardArgs).toEqual(['All', 'Custom', { from: '2026-11-03', to: '2026-11-18' }]);
    const btn = within(screen.getByRole('group', { name: 'Date range' })).getByRole('button', { name: /Nov 3 – Nov 18/ });
    expect(btn).toHaveAttribute('aria-pressed', 'true');
    expect(within(screen.getByRole('group', { name: 'Date range' })).getByRole('button', { name: '30 Days' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('starts over when the second tap is before the first', () => {
    mount();
    fireEvent.click(customButton());
    fireEvent.click(day('November 10, 2026'));
    fireEvent.click(day('November 4, 2026'));
    expect(screen.getByTestId('range-summary')).toHaveTextContent('Nov 4 – pick an end day');
  });

  it('applies a single day when only a start is picked', () => {
    mount();
    fireEvent.click(customButton());
    fireEvent.click(day('November 5, 2026'));
    fireEvent.click(within(picker()).getByRole('button', { name: 'Apply' }));
    expect(dashboardArgs[2]).toEqual({ from: '2026-11-05', to: '2026-11-05' });
  });

  it('cannot pick days after today, and Apply waits for a day', () => {
    mount();
    fireEvent.click(customButton());
    expect(within(picker()).getByRole('button', { name: 'Apply' })).toBeDisabled();
    expect(within(picker()).getByRole('button', { name: 'Next month' })).toBeDisabled();
    // Nov 30 is today; every day this month is pickable.
    expect(day('November 30, 2026')).not.toBeDisabled();
  });

  it('a quick pick fills the range and moves the calendar to it', () => {
    mount();
    fireEvent.click(customButton());
    fireEvent.click(within(picker()).getByRole('button', { name: 'Last month' }));
    expect(within(picker()).getByText('October 2026')).toBeInTheDocument();
    fireEvent.click(within(picker()).getByRole('button', { name: 'Apply' }));
    expect(dashboardArgs[2]).toEqual({ from: '2026-10-01', to: '2026-10-31' });
  });

  it('closing without Apply keeps the old filter', () => {
    mount();
    fireEvent.click(customButton());
    fireEvent.click(day('November 3, 2026'));
    fireEvent.click(within(picker()).getByRole('button', { name: 'Close' }));
    expect(dashboardArgs[1]).toBe('30 Days');
    fireEvent.click(customButton());
    fireEvent.keyDown(document.activeElement || document.body, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Custom range' })).not.toBeInTheDocument();
  });

  it('remembers the custom range after a reload, and a preset still works', () => {
    const first = mount();
    fireEvent.click(customButton());
    fireEvent.click(within(picker()).getByRole('button', { name: 'This month' }));
    fireEvent.click(within(picker()).getByRole('button', { name: 'Apply' }));
    first.unmount();
    mount();
    expect(dashboardArgs.slice(1)).toEqual(['Custom', { from: '2026-11-01', to: '2026-11-30' }]);
    fireEvent.click(within(screen.getByRole('group', { name: 'Date range' })).getByRole('button', { name: '7 Days' }));
    expect(dashboardArgs[1]).toBe('7 Days');
    expect(within(screen.getByRole('group', { name: 'Date range' })).getByRole('button', { name: /^Custom/ })).toHaveAttribute('aria-pressed', 'false');
  });

  it('ignores a broken saved range', () => {
    localStorage.setItem('pt-dashboard-filters', JSON.stringify({ date: 'Custom', range: { from: '2026-11-20', to: '2026-11-01' } }));
    mount();
    expect(dashboardArgs[1]).not.toBe('Custom');
  });

  it('works in the glass style too', () => {
    mount('glass');
    fireEvent.click(screen.getByRole('button', { name: /^Custom/ }));
    fireEvent.click(day('November 2, 2026'));
    fireEvent.click(day('November 9, 2026'));
    fireEvent.click(within(picker()).getByRole('button', { name: 'Apply' }));
    expect(dashboardArgs[2]).toEqual({ from: '2026-11-02', to: '2026-11-09' });
    expect(screen.getByRole('button', { name: /Nov 2 – Nov 9/ })).toBeInTheDocument();
  });
});

describe('dateRange helpers', () => {
  const now = new Date(2026, 10, 30);
  it('labels ranges, adding the year only when needed', () => {
    expect(rangeLabel({ from: '2026-11-03', to: '2026-11-18' }, now)).toBe('Nov 3 – Nov 18');
    expect(rangeLabel({ from: '2026-11-03', to: '2026-11-03' }, now)).toBe('Nov 3');
    expect(rangeLabel({ from: '2025-12-20', to: '2026-01-05' }, now)).toBe('Dec 20, 2025 – Jan 5, 2026');
    expect(rangeLabel({ from: '2025-03-01', to: '2025-03-31' }, now)).toBe('Mar 1 – Mar 31, 2025');
    expect(rangeLabel(null, now)).toBe('Custom');
  });
  it('builds quick picks that end by today', () => {
    const q = Object.fromEntries(quickRanges(new Date(2026, 0, 15)).map((r) => [r.key, r.range]));
    expect(q['this-month']).toEqual({ from: '2026-01-01', to: '2026-01-15' });
    expect(q['last-month']).toEqual({ from: '2025-12-01', to: '2025-12-31' });
    expect(q['last-90']).toEqual({ from: '2025-10-18', to: '2026-01-15' });
    expect(q['last-year']).toEqual({ from: '2025-01-01', to: '2025-12-31' });
  });
});
