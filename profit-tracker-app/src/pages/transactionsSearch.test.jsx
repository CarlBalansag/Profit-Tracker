import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import Transactions from './Transactions';

// The search box finds rows by any detail they carry, and says what matched
// when nothing visible on the row explains it.

const mocks = vi.hoisted(() => ({ inventory: [] }));
globalThis.ResizeObserver ??= class { observe() {} disconnect() {} };
vi.mock('../hooks/useApi', () => {
  const invalidate = { all: vi.fn(), inventory: vi.fn(), sales: vi.fn(), dashboard: vi.fn() };
  return {
    useInventory: () => ({ data: mocks.inventory }),
    usePlatforms: () => ({ data: [{ id: 'bby', name: 'Best Buy', type: 'Vendor' }, { id: 'ebay', name: 'eBay', type: 'Marketplace' }] }),
    usePaymentMethods: () => ({ data: [{ id: 'visa', name: 'Visa' }] }),
    useBuyers: () => ({ data: [] }),
    useProductNote: () => ({ data: null }),
    useProductNoteMutations: () => ({ upsert: { mutate: vi.fn() }, remove: { mutate: vi.fn() } }),
    useInvalidate: () => invalidate,
    apiFetch: vi.fn(),
  };
});
vi.mock('../context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1', username: 'Test' } }) }));
vi.mock('../components/ProductNoteButton', () => ({ default: () => null }));
vi.mock('../components/RecordNoteButton', () => ({ default: () => null }));

const sale = {
  id: 's1', inventory_id: 'p1', quantity: 1, unit_price: 37.49, sale_date: '2026-12-10T12:00:00.000Z', status: 'SOLD',
  workflow_type: 'STANDARD_MARKETPLACE', platform_id: 'ebay', platform: { name: 'eBay', type: 'Marketplace' },
  buyer: { name: 'Jordan Lee' }, tracking_number: 'TBA0001', extra_tracking_numbers: [],
  commission_fee: 0, sale_shipping: 0, refunded_qty: 0, restored_qty: 0, allowed_actions: [],
};
const pokemon = {
  id: 'p1', product_name: 'Pokémon 151 Booster Bundle', purchase_date: '2026-12-01T12:00:00.000Z',
  qty_purchased: 1, qty_on_hand: 0, unit_purchase_cost: 49.99, sales_tax: 0, shipping_cost_inbound: 0, fees: 0,
  gift_card_amount: 0, vendor_id: 'bby', vendor: { name: 'Best Buy' }, payment_method_id: 'visa',
  payment_method: { name: 'Visa' }, status: 'SOLD', receiving_status: 'ON_HAND', order_number: 'BBY01-806512345',
  tracking_number: '1Z999AA10123456784', refunds: [], allowed_actions: [], refunded_amount: 0, refunded_qty: 0,
  sales: [sale],
};
const fireStick = {
  ...pokemon, id: 'p2', product_name: 'Fire TV Stick', vendor_id: 'target', vendor: { name: 'Target' },
  qty_on_hand: 1, status: 'On Hand', order_number: null, tracking_number: '9400111899223856928499', sales: [],
};

afterEach(() => { cleanup(); mocks.inventory = []; });

const rowsOfType = (type) => screen.queryAllByText(type, { exact: true }).filter((n) => n.closest('tr'));
const search = (value) => fireEvent.change(screen.getByLabelText('Search transactions'), { target: { value } });
const renderPage = () => {
  mocks.inventory = [pokemon, fireStick];
  render(<MemoryRouter><Transactions /></MemoryRouter>);
};

describe('Transactions search', () => {
  it('a purchase tracking number shows that purchase and its sales', () => {
    renderPage();
    search('1Z 999 AA1 0123 4567 84');
    expect(rowsOfType('BUY')).toHaveLength(1);
    expect(rowsOfType('SALE')).toHaveLength(1);
    expect(screen.queryByText('Fire TV Stick')).toBeNull();
  });

  it('says which hidden field matched', () => {
    renderPage();
    search('1Z 999 AA1 0123 4567 84');
    expect(screen.getByText('Matched: Tracking 1Z999AA10123456784')).toBeInTheDocument();
    expect(screen.getByText('Matched: Purchase tracking 1Z999AA10123456784')).toBeInTheDocument();
  });

  it("a sale's own tracking finds just the sale", () => {
    renderPage();
    search('tba0001');
    expect(rowsOfType('SALE')).toHaveLength(1);
    expect(rowsOfType('BUY')).toHaveLength(0);
    expect(screen.getByText('Matched: Tracking TBA0001')).toBeInTheDocument();
  });

  it('a visible match needs no hint', () => {
    renderPage();
    search('best buy');
    expect(rowsOfType('BUY')).toHaveLength(1);
    expect(rowsOfType('SALE')).toHaveLength(1);
    expect(screen.queryByText(/^Matched:/)).toBeNull();
  });

  it('search and the Sale/Buy toggle combine', () => {
    renderPage();
    search('1z999aa1');
    fireEvent.click(screen.getByRole('button', { name: 'Sale' }));
    expect(rowsOfType('SALE')).toHaveLength(1);
    expect(rowsOfType('BUY')).toHaveLength(0);
  });
});
