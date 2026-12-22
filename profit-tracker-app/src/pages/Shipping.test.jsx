import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toast } from 'sonner';
import Shipping from './Shipping';
import { TransactionDetailsContext } from '../context/TransactionDetailsContext';

const mocks = vi.hoisted(() => ({
  inventory: { data: [], isLoading: false },
  sales: { data: [], isLoading: false },
  apiFetch: vi.fn(),
  invalidate: vi.fn(),
  todos: vi.fn(),
}));

vi.mock('../hooks/useApi', () => ({
  useInventory: () => mocks.inventory,
  useSales: () => mocks.sales,
  // Amazon has two accounts; Best Buy has one.
  usePlatforms: () => ({ data: [{ id: 'v1', name: 'Store', accounts: [{ id: 'acc1' }, { id: 'acc2' }] }, { id: 'amz', name: 'Amazon', accounts: [{ id: 'a1' }, { id: 'a2' }] }, { id: 'bb', name: 'Best Buy', accounts: [{ id: 'b1' }] }] }),
  apiFetch: mocks.apiFetch,
  useInvalidate: () => ({ inventory: mocks.invalidate, sales: mocks.invalidate, dashboard: mocks.invalidate, todos: mocks.todos }),
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const UPS = '1Z999AA10123456784';

const purchase = (overrides = {}) => ({
  id: 'inv1', product_name: 'Widget', receiving_status: 'PURCHASED',
  purchase_date: '2026-09-01T12:00:00.000Z', qty_purchased: 2, qty_on_hand: 2,
  vendor: { name: 'Store' }, tracking_number: null, allowed_actions: [],
  ...overrides,
});

const saleRecord = (overrides = {}) => ({
  id: 'sale1', workflow_status: 'AWAITING_SHIPMENT', workflow_type: 'STANDARD_MARKETPLACE',
  sale_date: '2026-09-03T12:00:00.000Z', quantity: 1,
  inventory: { product_name: 'Widget' }, platform: { name: 'Market' },
  tracking_number: null, allowed_actions: [],
  ...overrides,
});

const setData = ({ inventory = [], sales = [], loading = false }) => {
  mocks.inventory = { data: inventory, isLoading: loading };
  mocks.sales = { data: sales, isLoading: loading };
};

const INBOUND = 'Inbound Shipping';
const OUTBOUND = 'Outbound Shipping';

// Each section is the card the section heading sits in, so every assertion is
// scoped to one section and a row showing up in the wrong one fails rather than
// passing by accident.
const section = (title) => screen.getByRole('heading', { name: title }).closest('.card');
const inSection = (title) => within(section(title));
// The sub-tab buttons carry their own row count in their accessible name.
const tab = (title, label) => inSection(title).getByRole('button', { name: label });
const tabCount = (title, label) => tab(title, label).textContent.replace(label, '').trim();
const TRACKED = /^Tracked/;
const NEEDS = /^Needs Tracking #/;
const openNeedsTab = (title) => fireEvent.click(tab(title, NEEDS));

beforeEach(() => {
  setData({});
  mocks.apiFetch.mockResolvedValue(new Response(JSON.stringify({ id: 'x' })));
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('Shipping page scoping', () => {
  it('shows a loading state while either resource is still fetching', () => {
    setData({ loading: true });
    render(<Shipping />);
    expect(screen.getByText('Loading…')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: INBOUND })).toBeNull();
  });

  it('renders both sections empty when there is nothing in a trackable window', () => {
    render(<Shipping />);
    expect(tabCount(INBOUND, TRACKED)).toBe('0');
    expect(tabCount(OUTBOUND, TRACKED)).toBe('0');
    expect(inSection(INBOUND).getByText('Nothing in transit right now.')).toBeTruthy();
    openNeedsTab(INBOUND);
    expect(inSection(INBOUND).getByText('Nothing is waiting on a tracking number.')).toBeTruthy();
  });
});

describe('Inbound Shipping', () => {
  it.each(['PRE_ORDER', 'PURCHASED'])('lists a %s purchase under Needs Tracking #', (receiving_status) => {
    setData({ inventory: [purchase({ receiving_status, product_name: 'Pre-shipment item' })] });
    render(<Shipping />);
    expect(tabCount(INBOUND, NEEDS)).toBe('1');
    expect(tabCount(INBOUND, TRACKED)).toBe('0');
    openNeedsTab(INBOUND);
    expect(inSection(INBOUND).getByText('Pre-shipment item')).toBeTruthy();
  });

  it('lists a shipped (INBOUND) purchase with no tracking number under Needs Tracking #, marked as shipped, with no tracking link', () => {
    setData({ inventory: [purchase({ receiving_status: 'INBOUND', tracking_number: null, product_name: 'Shipped, no number' })] });
    render(<Shipping />);
    expect(tabCount(INBOUND, NEEDS)).toBe('1');
    expect(tabCount(INBOUND, TRACKED)).toBe('0');
    openNeedsTab(INBOUND);
    const section = inSection(INBOUND);
    expect(section.getByText('Shipped, no number')).toBeTruthy();
    expect(section.getByText('Shipped. Add the tracking number when you have it.')).toBeTruthy();
    expect(section.queryByRole('link')).toBeNull();
  });

  it('lists an INBOUND purchase under Tracked', () => {
    setData({ inventory: [purchase({ receiving_status: 'INBOUND', tracking_number: UPS, product_name: 'In transit item' })] });
    render(<Shipping />);
    expect(tabCount(INBOUND, TRACKED)).toBe('1');
    expect(tabCount(INBOUND, NEEDS)).toBe('0');
    expect(inSection(INBOUND).getByText('In transit item')).toBeTruthy();
    expect(inSection(INBOUND).getByText(UPS)).toBeTruthy();
  });

  it('excludes an ON_HAND purchase, tracking number or not', () => {
    setData({
      inventory: [
        purchase({ id: 'inv1', receiving_status: 'ON_HAND', tracking_number: UPS, product_name: 'Received with tracking' }),
        purchase({ id: 'inv2', receiving_status: 'ON_HAND', product_name: 'Received without tracking' }),
      ],
    });
    render(<Shipping />);
    expect(tabCount(INBOUND, TRACKED)).toBe('0');
    expect(tabCount(INBOUND, NEEDS)).toBe('0');
    expect(inSection(INBOUND).queryByText('Received with tracking')).toBeNull();
    openNeedsTab(INBOUND);
    expect(inSection(INBOUND).queryByText('Received without tracking')).toBeNull();
  });

  // A purchase can sell out before ever being marked received -- recorded via
  // the Transactions page's inline sale edit, not this page. Its
  // receiving_status never leaves PRE_ORDER/PURCHASED/INBOUND, so without also
  // checking qty_on_hand this would sit in Inbound forever showing a stale
  // "needs tracking" row for stock that's already fully sold and whose own
  // sale is already further along (possibly already Completed) elsewhere.
  it('excludes a PURCHASED purchase that sold out before ever being received', () => {
    setData({
      inventory: [
        purchase({ id: 'inv1', receiving_status: 'PURCHASED', qty_on_hand: 0, product_name: 'Sold out before arrival' }),
      ],
      sales: [saleRecord({ id: 'sale1', workflow_status: 'PAID' })],
    });
    render(<Shipping />);
    expect(tabCount(INBOUND, TRACKED)).toBe('0');
    expect(tabCount(INBOUND, NEEDS)).toBe('0');
    openNeedsTab(INBOUND);
    expect(inSection(INBOUND).queryByText('Sold out before arrival')).toBeNull();
  });

  it('excludes a purchase with no stored receiving_status at all', () => {
    setData({
      inventory: [
        purchase({ id: 'inv1', receiving_status: null, product_name: 'Legacy untracked' }),
        purchase({ id: 'inv2', receiving_status: undefined, tracking_number: UPS, product_name: 'Legacy tracked' }),
      ],
    });
    render(<Shipping />);
    expect(tabCount(INBOUND, TRACKED)).toBe('0');
    expect(inSection(INBOUND).queryByText('Legacy tracked')).toBeNull();
    openNeedsTab(INBOUND);
    expect(tabCount(INBOUND, NEEDS)).toBe('0');
    expect(inSection(INBOUND).queryByText('Legacy untracked')).toBeNull();
  });

  it('keeps only the trackable window when every receiving status is present at once', () => {
    setData({
      inventory: [
        purchase({ id: 'a', receiving_status: 'PRE_ORDER', product_name: 'A pre-order' }),
        purchase({ id: 'b', receiving_status: 'PURCHASED', product_name: 'B purchased' }),
        purchase({ id: 'c', receiving_status: 'INBOUND', tracking_number: UPS, product_name: 'C inbound' }),
        purchase({ id: 'd', receiving_status: 'ON_HAND', product_name: 'D on hand' }),
        purchase({ id: 'e', receiving_status: null, product_name: 'E no status' }),
      ],
    });
    render(<Shipping />);
    expect(tabCount(INBOUND, TRACKED)).toBe('1');
    expect(tabCount(INBOUND, NEEDS)).toBe('2');
    expect(inSection(INBOUND).getByText('C inbound')).toBeTruthy();
    openNeedsTab(INBOUND);
    expect(inSection(INBOUND).getByText('A pre-order')).toBeTruthy();
    expect(inSection(INBOUND).getByText('B purchased')).toBeTruthy();
    expect(inSection(INBOUND).queryByText('D on hand')).toBeNull();
    expect(inSection(INBOUND).queryByText('E no status')).toBeNull();
  });
});

describe('Outbound Shipping', () => {
  it('lists an AWAITING_SHIPMENT sale under Needs Tracking #', () => {
    setData({ sales: [saleRecord({ inventory: { product_name: 'Waiting to ship' } })] });
    render(<Shipping />);
    expect(tabCount(OUTBOUND, NEEDS)).toBe('1');
    expect(tabCount(OUTBOUND, TRACKED)).toBe('0');
    openNeedsTab(OUTBOUND);
    expect(inSection(OUTBOUND).getByText('Waiting to ship')).toBeTruthy();
  });

  it('lists an OUTBOUND sale under Tracked', () => {
    setData({
      sales: [saleRecord({
        workflow_status: 'OUTBOUND', tracking_number: UPS, inventory: { product_name: 'Shipped to buyer' },
      })],
    });
    render(<Shipping />);
    expect(tabCount(OUTBOUND, TRACKED)).toBe('1');
    expect(tabCount(OUTBOUND, NEEDS)).toBe('0');
    expect(inSection(OUTBOUND).getByText('Shipped to buyer')).toBeTruthy();
    expect(inSection(OUTBOUND).getByText(UPS)).toBeTruthy();
  });

  // Paid/waiting sales are past shipping, a DIRECT_LOCAL handoff never ships at
  // all, and an exception status is off the forward path entirely.
  it.each([
    ['WAITING_FOR_PAYMENT', 'STANDARD_MARKETPLACE'],
    ['PAID', 'STANDARD_MARKETPLACE'],
    ['AWAITING_HANDOFF', 'DIRECT_LOCAL'],
    ['HANDED_OVER', 'DIRECT_LOCAL'],
    ['CANCELLED', 'STANDARD_MARKETPLACE'],
    ['RETURNED', 'STANDARD_MARKETPLACE'],
    ['DISPUTED', 'STANDARD_MARKETPLACE'],
  ])('excludes a %s sale', (workflow_status, workflow_type) => {
    setData({
      sales: [saleRecord({
        workflow_status, workflow_type, tracking_number: UPS, inventory: { product_name: 'Out of scope sale' },
      })],
    });
    render(<Shipping />);
    expect(tabCount(OUTBOUND, TRACKED)).toBe('0');
    expect(inSection(OUTBOUND).queryByText('Out of scope sale')).toBeNull();
    openNeedsTab(OUTBOUND);
    expect(tabCount(OUTBOUND, NEEDS)).toBe('0');
    expect(inSection(OUTBOUND).queryByText('Out of scope sale')).toBeNull();
  });

  it('excludes a sale with no stored workflow_status at all', () => {
    setData({
      sales: [
        saleRecord({ id: 'sale1', workflow_status: null, inventory: { product_name: 'Legacy sale untracked' } }),
        saleRecord({ id: 'sale2', workflow_status: undefined, tracking_number: UPS, inventory: { product_name: 'Legacy sale tracked' } }),
      ],
    });
    render(<Shipping />);
    expect(tabCount(OUTBOUND, TRACKED)).toBe('0');
    expect(inSection(OUTBOUND).queryByText('Legacy sale tracked')).toBeNull();
    openNeedsTab(OUTBOUND);
    expect(tabCount(OUTBOUND, NEEDS)).toBe('0');
    expect(inSection(OUTBOUND).queryByText('Legacy sale untracked')).toBeNull();
  });
});

describe('the two sections stay independent', () => {
  it('scopes each record to its own section', () => {
    setData({
      inventory: [purchase({ receiving_status: 'PURCHASED', product_name: 'Inbound only' })],
      sales: [saleRecord({ workflow_status: 'OUTBOUND', tracking_number: UPS, inventory: { product_name: 'Outbound only' } })],
    });
    render(<Shipping />);
    expect(tabCount(INBOUND, NEEDS)).toBe('1');
    expect(tabCount(OUTBOUND, TRACKED)).toBe('1');
    expect(inSection(OUTBOUND).getByText('Outbound only')).toBeTruthy();
    expect(inSection(OUTBOUND).queryByText('Inbound only')).toBeNull();
    openNeedsTab(INBOUND);
    expect(inSection(INBOUND).getByText('Inbound only')).toBeTruthy();
    expect(inSection(INBOUND).queryByText('Outbound only')).toBeNull();
  });

  it('still saves a tracking number from the Needs Tracking # tab', async () => {
    setData({ inventory: [purchase({ id: 'inv9', receiving_status: 'PURCHASED' })] });
    render(<Shipping />);
    openNeedsTab(INBOUND);
    fireEvent.change(inSection(INBOUND).getByPlaceholderText('Enter tracking number…'), { target: { value: ` ${UPS} ` } });
    fireEvent.click(inSection(INBOUND).getByRole('button', { name: /Save/ }));
    expect(mocks.apiFetch).toHaveBeenCalledWith('/api/inventory/inv9', expect.objectContaining({
      method: 'PUT',
      body: JSON.stringify({ tracking_number: UPS }),
    }));
  });
});

// A wrong tracking number used to be permanent on this page: the "Needs Tracking #"
// row that could enter one disappears the moment a number exists. The Tracked row
// now edits it in place through the very same PUT.
describe('correcting a tracking number on a Tracked row', () => {
  const FEDEX = '390244304011';
  const editButton = (title) => inSection(title).queryByRole('button', { name: 'Edit tracking number' });
  const input = (title) => inSection(title).getByLabelText('Tracking number');
  const saveButton = (title) => inSection(title).getByRole('button', { name: /Save/ });
  const cancelButton = (title) => inSection(title).getByRole('button', { name: 'Cancel' });

  const trackedPurchase = (overrides = {}) =>
    purchase({ receiving_status: 'INBOUND', tracking_number: UPS, ...overrides });

  it('offers the edit button on a tracked row and nothing to edit before a number exists', () => {
    setData({ inventory: [trackedPurchase()] });
    render(<Shipping />);
    expect(editButton(INBOUND)).toBeTruthy();

    // The untracked row has no number yet -- adding a first one is still the
    // Needs Tracking # tab's own input, not an edit affordance.
    openNeedsTab(INBOUND);
    expect(editButton(INBOUND)).toBeNull();
  });

  it('reveals an input pre-filled with the current number, replacing the read-only display', () => {
    setData({ inventory: [trackedPurchase()] });
    render(<Shipping />);
    expect(inSection(INBOUND).getByText(UPS)).toBeTruthy();

    fireEvent.click(editButton(INBOUND));
    expect(input(INBOUND).value).toBe(UPS);
    // The read-only number (and its copy chip) give way to the editor.
    expect(inSection(INBOUND).queryByText(UPS)).toBeNull();
    expect(editButton(INBOUND)).toBeNull();
    expect(mocks.apiFetch).not.toHaveBeenCalled();
  });

  it('refuses to save an emptied value — this corrects a number, it does not remove one', () => {
    setData({ inventory: [trackedPurchase()] });
    render(<Shipping />);
    fireEvent.click(editButton(INBOUND));

    expect(saveButton(INBOUND).disabled).toBe(false);
    fireEvent.change(input(INBOUND), { target: { value: '' } });
    expect(saveButton(INBOUND).disabled).toBe(true);
    fireEvent.change(input(INBOUND), { target: { value: '   ' } });
    expect(saveButton(INBOUND).disabled).toBe(true);

    fireEvent.click(saveButton(INBOUND));
    expect(mocks.apiFetch).not.toHaveBeenCalled();
  });

  it('PUTs the corrected number, refreshes the cache and confirms, then closes the editor', async () => {
    setData({ inventory: [trackedPurchase({ id: 'inv7' })] });
    render(<Shipping />);

    fireEvent.click(editButton(INBOUND));
    fireEvent.change(input(INBOUND), { target: { value: ` ${FEDEX} ` } });
    fireEvent.click(saveButton(INBOUND));

    // The same plain record endpoint the Needs Tracking # row already uses --
    // no new action or endpoint is involved in an edit.
    await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledWith('/api/inventory/inv7', expect.objectContaining({
      method: 'PUT',
      body: JSON.stringify({ tracking_number: FEDEX }),
    })));
    await waitFor(() => expect(mocks.invalidate).toHaveBeenCalled());
    expect(toast.success).toHaveBeenCalledWith('Tracking number saved');
    await waitFor(() => expect(inSection(INBOUND).queryByLabelText('Tracking number')).toBeNull());
    expect(editButton(INBOUND)).toBeTruthy();
  });

  // A purchase with no tracking has a To-Do asking for it, so the list and its
  // badges ask again once a number is saved.
  it('refreshes the To-Do list after the save lands', async () => {
    setData({ inventory: [trackedPurchase({ id: 'inv7' })] });
    render(<Shipping />);
    fireEvent.click(editButton(INBOUND));
    fireEvent.change(input(INBOUND), { target: { value: FEDEX } });
    fireEvent.click(saveButton(INBOUND));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Tracking number saved'));
    expect(mocks.todos).toHaveBeenCalled();
  });

  // A carrier check can move the record to Delivered, which finishes To-Dos.
  it('refreshes the To-Do list after a Check Status', async () => {
    setData({ inventory: [trackedPurchase({ id: 'inv7' })] });
    mocks.apiFetch.mockResolvedValue(new Response(JSON.stringify({ id: 'inv7' })));
    render(<Shipping />);
    fireEvent.click(inSection(INBOUND).getByRole('button', { name: 'Check Status' }));
    await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledWith('/api/inventory/inv7/track', expect.objectContaining({ method: 'POST' })));
    await waitFor(() => expect(mocks.todos).toHaveBeenCalled());
  });

  it('edits an outbound sale through the sales endpoint', async () => {
    setData({ sales: [saleRecord({ id: 'sale7', workflow_status: 'OUTBOUND', tracking_number: UPS })] });
    render(<Shipping />);

    fireEvent.click(editButton(OUTBOUND));
    fireEvent.change(input(OUTBOUND), { target: { value: FEDEX } });
    fireEvent.click(saveButton(OUTBOUND));

    await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledWith('/api/sales/sale7', expect.objectContaining({
      method: 'PUT',
      body: JSON.stringify({ tracking_number: FEDEX }),
    })));
  });

  it('discards the edit on Cancel, leaving the stored number untouched', () => {
    setData({ inventory: [trackedPurchase()] });
    render(<Shipping />);

    fireEvent.click(editButton(INBOUND));
    fireEvent.change(input(INBOUND), { target: { value: FEDEX } });
    fireEvent.click(cancelButton(INBOUND));

    expect(mocks.apiFetch).not.toHaveBeenCalled();
    expect(inSection(INBOUND).getByText(UPS)).toBeTruthy();
    expect(inSection(INBOUND).queryByText(FEDEX)).toBeNull();
    // Re-opening starts from the stored number again, not the abandoned draft.
    fireEvent.click(editButton(INBOUND));
    expect(input(INBOUND).value).toBe(UPS);
  });

  it('keeps the editor open with the typed value when the save fails', async () => {
    mocks.apiFetch.mockResolvedValue(new Response('{}', { status: 400 }));
    setData({ inventory: [trackedPurchase()] });
    render(<Shipping />);

    fireEvent.click(editButton(INBOUND));
    fireEvent.change(input(INBOUND), { target: { value: FEDEX } });
    fireEvent.click(saveButton(INBOUND));

    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(input(INBOUND).value).toBe(FEDEX);
  });

  // Out of scope on purpose: rewriting a number shared by several records means
  // updating every member of the package at once, which needs backend support
  // that does not exist yet. One assertion is enough.
  it('puts no edit button on a collapsed group\'s own header', () => {
    setData({
      inventory: [
        trackedPurchase({ id: 'inv1' }),
        trackedPurchase({ id: 'inv2' }),
      ],
    });
    render(<Shipping />);
    expect(tabCount(INBOUND, TRACKED)).toBe('2');
    expect(inSection(INBOUND).queryAllByRole('button', { name: 'Edit tracking number' })).toHaveLength(0);
  });

  // Expanding the group is a different story: each member is a full TrackedRow,
  // so correcting one item's own number is an ordinary single-record edit --
  // same PUT, same behaviour as a standalone tracked row.
  it('offers a working edit button on each member once the group is expanded', async () => {
    setData({
      inventory: [
        trackedPurchase({ id: 'inv1', product_name: 'First' }),
        trackedPurchase({ id: 'inv2', product_name: 'Second' }),
      ],
    });
    render(<Shipping />);

    // Still none while collapsed.
    expect(inSection(INBOUND).queryAllByRole('button', { name: 'Edit tracking number' })).toHaveLength(0);

    fireEvent.click(inSection(INBOUND).getByText('2 items'));
    const edits = inSection(INBOUND).queryAllByRole('button', { name: 'Edit tracking number' });
    expect(edits).toHaveLength(2);

    fireEvent.click(edits[1]);
    fireEvent.change(inSection(INBOUND).getByLabelText('Tracking number'), { target: { value: FEDEX } });
    fireEvent.click(inSection(INBOUND).getByRole('button', { name: /Save/ }));

    await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledWith('/api/inventory/inv2', expect.objectContaining({
      method: 'PUT',
      body: JSON.stringify({ tracking_number: FEDEX }),
    })));
  });
});

