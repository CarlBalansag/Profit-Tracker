import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import Inventory from './Inventory';
import SalePicker from '../components/Sales/SalePicker';
import { isRefundedInFull } from '../../../shared/finance.mjs';

// A purchase the store refunded in full while you kept the item is still
// sellable stock, but it cost you nothing. Inventory and Record Sale say so.

const mocks = vi.hoisted(() => ({ inventory: [] }));
vi.mock('../hooks/useApi', () => ({
  useInventory: () => ({ data: mocks.inventory, isLoading: false }),
  usePlatforms: () => ({ data: [] }),
  useProductNote: () => ({ data: null }),
  useProductNoteMutations: () => ({ upsert: { mutate: vi.fn() }, remove: { mutate: vi.fn() } }),
}));
vi.mock('../components/ProductNoteButton', () => ({ default: () => null }));
vi.mock('../components/RecordNoteButton', () => ({ default: () => null }));

const item = (extra = {}) => ({
  id: 'ipad', product_name: 'Tablet', category: 'Electronics', qty_purchased: 1, qty_on_hand: 1,
  unit_purchase_cost: 500, sales_tax: 0, shipping_cost_inbound: 0, fees: 0, gift_card_amount: 0,
  refunded_amount: 500, refunded_qty: 0, status: 'On Hand', purchase_date: '2026-11-20',
  vendor: { name: 'Store' }, sales: [],
  ...extra,
});

afterEach(() => { cleanup(); mocks.inventory = []; });

describe('isRefundedInFull', () => {
  it('is true only for kept stock refunded for the whole cost', () => {
    expect(isRefundedInFull(item())).toBe(true);
    expect(isRefundedInFull(item({ refunded_amount: 200 }))).toBe(false);
    expect(isRefundedInFull(item({ qty_on_hand: 0 }))).toBe(false);
    expect(isRefundedInFull(item({ unit_purchase_cost: 0, refunded_amount: 0 }))).toBe(false);
  });
});

describe('Inventory', () => {
  it('tags a fully refunded item still in stock', () => {
    mocks.inventory = [item(), item({ id: 'other', product_name: 'Phone', refunded_amount: 0 })];
    render(<MemoryRouter><Inventory /></MemoryRouter>);
    const row = screen.getByText('Tablet').closest('tr');
    expect(within(row).getByText(/Refunded in full/)).toBeInTheDocument();
    const other = screen.getByText('Phone').closest('tr');
    expect(within(other).queryByText(/Refunded in full/)).toBeNull();
  });
});

describe('Record Sale item list', () => {
  it('tags a fully refunded item', () => {
    render(
      <MemoryRouter>
        <SalePicker inventory={[item(), item({ id: 'other', product_name: 'Phone', refunded_amount: 0 })]} onAdd={() => {}} searchQuery="" onSearch={() => {}} />
      </MemoryRouter>,
    );
    const list = screen.getByRole('list', { name: 'In-stock items' });
    const tablet = within(list).getByText('Tablet').closest('li');
    expect(within(tablet).getByText(/Refunded in full/)).toBeInTheDocument();
    const phone = within(list).getByText('Phone').closest('li');
    expect(within(phone).queryByText(/Refunded in full/)).toBeNull();
  });
});
