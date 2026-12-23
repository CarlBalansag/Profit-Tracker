import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Automation from './Automation';

const mocks = vi.hoisted(() => ({ query: {}, calls: [], confirm: vi.fn(), revert: vi.fn(), name: vi.fn(), success: vi.fn(), error: vi.fn(), toConfirm: 0, lastRuns: { email: null, cashout: null, carrier: null } }));
vi.mock('../hooks/useApi', () => ({
  useActivity: (group, source, review) => { mocks.calls.push([group, source, review]); return mocks.query; },
  useAutomationReview: () => ({ data: { to_confirm: mocks.toConfirm, last_runs: mocks.lastRuns } }),
  useCashoutProviders: () => ({ data: [{ id: 'p4d', name: 'Points4Days' }] }),
  useAutomationReviewMutations: () => ({ confirm: { mutateAsync: mocks.confirm }, revert: { mutateAsync: mocks.revert }, name: { mutateAsync: mocks.name } }),
  useEmailAutomation: () => ({ data: { linkMatches: true, updateShipping: true, cashoutPayouts: true, returnReminders: true, createPurchases: false, cancellations: false } }),
  useEmailAccounts: () => ({ data: [{ id: 'a1', status: 'active', last_synced_at: new Date(Date.now() - 5 * 60000).toISOString() }] }),
}));
vi.mock('sonner', () => ({ toast: { success: mocks.success, error: mocks.error } }));

const now = new Date().toISOString();
const page = (entries) => ({ pages: [{ entries, next_before: null }] });
const setQuery = (over) => {
  mocks.query = { data: undefined, isLoading: false, isError: false, refetch: vi.fn(), hasNextPage: false, fetchNextPage: vi.fn(), ...over };
};
const show = () => render(<MemoryRouter><Automation /></MemoryRouter>);

const questRecord = {
  purchase: { id: 'inv1', product_name: 'Meta Quest 3S 128GB', category: 'Electronics', store: 'Best Buy', unit_purchase_cost: 249.99, qty_purchased: 1, sales_tax: 21.87, shipping_cost_inbound: 0, fees: 0, purchase_date: '2026-11-18T12:00:00Z', return_by_date: null, receiving_status: 'ON_HAND', order_number: 'BBY01-1', tracking_number: null },
  sale: { id: 's1', platform: 'Points4Days', unit_price: 270, quantity: 1, commission_fee: 0, sale_shipping: 0, sale_date: '2026-11-20T12:00:00Z', workflow_status: 'WAITING_FOR_PAYMENT', tracking_number: '1Z999', paid_at: null, paid_amount: null, payout_account: null, paid_reference: null, notes: null },
};
const p4dSource = { store: 'Points4Days', order_number: '218246', store_url: null,
  email: { subject: 'Enclosed is your RECEIPT - ID 218246', sent_at: now, kind: 'payout', url: 'https://mail.google.com/mail/#search/p4d' },
  emails: [{ subject: 'Enclosed is your RECEIPT - ID 218246', sent_at: now, kind: 'payout', url: 'https://mail.google.com/mail/#search/p4d' }] };

const receipt = { id: 'r1', kind: 'status', record_type: 'sale', record_id: 's1', source: 'email', undo_state: 'available', review_state: null, created_at: now,
  record: questRecord, email_source: p4dSource,
  detail: { action: 'receipt_received', from: 'SCANNED_IN', to: 'WAITING_FOR_PAYMENT', product_name: 'Meta Quest 3S 128GB', fields: {} } };
const paid = { id: 'p1', kind: 'change', record_type: 'sale', source: 'email', undo_state: 'available', review_state: null, created_at: now, detail: {
  action: 'edit', product_name: 'Samsung SSD 990 EVO Plus 1TB',
  rows: [{ model: 'sales', op: 'update', id: 's2', fields: { paid_amount: { before: null, after: '483' }, payout_account: { before: null, after: 'Points4Days check #77' }, workflow_status: { before: 'WAITING_FOR_PAYMENT', after: 'PAID' } } }],
} };
const details = { id: 'd1', kind: 'change', record_type: 'sale', record_id: 's1', source: 'email', undo_state: 'available', review_state: null, created_at: now, record: questRecord,
  detail: { action: 'edit', product_name: 'Meta Quest 3S 128GB', rows: [{ model: 'sales', op: 'update', id: 's1', fields: { tracking_number: { before: null, after: '1Z999' } } }] } };
const link = { id: 'l1', kind: 'event', record_type: 'email_link', source: 'email', undo_state: 'not_undoable', review_state: null, created_at: now,
  detail: { action: 'link', product_name: 'Macbook Neo', store: 'Apple', order_number: 'W1658026658', order_type: 'purchase', linked_to: 'purchase', count: 1 } };
