import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import AddSale from './AddSale';

const mocks = vi.hoisted(() => ({ apiFetch: vi.fn(), inventory: [] }));
vi.mock('../hooks/useApi', () => ({
  apiFetch: mocks.apiFetch,
  useInventory: () => ({ data: mocks.inventory }),
  usePlatforms: () => ({ data: [{ id: 'p1', name: 'Tradepost', type: 'Cashout', fee_pct: 10 }] }),
  usePaymentMethods: () => ({ data: [] }),
  useProductNote: () => ({ data: null }),
  useProductNoteMutations: () => ({ upsert: { mutate: vi.fn() }, remove: { mutate: vi.fn() } }),
  useInvalidate: () => ({ all: vi.fn() }),
}));
vi.mock('../components/ProductNoteButton', () => ({ default: () => null }));

const batch = (id, name, cost, onHand = 3) => ({
  id, product_name: name, qty_purchased: onHand, qty_on_hand: onHand, unit_purchase_cost: cost,
  sales_tax: 0, shipping_cost_inbound: 0, fees: 0, gift_card_amount: 0, purchase_date: '2026-11-01', sales: [],
});
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
const batchBody = () => JSON.parse(mocks.apiFetch.mock.calls.find(([url]) => url === '/api/sales/batch')[1].body);
const show = () => render(<MemoryRouter><AddSale /></MemoryRouter>);
const pick = (name) => fireEvent.click(screen.getByRole('button', { name: new RegExp(name) }));
const addAnother = (name) => {
  fireEvent.click(screen.getByRole('button', { name: 'Add another item to this sale' }));
  pick(name);
};
const items = () => within(screen.getByRole('list', { name: 'Items in this sale' })).getAllByRole('listitem');

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  mocks.inventory = [batch('a', 'Echo Spot', 100), batch('b', 'PS5 Pro', 300), batch('c', 'Switch 2', 50)];
  mocks.apiFetch.mockResolvedValue(json({ sale_group_id: 'g1', items: [], activity_id: 'act1' }));
});
afterEach(cleanup);

describe('Record Sale with several items', () => {
  it('adds another item from stock, without the ones already in the sale, and can go back', () => {
    show();
    pick('Echo Spot');
    fireEvent.click(screen.getByRole('button', { name: 'Add another item to this sale' }));
    expect(screen.queryByRole('button', { name: /Echo Spot/ })).toBeNull();
    expect(screen.getByRole('button', { name: /PS5 Pro/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Back to the sale/ }));
    expect(screen.queryByRole('list', { name: 'Items in this sale' })).toBeNull();
    addAnother('PS5 Pro');
    expect(items()).toHaveLength(2);
    // With several items, the one-item Change item and product note give way.
    expect(screen.queryByRole('button', { name: 'Change item' })).toBeNull();
    expect(screen.queryByText('Product note')).toBeNull();
  });

  it('one total is shared out by what each item cost; fees, label and tax by price; saved as one batch', async () => {
    show();
    pick('Echo Spot');
    fireEvent.change(document.querySelector('select[name="platform_id"]'), { target: { name: 'platform_id', value: 'p1' } });
    // What the first item was going for starts the total.
    fireEvent.change(document.querySelector('input[name="unit_price"]'), { target: { name: 'unit_price', value: '120' } });
    addAnother('PS5 Pro');
    const total = document.querySelector('input[name="bundle_total"]');
    expect(total).toHaveValue(120);
    fireEvent.change(total, { target: { value: '400' } });
    // Echo cost 100, PS5 300: shares 100 and 300; the 10% fee fills in on the total.
    expect(within(items()[0]).getByText('$100.00')).toBeInTheDocument();
    expect(within(items()[1]).getByText('$300.00')).toBeInTheDocument();
    expect(document.querySelector('input[name="commission_fee"]')).toHaveValue(40);
    fireEvent.change(document.querySelector('input[name="sale_shipping"]'), { target: { name: 'sale_shipping', value: '10' } });
    fireEvent.submit(total.closest('form'));
    await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledWith('/api/sales/batch', expect.anything()));
    const { items: sent } = batchBody();
    expect(sent).toHaveLength(2);
    expect(sent.map((s) => [s.inventory_id, s.quantity, s.unit_price, s.commission_fee, s.sale_shipping, s.platform_id])).toEqual([
      ['a', 1, '100.00', 10, 2.5, 'p1'],
      ['b', 1, '300.00', 30, 7.5, 'p1'],
    ]);
    expect(sent[0]).not.toHaveProperty('note');
    expect(await screen.findByText('Sale recorded')).toBeInTheDocument();
    expect(screen.getByText('2 items on Tradepost')).toBeInTheDocument();
  });

  it('a price for each item instead, starting from each one’s share', async () => {
    show();
    pick('Echo Spot');
    fireEvent.change(document.querySelector('select[name="platform_id"]'), { target: { name: 'platform_id', value: 'p1' } });
    addAnother('Switch 2');
    fireEvent.change(document.querySelector('input[name="bundle_total"]'), { target: { value: '150' } });
    fireEvent.click(screen.getByRole('tab', { name: 'Price each item' }));
    expect(document.querySelector('input[name="unit_price_0"]')).toHaveValue(100);
    expect(document.querySelector('input[name="unit_price_1"]')).toHaveValue(50);
    fireEvent.change(document.querySelector('input[name="unit_price_1"]'), { target: { value: '70' } });
    fireEvent.click(within(items()[1]).getByRole('button', { name: /more|increase|\+/i }));
    fireEvent.submit(document.querySelector('input[name="unit_price_1"]').closest('form'));
    await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledWith('/api/sales/batch', expect.anything()));
    expect(batchBody().items.map((s) => [s.inventory_id, s.quantity, s.unit_price])).toEqual([['a', 1, '100.00'], ['c', 2, '70.00']]);
  });

  it('taking the extra item off goes back to a one-item sale at the total', () => {
    show();
    pick('Echo Spot');
    addAnother('PS5 Pro');
    fireEvent.change(document.querySelector('input[name="bundle_total"]'), { target: { value: '250' } });
    fireEvent.click(screen.getByRole('button', { name: 'Take PS5 Pro off this sale' }));
    expect(screen.queryByRole('list', { name: 'Items in this sale' })).toBeNull();
    expect(document.querySelector('input[name="unit_price"]')).toHaveValue(250);
  });

  it('a refused save says why and records nothing', async () => {
    mocks.apiFetch.mockResolvedValue(json({ error: 'Insufficient quantity on hand' }, 400));
    show();
    pick('Echo Spot');
    fireEvent.change(document.querySelector('select[name="platform_id"]'), { target: { name: 'platform_id', value: 'p1' } });
    addAnother('PS5 Pro');
    fireEvent.change(document.querySelector('input[name="bundle_total"]'), { target: { value: '400' } });
    fireEvent.submit(document.querySelector('input[name="bundle_total"]').closest('form'));
    await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalled());
    expect(screen.queryByText('Sale recorded')).toBeNull();
    expect(items()).toHaveLength(2);
  });
});
