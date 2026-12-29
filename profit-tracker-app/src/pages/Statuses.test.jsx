import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import Statuses from './Statuses';

const mocks = vi.hoisted(() => ({
  inventory: { data: [], isLoading: false },
  sales: { data: [], isLoading: false },
  received: { data: undefined },
  apiFetch: vi.fn(),
  invalidate: vi.fn(),
  todos: vi.fn(),
  cards: {},
  saveSettings: vi.fn(),
}));

vi.mock('../hooks/useApi', () => ({
  useInventory: () => mocks.inventory,
  useSales: () => mocks.sales,
  useCashoutReceived: () => mocks.received,
  // Store v1 and Amazon have two accounts each; Best Buy has one.
  usePlatforms: () => ({ data: [{ id: 'v1', name: 'Store', accounts: [{ id: 'acc1' }, { id: 'acc2' }] }, { id: 'amz', name: 'Amazon', accounts: [{ id: 'a1' }, { id: 'a2' }] }, { id: 'bb', name: 'Best Buy', accounts: [{ id: 'b1' }] }] }),
  apiFetch: mocks.apiFetch,
  useInvalidate: () => ({ inventory: mocks.invalidate, sales: mocks.invalidate, dashboard: mocks.invalidate, todos: mocks.todos }),
}));
vi.mock('../hooks/useStatusesSettings', async () => {
  const { mergeStatusesSettings } = await vi.importActual('../data/statusesSettings');
  return {
    useStatusesSettings: () => ({ settings: mergeStatusesSettings({ cards: mocks.cards }), saveSettings: mocks.saveSettings }),
  };
});
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const act = (action, label, flags = {}) =>
  ({ action, label, requiresForm: false, destructive: false, secondary: false, ...flags });

const purchase = (overrides = {}) => ({
  id: 'inv1', product_name: 'Widget', receiving_status: 'PURCHASED',
  qty_purchased: 5, qty_on_hand: 5, vendor_id: 'v1', vendor: { id: 'v1', name: 'Store' },
  allowed_actions: [act('mark_on_hand', 'Mark On Hand')],
  ...overrides,
});

const saleRecord = (overrides = {}) => ({
  id: 'sale1', workflow_status: 'WAITING_FOR_PAYMENT', workflow_type: 'STANDARD_MARKETPLACE',
  quantity: 2, unit_price: 150, inventory: { product_name: 'Widget' }, platform: { name: 'Market' },
  allowed_actions: [act('mark_paid', 'Mark Paid', { requiresForm: true })],
  ...overrides,
});

const setData = ({ inventory = [], sales = [], loading = false }) => {
  mocks.inventory = { data: inventory, isLoading: loading };
  mocks.sales = { data: sales, isLoading: loading };
};

const ui = () => <MemoryRouter><Statuses /></MemoryRouter>;
const renderPage = () => render(ui());

// ─── Board helpers ───────────────────────────────────────────────────────────
// Each column is a labelled region, so every assertion is scoped to one column
// and a card showing up in the wrong one fails rather than passing by accident.
const column = (title) => screen.getByRole('region', { name: title });
const inColumn = (title) => within(column(title));
// Cards carry data-record; the per-column empty state is an <li> too, so role
// alone would count it as a card.
const cardKeys = (title) => Array.from(column(title).querySelectorAll('[data-record]'))
  .map((card) => card.getAttribute('data-record'));
const card = (title, key) => column(title).querySelector(`[data-record="${key}"]`);
// A column's own mini filter strip, named after the column.
const strip = (title) => within(screen.getByRole('group', { name: `${title} status filters` }));
const tile = (title, name) => strip(title).getByRole('button', { name: new RegExp(name) });

