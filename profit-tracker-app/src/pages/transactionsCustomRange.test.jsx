// Transactions opened from a Dashboard card while a Custom range is on shows
// only rows on those days, both ends included.
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import Transactions from './Transactions';

globalThis.ResizeObserver ??= class { observe() {} disconnect() {} };

const buy = (id, name, date) => ({
  id, product_name: name, vendor: { name: 'Best Buy' }, vendor_id: 'v1', payment_method: null, payment_method_id: '',
  purchase_date: `${date}T12:00:00.000Z`, unit_purchase_cost: 50, qty_purchased: 1, qty_on_hand: 1,
  sales_tax: 0, shipping_cost_inbound: 0, fees: 0, gift_card_amount: 0, status: 'PURCHASED', category: null,
  tracking_number: null, order_number: null, sales: [],
});
const inventory = [
  buy('a', 'Before range', '2026-11-02'),
  buy('b', 'First day', '2026-11-03'),
  buy('c', 'Last day', '2026-11-18'),
  buy('d', 'After range', '2026-11-19'),
];

vi.mock('../hooks/useApi', () => ({
  useInventory: () => ({ data: inventory, isLoading: false, refetch: vi.fn() }),
  usePlatforms: () => ({ data: [] }),
  usePaymentMethods: () => ({ data: [] }),
  useBuyers: () => ({ data: [] }),
  useInvalidate: () => ({ all: vi.fn() }),
  apiFetch: vi.fn(),
}));
vi.mock('../context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1', username: 'Test' } }) }));
vi.mock('../components/ProductNoteButton', () => ({ default: () => null }));
vi.mock('../components/RecordNoteButton', () => ({ default: () => null }));
const info = vi.fn();
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: (...a) => info(...a) } }));

afterEach(() => { cleanup(); info.mockClear(); });

const open = (state) => render(
  <MemoryRouter initialEntries={[{ pathname: '/transactions', state }]}><Transactions /></MemoryRouter>,
);

describe('Transactions with a Dashboard custom range', () => {
  it('shows only rows from the first to the last day', () => {
    open({ dateFilter: 'Custom', dateRange: { from: '2026-11-03', to: '2026-11-18' } });
    expect(screen.getAllByText('First day').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Last day').length).toBeGreaterThan(0);
    expect(screen.queryByText('Before range')).not.toBeInTheDocument();
    expect(screen.queryByText('After range')).not.toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Filter by date' })).toHaveValue('Custom');
    expect(info).toHaveBeenCalledWith(expect.stringContaining('Nov 3 – Nov 18'), expect.anything());
  });

  it('shows everything when the range is missing or broken', () => {
    open({ dateFilter: 'Custom', dateRange: { from: '2026-11-18', to: '2026-11-03' } });
    expect(screen.getAllByText('Before range').length).toBeGreaterThan(0);
    expect(screen.getAllByText('After range').length).toBeGreaterThan(0);
    expect(screen.getByRole('combobox', { name: 'Filter by date' })).toHaveValue('');
  });
});
