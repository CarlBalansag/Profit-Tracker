// Transactions: the newer columns (store account, order #, buyer, payout,
// refunds, notes, ...) can be turned on, are remembered, and show in the phone
// cards too. Tracking shows each row's own number.
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import Transactions from './Transactions';

globalThis.ResizeObserver ??= class { observe() {} disconnect() {} };

const inventory = [{
  id: 'inv1', product_name: 'Switch OLED', vendor: { name: 'Amazon' }, vendor_id: 'v1',
  account: { id: 'acc1', name: 'Amazon Main' }, account_id: 'acc1',
  payment_method: { name: 'Gold Card' }, payment_method_id: 'pm1',
  purchase_date: '2026-11-20T12:00:00.000Z', unit_purchase_cost: 300, qty_purchased: 2, qty_on_hand: 1,
  sales_tax: 0, shipping_cost_inbound: 0, fees: 0, gift_card_amount: 0, status: 'PURCHASED', category: null,
  tracking_number: '1Z999AA10123456784', order_number: '111-222', notes: 'Box dented on arrival',
  refunded_amount: '15.00', refunded_qty: 0,
  sales: [{
    id: 's1', quantity: 1, unit_price: 380, commission_fee: 0, sale_shipping: 12.5, sale_tax_collected: 9,
    status: 'PAID', workflow_status: 'PAID', sale_date: '2026-11-25T12:00:00.000Z', payout_date: '2026-11-27T12:00:00.000Z',
    paid_at: '2026-11-28T12:00:00.000Z', paid_amount: '380.00', payout_account: 'Business Checking',
    platform: { name: 'Tradepost' }, platform_id: 'p1', buyer: { id: 'b1', name: 'Jordan' },
    tracking_number: '9400111899223344556677', extra_tracking_numbers: [],
  }],
}];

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
vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));

const NEW_COLUMNS = ['account', 'orderNumber', 'buyer', 'unitCost', 'shipOut', 'taxCollected', 'refunded', 'payoutDate', 'paid', 'payoutAccount', 'notes', 'tracking'];
const showColumns = (keys) => {
  localStorage.setItem('txn_visible_cols_v2', '1');
  localStorage.setItem('txn_visible_cols', JSON.stringify({ date: true, product: true, cost: true, ...Object.fromEntries(keys.map(k => [k, true])) }));
};
const table = () => document.querySelector('table');
const bodyRows = () => within(table()).getAllByRole('row').slice(1);
const rowFor = (type) => bodyRows().find(r => within(r).queryByText(type));
const cards = () => [...document.querySelectorAll('.txn-card-list > .card')];

beforeEach(() => localStorage.clear());
afterEach(() => { cleanup(); delete window.matchMedia; });

// Phone-sized screen: the page draws the card list instead of the table.
const phoneScreen = () => {
  window.matchMedia = (query) => ({ matches: query === '(max-width: 767px)', addEventListener: () => {}, removeEventListener: () => {} });
};

describe('Transactions columns', () => {
  it('lists the new columns in the menu, off by default, and renames Retail Price', () => {
    render(<MemoryRouter><Transactions /></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: /Columns/ }));
    for (const label of ['Store Account', 'Order #', 'Buyer', 'Unit Cost', 'Ship-out Cost', 'Tax Collected', 'Refunded', 'Payout Date', 'Paid', 'Payout Account', 'Notes', 'Unit Price']) {
      expect(screen.getByRole('checkbox', { name: label })).not.toBeChecked();
    }
    expect(screen.queryByText('Retail Price')).not.toBeInTheDocument();
    expect(within(table()).queryByRole('columnheader', { name: 'Store Account' })).not.toBeInTheDocument();
  });

  it('turning a column on shows it and remembers the choice', () => {
    const first = render(<MemoryRouter><Transactions /></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: /Columns/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Store Account' }));
    expect(within(table()).getByRole('columnheader', { name: 'Store Account' })).toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem('txn_visible_cols')).account).toBe(true);
    first.unmount();

    render(<MemoryRouter><Transactions /></MemoryRouter>);
    expect(within(table()).getByRole('columnheader', { name: 'Store Account' })).toBeInTheDocument();
  });

  it('shows each new column in the table, with dashes where a row has nothing', () => {
    showColumns(NEW_COLUMNS);
    render(<MemoryRouter><Transactions /></MemoryRouter>);
    const buyRow = rowFor('BUY');
    const saleRow = rowFor('SALE');

    for (const text of ['Amazon Main', '#111-222', 'Box dented on arrival', '$300.00', '$15.00']) {
      expect(within(buyRow).getByText(text)).toBeInTheDocument();
    }
    expect(within(buyRow).queryByText('Jordan')).not.toBeInTheDocument();

    for (const text of ['Amazon Main', '#111-222', 'Jordan', '-$12.50', '$9.00', 'Business Checking']) {
      expect(within(saleRow).getByText(text)).toBeInTheDocument();
    }
    // Paid: the amount and the day it came in ($380.00 is also the Sale column).
    expect(within(saleRow).getAllByText('$380.00')).toHaveLength(2);
    expect(within(saleRow).getByText(new RegExp(new Date('2026-11-28T12:00:00.000Z').toLocaleDateString().replace(/\//g, '\\/')))).toBeInTheDocument();
    expect(within(saleRow).getByText(new Date('2026-11-27T12:00:00.000Z').toLocaleDateString())).toBeInTheDocument();
  });

  it('tracking shows the inbound number on a buy and the outbound number on a sale', () => {
    showColumns(['tracking']);
    render(<MemoryRouter><Transactions /></MemoryRouter>);
    expect(within(rowFor('BUY')).getByRole('button', { name: 'Copy tracking number 1Z999AA10123456784' })).toBeInTheDocument();
    expect(within(rowFor('BUY')).queryByRole('button', { name: /9400111899223344556677/ })).not.toBeInTheDocument();
    expect(within(rowFor('SALE')).getByRole('button', { name: 'Copy tracking number 9400111899223344556677' })).toBeInTheDocument();
    expect(within(rowFor('SALE')).queryByRole('button', { name: /1Z999AA10123456784/ })).not.toBeInTheDocument();
  });

  it('phone cards show the turned-on columns and leave out empty ones', () => {
    showColumns(NEW_COLUMNS);
    phoneScreen();
    render(<MemoryRouter><Transactions /></MemoryRouter>);
    const [saleCard, buyCard] = [cards().find(c => within(c).queryByText('SALE')), cards().find(c => within(c).queryByText('BUY'))];
    expect(within(buyCard).getByText('Store Account')).toBeInTheDocument();
    expect(within(buyCard).getByText('Amazon Main')).toBeInTheDocument();
    expect(within(buyCard).getByText('Box dented on arrival')).toBeInTheDocument();
    expect(within(buyCard).queryByText('Buyer')).not.toBeInTheDocument();
    expect(within(saleCard).getByText('Buyer')).toBeInTheDocument();
    expect(within(saleCard).getByText('Jordan')).toBeInTheDocument();
    expect(within(saleCard).getByText('Payout Account')).toBeInTheDocument();
  });

  it('with the default columns, a card adds only Qty, and only when it is more than one', () => {
    phoneScreen();
    render(<MemoryRouter><Transactions /></MemoryRouter>);
    const labels = (card) => [...card.querySelectorAll('dt')].map(dt => dt.textContent);
    expect(labels(cards().find(c => within(c).queryByText('BUY')))).toEqual(['Qty']);
    expect(labels(cards().find(c => within(c).queryByText('SALE')))).toEqual([]);
  });
});