beforeEach(() => {
  setData({});
  mocks.received = { data: undefined };
  mocks.cards = {};
  mocks.apiFetch.mockResolvedValue(new Response(JSON.stringify({ id: 'x', allowed_actions: [] })));
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('Statuses board', () => {
  it('shows a loading state while either resource is still fetching', () => {
    setData({ loading: true });
    renderPage();
    expect(screen.getByText('Loading…')).toBeTruthy();
  });

  it('shows the page-level empty state and no columns when there is nothing at all', () => {
    renderPage();
    expect(screen.getByText('Nothing to track yet.')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Incoming' })).toBeNull();
  });

  it('renders exactly three columns', () => {
    setData({ inventory: [purchase()] });
    renderPage();
    expect(column('Incoming')).toBeTruthy();
    expect(column('On Hand')).toBeTruthy();
    expect(column('Outbound')).toBeTruthy();
  });

  // ─── Left column: Incoming ─────────────────────────────────────────────────
  it('puts a PURCHASED purchase in the Incoming column with its actions', () => {
    setData({ inventory: [purchase()] });
    renderPage();

    expect(cardKeys('Incoming')).toEqual(['inventory-inv1']);
    expect(cardKeys('On Hand')).toEqual([]);
    expect(cardKeys('Outbound')).toEqual([]);
    // Card-scoped: the column's own filter tile carries the status label too.
    const node = card('Incoming', 'inventory-inv1');
    expect(within(node).getByText('Widget')).toBeTruthy();
    expect(within(node).getByText('Store')).toBeTruthy();
    expect(within(node).getByText('Purchased')).toBeTruthy();
    expect(within(node).getByText('5 units')).toBeTruthy();
    expect(within(node).getByRole('button', { name: 'Mark On Hand' })).toBeTruthy();
  });

  it('keeps every not-yet-received receiving status in Incoming', () => {
    setData({
      inventory: [
        purchase({ id: 'inv1', receiving_status: 'PRE_ORDER' }),
        purchase({ id: 'inv2', receiving_status: 'PURCHASED' }),
        purchase({ id: 'inv3', receiving_status: 'INBOUND' }),
      ],
    });
    renderPage();
    expect(cardKeys('Incoming')).toEqual(['inventory-inv1', 'inventory-inv2', 'inventory-inv3']);
  });

  // ─── Middle column: On Hand ────────────────────────────────────────────────
  it('puts an ON_HAND purchase with stock left in On Hand, showing the remaining quantity', () => {
    setData({ inventory: [purchase({ receiving_status: 'ON_HAND', qty_on_hand: 3, allowed_actions: [] })] });
    renderPage();

    expect(cardKeys('On Hand')).toEqual(['inventory-inv1']);
    expect(cardKeys('Incoming')).toEqual([]);
    expect(inColumn('On Hand').getByText('3 of 5 on hand')).toBeTruthy();
  });

  it('tags an on-hand purchase as listed or not and offers the listing action', () => {
    setData({
      inventory: [
        purchase({ id: 'inv1', receiving_status: 'ON_HAND', is_listed: true, allowed_actions: [act('unlist', 'Unlist')] }),
        purchase({ id: 'inv2', receiving_status: 'ON_HAND', is_listed: false, allowed_actions: [act('list_item', 'List Item')] }),
      ],
    });
    renderPage();

    expect(within(card('On Hand', 'inventory-inv1')).getByText('Listed')).toBeTruthy();
    expect(within(card('On Hand', 'inventory-inv1')).getByRole('button', { name: 'Unlist' })).toBeTruthy();
    expect(within(card('On Hand', 'inventory-inv2')).getByText('Not listed')).toBeTruthy();
    expect(within(card('On Hand', 'inventory-inv2')).getByRole('button', { name: 'List Item' })).toBeTruthy();
  });

  // A sold-out batch has nothing left to act on from this board; the remaining
  // story for those units is told by its sales in Outbound.
  it('drops an ON_HAND purchase from the board once qty_on_hand reaches 0', () => {
    setData({ inventory: [purchase({ receiving_status: 'ON_HAND', qty_on_hand: 0, allowed_actions: [] })] });
    renderPage();

    expect(cardKeys('On Hand')).toEqual([]);
    expect(cardKeys('Incoming')).toEqual([]);
    expect(cardKeys('Outbound')).toEqual([]);
    expect(inColumn('On Hand').getByText('Nothing on hand right now.')).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'Not in the workflow yet' })).getByText('Nothing unassigned right now.')).toBeTruthy();
  });

  // A purchase can sell out before ever being marked received -- recorded via
  // the Transactions page's inline sale edit, not the board's own Record
  // Sale (which only offers selling from On Hand). Its receiving_status
  // never leaves PURCHASED/PRE_ORDER/INBOUND, so without also checking
  // qty_on_hand here it would sit in Incoming forever showing stale
  // "units to receive" actions for stock that's already fully sold.
  it('drops a PURCHASED/PRE_ORDER/INBOUND purchase from Incoming once qty_on_hand reaches 0', () => {
    setData({
      inventory: [
        purchase({ id: 'inv1', receiving_status: 'PURCHASED', qty_on_hand: 0, allowed_actions: [] }),
        purchase({ id: 'inv2', receiving_status: 'PRE_ORDER', qty_on_hand: 0, allowed_actions: [] }),
        purchase({ id: 'inv3', receiving_status: 'INBOUND', qty_on_hand: 0, allowed_actions: [] }),
      ],
      sales: [saleRecord({ id: 'sale1', allowed_actions: [] })],
    });
    renderPage();

    expect(cardKeys('Incoming')).toEqual([]);
    expect(cardKeys('On Hand')).toEqual([]);
    expect(within(screen.getByRole('region', { name: 'Not in the workflow yet' })).getByText('Nothing unassigned right now.')).toBeTruthy();
    // The linked sale is unaffected -- its own story is told in Outbound.
    expect(cardKeys('Outbound')).toEqual(['sale-sale1']);
  });

  // ─── Right column: Outbound ────────────────────────────────────────────────
  it('puts a sale in Outbound whatever its workflow_type or forward status, except PAID', () => {
    setData({
      sales: [
        saleRecord({ id: 'sale1', workflow_status: 'AWAITING_SHIPMENT', allowed_actions: [] }),
        saleRecord({ id: 'sale2', workflow_status: 'OUTBOUND', allowed_actions: [] }),
        saleRecord({ id: 'sale3', workflow_status: 'AUTHENTICATING', workflow_type: 'AUTH_MARKETPLACE', allowed_actions: [] }),
        saleRecord({ id: 'sale4', workflow_status: 'SCANNED_IN', workflow_type: 'CASHOUT', allowed_actions: [] }),
        saleRecord({ id: 'sale5', workflow_status: 'HANDED_OVER', workflow_type: 'DIRECT_LOCAL', allowed_actions: [] }),
        // A finished sale lives in Completed, not Outbound -- see the dedicated
        // "Completed section" tests below.
        saleRecord({ id: 'sale6', workflow_status: 'PAID', allowed_actions: [] }),
      ],
    });
    renderPage();

    expect(cardKeys('Outbound')).toHaveLength(5);
    expect(cardKeys('Outbound')).not.toContain('sale-sale6');
    expect(cardKeys('Incoming')).toEqual([]);
    expect(cardKeys('On Hand')).toEqual([]);
  });

  it('shows the store account next to the store on a purchase card that has one', () => {
    setData({
      inventory: [
        purchase({ account: { id: 'acc1', name: 'Business Prime' } }),
        purchase({ id: 'inv2', receiving_status: 'ON_HAND', account: null }),
      ],
    });
    renderPage();
    const withAccount = card('Incoming', 'inventory-inv1');
    expect(withAccount.querySelector('[data-store-account]').textContent).toBe(' · Business Prime');
    expect(withAccount.querySelector('[data-store-account]').parentElement.textContent).toBe('Store · Business Prime');
    // No account: just the store, nothing extra.
    const without = card('On Hand', 'inventory-inv2');
    expect(without.querySelector('[data-store-account]')).toBeNull();
    expect(within(without).getByText('Store')).toBeTruthy();
  });

  it('shows the purchase store and store account after the buyer on a sale card', () => {
    const base = saleRecord();
    setData({
      sales: [
        saleRecord({ inventory: { ...base.inventory, vendor: { id: 'v1', name: 'Amazon' }, account: { id: 'acc1', name: 'CBAmazon' } } }),
        saleRecord({ id: 'sale2', inventory: { ...base.inventory, vendor: { id: 'v1', name: 'Amazon' }, account: null } }),
      ],
    });
    renderPage();
    const withAccount = column('Outbound').querySelector('[data-store-account]');
    expect(withAccount.textContent).toBe(' · from Amazon · CBAmazon');
    // A purchase with no store account adds nothing after the buyer.
    expect(column('Outbound').querySelectorAll('[data-store-account]')).toHaveLength(1);
  });

  it('hides the account when the store has only one', () => {
    const base = saleRecord();
    setData({
      inventory: [purchase({ vendor_id: 'bb', vendor: { id: 'bb', name: 'Best Buy' }, account: { id: 'b1', name: 'Main' } })],
      sales: [saleRecord({ inventory: { ...base.inventory, vendor_id: 'bb', vendor: { id: 'bb', name: 'Best Buy' }, account: { id: 'b1', name: 'Main' } } })],
    });
    renderPage();
    expect(document.querySelector('[data-store-account]')).toBeNull();
  });

  it('ignores an account on the sale itself: only the purchase account counts', () => {
    setData({ sales: [saleRecord({ account: { id: 'acc1', name: 'Business Prime' } })] });
    renderPage();
    expect(column('Outbound').querySelector('[data-store-account]')).toBeNull();
  });

  it('renders a sale card from the linked inventory the sales endpoint already includes', () => {
    setData({ sales: [saleRecord()] });
    renderPage();
    expect(inColumn('Outbound').getByText('Widget')).toBeTruthy();
    expect(inColumn('Outbound').getByText('Market')).toBeTruthy();
    expect(inColumn('Outbound').getByText('2 units')).toBeTruthy();
    expect(inColumn('Outbound').getByRole('button', { name: 'Mark Paid…' })).toBeTruthy();
  });

  it('keeps exception-status sales in Outbound but flags them visually', () => {
    setData({
      sales: [
        saleRecord({ id: 'sale1', allowed_actions: [] }),
        saleRecord({ id: 'sale2', workflow_status: 'CANCELLED', allowed_actions: [] }),
        saleRecord({ id: 'sale3', workflow_status: 'RETURN_IN_PROGRESS', allowed_actions: [] }),
        saleRecord({ id: 'sale4', workflow_status: 'RETURNED', allowed_actions: [] }),
        saleRecord({ id: 'sale5', workflow_status: 'DISPUTED', allowed_actions: [] }),
        saleRecord({ id: 'sale6', workflow_status: 'AUTHENTICATION_FAILED', allowed_actions: [] }),
      ],
    });
    renderPage();

    // No fourth column: all six live in Outbound (spread across two pages at
    // 5 per page -- the column header's own count is independent of paging).
    expect(inColumn('Outbound').getByText('6')).toBeTruthy();
    for (const key of ['sale2', 'sale3', 'sale4', 'sale5']) {
      const node = card('Outbound', `sale-${key}`);
      expect(node.getAttribute('data-exception')).toBe('true');
      expect(node.className).toContain('border-red-500/40');
      expect(within(node).getByText('Exception')).toBeTruthy();
    }
    fireEvent.click(inColumn('Outbound').getByRole('button', { name: /Next/ }));
    {
      const node = card('Outbound', 'sale-sale6');
      expect(node.getAttribute('data-exception')).toBe('true');
      expect(node.className).toContain('border-red-500/40');
      expect(within(node).getByText('Exception')).toBeTruthy();
    }
    fireEvent.click(inColumn('Outbound').getByRole('button', { name: /Previous/ }));
    // The healthy sale carries neither the tag nor the accent.
    const healthy = card('Outbound', 'sale-sale1');
    expect(healthy.getAttribute('data-exception')).toBeNull();
    expect(within(healthy).queryByText('Exception')).toBeNull();
  });

  it('flags a cancelled purchase without dropping it from Incoming', () => {
    setData({ inventory: [purchase({ cancelled_at: '2026-09-30T00:00:00.000Z', allowed_actions: [] })] });
    renderPage();
    const node = card('Incoming', 'inventory-inv1');
    expect(node.getAttribute('data-exception')).toBe('true');
    expect(within(node).getByText('Cancelled')).toBeTruthy();
  });

  // ─── "Last status updated" on the card ─────────────────────────────────────
  // The stamp sits on the item-name row, right-aligned, as a calendar date (see
  // formatStatusChangedAt in data/statusWorkflow.js for why a date and not an age).
  const stampOf = (title, key) => card(title, key).querySelector('[data-status-changed]');
  const asDate = (iso) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

  it('shows the date each card\'s status last changed, on the item-name row', () => {
    const purchaseChangedAt = '2026-10-03T13:30:00.000Z';
    const saleChangedAt = '2026-10-01T15:30:00.000Z';
    setData({
      inventory: [purchase({ receiving_status_changed_at: purchaseChangedAt, allowed_actions: [] })],
      sales: [saleRecord({ workflow_status_changed_at: saleChangedAt, allowed_actions: [] })],
    });
    renderPage();

    const purchaseStamp = stampOf('Incoming', 'inventory-inv1');
    expect(purchaseStamp.textContent).toBe(asDate(purchaseChangedAt));
    expect(stampOf('Outbound', 'sale-sale1').textContent).toBe(asDate(saleChangedAt));

    // Same row as the product name, with the name still truncating and the stamp
    // pinned to the right of it.
    const nameRow = purchaseStamp.parentElement;
    expect(nameRow.className).toContain('justify-between');
    expect(within(nameRow).getByText('Widget')).toBeTruthy();
    expect(within(nameRow).getByText('Widget').className).toContain('truncate');
    expect(purchaseStamp.className).toContain('shrink-0');
  });

  it('shows no timestamp at all on a record whose status has never been stamped', () => {
    setData({
      // A legacy row the status-workflow backfill never reached: the column is
      // NULL, and a fabricated date would be worse than nothing.
      inventory: [purchase({ receiving_status_changed_at: null, allowed_actions: [] })],
      sales: [saleRecord({ allowed_actions: [] })], // field absent entirely
    });
    renderPage();

    expect(stampOf('Incoming', 'inventory-inv1')).toBeNull();
    expect(stampOf('Outbound', 'sale-sale1')).toBeNull();
    // The rest of the card is unaffected.
    expect(within(card('Incoming', 'inventory-inv1')).getByText('Widget')).toBeTruthy();
    expect(within(card('Incoming', 'inventory-inv1')).getByText('Purchased')).toBeTruthy();
  });

  it('stamps a completed and an unassigned card the same way as a board card', () => {
    const leftoverChangedAt = '2026-10-03T15:29:45.000Z';
    const completedChangedAt = '2026-10-03T12:30:00.000Z';
    setData({
      inventory: [purchase({ receiving_status: null, receiving_status_changed_at: leftoverChangedAt, allowed_actions: [] })],
      sales: [saleRecord({ workflow_status: 'PAID', workflow_status_changed_at: completedChangedAt, allowed_actions: [] })],
    });
    renderPage();

    const leftover = screen.getByRole('region', { name: 'Not in the workflow yet' });
    expect(leftover.querySelector('[data-status-changed]').textContent).toBe(asDate(leftoverChangedAt));
    expect(screen.getByRole('region', { name: 'Completed' }).querySelector('[data-status-changed]').textContent)
      .toBe(asDate(completedChangedAt));
  });

  // ─── Per-column filter strips ──────────────────────────────────────────────
  it('gives each column its own strip scoped to that column\'s statuses and counts', () => {
    setData({
      inventory: [
        purchase({ id: 'inv1', receiving_status: 'PURCHASED' }),
        purchase({ id: 'inv2', receiving_status: 'PURCHASED' }),
        purchase({ id: 'inv3', receiving_status: 'INBOUND' }),
        purchase({ id: 'inv4', receiving_status: 'ON_HAND', allowed_actions: [] }),
      ],
      sales: [saleRecord({ allowed_actions: [] })],
    });
    renderPage();

    expect(strip('Incoming').getAllByRole('button').map((b) => b.textContent))
      .toEqual(['Purchased2', 'Inbound1']);
    expect(strip('On Hand').getAllByRole('button').map((b) => b.textContent))
      .toEqual(['On Hand1']);
    expect(strip('Outbound').getAllByRole('button').map((b) => b.textContent))
      .toEqual(['Waiting for Payment1']);
  });

  it('filters one column without touching the others, and clears on a second click', () => {
    setData({
      inventory: [
        purchase({ id: 'inv1', receiving_status: 'PURCHASED' }),
        purchase({ id: 'inv2', receiving_status: 'INBOUND' }),
      ],
      sales: [saleRecord({ allowed_actions: [] })],
    });
    renderPage();
    expect(cardKeys('Incoming')).toHaveLength(2);

    fireEvent.click(tile('Incoming', 'Inbound'));
    expect(cardKeys('Incoming')).toEqual(['inventory-inv2']);
    expect(cardKeys('Outbound')).toEqual(['sale-sale1']);

    fireEvent.click(tile('Incoming', 'Inbound'));
    expect(cardKeys('Incoming')).toHaveLength(2);
  });

  it('clears a column filter from that column\'s Clear filter button', () => {
    setData({
      inventory: [
        purchase({ id: 'inv1', receiving_status: 'PURCHASED' }),
        purchase({ id: 'inv2', receiving_status: 'INBOUND' }),
      ],
    });
    renderPage();

    fireEvent.click(tile('Incoming', 'Inbound'));
    expect(cardKeys('Incoming')).toHaveLength(1);
    fireEvent.click(inColumn('Incoming').getByRole('button', { name: 'Clear filter' }));
    expect(cardKeys('Incoming')).toHaveLength(2);
    expect(inColumn('Incoming').queryByRole('button', { name: 'Clear filter' })).toBeNull();
  });

  // The filtered status disappearing (its last record moved on) must not strand
  // the column on an empty filter with no way back.
  it('falls back to showing the whole column when the filtered status empties out', () => {
    setData({
      inventory: [
        purchase({ id: 'inv1', receiving_status: 'INBOUND', allowed_actions: [] }),
        purchase({ id: 'inv2', receiving_status: 'PURCHASED', allowed_actions: [] }),
      ],
    });
    const { rerender } = renderPage();

    fireEvent.click(tile('Incoming', 'Inbound'));
    expect(cardKeys('Incoming')).toEqual(['inventory-inv1']);

    setData({ inventory: [purchase({ id: 'inv2', receiving_status: 'PURCHASED', allowed_actions: [] })] });
    rerender(ui());

    expect(cardKeys('Incoming')).toEqual(['inventory-inv2']);
    expect(inColumn('Incoming').queryByRole('button', { name: 'Clear filter' })).toBeNull();
  });

  // ─── Empty columns ─────────────────────────────────────────────────────────
  it('renders each column\'s own empty state without crashing', () => {
    setData({ inventory: [purchase()] });
    renderPage();
    expect(inColumn('On Hand').getByText('Nothing on hand right now.')).toBeTruthy();
    expect(inColumn('Outbound').getByText('Nothing outbound right now.')).toBeTruthy();
    // Incoming has the one purchase, so it shows no empty message.
    expect(inColumn('Incoming').queryByText('Nothing incoming right now.')).toBeNull();
    // An empty column renders no strip at all.
    expect(screen.queryByRole('group', { name: 'Outbound status filters' })).toBeNull();
  });

  // ─── Status change moves the card ──────────────────────────────────────────
  // There is no "move" mechanism: the action posts, the caches are invalidated,
  // and the refreshed record simply matches a different column. The mocked query
  // data standing in for the refetch is what proves that.
  it('moves a purchase from Incoming to On Hand once the refreshed record says ON_HAND', async () => {
    setData({ inventory: [purchase()] });
    const { rerender } = renderPage();
    expect(cardKeys('Incoming')).toEqual(['inventory-inv1']);

    fireEvent.click(inColumn('Incoming').getByRole('button', { name: 'Mark On Hand' }));
    await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledOnce());
    expect(mocks.apiFetch.mock.calls[0][0]).toBe('/api/inventory/inv1/actions/mark_on_hand');
    await waitFor(() => expect(mocks.invalidate).toHaveBeenCalled());

    // What the invalidated inventory query now returns.
    setData({ inventory: [purchase({ receiving_status: 'ON_HAND', qty_on_hand: 5, allowed_actions: [act('list_item', 'List Item')] })] });
    rerender(ui());

    expect(cardKeys('Incoming')).toEqual([]);
    expect(cardKeys('On Hand')).toEqual(['inventory-inv1']);
    expect(inColumn('On Hand').getByText('5 of 5 on hand')).toBeTruthy();
    expect(inColumn('On Hand').getByRole('button', { name: 'List Item' })).toBeTruthy();
  });

  it('moves a sale into the exception treatment once the refreshed record says CANCELLED', async () => {
    setData({ sales: [saleRecord({ allowed_actions: [act('cancel_sale', 'Cancel Sale')] })] });
    const { rerender } = renderPage();
    expect(card('Outbound', 'sale-sale1').getAttribute('data-exception')).toBeNull();

    fireEvent.click(inColumn('Outbound').getByRole('button', { name: 'Cancel Sale' }));
    await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledOnce());
    expect(mocks.apiFetch.mock.calls[0][0]).toBe('/api/sales/sale1/actions/cancel_sale');

    setData({ sales: [saleRecord({ workflow_status: 'CANCELLED', allowed_actions: [] })] });
    rerender(ui());

    // Still the right column -- exceptions are not a fourth column.
    expect(cardKeys('Outbound')).toEqual(['sale-sale1']);
    expect(card('Outbound', 'sale-sale1').getAttribute('data-exception')).toBe('true');
    expect(inColumn('Outbound').getByText('Exception')).toBeTruthy();
  });

  // ─── Completed section ──────────────────────────────────────────────────────
  it('does not render the Completed section when there is nothing paid', () => {
    setData({ sales: [saleRecord({ workflow_status: 'OUTBOUND', allowed_actions: [] })] });
    renderPage();
    expect(screen.queryByRole('region', { name: 'Completed' })).toBeNull();
  });

  it('lists every PAID sale in a full-width Completed section below the board', () => {
    setData({
      sales: [
        saleRecord({ id: 'sale1', workflow_status: 'PAID', allowed_actions: [] }),
        saleRecord({ id: 'sale2', workflow_status: 'PAID', workflow_type: 'CASHOUT', allowed_actions: [] }),
        saleRecord({ id: 'sale3', workflow_status: 'WAITING_FOR_PAYMENT', allowed_actions: [] }),
      ],
    });
    renderPage();

    const completedSection = inColumn('Completed');
    expect(Array.from(screen.getByRole('region', { name: 'Completed' }).querySelectorAll('[data-record]'))
      .map((n) => n.getAttribute('data-record'))).toEqual(['sale-sale1', 'sale-sale2']);
    expect(completedSection.getByText('2')).toBeTruthy();
    expect(cardKeys('Outbound')).toEqual(['sale-sale3']);
  });

  // A PAID sale is not its own stored status -- it is treated as fully done,
  // and moves to Completed, 3 days after paid_at, recomputed on every render
  // rather than written to the database anywhere.
  it('keeps a recently paid sale in Outbound, tagged Paid, instead of Completed', () => {
    const recent = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString(); // 2 days ago
    setData({ sales: [saleRecord({ id: 'sale1', workflow_status: 'PAID', paid_at: recent, allowed_actions: [] })] });
    renderPage();

    expect(screen.queryByRole('region', { name: 'Completed' })).toBeNull();
    expect(cardKeys('Outbound')).toEqual(['sale-sale1']);
    expect(within(card('Outbound', 'sale-sale1')).getByText('Paid')).toBeTruthy();
  });

  it('moves a sale into Completed once 3 days have passed since paid_at', () => {
    const justUnder = new Date(Date.now() - (3 * 24 * 60 * 60 * 1000 - 1000)).toISOString();
    const justOver = new Date(Date.now() - (3 * 24 * 60 * 60 * 1000 + 1000)).toISOString();
    setData({
      sales: [
        saleRecord({ id: 'sale1', workflow_status: 'PAID', paid_at: justUnder, allowed_actions: [] }),
        saleRecord({ id: 'sale2', workflow_status: 'PAID', paid_at: justOver, allowed_actions: [] }),
      ],
    });
    renderPage();

    expect(cardKeys('Outbound')).toEqual(['sale-sale1']);
    expect(Array.from(screen.getByRole('region', { name: 'Completed' }).querySelectorAll('[data-record]'))
      .map((n) => n.getAttribute('data-record'))).toEqual(['sale-sale2']);
  });

  it('moves a recently paid sale into Completed immediately once marked complete by hand', () => {
    const recent = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString(); // still well inside 3 days
    setData({
      sales: [saleRecord({
        id: 'sale1', workflow_status: 'PAID', paid_at: recent, completed_at: new Date().toISOString(), allowed_actions: [],
      })],
    });
    renderPage();

    expect(cardKeys('Outbound')).toEqual([]);
    const completedRegion = screen.getByRole('region', { name: 'Completed' });
    expect(Array.from(completedRegion.querySelectorAll('[data-record]'))).toHaveLength(1);
    // workflow_status is still, and will always be, PAID -- mark_completed
    // never touches it -- so the card's own label has to be computed the same
    // way column membership is, or it would still read "Paid" here. Scoped to
    // the card, not the whole region: the section heading also says "Completed".
    const node = completedRegion.querySelector('[data-record="sale-sale1"]');
    expect(within(node).getByText('Completed')).toBeTruthy();
    expect(within(node).queryByText('Paid')).toBeNull();
  });

  it('labels a card Completed, not Paid, once it ages past the 3-day window too', () => {
    const justOver = new Date(Date.now() - (3 * 24 * 60 * 60 * 1000 + 1000)).toISOString();
    setData({ sales: [saleRecord({ id: 'sale1', workflow_status: 'PAID', paid_at: justOver, allowed_actions: [] })] });
    renderPage();

    const node = screen.getByRole('region', { name: 'Completed' }).querySelector('[data-record="sale-sale1"]');
    expect(within(node).getByText('Completed')).toBeTruthy();
    expect(within(node).queryByText('Paid')).toBeNull();
  });

  it('offers Mark Completed on a recently paid sale and fires it straight away', async () => {
    const recent = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();
    setData({
      sales: [saleRecord({
        id: 'sale1', workflow_status: 'PAID', paid_at: recent,
        allowed_actions: [act('mark_completed', 'Mark Completed')],
      })],
    });
    renderPage();

    const button = within(card('Outbound', 'sale-sale1')).getByRole('button', { name: 'Mark Completed' });
    fireEvent.click(button);

    await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledOnce());
    const [path, options] = mocks.apiFetch.mock.calls[0];
    expect(path).toBe('/api/sales/sale1/actions/mark_completed');
    expect(JSON.parse(options.body)).toEqual({});
  });

  it('treats a PAID sale with no paid_at as already settled (legacy data)', () => {
    setData({ sales: [saleRecord({ id: 'sale1', workflow_status: 'PAID', paid_at: null, allowed_actions: [] })] });
    renderPage();

    expect(cardKeys('Outbound')).toEqual([]);
    expect(Array.from(screen.getByRole('region', { name: 'Completed' }).querySelectorAll('[data-record]')))
      .toHaveLength(1);
  });

  it('shows a Paid filter tile in Outbound when a recently paid sale is present', () => {
    const recent = new Date(Date.now() - 60 * 1000).toISOString();
    setData({
      sales: [
        saleRecord({ id: 'sale1', workflow_status: 'WAITING_FOR_PAYMENT', allowed_actions: [] }),
        saleRecord({ id: 'sale2', workflow_status: 'PAID', paid_at: recent, allowed_actions: [] }),
      ],
    });
    renderPage();

    fireEvent.click(tile('Outbound', 'Paid'));
    expect(cardKeys('Outbound')).toEqual(['sale-sale2']);
  });

  it('paginates the Completed section at 5 per page like the board columns', () => {
    setData({
      sales: Array.from({ length: 6 }, (_, i) => saleRecord({ id: `sale${i + 1}`, workflow_status: 'PAID' })),
    });
    renderPage();

    const completed = () => inColumn('Completed');
    expect(Array.from(screen.getByRole('region', { name: 'Completed' }).querySelectorAll('[data-record]'))).toHaveLength(5);
    expect(completed().getByText('Page 1 of 2')).toBeTruthy();

    fireEvent.click(completed().getByRole('button', { name: /Next/ }));
    expect(Array.from(screen.getByRole('region', { name: 'Completed' }).querySelectorAll('[data-record]'))).toHaveLength(1);
  });

  it('still offers the quick status dropdown and actions on a completed card for corrections', () => {
    setData({ sales: [saleRecord({ workflow_status: 'PAID', allowed_actions: [act('correct_status', 'Correct Workflow Step', { requiresForm: true, secondary: true })] })] });
    renderPage();

    const node = screen.getByRole('region', { name: 'Completed' }).querySelector('[data-record="sale-sale1"]');
    expect(within(node).getByLabelText('Change sale status')).toBeTruthy();
    expect(within(node).getByRole('button', { name: 'More actions' })).toBeTruthy();
  });

  // ─── Records with no stored status ─────────────────────────────────────────
  it('lists records with no stored workflow status under the board rather than hiding them', () => {
    setData({
      inventory: [purchase({ receiving_status: null, allowed_actions: [] })],
      sales: [saleRecord({ workflow_status: null, allowed_actions: [] })],
    });
    renderPage();

    const leftover = screen.getByRole('region', { name: 'Not in the workflow yet' });
    expect(Array.from(leftover.querySelectorAll('[data-record]')).map((n) => n.getAttribute('data-record')))
      .toEqual(['inventory-inv1', 'sale-sale1']);
    expect(cardKeys('Incoming')).toEqual([]);
    expect(cardKeys('Outbound')).toEqual([]);
    expect(within(leftover).getAllByText('No action needed')).toHaveLength(2);
  });

  // What the API actually sends for these rows: one primary `correct_status`
  // descriptor flagged `initial`. The section must render it as a real button,
  // not swallow it into a More menu, or the row stays unfixable.
  const setStatusAction = (label) => act('correct_status', label, { requiresForm: true, initial: true });

  it('offers a visible Set Status button on every record with no stored status', () => {
    setData({
      inventory: [purchase({ receiving_status: null, allowed_actions: [setStatusAction('Set Receiving Status')] })],
      sales: [saleRecord({ workflow_status: null, workflow_type: null, allowed_actions: [setStatusAction('Set Sale Status')] })],
    });
    renderPage();

    const leftover = screen.getByRole('region', { name: 'Not in the workflow yet' });
    expect(within(leftover).getByRole('button', { name: 'Set Receiving Status…' })).toBeTruthy();
    expect(within(leftover).getByRole('button', { name: 'Set Sale Status…' })).toBeTruthy();
    // Set Status stays a visible button. The only thing in the More menu is the
    // quick refund, which needs no status.
    const menus = within(leftover).getAllByRole('button', { name: 'More actions' });
    expect(menus).toHaveLength(2);
    fireEvent.click(menus[0]);
    expect(screen.getAllByRole('menuitem').map((n) => n.textContent)).toEqual(['Return / Refund…']);
    expect(within(leftover).queryByText('No action needed')).toBeNull();
    expect(within(leftover).getAllByText('No status yet')).toHaveLength(2);
  });

  it('sets the status from the card and the record joins a column once refreshed', async () => {
    setData({ inventory: [purchase({ receiving_status: null, allowed_actions: [setStatusAction('Set Receiving Status')] })] });
    const { rerender } = renderPage();

    fireEvent.click(screen.getByRole('button', { name: 'Set Receiving Status…' }));
    await screen.findByRole('dialog', { name: 'Set Receiving Status' });
    fireEvent.change(screen.getByLabelText('Where is this purchase now?'), { target: { value: 'INBOUND' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledOnce());
    const [path, options] = mocks.apiFetch.mock.calls[0];
    expect(path).toBe('/api/inventory/inv1/actions/correct_status');
    expect(JSON.parse(options.body)).toEqual({ receiving_status: 'INBOUND' });

    setData({ inventory: [purchase({ receiving_status: 'INBOUND', allowed_actions: [] })] });
    rerender(ui());

    expect(cardKeys('Incoming')).toEqual(['inventory-inv1']);
    expect(within(screen.getByRole('region', { name: 'Not in the workflow yet' })).getByText('Nothing unassigned right now.')).toBeTruthy();
  });

  it('sends the workflow type with the status for a sale that had neither', async () => {
    setData({ sales: [saleRecord({ workflow_status: null, workflow_type: null, allowed_actions: [setStatusAction('Set Sale Status')] })] });
    renderPage();

    fireEvent.click(screen.getByRole('button', { name: 'Set Sale Status…' }));
    await screen.findByRole('dialog', { name: 'Set Sale Status' });
    fireEvent.change(screen.getByLabelText('What kind of sale was this?'), { target: { value: 'DIRECT_LOCAL' } });
    fireEvent.change(screen.getByLabelText('Where is it now?'), { target: { value: 'AWAITING_HANDOFF' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledOnce());
    const [path, options] = mocks.apiFetch.mock.calls[0];
    expect(path).toBe('/api/sales/sale1/actions/correct_status');
    expect(JSON.parse(options.body)).toEqual({ workflow_type: 'DIRECT_LOCAL', workflow_status: 'AWAITING_HANDOFF' });
  });

  // ─── Quick inline status dropdown ──────────────────────────────────────────
  // A second, faster route to the same `correct_status` action the More menu's
  // form reaches. What it must never do is offer a mixed list: the options are
  // scoped to the record's own category (and, for a sale, its own workflow), and
  // nothing is written until the apply control is pressed.
  const CORRECT_RECEIVING = act('correct_status', 'Correct Receiving Step', { requiresForm: true, secondary: true });
  const CORRECT_WORKFLOW = act('correct_status', 'Correct Workflow Step', { requiresForm: true, secondary: true });

  const SALE_EXCEPTIONS = ['CANCELLED', 'RETURN_IN_PROGRESS', 'RETURNED', 'DISPUTED', 'AUTHENTICATION_FAILED'];

  const quick = (title, key) => {
    const node = card(title, key);
    return within(node).queryByLabelText(key.startsWith('inventory-') ? 'Change receiving status' : 'Change sale status');
  };
  const optionValues = (select) => Array.from(select.options).map((option) => option.value);
  const applyButton = (title, key) => within(card(title, key)).queryByRole('button', { name: 'Apply status change' });

  it('offers every receiving status on an inventory card, in either column', () => {
    setData({
      inventory: [
        purchase({ id: 'inv1', receiving_status: 'PRE_ORDER', allowed_actions: [CORRECT_RECEIVING] }),
        purchase({ id: 'inv2', receiving_status: 'ON_HAND', qty_on_hand: 2, allowed_actions: [CORRECT_RECEIVING] }),
      ],
    });
    renderPage();

    const incoming = quick('Incoming', 'inventory-inv1');
    expect(optionValues(incoming)).toEqual(['PRE_ORDER', 'PURCHASED', 'INBOUND', 'ON_HAND']);
    expect(incoming.value).toBe('PRE_ORDER');

    // The same four options whatever column the card currently sits in.
    const onHand = quick('On Hand', 'inventory-inv2');
    expect(optionValues(onHand)).toEqual(['PRE_ORDER', 'PURCHASED', 'INBOUND', 'ON_HAND']);
    expect(onHand.value).toBe('ON_HAND');

    // Never a sale status on a purchase.
    expect(optionValues(incoming).some((value) => SALE_EXCEPTIONS.includes(value))).toBe(false);
  });

  // The whole point of the scoping rule: three sales in the *same* status, each
  // offered a different list because each is on a different workflow.
  it('scopes a sale card to its own workflow path plus the exceptions', () => {
    setData({
      sales: [
        saleRecord({ id: 'sale1', workflow_type: 'STANDARD_MARKETPLACE', allowed_actions: [CORRECT_WORKFLOW] }),
        saleRecord({ id: 'sale2', workflow_type: 'DIRECT_LOCAL', allowed_actions: [CORRECT_WORKFLOW] }),
        saleRecord({ id: 'sale3', workflow_type: 'CASHOUT', allowed_actions: [CORRECT_WORKFLOW] }),
      ],
    });
    renderPage();

    expect(optionValues(quick('Outbound', 'sale-sale1'))).toEqual([
      'AWAITING_SHIPMENT', 'OUTBOUND', 'WAITING_FOR_PAYMENT', 'PAID', ...SALE_EXCEPTIONS,
    ]);
    expect(optionValues(quick('Outbound', 'sale-sale2'))).toEqual([
      'AWAITING_HANDOFF', 'HANDED_OVER', 'WAITING_FOR_PAYMENT', 'PAID', ...SALE_EXCEPTIONS,
    ]);
    expect(optionValues(quick('Outbound', 'sale-sale3'))).toEqual([
      'AWAITING_SHIPMENT', 'OUTBOUND', 'DELIVERED_TO_PROVIDER',
      'SCANNED_IN', 'WAITING_FOR_PAYMENT', 'PAID', ...SALE_EXCEPTIONS,
    ]);
    // No receiving status ever reaches a sale card.
    for (const key of ['sale-sale1', 'sale-sale2', 'sale-sale3']) {
      expect(optionValues(quick('Outbound', key))).not.toContain('PURCHASED');
    }
  });

  // Matches the server: SALE_TRANSITIONS.correct_status validates against
  // saleWorkflowOf(record), which falls back to the default workflow too.
  it('falls back to the default workflow for a sale with no workflow type', () => {
    setData({ sales: [saleRecord({ workflow_type: null, workflow_status: 'OUTBOUND', allowed_actions: [CORRECT_WORKFLOW] })] });
    renderPage();
    expect(optionValues(quick('Outbound', 'sale-sale1'))).toEqual([
      'AWAITING_SHIPMENT', 'OUTBOUND', 'WAITING_FOR_PAYMENT', 'PAID', ...SALE_EXCEPTIONS,
    ]);
    // No workflow-type picker here -- that belongs to the Set Sale Status form.
    expect(within(card('Outbound', 'sale-sale1')).queryByLabelText('What kind of sale was this?')).toBeNull();
  });

  // A stored status outside the record's own list (workflow_type and
  // workflow_status disagreeing) must still be what the control displays.
  it('still shows a stored status that is not on the record\'s own path', () => {
    setData({ sales: [saleRecord({ workflow_type: 'DIRECT_LOCAL', workflow_status: 'OUTBOUND', allowed_actions: [CORRECT_WORKFLOW] })] });
    renderPage();
    const select = quick('Outbound', 'sale-sale1');
    expect(select.value).toBe('OUTBOUND');
    expect(Array.from(select.options).find((option) => option.value === 'OUTBOUND').disabled).toBe(true);
    expect(applyButton('Outbound', 'sale-sale1')).toBeNull();
  });

  it('writes nothing on the select change alone, only on the apply press', async () => {
    setData({ inventory: [purchase({ allowed_actions: [CORRECT_RECEIVING] })] });
    renderPage();
    expect(applyButton('Incoming', 'inventory-inv1')).toBeNull();

    fireEvent.change(quick('Incoming', 'inventory-inv1'), { target: { value: 'INBOUND' } });
    expect(mocks.apiFetch).not.toHaveBeenCalled();
    expect(applyButton('Incoming', 'inventory-inv1')).toBeTruthy();

    fireEvent.click(applyButton('Incoming', 'inventory-inv1'));
    await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledOnce());
    const [path, options] = mocks.apiFetch.mock.calls[0];
    expect(path).toBe('/api/inventory/inv1/actions/correct_status');
    expect(JSON.parse(options.body)).toEqual({ receiving_status: 'INBOUND' });
  });

  it('sends a sale only its workflow status, never a workflow type', async () => {
    setData({ sales: [saleRecord({ workflow_type: 'CASHOUT', workflow_status: 'OUTBOUND', allowed_actions: [CORRECT_WORKFLOW] })] });
    renderPage();

    fireEvent.change(quick('Outbound', 'sale-sale1'), { target: { value: 'SCANNED_IN' } });
    fireEvent.click(applyButton('Outbound', 'sale-sale1'));

    await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledOnce());
    const [path, options] = mocks.apiFetch.mock.calls[0];
    expect(path).toBe('/api/sales/sale1/actions/correct_status');
    // Exactly one key: no workflow_type, no correction_note.
    expect(JSON.parse(options.body)).toEqual({ workflow_status: 'SCANNED_IN' });
  });

  it('offers no apply control while the choice still matches the stored status', () => {
    setData({ inventory: [purchase({ allowed_actions: [CORRECT_RECEIVING] })] });
    renderPage();
    const select = quick('Incoming', 'inventory-inv1');

    fireEvent.change(select, { target: { value: 'PURCHASED' } }); // the current one
    expect(applyButton('Incoming', 'inventory-inv1')).toBeNull();

    fireEvent.change(select, { target: { value: 'INBOUND' } });
    expect(applyButton('Incoming', 'inventory-inv1')).toBeTruthy();

    // Picking the original back resets the control away again.
    fireEvent.change(select, { target: { value: 'PURCHASED' } });
    expect(applyButton('Incoming', 'inventory-inv1')).toBeNull();
    expect(mocks.apiFetch).not.toHaveBeenCalled();
  });

  it('moves the card to its new column once the refreshed record arrives', async () => {
    setData({ inventory: [purchase({ allowed_actions: [CORRECT_RECEIVING] })] });
    const { rerender } = renderPage();

    fireEvent.change(quick('Incoming', 'inventory-inv1'), { target: { value: 'ON_HAND' } });
    fireEvent.click(applyButton('Incoming', 'inventory-inv1'));

    await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledOnce());
    await waitFor(() => expect(mocks.invalidate).toHaveBeenCalled());
    // Apply goes away immediately, so a slow refetch cannot be double-posted.
    await waitFor(() => expect(applyButton('Incoming', 'inventory-inv1')).toBeNull());
    expect(quick('Incoming', 'inventory-inv1').value).toBe('ON_HAND');

    // What the invalidated inventory query now returns.
    setData({ inventory: [purchase({ receiving_status: 'ON_HAND', qty_on_hand: 5, allowed_actions: [CORRECT_RECEIVING] })] });
    rerender(ui());

    expect(cardKeys('Incoming')).toEqual([]);
    expect(cardKeys('On Hand')).toEqual(['inventory-inv1']);
    expect(quick('On Hand', 'inventory-inv1').value).toBe('ON_HAND');
    expect(applyButton('On Hand', 'inventory-inv1')).toBeNull();
  });

  it('keeps the choice so apply can be pressed again when the request fails', async () => {
    mocks.apiFetch.mockResolvedValue(new Response(JSON.stringify({ error: 'Purchase changed while saving. Reload and retry.' }), { status: 409 }));
    setData({ inventory: [purchase({ allowed_actions: [CORRECT_RECEIVING] })] });
    renderPage();

    fireEvent.change(quick('Incoming', 'inventory-inv1'), { target: { value: 'INBOUND' } });
    fireEvent.click(applyButton('Incoming', 'inventory-inv1'));
    await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledOnce());

    await waitFor(() => expect(applyButton('Incoming', 'inventory-inv1')).toBeTruthy());
    expect(quick('Incoming', 'inventory-inv1').value).toBe('INBOUND');
    expect(cardKeys('Incoming')).toEqual(['inventory-inv1']);

    fireEvent.click(applyButton('Incoming', 'inventory-inv1'));
    await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledTimes(2));
  });

  // FLAGGED: `correct_status` is registered destructive: false even when the
  // destination is an exception status, and the existing Correct Workflow Step
  // form already lets one be picked with no extra confirmation. This dropdown
  // follows that precedent rather than inventing a different rule, so an
  // exception status is one select + one apply press away. The dedicated Cancel
  // Sale / Void buttons still carry their full consequence dialogs.
  // Cancelled is an action: picking it opens Cancel Sale with its consequence,
  // and only confirming sends anything.
  it('opens Cancel Sale when Cancelled is picked', async () => {
    const cancelSale = { action: 'cancel_sale', label: 'Cancel Sale', requiresForm: false, destructive: true, secondary: true };
    setData({ sales: [saleRecord({ allowed_actions: [CORRECT_WORKFLOW, cancelSale] })] });
    renderPage();

    fireEvent.change(quick('Outbound', 'sale-sale1'), { target: { value: 'CANCELLED' } });
    fireEvent.click(applyButton('Outbound', 'sale-sale1'));

    const dialog = await screen.findByRole('dialog', { name: 'Cancel Sale' });
    expect(mocks.apiFetch).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel Sale' }));
    await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledOnce());
    expect(mocks.apiFetch.mock.calls[0][0]).toBe('/api/sales/sale1/actions/cancel_sale');
  });

  it('puts no dropdown on a record whose allowed actions do not include a correction', () => {
    setData({ inventory: [purchase()] });
    renderPage();
    expect(quick('Incoming', 'inventory-inv1')).toBeNull();
    expect(within(card('Incoming', 'inventory-inv1')).getByRole('button', { name: 'Mark On Hand' })).toBeTruthy();
  });

  it('leaves the Not in the workflow yet section to its own Set Status flow', () => {
    setData({
      inventory: [purchase({ receiving_status: null, allowed_actions: [setStatusAction('Set Receiving Status')] })],
      sales: [saleRecord({ workflow_status: null, workflow_type: null, allowed_actions: [setStatusAction('Set Sale Status')] })],
    });
    renderPage();

    const leftover = screen.getByRole('region', { name: 'Not in the workflow yet' });
    expect(within(leftover).queryByLabelText('Change receiving status')).toBeNull();
    expect(within(leftover).queryByLabelText('Change sale status')).toBeNull();
    expect(within(leftover).getByRole('button', { name: 'Set Receiving Status…' })).toBeTruthy();
    expect(within(leftover).getByRole('button', { name: 'Set Sale Status…' })).toBeTruthy();
  });

  // The dropdown is additive: the form-based correction must still be reachable
  // from the same card and behave exactly as it did before.
  it('keeps the form-based correction working alongside the dropdown', async () => {
    setData({ sales: [saleRecord({ workflow_type: 'DIRECT_LOCAL', allowed_actions: [CORRECT_WORKFLOW] })] });
    renderPage();

    fireEvent.click(within(card('Outbound', 'sale-sale1')).getByRole('button', { name: 'More actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Correct Workflow Step…' }));
    await screen.findByRole('dialog', { name: 'Correct Workflow Step' });

    // The form keeps its own placeholder-first option list; the dropdown has not
    // replaced or reshaped it.
    expect(optionValues(screen.getByLabelText('Workflow step'))).toEqual([
      '', 'AWAITING_HANDOFF', 'HANDED_OVER', 'WAITING_FOR_PAYMENT', 'PAID', 'RETURN_IN_PROGRESS', 'AUTHENTICATION_FAILED',
    ]);
    fireEvent.change(screen.getByLabelText('Workflow step'), { target: { value: 'PAID' } });
    // Paid asks for the payment before it can be saved.
    expect(screen.getByRole('button', { name: 'Save' })).toHaveProperty('disabled', true);
    fireEvent.change(screen.getByLabelText('Payment date'), { target: { value: '2026-12-20' } });
    fireEvent.change(screen.getByLabelText('Amount received ($)'), { target: { value: '99.5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledOnce());
    const [path, options] = mocks.apiFetch.mock.calls[0];
    expect(path).toBe('/api/sales/sale1/actions/correct_status');
    expect(JSON.parse(options.body)).toEqual({ workflow_status: 'PAID', paid_date: '2026-12-20', amount: 99.5 });
  });

  it('picking Paid in the quick dropdown opens the payment form and saves both together', async () => {
    setData({ sales: [saleRecord({ workflow_type: 'DIRECT_LOCAL', unit_price: 50, quantity: 1, commission_fee: 0, sale_shipping: 0, allowed_actions: [CORRECT_WORKFLOW] })] });
    renderPage();
    const box = card('Outbound', 'sale-sale1');
    fireEvent.change(within(box).getByLabelText('Change sale status'), { target: { value: 'PAID' } });
    fireEvent.click(within(box).getByRole('button', { name: 'Apply status change' }));
    const dialog = await screen.findByRole('dialog', { name: 'Mark Paid' });
    expect(mocks.apiFetch).not.toHaveBeenCalled();
    fireEvent.change(within(dialog).getByLabelText('Payment date'), { target: { value: '2026-12-20' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Record Payment' }));
    await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledOnce());
    expect(mocks.apiFetch.mock.calls[0][0]).toBe('/api/sales/sale1/actions/correct_status');
    expect(JSON.parse(mocks.apiFetch.mock.calls[0][1].body)).toEqual({ workflow_status: 'PAID', paid_date: '2026-12-20', amount: '50.00', reference: null });
  });

  // workflow_status is still, and will always be, PAID on a fully-completed
  // sale -- only the PAID *option's own label* changes, matching the card's
  // own label (see "shows Completed, not Paid" tests above). Re-picking it is
  // still a real, valid (no-op) choice, not a fake disabled entry.
  it('labels the Paid option Completed in the quick dropdown once fully completed', () => {
    setData({ sales: [saleRecord({ workflow_status: 'PAID', paid_at: null, allowed_actions: [CORRECT_WORKFLOW] })] });
    renderPage();

    const select = quick('Completed', 'sale-sale1');
    expect(select.value).toBe('PAID');
    expect(select.selectedOptions[0].textContent).toBe('Completed');
    expect(Array.from(select.options).find((o) => o.value === 'PAID').disabled).toBe(false);
  });

  it('still labels the Paid option Paid in the quick dropdown for a recently paid sale', () => {
    const recent = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();
    setData({ sales: [saleRecord({ workflow_status: 'PAID', paid_at: recent, allowed_actions: [CORRECT_WORKFLOW] })] });
    renderPage();

    const select = quick('Outbound', 'sale-sale1');
    expect(select.selectedOptions[0].textContent).toBe('Paid');
  });

  // ─── Sort by date ───────────────────────────────────────────────────────────
  // Sorts by purchase_date / sale_date -- required fields set at creation, so
  // every record has one, unlike receiving_status_changed_at /
  // workflow_status_changed_at (only populated going forward from when those
  // columns were added, so most existing records have no value there yet).
  describe('sort by date', () => {
    const toggle = (title) => inColumn(title).getByRole('button', { name: /Newest|Oldest/ });
    const at = (daysAgo) => new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000).toISOString();

    it('defaults to newest first', () => {
      setData({
        inventory: [
          purchase({ id: 'inv1', purchase_date: at(5) }),
          purchase({ id: 'inv2', purchase_date: at(1) }),
          purchase({ id: 'inv3', purchase_date: at(3) }),
        ],
      });
      renderPage();

      expect(cardKeys('Incoming')).toEqual(['inventory-inv2', 'inventory-inv3', 'inventory-inv1']);
      expect(toggle('Incoming').textContent).toContain('Newest');
    });

    it('flips to oldest first when toggled', () => {
      setData({
        inventory: [
          purchase({ id: 'inv1', purchase_date: at(5) }),
          purchase({ id: 'inv2', purchase_date: at(1) }),
          purchase({ id: 'inv3', purchase_date: at(3) }),
        ],
      });
      renderPage();

      fireEvent.click(toggle('Incoming'));
      expect(toggle('Incoming').textContent).toContain('Oldest');
      expect(cardKeys('Incoming')).toEqual(['inventory-inv1', 'inventory-inv3', 'inventory-inv2']);

      fireEvent.click(toggle('Incoming'));
      expect(toggle('Incoming').textContent).toContain('Newest');
      expect(cardKeys('Incoming')).toEqual(['inventory-inv2', 'inventory-inv3', 'inventory-inv1']);
    });

    it('keeps a record with no date last in either direction', () => {
      setData({
        inventory: [
          purchase({ id: 'inv1', purchase_date: null }),
          purchase({ id: 'inv2', purchase_date: at(1) }),
        ],
      });
      renderPage();

      expect(cardKeys('Incoming')).toEqual(['inventory-inv2', 'inventory-inv1']);
      fireEvent.click(toggle('Incoming'));
      expect(cardKeys('Incoming')).toEqual(['inventory-inv2', 'inventory-inv1']);
    });

    it('sorts each column independently', () => {
      setData({
        inventory: [
          purchase({ id: 'inv1', purchase_date: at(5) }),
          purchase({ id: 'inv2', purchase_date: at(1) }),
        ],
        sales: [
          saleRecord({ id: 'sale1', sale_date: at(5) }),
          saleRecord({ id: 'sale2', sale_date: at(1) }),
        ],
      });
      renderPage();

      fireEvent.click(toggle('Incoming'));
      expect(cardKeys('Incoming')).toEqual(['inventory-inv1', 'inventory-inv2']);
      expect(cardKeys('Outbound')).toEqual(['sale-sale2', 'sale-sale1']);
    });

    it('sorts the Completed section too', () => {
      setData({
        sales: [
          saleRecord({ id: 'sale1', workflow_status: 'PAID', paid_at: null, sale_date: at(5) }),
          saleRecord({ id: 'sale2', workflow_status: 'PAID', paid_at: null, sale_date: at(1) }),
        ],
      });
      renderPage();

      const completed = () => inColumn('Completed');
      const keys = () => Array.from(screen.getByRole('region', { name: 'Completed' }).querySelectorAll('[data-record]'))
        .map((n) => n.getAttribute('data-record'));
      expect(keys()).toEqual(['sale-sale2', 'sale-sale1']);
      fireEvent.click(completed().getByRole('button', { name: /Newest|Oldest/ }));
      expect(keys()).toEqual(['sale-sale1', 'sale-sale2']);
    });

    it('resets to page 1 when the sort direction changes', () => {
      const many = Array.from({ length: 6 }, (_, i) => purchase({ id: `inv${i + 1}`, purchase_date: at(i) }));
      setData({ inventory: many });
      renderPage();

      fireEvent.click(inColumn('Incoming').getByRole('button', { name: /Next/ }));
      expect(inColumn('Incoming').getByText('Page 2 of 2')).toBeTruthy();

      fireEvent.click(toggle('Incoming'));
      expect(inColumn('Incoming').getByText('Page 1 of 2')).toBeTruthy();
    });
  });

  // ─── Tracking-number grouping ──────────────────────────────────────────────
  // Several records can be one physical package (a vendor ships three purchases
  // under one label; three sales go out in one box). Incoming and Outbound
  // collapse those into one card with a single Check Tracking button, the same
  // idea pages/Shipping.jsx already applies to its rows. On Hand and Completed
  // are not "in transit" and never group.
  describe('tracking-number grouping', () => {
    const TN = '1Z999AA10123456784'; // UPS, per utils/carrier.js
    const CHECK = act('check_tracking', 'Check Tracking');
    const groups = (title) => Array.from(column(title).querySelectorAll('[data-group]'))
      .map((node) => node.getAttribute('data-group'));
    const group = (title, trackingNumber) => column(title).querySelector(`[data-group="${trackingNumber}"]`);
    const toggleGroup = (title, trackingNumber) => within(group(title, trackingNumber))
      .getAllByRole('button', { expanded: false })[0];

    it('collapses purchases sharing a tracking number into one card in Incoming', () => {
      setData({
        inventory: [
          purchase({ id: 'inv1', receiving_status: 'INBOUND', tracking_number: TN, qty_purchased: 2, allowed_actions: [CHECK] }),
          purchase({ id: 'inv2', receiving_status: 'INBOUND', tracking_number: TN, qty_purchased: 3, allowed_actions: [CHECK] }),
          purchase({ id: 'inv3', receiving_status: 'INBOUND', tracking_number: TN, qty_purchased: 4, allowed_actions: [CHECK] }),
        ],
      });
      renderPage();

      // One visual unit, and no individual cards until it is expanded.
      expect(groups('Incoming')).toEqual([TN]);
      expect(cardKeys('Incoming')).toEqual([]);

      const node = group('Incoming', TN);
      expect(within(node).getByText('Widget')).toBeTruthy();                 // same product throughout
      expect(within(node).getByText('3 entries · 9 units')).toBeTruthy();
      expect(within(node).getByText(TN)).toBeTruthy();
      expect(within(node).getByText('UPS')).toBeTruthy();                    // carrier from utils/carrier
      // Exactly one tracking action for the whole package.
      expect(within(node).getAllByRole('button', { name: 'Check Tracking' })).toHaveLength(1);
      // Counts elsewhere still count records, not visual units.
      expect(strip('Incoming').getAllByRole('button').map((b) => b.textContent)).toEqual(['Inbound3']);
    });

    it('names a mixed-product group by its size instead of one member\'s product', () => {
      setData({
        inventory: [
          purchase({ id: 'inv1', receiving_status: 'INBOUND', product_name: 'Widget', tracking_number: TN, allowed_actions: [CHECK] }),
          purchase({ id: 'inv2', receiving_status: 'INBOUND', product_name: 'Gadget', tracking_number: TN, allowed_actions: [CHECK] }),
        ],
      });
      renderPage();

      expect(within(group('Incoming', TN)).getByText('2 items')).toBeTruthy();
      expect(within(group('Incoming', TN)).queryByText('Widget')).toBeNull();
    });

    it('a sale of several items says where it went and what is in it, and pays them all from one payout', async () => {
      const PAY = act('mark_paid', 'Mark Paid', { requiresForm: true });
      setData({
        sales: [
          saleRecord({ id: 'sale1', tracking_number: TN, quantity: 1, unit_price: 100, commission_fee: 10, inventory: { product_name: 'Echo Dot' }, allowed_actions: [PAY] }),
          saleRecord({ id: 'sale2', tracking_number: TN, quantity: 2, unit_price: 50, inventory: { product_name: 'PS5 Pro' }, allowed_actions: [PAY] }),
          saleRecord({ id: 'sale3', tracking_number: TN, quantity: 1, unit_price: 20, inventory: { product_name: 'Switch 2' }, allowed_actions: [PAY] }),
        ],
      });
      renderPage();
      const card = group('Outbound', TN);
      expect(within(card).getByText('3 items sold to Market')).toBeTruthy();
      expect(within(card).getByText('Echo Dot, PS5 Pro + 1 more')).toBeTruthy();
      expect(within(card).getByText('4 units')).toBeTruthy();
      fireEvent.click(within(card).getByRole('button', { name: 'Mark all 3 paid…' }));
      // Starts at what they were expected to pay out together.
      expect(within(card).getByLabelText('Amount received').value).toBe('210.00');
      fireEvent.click(within(card).getByRole('button', { name: /Mark 3 paid/ }));
      await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledWith('/api/sales/mark-paid-batch', expect.anything()));
      const body = JSON.parse(mocks.apiFetch.mock.calls.find(([url]) => url === '/api/sales/mark-paid-batch')[1].body);
      expect(body).toMatchObject({ sale_ids: ['sale1', 'sale2', 'sale3'], payout_amount: '210.00' });
    });

    // Paying them can finish their To-Dos, so the list and its badges ask again.
    it('refreshes the To-Do list after marking a package paid', async () => {
      const PAY = act('mark_paid', 'Mark Paid', { requiresForm: true });
      setData({
        sales: [
          saleRecord({ id: 'sale1', tracking_number: TN, quantity: 1, unit_price: 100, allowed_actions: [PAY] }),
          saleRecord({ id: 'sale2', tracking_number: TN, quantity: 1, unit_price: 50, allowed_actions: [PAY] }),
        ],
      });
      renderPage();
      const card = group('Outbound', TN);
      fireEvent.click(within(card).getByRole('button', { name: 'Mark all 2 paid…' }));
      fireEvent.click(within(card).getByRole('button', { name: /Mark 2 paid/ }));
      await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledWith('/api/sales/mark-paid-batch', expect.anything()));
      await waitFor(() => expect(mocks.todos).toHaveBeenCalled());
    });

    it('groups sales sharing a tracking number in Outbound', () => {
      setData({
        sales: [
          saleRecord({ id: 'sale1', workflow_status: 'OUTBOUND', tracking_number: TN, quantity: 1, allowed_actions: [CHECK] }),
          saleRecord({ id: 'sale2', workflow_status: 'OUTBOUND', tracking_number: TN, quantity: 2, allowed_actions: [CHECK] }),
        ],
      });
      renderPage();

      expect(groups('Outbound')).toEqual([TN]);
      expect(within(group('Outbound', TN)).getByText('2 entries · 3 units')).toBeTruthy();
    });

    it('a sale of several items with no tracking yet is one card in Outbound', () => {
      setData({
        sales: [
          saleRecord({ id: 'sale1', workflow_status: 'AWAITING_SHIPMENT', sale_group_id: 'g1', quantity: 1, inventory: { product_name: 'Echo Dot' }, allowed_actions: [] }),
          saleRecord({ id: 'sale2', workflow_status: 'AWAITING_SHIPMENT', sale_group_id: 'g1', quantity: 1, inventory: { product_name: 'PS5 Pro' }, allowed_actions: [] }),
          saleRecord({ id: 'sale3', workflow_status: 'AWAITING_SHIPMENT', sale_group_id: 'g2', quantity: 1, allowed_actions: [] }),
        ],
      });
      renderPage();

      expect(groups('Outbound')).toEqual(['sale-group:g1']);
      expect(within(group('Outbound', 'sale-group:g1')).getByText('2 items sold to Market')).toBeTruthy();
      expect(within(group('Outbound', 'sale-group:g1')).queryByText('sale-group:g1')).toBeNull();
      // A sale group of one item stays a plain card.
      expect(cardKeys('Outbound')).toEqual(['sale-sale3']);
    });

    // Two records that merely both lack a number are not the same package.
    it('never groups records with no tracking number', () => {
      setData({
        inventory: [
          purchase({ id: 'inv1', receiving_status: 'PURCHASED', allowed_actions: [] }),
          purchase({ id: 'inv2', receiving_status: 'PURCHASED', tracking_number: null, allowed_actions: [] }),
          purchase({ id: 'inv3', receiving_status: 'PURCHASED', tracking_number: '', allowed_actions: [] }),
        ],
        sales: [
          saleRecord({ id: 'sale1', workflow_status: 'AWAITING_SHIPMENT', allowed_actions: [] }),
          saleRecord({ id: 'sale2', workflow_status: 'AWAITING_SHIPMENT', tracking_number: null, allowed_actions: [] }),
        ],
      });
      renderPage();

      expect(groups('Incoming')).toEqual([]);
      expect(groups('Outbound')).toEqual([]);
      expect(cardKeys('Incoming')).toEqual(['inventory-inv1', 'inventory-inv2', 'inventory-inv3']);
      expect(cardKeys('Outbound')).toEqual(['sale-sale1', 'sale-sale2']);
    });

    // A group of 1 is not a group: no chevron, no summary, just the card.
    it('leaves a lone record with a tracking number as a normal card', () => {
      setData({
        inventory: [purchase({ id: 'inv1', receiving_status: 'INBOUND', tracking_number: TN, allowed_actions: [CHECK] })],
      });
      renderPage();

      expect(groups('Incoming')).toEqual([]);
      expect(cardKeys('Incoming')).toEqual(['inventory-inv1']);
      // Its own per-record action, from ContextualActions as always.
      expect(within(card('Incoming', 'inventory-inv1')).getByRole('button', { name: 'Check Tracking' })).toBeTruthy();
    });

    it('groups only within a column, never across kinds or columns', () => {
      setData({
        inventory: [
          purchase({ id: 'inv1', receiving_status: 'INBOUND', tracking_number: TN, allowed_actions: [CHECK] }),
          purchase({ id: 'inv2', receiving_status: 'ON_HAND', tracking_number: TN, allowed_actions: [] }),
        ],
        sales: [saleRecord({ id: 'sale1', workflow_status: 'OUTBOUND', tracking_number: TN, allowed_actions: [CHECK] })],
      });
      renderPage();

      // One member each: nothing collapses, and the purchase never joins the sale.
      expect(groups('Incoming')).toEqual([]);
      expect(groups('On Hand')).toEqual([]);
      expect(groups('Outbound')).toEqual([]);
      expect(cardKeys('Incoming')).toEqual(['inventory-inv1']);
      expect(cardKeys('On Hand')).toEqual(['inventory-inv2']);
      expect(cardKeys('Outbound')).toEqual(['sale-sale1']);
    });

    it('never groups the Completed section, even on a shared tracking number', () => {
      setData({
        sales: [
          saleRecord({ id: 'sale1', workflow_status: 'PAID', paid_at: null, tracking_number: TN, allowed_actions: [] }),
          saleRecord({ id: 'sale2', workflow_status: 'PAID', paid_at: null, tracking_number: TN, allowed_actions: [] }),
        ],
      });
      renderPage();

      const completed = screen.getByRole('region', { name: 'Completed' });
      expect(completed.querySelectorAll('[data-group]')).toHaveLength(0);
      expect(Array.from(completed.querySelectorAll('[data-record]')).map((n) => n.getAttribute('data-record')))
        .toEqual(['sale-sale1', 'sale-sale2']);
    });

    it('expands to each member as a full normal card with its own working actions', async () => {
      setData({
        inventory: [
          purchase({ id: 'inv1', receiving_status: 'INBOUND', tracking_number: TN, allowed_actions: [CHECK, CORRECT_RECEIVING] }),
          purchase({ id: 'inv2', receiving_status: 'INBOUND', tracking_number: TN, allowed_actions: [act('mark_on_hand', 'Mark On Hand')] }),
        ],
      });
      renderPage();

      expect(cardKeys('Incoming')).toEqual([]);
      fireEvent.click(toggleGroup('Incoming', TN));

      // Both members, each as the same RecordCard an ungrouped record gets.
      expect(cardKeys('Incoming')).toEqual(['inventory-inv1', 'inventory-inv2']);
      expect(quick('Incoming', 'inventory-inv1')).toBeTruthy();
      // The card's own status label (the quick dropdown has an Inbound option too).
      expect(within(card('Incoming', 'inventory-inv1')).getByText('Inbound', { selector: 'p' })).toBeTruthy();

      // One member's own action is reachable and fires for that member alone.
      const button = within(card('Incoming', 'inventory-inv2')).getByRole('button', { name: 'Mark On Hand' });
      fireEvent.click(button);
      await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledOnce());
      expect(mocks.apiFetch.mock.calls[0][0]).toBe('/api/inventory/inv2/actions/mark_on_hand');

      // And it collapses again.
      fireEvent.click(within(group('Incoming', TN)).getAllByRole('button', { expanded: true })[0]);
      expect(cardKeys('Incoming')).toEqual([]);
    });

    // One carrier lookup per package: the server's /track route applies the
    // result to every row sharing the number (refreshSharedTracking), so the
    // collapsed card fires the ordinary per-record action for one member only.
    it('fires one tracking check for a single representative member', async () => {
      setData({
        sales: [
          saleRecord({ id: 'sale1', workflow_status: 'OUTBOUND', tracking_number: TN, allowed_actions: [CHECK] }),
          saleRecord({ id: 'sale2', workflow_status: 'OUTBOUND', tracking_number: TN, allowed_actions: [CHECK] }),
          saleRecord({ id: 'sale3', workflow_status: 'OUTBOUND', tracking_number: TN, allowed_actions: [CHECK] }),
        ],
      });
      renderPage();

      fireEvent.click(within(group('Outbound', TN)).getByRole('button', { name: 'Check Tracking' }));

      await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledOnce());
      // check_tracking is not a stored transition -- it goes to /track, the same
      // endpoint a single card's own Check Tracking button uses.
      expect(mocks.apiFetch.mock.calls[0][0]).toBe('/api/sales/sale1/track');
      await waitFor(() => expect(mocks.invalidate).toHaveBeenCalled());
    });

    it('represents the group with a member that actually offers the check', async () => {
      setData({
        inventory: [
          // Shares the package but is not INBOUND yet, so it has no check of its own.
          purchase({ id: 'inv1', receiving_status: 'PURCHASED', tracking_number: TN, allowed_actions: [act('mark_inbound', 'Mark Inbound')] }),
          purchase({ id: 'inv2', receiving_status: 'INBOUND', tracking_number: TN, allowed_actions: [CHECK] }),
        ],
      });
      renderPage();

      fireEvent.click(within(group('Incoming', TN)).getByRole('button', { name: 'Check Tracking' }));
      await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledOnce());
      expect(mocks.apiFetch.mock.calls[0][0]).toBe('/api/inventory/inv2/track');
    });

    it('offers no tracking button when no member allows the check', () => {
      setData({
        inventory: [
          purchase({ id: 'inv1', receiving_status: 'PURCHASED', tracking_number: TN, allowed_actions: [] }),
          purchase({ id: 'inv2', receiving_status: 'PURCHASED', tracking_number: TN, allowed_actions: [] }),
        ],
      });
      renderPage();

      expect(groups('Incoming')).toEqual([TN]);
      expect(within(group('Incoming', TN)).queryByRole('button', { name: 'Check Tracking' })).toBeNull();
    });

    it('flags an exception hiding inside a collapsed group on the header', () => {
      setData({
        sales: [
          saleRecord({ id: 'sale1', workflow_status: 'OUTBOUND', tracking_number: TN, allowed_actions: [] }),
          saleRecord({ id: 'sale2', workflow_status: 'DISPUTED', tracking_number: TN, allowed_actions: [] }),
        ],
      });
      renderPage();

      const node = group('Outbound', TN);
      expect(node.getAttribute('data-exception')).toBe('true');
      expect(node.className).toContain('border-red-500/40');
      expect(within(node).getByText('Exception')).toBeTruthy();
    });

    // ─── Pagination: a group is one slot, never split across two pages ────────
    it('counts a group as one slot and never splits it across pages', () => {
      // 4 lone purchases + a 3-member package = 5 visual units, one page. Without
      // grouping these 7 records would need two pages and the package would
      // straddle them.
      setData({
        inventory: [
          ...Array.from({ length: 4 }, (_, i) => purchase({ id: `solo${i + 1}`, receiving_status: 'PURCHASED', allowed_actions: [] })),
          purchase({ id: 'inv1', receiving_status: 'INBOUND', tracking_number: TN, allowed_actions: [CHECK] }),
          purchase({ id: 'inv2', receiving_status: 'INBOUND', tracking_number: TN, allowed_actions: [CHECK] }),
          purchase({ id: 'inv3', receiving_status: 'INBOUND', tracking_number: TN, allowed_actions: [CHECK] }),
        ],
      });
      renderPage();

      expect(inColumn('Incoming').queryByText(/Page \d+ of \d+/)).toBeNull();
      expect(groups('Incoming')).toEqual([TN]);
      expect(cardKeys('Incoming')).toHaveLength(4); // the four singletons

      // Expanded, all three members are on this one page together.
      fireEvent.click(toggleGroup('Incoming', TN));
      expect(cardKeys('Incoming')).toEqual(expect.arrayContaining([
        'inventory-inv1', 'inventory-inv2', 'inventory-inv3',
      ]));
      expect(inColumn('Incoming').queryByText(/Page \d+ of \d+/)).toBeNull();
    });

    it('pages by visual unit, so a 6-unit column still needs two pages', () => {
      setData({
        inventory: [
          ...Array.from({ length: 5 }, (_, i) => purchase({ id: `solo${i + 1}`, receiving_status: 'PURCHASED', allowed_actions: [] })),
          purchase({ id: 'inv1', receiving_status: 'INBOUND', tracking_number: TN, allowed_actions: [CHECK] }),
          purchase({ id: 'inv2', receiving_status: 'INBOUND', tracking_number: TN, allowed_actions: [CHECK] }),
        ],
      });
      renderPage();

      expect(inColumn('Incoming').getByText('Page 1 of 2')).toBeTruthy();
      expect(groups('Incoming')).toEqual([]); // the package is on page 2

      fireEvent.click(inColumn('Incoming').getByRole('button', { name: /Next/ }));
      expect(groups('Incoming')).toEqual([TN]);
      expect(cardKeys('Incoming')).toEqual([]);
    });

    // ─── Sorting with a mix of groups and singletons ──────────────────────────
    // A group's members can have genuinely different dates, so the group sorts by
    // whichever member the current direction asks about: its newest under
    // "Newest", its oldest under "Oldest".
    it('sorts groups and singletons together in both directions', () => {
      const at = (daysAgo) => new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000).toISOString();
      setData({
        sales: [
          saleRecord({ id: 'solo-new', workflow_status: 'OUTBOUND', sale_date: at(1), allowed_actions: [] }),
          saleRecord({ id: 'solo-mid', workflow_status: 'OUTBOUND', sale_date: at(5), allowed_actions: [] }),
          saleRecord({ id: 'solo-old', workflow_status: 'OUTBOUND', sale_date: at(20), allowed_actions: [] }),
          // The package spans the middle: newest member 3 days old, oldest 10.
          saleRecord({ id: 'pkg1', workflow_status: 'OUTBOUND', sale_date: at(10), tracking_number: TN, allowed_actions: [CHECK] }),
          saleRecord({ id: 'pkg2', workflow_status: 'OUTBOUND', sale_date: at(3), tracking_number: TN, allowed_actions: [CHECK] }),
        ],
      });
      renderPage();

      // Newest first: the group sits on its newest member (3 days) -- after the
      // 1-day singleton, before the 5-day one.
      const order = () => Array.from(column('Outbound').querySelectorAll('[data-group], [data-record]'))
        .map((node) => node.getAttribute('data-group') || node.getAttribute('data-record'));
      expect(order()).toEqual(['sale-solo-new', TN, 'sale-solo-mid', 'sale-solo-old']);

      fireEvent.click(inColumn('Outbound').getByRole('button', { name: /Newest|Oldest/ }));
      // Oldest first: the group now sits on its oldest member (10 days) -- after
      // the 20-day singleton, before the 5-day one.
      expect(order()).toEqual(['sale-solo-old', TN, 'sale-solo-mid', 'sale-solo-new']);
      // Members keep the column's direction inside the group too.
      fireEvent.click(toggleGroup('Outbound', TN));
      expect(cardKeys('Outbound').filter((key) => key.startsWith('sale-pkg')))
        .toEqual(['sale-pkg1', 'sale-pkg2']);
    });

    it('still applies a status filter tile across grouped records', () => {
      setData({
        inventory: [
          purchase({ id: 'inv1', receiving_status: 'INBOUND', tracking_number: TN, allowed_actions: [CHECK] }),
          purchase({ id: 'inv2', receiving_status: 'INBOUND', tracking_number: TN, allowed_actions: [CHECK] }),
          purchase({ id: 'inv3', receiving_status: 'PURCHASED', allowed_actions: [] }),
        ],
      });
      renderPage();

      expect(groups('Incoming')).toEqual([TN]);
      fireEvent.click(tile('Incoming', 'Purchased'));
      expect(groups('Incoming')).toEqual([]);
      expect(cardKeys('Incoming')).toEqual(['inventory-inv3']);

      fireEvent.click(inColumn('Incoming').getByRole('button', { name: 'Clear filter' }));
      expect(groups('Incoming')).toEqual([TN]);
    });
  });

  // ─── Pagination ────────────────────────────────────────────────────────────
  describe('pagination', () => {
    const manyPurchases = (count) => Array.from({ length: count }, (_, i) => purchase({ id: `inv${i + 1}` }));
    const pager = (title) => inColumn(title);

    it('shows no pager when a column has 5 or fewer records', () => {
      setData({ inventory: manyPurchases(5) });
      renderPage();
      expect(cardKeys('Incoming')).toHaveLength(5);
      expect(pager('Incoming').queryByText(/Page \d+ of \d+/)).toBeNull();
    });

    it('shows only the first 5 records and a pager once a column exceeds 5', () => {
      setData({ inventory: manyPurchases(7) });
      renderPage();
      expect(cardKeys('Incoming')).toHaveLength(5);
      expect(pager('Incoming').getByText('Page 1 of 2')).toBeTruthy();
      expect(pager('Incoming').getByRole('button', { name: /Previous/ }).disabled).toBe(true);
      expect(pager('Incoming').getByRole('button', { name: /Next/ }).disabled).toBe(false);
    });

    it('moves to the next page and shows the remaining records', () => {
      setData({ inventory: manyPurchases(7) });
      renderPage();

      fireEvent.click(pager('Incoming').getByRole('button', { name: /Next/ }));

      expect(cardKeys('Incoming')).toEqual(['inventory-inv6', 'inventory-inv7']);
      expect(pager('Incoming').getByText('Page 2 of 2')).toBeTruthy();
      expect(pager('Incoming').getByRole('button', { name: /Next/ }).disabled).toBe(true);

      fireEvent.click(pager('Incoming').getByRole('button', { name: /Previous/ }));
      expect(cardKeys('Incoming')).toHaveLength(5);
      expect(pager('Incoming').getByText('Page 1 of 2')).toBeTruthy();
    });

    it('paginates each column independently', () => {
      setData({
        inventory: manyPurchases(6),
        sales: [saleRecord({ id: 'sale1' })],
      });
      renderPage();

      expect(pager('Incoming').getByText('Page 1 of 2')).toBeTruthy();
      expect(pager('On Hand').queryByText(/Page \d+ of \d+/)).toBeNull();
      expect(pager('Outbound').queryByText(/Page \d+ of \d+/)).toBeNull();
    });

    it('resets to page 1 when a status filter tile is applied or cleared', () => {
      setData({ inventory: manyPurchases(7) });
      renderPage();

      fireEvent.click(pager('Incoming').getByRole('button', { name: /Next/ }));
      expect(pager('Incoming').getByText('Page 2 of 2')).toBeTruthy();

      fireEvent.click(tile('Incoming', 'Purchased'));
      expect(cardKeys('Incoming')).toHaveLength(5);
      expect(pager('Incoming').getByText('Page 1 of 2')).toBeTruthy();

      fireEvent.click(pager('Incoming').getByRole('button', { name: /Next/ }));
      fireEvent.click(screen.getByRole('button', { name: 'Clear filter' }));
      expect(pager('Incoming').getByText('Page 1 of 2')).toBeTruthy();
    });
  });

  // ─── Correcting a tracking number on a card ────────────────────────────────
  // A card used to show no tracking number at all -- its presence was only
  // implied by the Check Tracking action. It is displayed now, and correctable in
  // place through the plain record PUT (no action endpoint, no backend change:
  // both routes exempt *replacing* an existing number from the add-tracking
  // status gate).
  describe('tracking number editing', () => {
    const TN = '1Z999AA10123456784';
    const NEXT = '390244304011';
    const CHECK = act('check_tracking', 'Check Tracking');

    const editButton = (title, key) => within(card(title, key)).queryByRole('button', { name: 'Edit tracking number' });
    const input = (title, key) => within(card(title, key)).getByLabelText('Tracking number');
    const applyEdit = (title, key) => within(card(title, key)).queryByRole('button', { name: 'Save tracking number' });
    const dismissEdit = (title, key) => within(card(title, key)).getByRole('button', { name: 'Cancel tracking number edit' });

    it('shows the tracking number with its carrier chip and an edit button', () => {
      setData({ inventory: [purchase({ receiving_status: 'INBOUND', tracking_number: TN, allowed_actions: [CHECK] })] });
      renderPage();

      const node = card('Incoming', 'inventory-inv1');
      expect(within(node).getByText(TN)).toBeTruthy();
      expect(within(node).getByText('UPS')).toBeTruthy();
      expect(editButton('Incoming', 'inventory-inv1')).toBeTruthy();
    });

    it('shows neither the number nor an edit button on a record without one', () => {
      setData({ inventory: [purchase({ receiving_status: 'PURCHASED', tracking_number: null })] });
      renderPage();

      // Putting a FIRST number on is still the add_tracking action's job.
      expect(editButton('Incoming', 'inventory-inv1')).toBeNull();
      expect(within(card('Incoming', 'inventory-inv1')).queryByLabelText('Tracking number')).toBeNull();
    });

    it('treats an empty-string tracking number as no number at all', () => {
      setData({ inventory: [purchase({ receiving_status: 'PURCHASED', tracking_number: '' })] });
      renderPage();
      expect(editButton('Incoming', 'inventory-inv1')).toBeNull();
    });

    it('writes nothing on the input change alone, only on the apply press', async () => {
      setData({ inventory: [purchase({ id: 'inv4', receiving_status: 'INBOUND', tracking_number: TN, allowed_actions: [CHECK] })] });
      renderPage();

      fireEvent.click(editButton('Incoming', 'inventory-inv4'));
      expect(input('Incoming', 'inventory-inv4').value).toBe(TN);
      fireEvent.change(input('Incoming', 'inventory-inv4'), { target: { value: ` ${NEXT} ` } });
      expect(mocks.apiFetch).not.toHaveBeenCalled();

      fireEvent.click(applyEdit('Incoming', 'inventory-inv4'));
      await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledOnce());
      const [path, options] = mocks.apiFetch.mock.calls[0];
      // The plain record endpoint, not /actions/:action.
      expect(path).toBe('/api/inventory/inv4');
      expect(options.method).toBe('PUT');
      expect(JSON.parse(options.body)).toEqual({ tracking_number: NEXT });
      await waitFor(() => expect(mocks.invalidate).toHaveBeenCalled());
      // The editor closes once the write lands.
      await waitFor(() => expect(editButton('Incoming', 'inventory-inv4')).toBeTruthy());
    });

    // A purchase with no tracking has a To-Do asking for it.
    it('refreshes the To-Do list after the edit lands, and not after a failed one', async () => {
      setData({ inventory: [purchase({ id: 'inv4', receiving_status: 'INBOUND', tracking_number: TN, allowed_actions: [CHECK] })] });
      mocks.apiFetch.mockResolvedValueOnce(new Response(JSON.stringify({ error: 'Nope' }), { status: 400 }));
      renderPage();
      fireEvent.click(editButton('Incoming', 'inventory-inv4'));
      fireEvent.change(input('Incoming', 'inventory-inv4'), { target: { value: NEXT } });
      fireEvent.click(applyEdit('Incoming', 'inventory-inv4'));
      await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledOnce());
      expect(mocks.todos).not.toHaveBeenCalled();

      fireEvent.click(applyEdit('Incoming', 'inventory-inv4'));
      await waitFor(() => expect(mocks.todos).toHaveBeenCalled());
    });

    it('edits a sale through the sales endpoint', async () => {
      setData({ sales: [saleRecord({ id: 'sale4', workflow_status: 'OUTBOUND', tracking_number: TN, allowed_actions: [CHECK] })] });
      renderPage();

      fireEvent.click(editButton('Outbound', 'sale-sale4'));
      fireEvent.change(input('Outbound', 'sale-sale4'), { target: { value: NEXT } });
      fireEvent.click(applyEdit('Outbound', 'sale-sale4'));

      await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledOnce());
      const [path, options] = mocks.apiFetch.mock.calls[0];
      expect(path).toBe('/api/sales/sale4');
      expect(JSON.parse(options.body)).toEqual({ tracking_number: NEXT });
    });

    it('refuses an emptied value — this corrects a number, it does not remove one', () => {
      setData({ inventory: [purchase({ receiving_status: 'INBOUND', tracking_number: TN, allowed_actions: [CHECK] })] });
      renderPage();

      fireEvent.click(editButton('Incoming', 'inventory-inv1'));
      expect(applyEdit('Incoming', 'inventory-inv1').disabled).toBe(false);

      fireEvent.change(input('Incoming', 'inventory-inv1'), { target: { value: '   ' } });
      expect(applyEdit('Incoming', 'inventory-inv1').disabled).toBe(true);
      fireEvent.click(applyEdit('Incoming', 'inventory-inv1'));
      expect(mocks.apiFetch).not.toHaveBeenCalled();
    });

    it('leaves the stored number untouched when the edit is dismissed', () => {
      setData({ inventory: [purchase({ receiving_status: 'INBOUND', tracking_number: TN, allowed_actions: [CHECK] })] });
      renderPage();

      fireEvent.click(editButton('Incoming', 'inventory-inv1'));
      fireEvent.change(input('Incoming', 'inventory-inv1'), { target: { value: NEXT } });
      fireEvent.click(dismissEdit('Incoming', 'inventory-inv1'));

      expect(mocks.apiFetch).not.toHaveBeenCalled();
      const node = card('Incoming', 'inventory-inv1');
      expect(within(node).getByText(TN)).toBeTruthy();
      expect(within(node).queryByText(NEXT)).toBeNull();
      // Re-opening starts from the stored number, not the abandoned draft.
      fireEvent.click(editButton('Incoming', 'inventory-inv1'));
      expect(input('Incoming', 'inventory-inv1').value).toBe(TN);
    });

    it('keeps the editor open with the typed value when the save fails', async () => {
      mocks.apiFetch.mockResolvedValue(new Response(JSON.stringify({ error: 'nope' }), { status: 400 }));
      setData({ inventory: [purchase({ receiving_status: 'INBOUND', tracking_number: TN, allowed_actions: [CHECK] })] });
      renderPage();

      fireEvent.click(editButton('Incoming', 'inventory-inv1'));
      fireEvent.change(input('Incoming', 'inventory-inv1'), { target: { value: NEXT } });
      fireEvent.click(applyEdit('Incoming', 'inventory-inv1'));

      await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledOnce());
      await waitFor(() => expect(input('Incoming', 'inventory-inv1').value).toBe(NEXT));
      expect(editButton('Incoming', 'inventory-inv1')).toBeNull();
    });

    // Out of scope on purpose: rewriting a number shared by several records means
    // updating every member at once, which needs backend support that does not
    // exist yet. A member reached inside an expanded group is just a normal card,
    // so it keeps its own edit -- that correctly takes that one record out of the
    // package.
    it('puts no edit control on a collapsed group, only on its expanded members', () => {
      setData({
        inventory: [
          purchase({ id: 'inv1', receiving_status: 'INBOUND', tracking_number: TN, allowed_actions: [CHECK] }),
          purchase({ id: 'inv2', receiving_status: 'INBOUND', tracking_number: TN, allowed_actions: [CHECK] }),
        ],
      });
      renderPage();

      const node = column('Incoming').querySelector(`[data-group="${TN}"]`);
      expect(node).toBeTruthy();
      expect(within(node).queryAllByRole('button', { name: 'Edit tracking number' })).toHaveLength(0);

      fireEvent.click(within(node).getAllByRole('button', { expanded: false })[0]);
      expect(editButton('Incoming', 'inventory-inv1')).toBeTruthy();
      expect(editButton('Incoming', 'inventory-inv2')).toBeTruthy();
    });
  });
});

