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
vi.mock('../components/RecordNoteButton', () => ({ default: () => null }));

const batch = (id, name, cost, onHand = 3, bought = '2026-11-01') => ({
  id, product_name: name, qty_purchased: onHand, qty_on_hand: onHand, unit_purchase_cost: cost,
  sales_tax: 0, shipping_cost_inbound: 0, fees: 0, gift_card_amount: 0, purchase_date: bought, sales: [],
});
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
const bodyOf = (url) => JSON.parse(mocks.apiFetch.mock.calls.find(([u]) => u === url)[1].body);
const show = () => render(<MemoryRouter><AddSale /></MemoryRouter>);
const add = (name) => fireEvent.click(within(screen.getByRole('list', { name: 'In-stock items' })).getByRole('button', { name: new RegExp(name) }));
const open = () => fireEvent.click(screen.getByRole('button', { name: 'Open sale' }));
const items = () => within(screen.getByRole('list', { name: 'Items in this sale' })).getAllByRole('listitem');
const price = (i, value) => fireEvent.change(items()[i].querySelector('input[name="unit_price"]'), { target: { value } });
const more = (i, times = 1) => {
  for (let n = 0; n < times; n += 1) fireEvent.click(within(items()[i]).getByRole('button', { name: /^More/ }));
};
const save = () => fireEvent.submit(document.querySelector('select[name="platform_id"]').closest('form'));

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  mocks.inventory = [batch('a', 'Echo Spot', 100), batch('b', 'PS5 Pro', 300), batch('c', 'Switch 2', 50)];
  mocks.apiFetch.mockResolvedValue(json({ sale_group_id: 'g1', items: [], activity_id: 'act1' }));
});
afterEach(cleanup);

