import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import Transactions from './Transactions';

// The status filter lists purchase steps and sale steps in two labelled
// groups of one dropdown; a status both can have (Cancelled, Returned)
// filters only the side it was picked under.

const mocks = vi.hoisted(() => ({ inventory: [] }));
globalThis.ResizeObserver ??= class { observe() {} disconnect() {} };
vi.mock('../hooks/useApi', () => {
  const invalidate = { all: vi.fn(), inventory: vi.fn(), sales: vi.fn(), dashboard: vi.fn() };
  return {
    useInventory: () => ({ data: mocks.inventory }),
    usePlatforms: () => ({ data: [{ id: 'vendor', name: 'Store', type: 'Vendor' }, { id: 'market', name: 'Market', type: 'Marketplace' }] }),
    usePaymentMethods: () => ({ data: [{ id: 'card', name: 'Card' }] }),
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

const sale = (extra = {}) => ({
  id: 'sale', inventory_id: 'p1', quantity: 1, unit_price: 150, commission_fee: 0, status: 'SOLD',
  workflow_status: 'CANCELLED', workflow_type: 'STANDARD_MARKETPLACE', platform_id: 'market',
  platform: { name: 'Market' }, refunded_qty: 0, restored_qty: 1, allowed_actions: [], ...extra,
});
const purchase = (extra = {}) => ({
  id: 'p1', product_name: 'Sold thing', qty_purchased: 1, qty_on_hand: 1, unit_purchase_cost: 100,
  sales_tax: 0, shipping_cost_inbound: 0, fees: 0, gift_card_amount: 0, status: 'On Hand', receiving_status: 'ON_HAND',
  vendor_id: 'vendor', payment_method_id: 'card', vendor: { name: 'Store' }, payment_method: { name: 'Card' },
  purchase_date: '2026-11-01', refunds: [], allowed_actions: [], sales: [sale()], ...extra,
});

afterEach(() => { cleanup(); mocks.inventory = []; });

const rowsOfType = (type) => screen.queryAllByText(type, { exact: true }).filter((n) => n.closest('tr'));

describe('Transactions status filter', () => {
  it('groups purchase and sale statuses in one dropdown', () => {
    mocks.inventory = [purchase()];
    render(<MemoryRouter><Transactions /></MemoryRouter>);
    const select = screen.getByLabelText('Filter by status');
    const groups = within(select).getAllByRole('group');
    expect(groups.map((g) => g.getAttribute('label'))).toEqual(['Purchases', 'Marketplace sales', 'Cashout sales', 'Local sales']);
    const labels = (g) => within(g).getAllByRole('option').map((o) => o.textContent);
    expect(labels(groups[0])).toEqual(expect.arrayContaining(['On Hand', 'Cancelled', 'Returned']));
    expect(labels(groups[0])).not.toContain('Paid');
    expect(labels(groups[1])).toEqual(expect.arrayContaining(['Outbound', 'Authenticating', 'Paid', 'Cancelled', 'Disputed']));
    expect(labels(groups[1])).not.toContain('On Hand');
    expect(labels(groups[2])).toEqual(expect.arrayContaining(['Delivered to Provider', 'Scanned In', 'Paid', 'Cancelled']));
    expect(labels(groups[2])).not.toContain('Authenticating');
    expect(labels(groups[3])).toEqual(expect.arrayContaining(['Awaiting Handoff', 'Handed Over', 'Paid']));
  });

  it('Cancelled under Sales shows only cancelled sales', () => {
    mocks.inventory = [purchase(), purchase({ id: 'p2', product_name: 'Cancelled buy', status: 'CANCELLED', receiving_status: 'CANCELLED', cancelled_at: '2026-11-02', qty_on_hand: 0, sales: [] })];
    render(<MemoryRouter><Transactions /></MemoryRouter>);
    fireEvent.change(screen.getByLabelText('Filter by status'), { target: { value: 'sale-marketplace:CANCELLED' } });
    expect(rowsOfType('SALE')).toHaveLength(1);
    expect(rowsOfType('BUY')).toHaveLength(0);
  });

  it('Cancelled under Purchases shows only cancelled purchases', () => {
    mocks.inventory = [purchase(), purchase({ id: 'p2', product_name: 'Cancelled buy', status: 'CANCELLED', receiving_status: 'CANCELLED', cancelled_at: '2026-11-02', qty_on_hand: 0, sales: [] })];
    render(<MemoryRouter><Transactions /></MemoryRouter>);
    fireEvent.change(screen.getByLabelText('Filter by status'), { target: { value: 'buy:CANCELLED' } });
    expect(rowsOfType('SALE')).toHaveLength(0);
    expect(rowsOfType('BUY')).toHaveLength(1);
  });

  it('Paid under Cashout sales leaves out marketplace sales', () => {
    const cashout = sale({ id: 'cash', unit_price: 220, workflow_status: 'PAID', workflow_type: 'CASHOUT', platform_id: 'cp', platform: { name: 'Cash Co', type: 'Cashout' }, restored_qty: 0 });
    const market = sale({ id: 'mkt', workflow_status: 'PAID', restored_qty: 0 });
    mocks.inventory = [purchase({ qty_purchased: 2, qty_on_hand: 0, sales: [cashout, market] })];
    render(<MemoryRouter><Transactions /></MemoryRouter>);
    fireEvent.change(screen.getByLabelText('Filter by status'), { target: { value: 'sale-cashout:PAID' } });
    const rows = rowsOfType('SALE').map((n) => n.closest('tr').textContent);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain('$220.00');
  });

  it('a cashout-type store counts as cashout even on an old sale with no workflow', () => {
    const old = sale({ id: 'old', workflow_status: null, workflow_type: null, status: 'PAID', platform_id: 'cp', platform: { name: 'Cash Co', type: 'Cashout' }, restored_qty: 0 });
    mocks.inventory = [purchase({ qty_on_hand: 0, sales: [old] })];
    render(<MemoryRouter><Transactions /></MemoryRouter>);
    fireEvent.change(screen.getByLabelText('Filter by status'), { target: { value: 'sale-marketplace:PAID' } });
    expect(rowsOfType('SALE')).toHaveLength(0);
    fireEvent.change(screen.getByLabelText('Filter by status'), { target: { value: 'sale-cashout:PAID' } });
    expect(rowsOfType('SALE')).toHaveLength(1);
  });
});
