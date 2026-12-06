import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import Transactions from './Transactions';

// The desktop table shows 50 rows a page with working Previous/Next, a filter
// starts again at page 1, and the totals still count every matching row.
// Only one layout is drawn: the table on larger screens, cards on phones.

const mocks = vi.hoisted(() => ({ inventory: [] }));
globalThis.ResizeObserver ??= class { observe() {} disconnect() {} };
vi.mock('../hooks/useApi', () => ({
  useInventory: () => ({ data: mocks.inventory, isLoading: false, refetch: vi.fn() }),
  usePlatforms: () => ({ data: [] }),
  usePaymentMethods: () => ({ data: [] }),
  useBuyers: () => ({ data: [] }),
  useProductNote: () => ({ data: null }),
  useProductNoteMutations: () => ({ upsert: { mutate: vi.fn() }, remove: { mutate: vi.fn() } }),
  useInvalidate: () => ({ all: vi.fn(), inventory: vi.fn(), sales: vi.fn(), dashboard: vi.fn() }),
  apiFetch: vi.fn(),
}));
vi.mock('../context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1', username: 'Test' } }) }));
vi.mock('../components/ProductNoteButton', () => ({ default: () => null }));
vi.mock('../components/RecordNoteButton', () => ({ default: () => null }));

// Item 1 is the newest, so the table lists Item 1, Item 2, ... in order.
const purchases = (count) => Array.from({ length: count }, (_, i) => ({
  id: `p${i + 1}`, product_name: `Item ${i + 1}${i % 2 ? ' blue' : ''}`, qty_purchased: 1, qty_on_hand: 1,
  unit_purchase_cost: 10, sales_tax: 0, shipping_cost_inbound: 0, fees: 0, gift_card_amount: 0,
  status: 'On Hand', receiving_status: 'ON_HAND', vendor: { name: 'Store' }, vendor_id: 'v1',
  purchase_date: new Date(Date.UTC(2026, 10, 30) - i * 86400000).toISOString(), refunds: [], sales: [],
}));

const bodyRows = () => document.querySelectorAll('tbody tr');
const mount = () => render(<MemoryRouter><Transactions /></MemoryRouter>);

afterEach(() => { cleanup(); mocks.inventory = []; delete window.matchMedia; });

describe('Transactions paging', () => {
  it('shows 50 rows a page and moves with Previous/Next', () => {
    mocks.inventory = purchases(120);
    mount();
    expect(bodyRows()).toHaveLength(50);
    expect(screen.getByText('Showing 1–50 of 120 records')).toBeInTheDocument();
    expect(screen.getByText('Page 1 of 3')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Previous page' })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
    expect(screen.getByText('Page 2 of 3')).toBeInTheDocument();
    expect(screen.getByText('Item 51')).toBeInTheDocument();
    expect(screen.queryByText('Item 50 blue')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
    expect(bodyRows()).toHaveLength(20);
    expect(screen.getByRole('button', { name: 'Next page' })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: 'Previous page' }));
    expect(screen.getByText('Page 2 of 3')).toBeInTheDocument();
  });

  it('a filter starts again at page 1, and totals count every matching row', () => {
    mocks.inventory = purchases(120);
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
    fireEvent.change(screen.getByPlaceholderText(/search/i), { target: { value: 'blue' } });
    expect(screen.getByText('Page 1 of 2')).toBeInTheDocument();
    expect(screen.getByText('Item 2 blue')).toBeInTheDocument();
    // 60 blue purchases at $10 each, though only 50 rows are drawn.
    expect(screen.getByText('$600.00')).toBeInTheDocument();
  });

  it('hides the pager when everything fits on one page', () => {
    mocks.inventory = purchases(3);
    mount();
    expect(bodyRows()).toHaveLength(3);
    expect(screen.queryByRole('button', { name: 'Next page' })).toBeNull();
    expect(screen.getByText('Showing 3 records')).toBeInTheDocument();
  });

  it('draws only the cards on a phone and only the table on larger screens', () => {
    mocks.inventory = purchases(3);
    const { unmount } = mount();
    expect(document.querySelector('table')).not.toBeNull();
    expect(document.querySelector('.txn-card-list')).toBeNull();
    unmount();

    window.matchMedia = (query) => ({ matches: query === '(max-width: 767px)', addEventListener: () => {}, removeEventListener: () => {} });
    mount();
    expect(document.querySelector('table')).toBeNull();
    expect(document.querySelectorAll('.txn-card-list > .card')).toHaveLength(3);
  });
});