describe('Record Sale: items list and the sale', () => {
  it('tapping items adds each to the sale; one already in it says so', () => {
    show();
    add('Echo Spot');
    add('PS5 Pro');
    expect(screen.getByTestId('sale-bar')).toHaveTextContent('Sale · 2 items');
    const listed = within(screen.getByRole('list', { name: 'In-stock items' }));
    expect(listed.getByRole('button', { name: /Echo Spot/ })).toHaveAttribute('aria-pressed', 'true');
    expect(listed.getByRole('button', { name: /Switch 2/ })).toHaveAttribute('aria-pressed', 'false');
    // Tapping one already in the sale takes it off again.
    add('Echo Spot');
    expect(screen.getByTestId('sale-bar')).toHaveTextContent('Sale · 1 item');
    expect(listed.getByRole('button', { name: /Echo Spot/ })).toHaveAttribute('aria-pressed', 'false');
    add('Echo Spot');
    open();
    expect(items()).toHaveLength(2);
    // With several items the product note gives way.
    expect(screen.queryByText('Product note')).toBeNull();
  });

  it('a price for each item, one fee, label and tax shared by price, saved as one sale', async () => {
    show();
    add('Echo Spot');
    add('PS5 Pro');
    open();
    fireEvent.change(document.querySelector('select[name="platform_id"]'), { target: { name: 'platform_id', value: 'p1' } });
    price(0, '100');
    price(1, '300');
    // The platform's 10% fee fills in on the total.
    expect(document.querySelector('input[name="commission_fee"]')).toHaveValue(40);
    fireEvent.change(document.querySelector('input[name="sale_shipping"]'), { target: { name: 'sale_shipping', value: '10' } });
    save();
    await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledWith('/api/sales/batch', expect.anything()));
    const { items: sent } = bodyOf('/api/sales/batch');
    expect(sent.map((s) => [s.inventory_id, s.quantity, s.unit_price, s.commission_fee, s.sale_shipping, s.platform_id])).toEqual([
      ['a', 1, '100.00', 10, 2.5, 'p1'],
      ['b', 1, '300.00', 30, 7.5, 'p1'],
    ]);
    expect(sent[0]).not.toHaveProperty('note');
    expect(await screen.findByText('Sale recorded')).toBeInTheDocument();
    expect(screen.getByText('2 items on Tradepost')).toBeInTheDocument();
  });

  it('a product bought in several batches: its units come out of the oldest batch first', async () => {
    mocks.inventory = [batch('new', 'Echo Dot', 29.9, 2, '2026-11-20'), batch('old', 'Echo Dot', 27.49, 2, '2026-11-01'), batch('mid', 'Echo Dot', 28, 4, '2026-11-10')];
    show();
    // One row for the product, with all its stock.
    expect(within(screen.getByRole('list', { name: 'In-stock items' })).getAllByRole('listitem')).toHaveLength(1);
    add('Echo Dot');
    open();
    fireEvent.change(document.querySelector('select[name="platform_id"]'), { target: { name: 'platform_id', value: 'p1' } });
    more(0, 4);
    price(0, '40');
    save();
    await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledWith('/api/sales/batch', expect.anything()));
    expect(bodyOf('/api/sales/batch').items.map((s) => [s.inventory_id, s.quantity, s.unit_price])).toEqual([['old', 2, '40.00'], ['mid', 3, '40.00']]);
  });

  it('one product from one batch saves as a plain sale, with every box’s tracking number', async () => {
    show();
    add('Echo Spot');
    open();
    fireEvent.change(document.querySelector('select[name="platform_id"]'), { target: { name: 'platform_id', value: 'p1' } });
    price(0, '120');
    fireEvent.change(screen.getByLabelText('Tracking number'), { target: { value: '1Z1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add another box' }));
    fireEvent.change(screen.getByLabelText('Tracking number, box 2'), { target: { value: '1Z2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add another box' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove box 3' }));
    save();
    await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledWith('/api/sales', expect.anything()));
    expect(bodyOf('/api/sales')).toMatchObject({ inventory_id: 'a', quantity: 1, unit_price: '120.00', tracking_number: '1Z1', extra_tracking_numbers: ['1Z2'] });
  });

  it('a label with two numbers saves the USPS one as the same box', async () => {
    show();
    add('Echo Spot');
    open();
    fireEvent.change(document.querySelector('select[name="platform_id"]'), { target: { name: 'platform_id', value: 'p1' } });
    price(0, '120');
    expect(screen.queryByRole('button', { name: 'Changes carrier?' })).toBeNull();
    fireEvent.change(screen.getByLabelText('Tracking number'), { target: { value: '387200000148' } });
    fireEvent.click(screen.getByRole('button', { name: 'Changes carrier?' }));
    fireEvent.change(screen.getByLabelText("Second carrier's tracking number"), { target: { value: '9261290100000000000018' } });
    save();
    await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledWith('/api/sales', expect.anything()));
    expect(bodyOf('/api/sales')).toMatchObject({ tracking_number: '387200000148', extra_tracking_numbers: [], handoff_tracking_numbers: ['9261290100000000000018'] });
  });

  it('taking an item off the sale; taking the last one off goes back to the list', () => {
    show();
    add('Echo Spot');
    add('PS5 Pro');
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Take PS5 Pro off this sale' }));
    expect(items()).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Take Echo Spot off this sale' }));
    expect(screen.getByTestId('sale-picker')).toBeInTheDocument();
    expect(screen.queryByTestId('sale-bar')).toBeNull();
  });

  it('a refused save says why and records nothing', async () => {
    mocks.apiFetch.mockResolvedValue(json({ error: 'Insufficient quantity on hand' }, 400));
    show();
    add('Echo Spot');
    add('PS5 Pro');
    open();
    fireEvent.change(document.querySelector('select[name="platform_id"]'), { target: { name: 'platform_id', value: 'p1' } });
    price(0, '100');
    price(1, '300');
    save();
    await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalled());
    expect(screen.queryByText('Sale recorded')).toBeNull();
    expect(items()).toHaveLength(2);
  });
});