// Outbound rows say which store account the item was bought on, and where the
// package is going in its own Sent to column.
describe('Outbound store account and Sent to', () => {
  const shipped = (overrides = {}) => saleRecord({ workflow_status: 'OUTBOUND', tracking_number: UPS, ...overrides });
  const header = (name) => inSection(OUTBOUND).queryByRole('columnheader', { name });

  it('shows the store account by the item and the platform under Sent to', () => {
    setData({ sales: [shipped({
      inventory: { product_name: 'Echo Dot', vendor_id: 'amz', vendor: { id: 'amz', name: 'Amazon' }, account: { name: 'CBAmazon' } },
      platform: { name: 'EB' },
    })] });
    render(<Shipping />);
    expect(header('Sent to')).toBeTruthy();
    expect(inSection(OUTBOUND).getByText('from Amazon · CBAmazon')).toBeTruthy();
    const row = inSection(OUTBOUND).getByText('Echo Dot').closest('tr');
    const cells = within(row).getAllByRole('cell');
    // Item, Tracking #, Sent to, Status, Actions.
    expect(cells).toHaveLength(5);
    expect(cells[2].textContent).toContain('EB');
    // The Inbound section has no Sent to column.
    expect(inSection(INBOUND).queryByRole('columnheader', { name: 'Sent to' })).toBeNull();
  });

  it('hides the account for a store with one account, and shows it on an inbound purchase from a store with several', () => {
    setData({
      inventory: [{ ...purchase({ id: 'in1', product_name: 'Inbound echo', tracking_number: UPS }), vendor_id: 'amz', vendor: { id: 'amz', name: 'Amazon' }, account: { name: 'CBAmazon' } }],
      sales: [shipped({ inventory: { product_name: 'Best Buy item', vendor_id: 'bb', vendor: { id: 'bb', name: 'Best Buy' }, account: { name: 'Main' } } })],
    });
    render(<Shipping />);
    expect(section(OUTBOUND).querySelector('[data-store-account]')).toBeNull();
    expect(section(INBOUND).querySelector('[data-store-account]').textContent).toBe(' · CBAmazon');
  });

  it('names the buyer for a sale with no platform, and leaves Sent to blank when neither is known', () => {
    setData({ sales: [
      shipped({ id: 's1', tracking_number: '1Z999AA10123456701', platform: null, buyer: { name: 'Jamie' }, inventory: { product_name: 'Local sale' } }),
      shipped({ id: 's2', tracking_number: '1Z999AA10123456702', platform: null, buyer: null, inventory: { product_name: 'Nowhere sale' } }),
    ] });
    render(<Shipping />);
    const cellsOf = (name) => within(inSection(OUTBOUND).getByText(name).closest('tr')).getAllByRole('cell');
    expect(cellsOf('Local sale')[2].textContent).toContain('Jamie');
    expect(cellsOf('Nowhere sale')[2].textContent).toBe('Sent to');
    expect(inSection(OUTBOUND).queryByText('—')).toBeNull();
  });

  it('shows no account line when the purchase had none, and the account on the Needs Tracking # tab too', () => {
    setData({ sales: [
      shipped({ inventory: { product_name: 'Plain item', vendor: { name: 'Store' } } }),
      saleRecord({ id: 'w1', inventory: { product_name: 'Waiting item', vendor_id: 'amz', vendor: { id: 'amz', name: 'Amazon' }, account: { name: 'Second' } } }),
    ] });
    render(<Shipping />);
    expect(section(OUTBOUND).querySelector('[data-store-account]')).toBeNull();
    openNeedsTab(OUTBOUND);
    expect(inSection(OUTBOUND).getByText('from Amazon · Second')).toBeTruthy();
  });

  it('a package shared by several sales lists every place it goes', () => {
    setData({ sales: [
      shipped({ id: 's1', inventory: { product_name: 'A' }, platform: { name: 'EB' } }),
      shipped({ id: 's2', inventory: { product_name: 'B' }, platform: { name: 'eBay' } }),
    ] });
    render(<Shipping />);
    const row = inSection(OUTBOUND).getByText('2 items').closest('tr');
    expect(within(row).getAllByRole('cell')[2].textContent).toContain('EB, eBay');
  });
});