// ─── What LA and Points4Days received ────────────────────────────────────────
describe('Statuses cash-out received checks', () => {
  const isoLocal = (y, m, d, h, min) => new Date(y, m, d, h, min).toISOString();

  it('shows when each cash-out was last checked and any error', () => {
    setData({ inventory: [purchase()] });
    mocks.received = { data: {
      connections: [
        { id: 'c1', name: 'Points4Days', provider: 'p4d', checked_at: isoLocal(2026, 11, 2, 14, 5), error: null },
        { id: 'c2', name: 'LA', provider: 'la', checked_at: null, error: 'Sign-in failed' },
      ],
      sales: {},
    } };
    renderPage();
    expect(screen.getByText('Points4Days received items: checked 2:05 PM')).toBeTruthy();
    expect(screen.getByText('LA received items: not checked yet')).toBeTruthy();
    expect(screen.getByText('Sign-in failed')).toBeTruthy();
  });

  it('shows "Received by Points4Days · Dec 2 · 2 of 2" on a linked sale card', () => {
    setData({ sales: [saleRecord({ workflow_status: 'DELIVERED_TO_PROVIDER' })] });
    mocks.received = { data: {
      connections: [{ id: 'c1', name: 'Points4Days', provider: 'p4d', checked_at: null, error: null }],
      sales: { sale1: { provider_name: 'Points4Days', received_on: isoLocal(2026, 11, 2, 12, 0), received_qty: 2, quantity: 2 } },
    } };
    renderPage();
    const line = document.querySelector('[data-record="sale-sale1"] [data-received-line]');
    expect(line.textContent).toBe('Received by Points4Days · Dec 2 · 2 of 2');
  });

  it('shows nothing when no cash-out is connected', () => {
    setData({ sales: [saleRecord()] });
    mocks.received = { data: { connections: [], sales: {} } };
    renderPage();
    expect(screen.queryByText(/received items/i)).toBeNull();
    expect(document.querySelector('[data-received-line]')).toBeNull();
  });
});

