import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import Inventory from '../../pages/Inventory';

// Inventory's My cash-outs and Other cash-outs tabs.

const mocks = vi.hoisted(() => ({ inventory: [], deals: null, market: null, phone: false }));

vi.mock('../../hooks/useApi', () => ({
  useInventory: () => ({ data: mocks.inventory, isLoading: false, refetch: vi.fn() }),
  apiFetch: vi.fn(),
  useInvalidate: () => ({ inventory: vi.fn(), sales: vi.fn(), dashboard: vi.fn(), all: vi.fn() }),
  cashoutDealsQuery: () => ({ queryKey: ['cashout', 'deals', null], queryFn: async () => mocks.deals }),
  useMarketStockOffers: () => ({ data: mocks.market, isLoading: false, isError: false, refetch: vi.fn(), isFetching: false }),
}));
vi.mock('../../hooks/useMatchMedia', () => ({ useMatchMedia: () => mocks.phone }));
vi.mock('../ProductNoteButton', () => ({ default: () => null }));
vi.mock('../RecordNoteButton', () => ({ default: () => null }));

const purchase = (overrides = {}) => ({
  id: 'inv1', product_name: 'AirPods Pro 3', status: 'PURCHASED', receiving_status: 'PURCHASED',
  purchase_date: '2026-11-20T00:00:00.000Z', qty_purchased: 2, qty_on_hand: 2, unit_purchase_cost: 150, allowed_actions: [],
  ...overrides,
});

const renderPage = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter><Inventory /></MemoryRouter>
  </QueryClientProvider>,
);

beforeEach(() => {
  localStorage.clear();
  mocks.inventory = [purchase(), purchase({ id: 'inv2', product_name: 'Desk Lamp', unit_purchase_cost: 20, qty_on_hand: 1 })];
  mocks.deals = {
    connections: [{ id: 'c1', provider: 'eb' }],
    results: [{ connection: { id: 'c1', provider: 'eb', displayName: 'EB' }, deals: [
      { id: 'd1', name: 'Apple AirPods Pro 3', payout: 172, status: 'active', available: true, dealUrl: 'https://eb.example/d1', items: [{ id: 'i1', name: 'AirPods Pro 3', payout: 172 }] },
    ] }],
  };
  mocks.market = {
    feeds: [{ id: 'tbs', name: 'TBS', site: 'https://tbs.example/', ok: true, updatedAt: new Date().toISOString(), products: 10 }],
    items: [{ product_name: 'AirPods Pro 3', matches: [{ id: 'p1', title: 'Apple AirPods Pro 3', upc: '012345678905', retail: 149, level: 'strong',
      offers: [{ group: 'points4days', payout: 160, available: true }, { group: 'bfmr', payout: 140, available: false }] }] }],
    groupNames: { points4days: 'Points 4 Days' },
    connectedGroups: [],
  };
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe.each([['desktop', false], ['phone', true]])('Inventory cash-out tabs (%s)', (_name, phone) => {
  beforeEach(() => { mocks.phone = phone; });

  it('shows the stock list first, then which of my cash-outs take an item', async () => {
    renderPage();
    expect(screen.getByRole('tab', { name: 'In stock' }).getAttribute('aria-selected')).toBe('true');
    fireEvent.click(screen.getByRole('tab', { name: 'My cash-outs' }));
    const section = await screen.findByRole('region', { name: 'Cash-outs taking my items' });
    expect(await within(section).findByText('EB')).toBeTruthy();
    expect(within(section).queryByText('Desk Lamp')).toBeNull();
    expect(within(section).getByText('$172.00')).toBeTruthy();
    expect(within(section).getByText('+$22.00')).toBeTruthy();
    expect(within(section).getAllByText('+$44.00').length).toBeGreaterThan(1); // the row and the summary
    expect(within(section).getAllByText('$150.00').length).toBeGreaterThan(0); // your cost per unit
    expect(within(section).getAllByText(/14.7%/).length).toBeGreaterThan(0);
    expect(within(section).getByRole('link', { name: 'Open EB deal' }).getAttribute('href')).toBe('https://eb.example/d1');

    fireEvent.click(within(section).getByRole('button', { name: /Not this: hide EB deal/ }));
    expect(await within(section).findByText('None of your items are on a deal right now')).toBeTruthy();
    fireEvent.click(within(section).getByRole('button', { name: 'Show again' }));
    expect(await within(section).findByText('EB')).toBeTruthy();
  });

  it('shows other groups\' payouts with profit for the stock', () => {
    renderPage();
    fireEvent.click(screen.getByRole('tab', { name: 'Other cash-outs' }));
    const section = screen.getByRole('region', { name: 'Other cash-outs' });
    expect(within(section).getByText('Points 4 Days')).toBeTruthy();
    expect(within(section).getByText('Taking')).toBeTruthy();
    expect(within(section).getByText('Not taking')).toBeTruthy();
    expect(within(section).getByText('+$10.00 / unit')).toBeTruthy();
    expect(within(section).getByRole('link', { name: 'TBS' }).getAttribute('href')).toBe('https://tbs.example/');
  });
});

it('says when no cash-out is connected', async () => {
  mocks.deals = { connections: [], deals: [] };
  renderPage();
  fireEvent.click(screen.getByRole('tab', { name: 'My cash-outs' }));
  expect(await screen.findByText('No cash-outs connected')).toBeTruthy();
});

it('says when the boards could not be read', () => {
  mocks.market = { feeds: [{ id: 'tbs', name: 'TBS', site: 'https://tbs.example/', ok: false, error: 'the board answered 403', products: 0 }], items: [], groupNames: {}, connectedGroups: [] };
  renderPage();
  fireEvent.click(screen.getByRole('tab', { name: 'Other cash-outs' }));
  expect(screen.getByText("Couldn't read the deal boards")).toBeTruthy();
});