const tracking = { id: 't1', kind: 'status', record_type: 'purchase', source: 'email', undo_state: 'available', review_state: null, created_at: now,
  detail: { action: 'add_tracking', from: 'PURCHASED', to: 'INBOUND', product_name: 'Macbook Neo', fields: { tracking_number: { before: null, after: '1ZR448W91314993158' } } } };
const sorted = { id: 'x1', kind: 'event', record_type: 'email_sort', record_id: 'o9', source: 'email', undo_state: 'not_undoable', review_state: null, created_at: now,
  detail: { action: 'personal', product_name: 'Amazon order 113-1', reason: 'Ships to SACRAMENTO, CA', total: '24.99', items: ['Pet Supplies'] } };

const carrierReason = { kind: 'carrier', carrier: 'UPS', tracking_number: '1Z999', carrier_status: 'Delivered', delivered_at: '2026-12-16T14:14:00' };
const carrierMove = { id: 'c1', kind: 'status', record_type: 'purchase', source: 'carrier', undo_state: 'available', review_state: null, created_at: now,
  detail: { action: 'mark_delivered', from: 'INBOUND', to: 'ON_HAND', product_name: 'Macbook Neo', fields: {}, reason: carrierReason } };
const carrierProblem = { id: 'c2', kind: 'event', record_type: 'purchase', source: 'carrier', undo_state: 'not_undoable', review_state: null, created_at: now,
  detail: { action: 'carrier_problem', product_name: 'Broken Box', reason: { kind: 'carrier', carrier: 'FedEx', tracking_number: '7777', carrier_status: 'Exception' } } };
const cashoutMove = { id: 'k1', kind: 'status', record_type: 'sale', source: 'cashout', undo_state: 'available', review_state: null, created_at: now,
  detail: { action: 'receipt_received', from: 'SCANNED_IN', to: 'WAITING_FOR_PAYMENT', product_name: 'Quest 3S', fields: {}, provider: 'p4d', received_line_ids: ['a', 'b'] } };
const recurring = { id: 'e1', kind: 'change', record_type: 'expense', source: 'recurring', undo_state: 'available', review_state: null, created_at: now,
  detail: { action: 'create', product_name: 'Netflix', rows: [], reason: { kind: 'recurring', recurring_id: 'r', name: 'Netflix', frequency: 'monthly', dates: ['2026-12-15'] } } };
const catalog = { id: 'g1', kind: 'change', record_type: 'card', source: 'catalog', undo_state: 'available', review_state: null, created_at: now,
  detail: { action: 'edit', product_name: 'Chase Freedom', rows: [], reason: { kind: 'catalog', card_name: 'Chase Freedom', catalog_card_id: 'x' } } };