// A sale in several boxes: each box beyond the first has its own Check Status.
describe('checking each extra box', () => {
  const boxed = (overrides = {}) => saleRecord({
    workflow_status: 'OUTBOUND', tracking_number: '551202675442',
    extra_tracking_numbers: ['TBA337081833547'], extra_tracking_info: null, ...overrides,
  });

  it('checks just that box through the sale track route and refreshes the sales', async () => {
    setData({ sales: [boxed()] });
    mocks.apiFetch.mockResolvedValue(new Response(JSON.stringify({ id: 'sale1', rate_limit: { remaining: 9, resetAt: new Date(Date.now() + 3600e3).toISOString() } })));
    render(<Shipping />);
    expect(inSection(OUTBOUND).getByText('· Not checked yet')).toBeTruthy();
    fireEvent.click(inSection(OUTBOUND).getByRole('button', { name: 'Check status of box 2' }));
    await waitFor(() => expect(mocks.invalidate).toHaveBeenCalled());
    expect(mocks.apiFetch).toHaveBeenCalledWith('/api/sales/sale1/track', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ box: 'TBA337081833547' }),
    }));
  });

  it('shows the last result of each box, including why a carrier cannot be checked', () => {
    setData({ sales: [boxed({
      extra_tracking_numbers: ['TBA337081833547', '1Z999AA10123456785'],
      extra_tracking_info: {
        TBA337081833547: { trackable: false, reason: 'not_configured' },
        '1Z999AA10123456785': { trackable: true, status: 'In Transit' },
      },
    })] });
    render(<Shipping />);
    expect(inSection(OUTBOUND).getByText('· Carrier API not set up')).toBeTruthy();
    expect(inSection(OUTBOUND).getByText('· In Transit')).toBeTruthy();
    expect(inSection(OUTBOUND).queryByText('· Not checked yet')).toBeNull();
    expect(inSection(OUTBOUND).getAllByRole('button', { name: /^Check status of box/ })).toHaveLength(2);
  });

  it('turns every check off once the hourly limit is hit', async () => {
    setData({ sales: [boxed()] });
    mocks.apiFetch.mockResolvedValue(new Response(JSON.stringify({ error: 'Too many tracking checks.', retryAfterSeconds: 600 }), { status: 429 }));
    render(<Shipping />);
    fireEvent.click(inSection(OUTBOUND).getByRole('button', { name: 'Check status of box 2' }));
    await waitFor(() => expect(inSection(OUTBOUND).getByRole('button', { name: 'Check status of box 2' }).disabled).toBe(true));
    expect(toast.error).toHaveBeenCalled();
    expect(inSection(OUTBOUND).getByRole('button', { name: /Check Status/ }).disabled).toBe(true);
  });
});

