// Transactions: purchases from one receipt (same store, day and order number)
// get a "1 of 2 · #order" tag; tapping it shows only that receipt's items.
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import Transactions from './Transactions';

globalThis.ResizeObserver ??= class { observe() {} disconnect() {} };

const buy = (id, name, over = {}) => ({
  id, product_name: name, vendor: { name: 'Best Buy' }, vendor_id: 'v1', payment_method: null, payment_method_id: '',
  purchase_date: '2026-11-28T12:00:00.000Z', unit_purchase_cost: 50, qty_purchased: 1, qty_on_hand: 1,
  sales_tax: 4, shipping_cost_inbound: 0, fees: 0, gift_card_amount: 0, status: 'PURCHASED', category: null,
  tracking_number: null, order_number: 'R-77', sales: [], ...over,
});
function sold(id, group) {
  return {
    id, quantity: 1, unit_price: 80, commission_fee: 0, sale_shipping: 0, status: 'SOLD', workflow_status: 'AWAITING_SHIPMENT',
    sale_date: '2026-11-29T12:00:00.000Z', platform: { name: 'Tradepost' }, platform_id: 'p1', sale_group_id: group,
  };
}
const inventory = [
  buy('a', 'Speaker - Black'),
  buy('b', 'Speaker - White'),
  buy('c', 'Same order, other day', { purchase_date: '2026-11-20T12:00:00.000Z' }),
  buy('d', 'No order number', { order_number: null }),
  // Sold together in one sale (Record Sale with several items), and one sold on its own.
  buy('e', 'Echo Spot', { order_number: null, qty_on_hand: 0, sales: [sold('s1', 'g1')] }),
  buy('f', 'PS5 Pro', { order_number: null, qty_on_hand: 0, sales: [sold('s2', 'g1')] }),
  buy('g', 'Sold alone', { order_number: null, qty_on_hand: 0, sales: [sold('s3', null)] }),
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
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

afterEach(cleanup);

describe('same-receipt tag', () => {
  it('tags only purchases sharing store, day and order number, and filters to them', () => {
    render(<MemoryRouter><Transactions /></MemoryRouter>);
    const tags = screen.getAllByRole('button', { name: 'Show the 2 items on receipt R-77' });
    expect(tags.length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText(/of 2 · #R-77/).map((el) => el.textContent).sort()).toEqual(
      expect.arrayContaining(['1 of 2 · #R-77', '2 of 2 · #R-77']),
    );

    fireEvent.click(tags[0]);
    expect(screen.queryByText('No order number')).not.toBeInTheDocument();
    expect(screen.queryByText('Same order, other day')).not.toBeInTheDocument();
    expect(screen.getAllByText('Speaker - White').length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button', { name: 'Stop showing only receipt R-77' }));
    expect(screen.getAllByText('No order number').length).toBeGreaterThan(0);
  });

  it('tags items sold together in one sale, and filters to them', () => {
    render(<MemoryRouter><Transactions /></MemoryRouter>);
    expect(screen.getAllByText(/of 2 · Sale to Tradepost/).map((el) => el.textContent)).toEqual(
      expect.arrayContaining(['1 of 2 · Sale to Tradepost', '2 of 2 · Sale to Tradepost']),
    );
    fireEvent.click(screen.getAllByRole('button', { name: 'Show the 2 items in this sale to tradepost' })[0]);
    expect(screen.queryByText('Sold alone')).not.toBeInTheDocument();
    expect(screen.queryByText('Speaker - White')).not.toBeInTheDocument();
    expect(screen.getAllByText('Echo Spot').length).toBeGreaterThan(0);
    expect(screen.getAllByText('PS5 Pro').length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: 'Stop showing only this sale to tradepost' }));
    expect(screen.getAllByText('Sold alone').length).toBeGreaterThan(0);
  });
});
