import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import Transactions from './Transactions';

globalThis.ResizeObserver ??= class { observe() {} disconnect() {} };

const base = { vendor: null, vendor_id: '', payment_method: null, payment_method_id: '', sales_tax: 0, shipping_cost_inbound: 0, fees: 0, gift_card_amount: 0, category: null, tracking_number: null };
const inventory = [
  // Drop-shipped and sold out: stored status never left Purchased.
  { ...base, id: 'a', product_name: 'Fire Stick', purchase_date: '2026-01-01', unit_purchase_cost: 20, qty_purchased: 2, qty_on_hand: 0, status: 'PURCHASED',
    sales: [{ id: 's1', quantity: 2, unit_price: 30, commission_fee: 0, sale_shipping: 0, status: 'SOLD', workflow_status: 'PAID', sale_date: '2026-01-02' }] },
  { ...base, id: 'b', product_name: 'Card Box', purchase_date: '2026-01-01', unit_purchase_cost: 40, qty_purchased: 3, qty_on_hand: 1, status: 'On Hand',
    sales: [{ id: 's2', quantity: 2, unit_price: 45, commission_fee: 0, sale_shipping: 0, status: 'SOLD', workflow_status: 'WAITING_FOR_PAYMENT', workflow_type: 'CASHOUT', sale_date: '2026-01-03' }] },
  { ...base, id: 'c', product_name: 'Drill', purchase_date: '2026-01-01', unit_purchase_cost: 100, qty_purchased: 1, qty_on_hand: 1, status: 'PURCHASED', sales: [] },
  // Arrived, but the old status column still says Purchased.
  { ...base, id: 'd', product_name: 'Battery Kit', purchase_date: '2026-01-01', unit_purchase_cost: 100, qty_purchased: 9, qty_on_hand: 9, status: 'PURCHASED', receiving_status: 'ON_HAND', sales: [] },
];

vi.mock('../hooks/useApi', () => ({
  useInventory: () => ({ data: inventory, isLoading: false, refetch: vi.fn() }),
  usePlatforms: () => ({ data: [] }),
  usePaymentMethods: () => ({ data: [] }),
  useBuyers: () => ({ data: [] }),
  useInvalidate: () => ({}),
  apiFetch: vi.fn(),
}));
vi.mock('../context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1', username: 'Test' } }) }));
vi.mock('../components/ProductNoteButton', () => ({ default: () => null }));
vi.mock('../components/RecordNoteButton', () => ({ default: () => null }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

afterEach(cleanup);

const rowOf = (name) => screen.getAllByText(name).map((el) => el.closest('tr')).find(Boolean);

describe('Transactions Sold label', () => {
  it('shows Sold on a sold-out purchase and "2 of 3 sold" on a partly sold one', () => {
    render(<MemoryRouter><Transactions /></MemoryRouter>);
    const buyRows = (name) => screen.getAllByText(name).map((el) => el.closest('tr')).filter((tr) => tr && tr.textContent.startsWith('BUY'));
    expect(buyRows('Fire Stick')[0].textContent).toMatch(/Sold/);
    expect(buyRows('Fire Stick')[0].textContent).not.toMatch(/Purchased/i);
    expect(screen.getAllByText('2 of 3 sold').length).toBeGreaterThan(0);
    expect(rowOf('Drill').textContent).toMatch(/Purchased/i);
    expect(rowOf('Battery Kit').textContent).toMatch(/On Hand/i);
    expect(rowOf('Battery Kit').textContent).not.toMatch(/Purchased/i);
    // A sale shows its step on Statuses, not the old "Sold".
    expect(screen.getAllByText('Waiting for Payment').length).toBeGreaterThan(0);
  });
});