describe('a box that changes carrier', () => {
  it('shows where it is now: the USPS status once USPS has it', () => {
    setData({ sales: [saleRecord({
      workflow_status: 'OUTBOUND', tracking_number: '387200000148', tracking_info: { carrier: 'FedEx', trackable: true, status: 'In Transit' },
      handoff_tracking_numbers: ['9261290100000000000018'],
      extra_tracking_info: { '9261290100000000000018': { carrier: 'USPS', trackable: true, status: 'Out for Delivery' } },
    })] });
    render(<Shipping />);
    expect(inSection(OUTBOUND).getByText('Out for Delivery')).toBeTruthy();
    expect(inSection(OUTBOUND).getByText('FedEx · Handed to USPS')).toBeTruthy();
    expect(inSection(OUTBOUND).queryByText('In Transit')).toBeNull();
  });
});

describe('Shipping item names', () => {
  it('open the purchase or sale tapped, and the row\x27s Save still saves', async () => {
    setData({
      inventory: [purchase({ id: 'inv1', product_name: 'Inbound Widget' })],
      sales: [saleRecord({ id: 'sale1', inventory_id: 'inv9', inventory: { id: 'inv9', product_name: 'Sold Widget' } })],
    });
    const open = vi.fn();
    render(<TransactionDetailsContext.Provider value={open}><Shipping /></TransactionDetailsContext.Provider>);

    openNeedsTab(INBOUND);
    fireEvent.click(inSection(INBOUND).getByRole('button', { name: 'Inbound Widget' }));
    expect(open).toHaveBeenLastCalledWith({ inventoryId: 'inv1', saleId: null });

    openNeedsTab(OUTBOUND);
    fireEvent.click(inSection(OUTBOUND).getByRole('button', { name: 'Sold Widget' }));
    expect(open).toHaveBeenLastCalledWith({ inventoryId: 'inv9', saleId: 'sale1' });
    expect(open).toHaveBeenCalledTimes(2);

    const outbound = inSection(OUTBOUND);
    fireEvent.change(outbound.getByRole('textbox'), { target: { value: UPS } });
    fireEvent.click(outbound.getByRole('button', { name: /save/i }));
    await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalled());
    expect(open).toHaveBeenCalledTimes(2);
  });
});

