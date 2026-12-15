// Record Sale saves once per tap: Confirm Sale is off while a sale saves, a
// second tap does nothing, and every sale carries a request_id so a retry the
// server already saved isn't saved again.
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import AddSale from './AddSale';

const mocks = vi.hoisted(() => ({ apiFetch: vi.fn(), inventory: [] }));
vi.mock('../hooks/useApi', () => ({
  apiFetch: mocks.apiFetch,
  useInventory: () => ({ data: mocks.inventory }),
  usePlatforms: () => ({ data: [{ id: 'p1', name: 'Tradepost', type: 'Cashout', fee_pct: 0 }] }),
  usePaymentMethods: () => ({ data: [] }),
  useProductNote: () => ({ data: null }),
  useProductNoteMutations: () => ({ upsert: { mutate: vi.fn() }, remove: { mutate: vi.fn() } }),
  useInvalidate: () => ({ all: vi.fn() }),
}));
vi.mock('../components/ProductNoteButton', () => ({ default: () => null }));
vi.mock('../components/RecordNoteButton', () => ({ default: () => null }));

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const batch = (id, name) => ({
  id, product_name: name, qty_purchased: 3, qty_on_hand: 3, unit_purchase_cost: 50,
  sales_tax: 0, shipping_cost_inbound: 0, fees: 0, gift_card_amount: 0, purchase_date: '2026-11-01', sales: [],
});
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
const show = () => render(<MemoryRouter><AddSale /></MemoryRouter>);
const add = (name) => fireEvent.click(within(screen.getByRole('list', { name: 'In-stock items' })).getByRole('button', { name: new RegExp(name) }));
const open = () => fireEvent.click(screen.getByRole('button', { name: 'Open sale' }));
const fill = (...names) => {
  names.forEach(add);
  open();
  fireEvent.change(document.querySelector('select[name="platform_id"]'), { target: { name: 'platform_id', value: 'p1' } });
  document.querySelectorAll('input[name="unit_price"]').forEach((input) => fireEvent.change(input, { target: { value: '80' } }));
};
const confirm = () => screen.getByRole('button', { name: 'Confirm Sale' });
const sentBodies = () => mocks.apiFetch.mock.calls.map(([, options]) => JSON.parse(options.body));
// A save that stays open until the test answers it.
const pending = () => {
  let answer;
  mocks.apiFetch.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
  return (response) => answer(response);
};

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  mocks.inventory = [batch('a', 'Echo Spot'), batch('b', 'PS5 Pro')];
  mocks.apiFetch.mockResolvedValue(json({ id: 's1', activity_id: 'act1' }));
});
afterEach(cleanup);

describe('Record Sale: one save per tap', () => {
  it('a second tap while the sale saves does nothing, and Confirm Sale is off until it answers', async () => {
    show();
    fill('Echo Spot');
    const answer = pending();
    fireEvent.click(confirm());
    fireEvent.click(confirm());
    fireEvent.submit(confirm().closest('form'));
    expect(mocks.apiFetch).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(confirm()).toBeDisabled());
    answer(json({ id: 's1', activity_id: 'act1' }));
    expect(await screen.findByText('Sale recorded')).toBeInTheDocument();
    expect(mocks.apiFetch).toHaveBeenCalledTimes(1);
  });

  it('every sale carries a request_id: on the sale itself, or on a sale of several items', async () => {
    show();
    fill('Echo Spot');
    fireEvent.click(confirm());
    await screen.findByText('Sale recorded');
    expect(sentBodies()[0].request_id).toMatch(UUID);

    fireEvent.click(screen.getByRole('button', { name: 'Record another sale' }));
    mocks.apiFetch.mockResolvedValueOnce(json({ sale_group_id: 'g1', items: [], activity_id: 'act2' }));
    fill('Echo Spot', 'PS5 Pro');
    fireEvent.click(confirm());
    await screen.findByText('Sale recorded');
    const [single, several] = sentBodies();
    expect(mocks.apiFetch.mock.calls[1][0]).toBe('/api/sales/batch');
    expect(several.request_id).toMatch(UUID);
    expect(several.items.every((item) => !('request_id' in item))).toBe(true);
    // The next sale is a new request.
    expect(several.request_id).not.toBe(single.request_id);
  });

  it('after a failed save Confirm Sale works again, and the retry is the same request', async () => {
    show();
    fill('Echo Spot');
    mocks.apiFetch.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    fireEvent.click(confirm());
    await waitFor(() => expect(confirm()).not.toBeDisabled());
    expect(screen.queryByText('Sale recorded')).toBeNull();
    fireEvent.click(confirm());
    await screen.findByText('Sale recorded');
    const [first, retry] = sentBodies();
    expect(first.request_id).toMatch(UUID);
    expect(retry.request_id).toBe(first.request_id);
  });

  it('a sale changed after a failed save is a new request, so it is never answered with the old one', async () => {
    show();
    fill('Echo Spot');
    mocks.apiFetch.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    fireEvent.click(confirm());
    await waitFor(() => expect(confirm()).not.toBeDisabled());
    fireEvent.change(document.querySelector('input[name="unit_price"]'), { target: { value: '95' } });
    fireEvent.click(confirm());
    await screen.findByText('Sale recorded');
    const [first, changed] = sentBodies();
    expect(changed.unit_price).toBe('95.00');
    expect(changed.request_id).toMatch(UUID);
    expect(changed.request_id).not.toBe(first.request_id);
  });
});