describe('Statuses card settings', () => {
  const fullPurchase = () => purchase({
    receiving_status: 'ON_HAND', is_listed: true, tracking_number: '1Z999AA10123456784',
    account: { id: 'acc1', name: 'Business Prime' }, purchase_date: '2026-11-03T00:00:00.000Z',
    unit_purchase_cost: 40, qty_purchased: 5, qty_on_hand: 5,
    receiving_status_changed_at: new Date(Date.now() - 3600_000).toISOString(),
  });
  const onHand = () => card('On Hand', 'inventory-inv1');

  it('shows everything it showed before by default, and no date or money', () => {
    setData({ inventory: [fullPurchase()] });
    renderPage();
    const el = onHand();
    expect(el.querySelector('[data-store-line]').textContent).toBe('Store · Business Prime');
    expect(el.querySelector('[data-status-label]')).not.toBeNull();
    expect(el.querySelector('[data-status-changed]')).not.toBeNull();
    expect(within(el).getByText('5 of 5 on hand')).toBeTruthy();
    expect(within(el).getByText('Listed')).toBeTruthy();
    expect(within(el).getByText('1Z999AA10123456784')).toBeTruthy();
    expect(el.querySelector('[data-card-date]')).toBeNull();
    expect(el.querySelector('[data-card-money]')).toBeNull();
    expect(within(el).queryByRole('button', { name: 'Show details' })).toBeNull();
  });

  it('hides each detail that is switched off', () => {
    mocks.cards = { storeLine: false, storeAccount: false, statusLabel: false, statusAge: false, qtyTags: false, listedTag: false, tracking: false, quickStatus: false };
    setData({ inventory: [fullPurchase()] });
    renderPage();
    const el = onHand();
    expect(el.querySelector('[data-store-line]')).toBeNull();
    expect(el.querySelector('[data-status-label]')).toBeNull();
    expect(el.querySelector('[data-status-changed]')).toBeNull();
    expect(within(el).queryByText('5 of 5 on hand')).toBeNull();
    expect(within(el).queryByText('Listed')).toBeNull();
    expect(within(el).queryByText('1Z999AA10123456784')).toBeNull();
    expect(within(el).queryByRole('combobox')).toBeNull();
    // The actions stay.
    expect(within(el).getByText('Widget')).toBeTruthy();
  });

  it('shows the account alone when the store is hidden but the account is on', () => {
    mocks.cards = { storeLine: false };
    setData({ inventory: [fullPurchase()] });
    renderPage();
    expect(onHand().querySelector('[data-store-line]').textContent).toBe('Business Prime');
  });

  it('keeps the Cancelled tag when quantity tags are off', () => {
    mocks.cards = { qtyTags: false, listedTag: false };
    setData({ inventory: [purchase({ cancelled_at: '2026-11-01T00:00:00.000Z' })] });
    renderPage();
    expect(within(card('Incoming', 'inventory-inv1')).getByText('Cancelled')).toBeTruthy();
  });

  it('shows the date and money when switched on', () => {
    mocks.cards = { date: true, money: true };
    setData({
      inventory: [fullPurchase()],
      sales: [saleRecord({ sale_date: '2026-11-20T00:00:00.000Z', unit_price: 150, quantity: 2 })],
    });
    renderPage();
    expect(onHand().querySelector('[data-card-date]').textContent).toBe('Bought Nov 3, 2026');
    expect(onHand().querySelector('[data-card-money]').textContent).toBe('Cost $200.00 ($40.00 each)');
    const sale = card('Outbound', 'sale-sale1');
    expect(sale.querySelector('[data-card-date]').textContent).toBe('Sold Nov 20, 2026');
    expect(sale.querySelector('[data-card-money]').textContent).toBe('Sold for $300.00 · payout $300.00');
  });

  it('hides the Received by line when switched off', () => {
    mocks.cards = { receivedLine: false };
    setData({ sales: [saleRecord({ workflow_status: 'DELIVERED_TO_PROVIDER' })] });
    mocks.received = { data: { connections: [], sales: { sale1: { provider_name: 'LA', received_on: null, received_qty: 1, quantity: 2 } } } };
    renderPage();
    expect(document.querySelector('[data-received-line]')).toBeNull();
  });

  it('hides the shared tracking number on a package card when tracking is off', () => {
    mocks.cards = { tracking: false };
    setData({ inventory: [
      purchase({ tracking_number: 'PKG1' }),
      purchase({ id: 'inv2', tracking_number: 'PKG1' }),
    ] });
    renderPage();
    expect(within(column('Incoming')).queryByText('PKG1')).toBeNull();
  });

  it('compact cards show the name and status, with the rest behind Show details', () => {
    mocks.cards = { compact: true };
    setData({ inventory: [fullPurchase()] });
    renderPage();
    const el = onHand();
    expect(el.querySelector('[data-status-label]')).not.toBeNull();
    expect(el.querySelector('[data-store-line]')).toBeNull();
    expect(within(el).queryByText('5 of 5 on hand')).toBeNull();
    fireEvent.click(within(el).getByRole('button', { name: 'Show details' }));
    expect(el.querySelector('[data-store-line]')).not.toBeNull();
    expect(within(el).getByText('5 of 5 on hand')).toBeTruthy();
    fireEvent.click(within(el).getByRole('button', { name: 'Hide details' }));
    expect(el.querySelector('[data-store-line]')).toBeNull();
  });

  it('opens Settings, saves a flipped switch, and resets to default', () => {
    mocks.cards = { money: true };
    setData({ inventory: [fullPurchase()] });
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: /Settings/ }));
    const dialog = screen.getByRole('dialog', { name: 'Statuses settings' });
    const tracking = within(dialog).getByRole('switch', { name: 'Tracking number' });
    expect(tracking.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(tracking);
    expect(mocks.saveSettings).toHaveBeenLastCalledWith(expect.objectContaining({
      cards: expect.objectContaining({ tracking: false, money: true }),
    }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reset to default' }));
    expect(mocks.saveSettings.mock.calls.at(-1)[0].cards.money).toBe(false);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('Change all on a package card', () => {
  const correct = act('correct_status', 'Correct Workflow Step', { requiresForm: true, secondary: true });

  it('groups the same tracking number typed differently into one card with a Change all control', () => {
    setData({
      sales: [
        saleRecord({ id: 's1', workflow_type: 'CASHOUT', workflow_status: 'OUTBOUND', tracking_number: '1Z999AA10123456784', allowed_actions: [correct] }),
        saleRecord({ id: 's2', workflow_type: 'CASHOUT', workflow_status: 'OUTBOUND', tracking_number: '1z999aa1 0123456784', allowed_actions: [correct] }),
      ],
    });
    renderPage();
    expect(column('Outbound').querySelectorAll('[data-group]')).toHaveLength(1);
    expect(inColumn('Outbound').getByRole('combobox', { name: 'Change all 2 with this tracking' })).toBeTruthy();
  });

  it('offers no Change all for a package without a tracking number', () => {
    setData({
      sales: [
        saleRecord({ id: 's1', sale_group_id: 'g1', workflow_status: 'AWAITING_SHIPMENT', allowed_actions: [correct] }),
        saleRecord({ id: 's2', sale_group_id: 'g1', workflow_status: 'AWAITING_SHIPMENT', allowed_actions: [correct] }),
      ],
    });
    renderPage();
    expect(inColumn('Outbound').queryByRole('combobox', { name: /Change all/ })).toBeNull();
  });
});