beforeEach(() => { mocks.calls = []; mocks.toConfirm = 0; mocks.lastRuns = { email: null, cashout: null, carrier: null }; setQuery({ data: page([]) }); });
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('Automation page', () => {
  it('opens on To check, says in one line whether email is read, and explains itself when empty', () => {
    show();
    expect(mocks.calls.at(-1)).toEqual([undefined, 'auto', 'open']);
    expect(screen.getByRole('heading', { name: 'Automation' })).toBeInTheDocument();
    expect(screen.getByText('Email checked 5 min ago')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Email automation settings' })).toHaveAttribute('href', '/settings');
    expect(screen.getByRole('tab', { name: 'To check' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('Nothing to check')).toBeInTheDocument();
    // No layout switch or kind filter any more.
    expect(screen.queryByRole('tablist', { name: 'Layout' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: 'Done' }));
    expect(mocks.calls.at(-1)).toEqual([undefined, 'auto', 'done']);
    expect(screen.getByText('Nothing done yet')).toBeInTheDocument();
  });

  it('lists each change under its item, and checks off one or all', async () => {
    mocks.toConfirm = 4;
    mocks.confirm.mockResolvedValue({ confirmed: 1 });
    setQuery({ data: page([receipt, paid, link, tracking]) });
    show();
    expect(screen.getByRole('tab', { name: /To check/ })).toHaveTextContent('4');
    expect(screen.getByText('Meta Quest 3S 128GB')).toBeInTheDocument();
    expect(screen.getByText('Receipt received')).toBeInTheDocument();
    expect(screen.getByText(/Points4Days receipt 218246/)).toBeInTheDocument();
    expect(screen.getByText('Marked paid')).toBeInTheDocument();
    expect(screen.getByText('$483.00')).toBeInTheDocument();
    expect(screen.getByText('Added tracking')).toBeInTheDocument();
    expect(screen.getByText('Linked an Apple order to your purchase')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Looks right: Marked paid, Samsung SSD 990 EVO Plus 1TB' }));
    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledWith(['p1']));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument(); // the check mark doesn't open Details

    mocks.confirm.mockResolvedValue({ confirmed: 4 });
    fireEvent.click(screen.getByRole('button', { name: /All 4 look right/ }));
    await waitFor(() => expect(mocks.confirm).toHaveBeenLastCalledWith(['r1', 'p1', 'l1', 't1']));
    expect(mocks.success).toHaveBeenCalledWith("4 marked as looking right. They're in Done.");
  });

  it("says where the item is today, so an old step isn't read as its status now", () => {
    const record = { purchase: { ...questRecord.purchase, receiving_status: 'ON_HAND', sold_qty: 1, kept_qty: 2, cancelled: false }, sale: null };
    setQuery({ data: page([{ ...tracking, record, review_state: 'confirmed', review_via: 'replaced' }, receipt]) });
    show();
    expect(screen.getByText('Moved on since')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Revert: Added tracking/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Details: Added tracking/ }));
    expect(within(screen.getByRole('dialog')).getByText('On Hand, 1 of 2 sold')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    fireEvent.click(screen.getByRole('button', { name: /^Details: Receipt received/ }));
    expect(within(screen.getByRole('dialog')).getByText(/^Now:/)).toHaveTextContent('Now: Waiting for Payment');
  });

  it('Revert asks first and takes the change back; a set-aside order says it is business', async () => {
    mocks.revert.mockResolvedValue({ rejected: true });
    setQuery({ data: page([link, sorted]) });
    show();
    const ask = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValue(true);
    fireEvent.click(screen.getByRole('button', { name: /^Revert: Linked an Apple order/ }));
    expect(mocks.revert).not.toHaveBeenCalled();
    expect(ask.mock.calls[0][0]).toMatch(/Unlink this order/);
    fireEvent.click(screen.getByRole('button', { name: /^Revert: Linked an Apple order/ }));
    await waitFor(() => expect(mocks.revert).toHaveBeenCalledWith('l1'));
    expect(mocks.success).toHaveBeenCalledWith('Reverted.');

    fireEvent.click(screen.getByRole('button', { name: /^It's business: Set aside as personal/ }));
    await waitFor(() => expect(mocks.revert).toHaveBeenCalledWith('x1'));
    expect(mocks.success).toHaveBeenCalledWith('Brought back as business.');
    ask.mockRestore();
  });

  it('Details shows the whole record as a form: the changed section first and highlighted, the rest greyed out', async () => {
    mocks.confirm.mockResolvedValue({ confirmed: 1 });
    setQuery({ data: page([receipt, details]) });
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Details: Receipt received, Meta Quest 3S 128GB' }));
    const dialog = screen.getByRole('dialog', { name: 'Receipt received' });

    const from = within(dialog).getByRole('region', { name: 'From your email' });
    expect(from).toHaveTextContent('Points4Days 218246');
    expect(within(from).getByRole('link', { name: /Open email/ })).toHaveAttribute('href', 'https://mail.google.com/mail/#search/p4d');

    const sections = within(dialog).getAllByRole('region').filter((r) => r !== from);
    expect(sections.map((s) => s.getAttribute('aria-label'))).toEqual([
      'Shipping and payment, changed', 'Product information, not changed', 'Sale details, not changed', 'Notes, not changed',
    ]);
    expect(sections[0]).toHaveTextContent('Waiting for Payment');
    expect(sections[0]).toHaveTextContent('Was Scanned In');
    expect(sections[1]).toHaveClass('opacity-40');
    expect(sections[2]).toHaveTextContent('$270.00');

    fireEvent.click(within(dialog).getByRole('button', { name: /Looks right/ }));
    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledWith(['r1']));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Details: Filled in details, Meta Quest 3S 128GB' }));
    const filled = screen.getByRole('dialog', { name: 'Filled in details' });
    expect(within(filled).getByRole('region', { name: 'Shipping and payment, changed' })).toHaveTextContent('Was blank');
  });

  it('Details of a change with no purchase or sale behind it stays a short list', () => {
    setQuery({ data: page([sorted]) });
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Details: Set aside as personal, Amazon order 113-1' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('Ships to SACRAMENTO, CA')).toBeInTheDocument();
    expect(within(dialog).queryByRole('region', { name: /changed/ })).not.toBeInTheDocument();
  });

  it('offers names from past purchases for one made with no item name, and names it from Details too', async () => {
    mocks.name.mockResolvedValue({});
    const values = { product_name: 'GameStop order 1101', qty_purchased: 1, unit_purchase_cost: '25', sales_tax: '2.19', receiving_status: 'PURCHASED', order_number: '1101', purchase_date: '2026-04-16T15:00:00.000Z' };
    const made = { id: 'c1', kind: 'change', record_type: 'purchase', source: 'email', undo_state: 'available', review_state: null, created_at: now,
      detail: { action: 'create', product_name: 'GameStop order 1101', rows: [{ model: 'inventory', op: 'create', id: 'inv1', row: { values } }] },
      record: { purchase: { id: 'inv1', ...values, store: 'GameStop', category: null, shipping_cost_inbound: 0, fees: 0, return_by_date: null, tracking_number: null }, sale: null },
      purchase: { id: 'inv1', name: 'GameStop order 1101', placeholder: true, hints: [{ name: 'Topps Chrome Value', times: 3 }, { name: 'Pokemon ETB', times: 1 }] },
      email_source: { store: 'GameStop', order_number: '1101', store_url: null, email: null, emails: [] } };
    const named = { ...made, id: 'c2', purchase: { id: 'inv2', name: 'GameStop Pro', placeholder: false, hints: [] } };
    setQuery({ data: page([made, named]) });
    show();
    expect(screen.getByText(/You've bought these at GameStop for the same price/)).toBeInTheDocument();
    expect(screen.getByText('GameStop Pro')).toBeInTheDocument();
    expect(screen.getAllByText(/No item name in the email/)).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: /Use “Topps Chrome Value”/ }));
    await waitFor(() => expect(mocks.name).toHaveBeenCalledWith({ id: 'c1', name: 'Topps Chrome Value' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Details: Added a purchase, GameStop order 1101' }));
    const dialog = screen.getByRole('dialog');
    // A new purchase: every section is what the email wrote, none greyed out.
    expect(within(dialog).queryAllByRole('region', { name: /not changed/ })).toHaveLength(0);
    expect(within(dialog).getByRole('region', { name: 'Purchase details, changed' })).toHaveTextContent('$25.00');
    const form = within(dialog).getByRole('form', { name: 'Name this purchase' });
    fireEvent.change(within(form).getByLabelText('Name this purchase'), { target: { value: '  GameStop Pro membership ' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mocks.name).toHaveBeenLastCalledWith({ id: 'c1', name: 'GameStop Pro membership' }));
  });

  it('shows how done ones were confirmed, and still offers Revert on them until taken back or too old', async () => {
    mocks.revert.mockResolvedValue({ rejected: true });
    setQuery({ data: page([
      { ...paid, review_state: 'confirmed', review_via: 'all' },
      { ...details, review_state: 'confirmed', review_via: 'one' },
      { ...link, review_state: 'confirmed', review_via: 'link' },
      { ...receipt, review_state: 'confirmed', review_via: null, undo_state: 'expired' },
      { ...tracking, review_state: 'rejected', undo_state: 'undone', undone_at: now },
    ]) });
    show();
    fireEvent.click(screen.getByRole('tab', { name: 'Done' }));
    expect(screen.getByText('All look right')).toBeInTheDocument();
    expect(screen.getByText('You checked it')).toBeInTheDocument();
    expect(screen.getByText('You linked it')).toBeInTheDocument();
    expect(screen.getByText('Looks right')).toBeInTheDocument();
    expect(screen.getByText('Reverted')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Looks right:/ })).not.toBeInTheDocument();
    // Revert on the three still in reach; not on the too-old or undone ones.
    expect(screen.getAllByRole('button', { name: /^Revert:/ })).toHaveLength(3);
    expect(screen.queryByRole('button', { name: /^Revert: Added tracking/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Revert: Receipt received/ })).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /^Details:/ })).toHaveLength(5);

    const ask = vi.spyOn(window, 'confirm').mockReturnValue(true);
    fireEvent.click(screen.getByRole('button', { name: /^Revert: Marked paid/ }));
    await waitFor(() => expect(mocks.revert).toHaveBeenCalledWith('p1'));
    ask.mockRestore();
  });

  it('names a cash-out delivery, and a sync taking back its own On Hand', () => {
    const toProvider = { ...tracking, id: 'v1', record_type: 'sale', detail: { action: 'mark_delivered', from: 'OUTBOUND', to: 'DELIVERED_TO_PROVIDER', product_name: 'Apple Watch Series 11', fields: {} } };
    const tookBack = { ...tracking, id: 'v2', reverts_id: 'old', review_state: 'confirmed', review_via: 'repair', detail: { action: 'undo', product_name: 'Apple Watch Series 11', fields: {} } };
    setQuery({ data: page([toProvider, tookBack]) });
    show();
    expect(screen.getByText('Delivered to the cash-out')).toBeInTheDocument();
    expect(screen.getByText('Not On Hand: it went to a cash-out')).toBeInTheDocument();
    expect(screen.getByText('Fixed by a later sync')).toBeInTheDocument();
  });

  it('page title, intro and empty state say Automation', () => {
    show();
    expect(screen.getByRole('heading', { name: 'Automation' })).toBeInTheDocument();
    expect(screen.getByText('Changes ProfitTracker made on its own. Check that they look right, or revert them.')).toBeInTheDocument();
    expect(screen.getByText(/When ProfitTracker changes something on its own \(a delivery, an email, a cash-out, a recurring expense\)/)).toBeInTheDocument();
  });

  it('lists a carrier delivered entry with its reason', () => {
    setQuery({ data: page([carrierMove]) });
    show();
    expect(screen.getByText(/UPS says delivered Dec 16, 2:14 PM/)).toBeInTheDocument();
  });

  it('shows the cash-out site name and a reason for each other source', () => {
    setQuery({ data: page([cashoutMove, recurring, catalog]) });
    show();
    expect(screen.getByText(/Points4Days received items: all 5 checks passed/)).toBeInTheDocument();
    expect(screen.getByText(/Monthly recurring expense: Netflix/)).toBeInTheDocument();
    expect(screen.getByText(/The card list changed Chase Freedom/)).toBeInTheDocument();
  });

  it('Shipping chip asks for source=carrier, and each chip asks for its source', () => {
    show();
    const chips = screen.getByRole('group', { name: 'Source' });
    expect(within(chips).getAllByRole('button').map((b) => b.textContent)).toEqual(['All', 'Shipping', 'Email', 'Cash-outs', 'Expenses', 'Cards']);
    fireEvent.click(within(chips).getByRole('button', { name: 'Shipping' }));
    expect(mocks.calls.at(-1)).toEqual([undefined, 'carrier', 'open']);
    fireEvent.click(within(chips).getByRole('button', { name: 'Cards' }));
    expect(mocks.calls.at(-1)).toEqual([undefined, 'catalog', 'open']);
    fireEvent.click(within(chips).getByRole('button', { name: 'All' }));
    expect(mocks.calls.at(-1)).toEqual([undefined, 'auto', 'open']);
  });

  it('Revert asks first, then posts the entry id; a failed revert shows the API text', async () => {
    mocks.revert.mockResolvedValueOnce({ undone: true, entry: null }).mockRejectedValueOnce(new Error('This changed since, so it cannot be reverted.'));
    setQuery({ data: page([carrierMove]) });
    show();
    const ask = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValue(true);
    const button = () => screen.getByRole('button', { name: /^Revert: / });
    fireEvent.click(button());
    expect(mocks.revert).not.toHaveBeenCalled();
    expect(ask.mock.calls[0][0]).toBe('Put this back the way it was?');
    fireEvent.click(button());
    await waitFor(() => expect(mocks.revert).toHaveBeenCalledWith('c1'));
    expect(mocks.success).toHaveBeenCalledWith('Reverted.');
    fireEvent.click(button());
    await waitFor(() => expect(mocks.error).toHaveBeenCalledWith('This changed since, so it cannot be reverted.'));
    ask.mockRestore();
  });

  it('a carrier problem entry can be marked done but has no Revert button', () => {
    setQuery({ data: page([carrierProblem]) });
    show();
    expect(screen.getByText(/FedEx reports a problem/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Looks right:/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Revert:/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Details:/ }));
    expect(screen.queryByRole('button', { name: /Revert/ })).not.toBeInTheDocument();
  });

  it('status line shows each source that has run: email, carriers, cash-outs', () => {
    mocks.lastRuns = { email: null, cashout: new Date(Date.now() - 20 * 60000).toISOString(), carrier: new Date().toISOString() };
    show();
    expect(screen.getByText(/Email checked 5 min ago · Carriers checked today \d{1,2}:\d{2} [AP]M · Cash-outs checked 20 min ago/)).toBeInTheDocument();
  });

  it('Details gives the reason', () => {
    setQuery({ data: page([carrierMove]) });
    show();
    fireEvent.click(screen.getByRole('button', { name: /^Details:/ }));
    expect(within(screen.getByRole('dialog')).getByText('Why: UPS says delivered Dec 16, 2:14 PM')).toBeInTheDocument();
  });
});