describe('changing the status of a whole package', () => {
  const correct = { action: 'correct_status', label: 'Correct Workflow Step', requiresForm: true, destructive: false, secondary: true };
  const shipped = (overrides) => saleRecord({
    workflow_type: 'CASHOUT', workflow_status: 'OUTBOUND', allowed_actions: [correct], ...overrides,
  });

  it('groups the same number typed differently and offers one Change all for the package', async () => {
    mocks.apiFetch.mockResolvedValue(new Response(JSON.stringify({ changed: ['s1', 's2'], skipped: [], activity_id: 'a1' })));
    setData({ sales: [shipped({ id: 's1', tracking_number: UPS }), shipped({ id: 's2', tracking_number: ` ${UPS.toLowerCase()} ` })] });
    render(<Shipping />);
    expect(tabCount(OUTBOUND, TRACKED)).toBe('2');
    const select = inSection(OUTBOUND).getByRole('combobox', { name: 'Change all 2 with this tracking' });
    fireEvent.change(select, { target: { value: 'DELIVERED_TO_PROVIDER' } });
    fireEvent.click(inSection(OUTBOUND).getByRole('button', { name: 'Change all to Delivered to Provider' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /Change 2/ }));
    await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledWith('/api/sales/tracking-status', expect.any(Object)));
    expect(JSON.parse(mocks.apiFetch.mock.calls[0][1].body).ids).toEqual(['s1', 's2']);
  });

  it('keeps a status dropdown on each item once the package is opened', () => {
    setData({ sales: [shipped({ id: 's1', tracking_number: UPS }), shipped({ id: 's2', tracking_number: UPS })] });
    render(<Shipping />);
    expect(inSection(OUTBOUND).queryAllByRole('combobox', { name: 'Change sale status' })).toHaveLength(0);
    fireEvent.click(inSection(OUTBOUND).getByRole('button', { name: /Show entries/ }));
    expect(inSection(OUTBOUND).getAllByRole('combobox', { name: 'Change sale status' })).toHaveLength(2);
  });
});
