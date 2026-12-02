// Add Transaction opened from a New Amazon Purchase To-Do: filled in from the
// order email, each filled field marked, and the mark leaves when it's edited.
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import AddTransaction from './AddTransaction';

const mocks = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock('../hooks/useApi', () => ({
  apiFetch: mocks.apiFetch,
  usePlatforms: () => ({ data: [
    { id: 'amz', name: 'Amazon', type: 'Vendor', accounts: [{ id: 'a1', name: 'Main Amazon', email: 'a@example.com' }] },
    { id: 'bb', name: 'Best Buy', type: 'Vendor' },
    { id: 'g-la', name: 'EarnFromBuying', type: 'Cashout', tax_exempt_place: true },
  ] }),
  usePaymentMethods: () => ({ data: [] }),
  useBuyers: () => ({ data: [] }),
  useProductNames: () => ({ data: [] }),
  useRecentTransaction: () => ({ data: null }),
  useProductNote: () => ({ data: null }),
  useProductNoteMutations: () => ({ upsert: { mutate: vi.fn() }, remove: { mutate: vi.fn() } }),
  useInvalidate: () => ({ all: vi.fn() }),
}));

const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
const named = (name) => document.querySelector(`input[name="${name}"]`);
const qtyInput = () => screen.getByRole('button', { name: 'More (quantity)' }).parentElement.querySelector('input');
const marks = () => screen.queryAllByRole('img', { name: 'From email' });
const PREFILL = { order_id: 'o1', order_number: '111-1234567-1234567', purchase_date: '2026-11-28', vendor_id: 'amz', account_id: 'a1', qty: 10, total: '349.90', ship: 'Nick - SACRAMENTO, CA', cashout_connection_id: null };
const open = (emailPrefill) => render(
  <MemoryRouter initialEntries={[{ pathname: '/add-transaction', state: emailPrefill ? { emailPrefill } : undefined }]}>
    <AddTransaction />
  </MemoryRouter>,
);

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  mocks.apiFetch.mockImplementation((url) => Promise.resolve(json(url === '/api/email/accounts' ? [{ id: 'e1', status: 'active' }] : {})));
});
afterEach(cleanup);

describe('AddTransaction opened from an email order', () => {
  it('fills the fields, shows the email total, and marks each filled field', async () => {
    open(PREFILL);
    expect(named('order_number')).toHaveValue('111-1234567-1234567');
    expect(named('purchase_date')).toHaveValue('2026-11-28');
    expect(document.querySelector('select[name="vendor_id"]')).toHaveValue('amz');
    expect(document.querySelector('select[name="account_id"]')).toHaveValue('a1');
    expect(qtyInput()).toHaveValue(10);
    expect(screen.getByText('Email total: $349.90 for 10')).toBeInTheDocument();
    expect(marks()).toHaveLength(5);
    expect(screen.getAllByText('From email')).toHaveLength(5);
  });

  it('an order for a cash-out opens already sold to it: same day, no shipping or fees on the sale', () => {
    open({ ...PREFILL, cashout_name: 'LA', cashout_platform_id: 'g-la' });
    expect(screen.getByRole('switch', { name: /Has this item been sold/ })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByDisplayValue('EarnFromBuying')).toBeInTheDocument();
    expect(named('sale_date')).toHaveValue('2026-11-28');
    expect(named('sale_shipping')).toHaveValue(0);
    expect(named('commission_fee')).toHaveValue(0);
    // Sold all 10, and each sale field it filled is marked From email (5 purchase + 5 sale).
    expect(screen.getByRole('button', { name: 'More (quantity sold)' }).parentElement.querySelector('input')).toHaveValue(10);
    expect(marks()).toHaveLength(10);
    // EarnFromBuying is a Tax Exempt place: the sale is ticked exempt, not taxable.
    expect(screen.getByRole('checkbox', { name: /Customer Tax Exempt/ })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: /Taxable Sale/ })).not.toBeChecked();
    // Editing a sale field drops its mark.
    fireEvent.change(named('sale_shipping'), { target: { name: 'sale_shipping', value: '5' } });
    expect(marks()).toHaveLength(9);
  });

  it('an order not for a cash-out leaves the sale off', () => {
    open(PREFILL);
    expect(screen.getByRole('switch', { name: /Has this item been sold/ })).toHaveAttribute('aria-checked', 'false');
  });

  it('marks only what the email gave: no account, no mark for it', () => {
    open({ ...PREFILL, account_id: null });
    expect(marks()).toHaveLength(4);
  });

  it('editing a field removes its mark and leaves the others', () => {
    open(PREFILL);
    fireEvent.change(named('order_number'), { target: { name: 'order_number', value: '111-7654321-7654321' } });
    expect(marks()).toHaveLength(4);
    fireEvent.change(named('purchase_date'), { target: { name: 'purchase_date', value: '2026-11-27' } });
    expect(marks()).toHaveLength(3);
    fireEvent.click(screen.getByRole('button', { name: 'More (quantity)' }));
    expect(marks()).toHaveLength(2);
    // A new store clears the store mark and the account mark with it.
    fireEvent.change(document.querySelector('select[name="vendor_id"]'), { target: { name: 'vendor_id', value: 'bb' } });
    expect(marks()).toHaveLength(0);
  });

  it('opens blank with no prefill, and a stale draft does not hide the prefill', () => {
    open(null);
    expect(marks()).toHaveLength(0);
    expect(screen.queryByText(/Email total/)).not.toBeInTheDocument();
    cleanup();
    localStorage.setItem('add_transaction_draft', JSON.stringify({ data: { product_name: 'Old', order_number: 'old', vendor_id: 'bb' }, ts: Date.now() }));
    open(PREFILL);
    expect(named('order_number')).toHaveValue('111-1234567-1234567');
  });

  it('handles a prefill with missing parts', () => {
    open({ order_id: 'o1', order_number: null, purchase_date: '2026-11-28', vendor_id: null, account_id: null, qty: null, total: null, ship: null, cashout_connection_id: null });
    expect(marks()).toHaveLength(1);
    expect(named('order_number')).toHaveValue('');
    expect(screen.queryByText(/Email total/)).not.toBeInTheDocument();
  });

  it('uses the local date of first_seen, not the UTC date (02:00Z is the evening before in the US)', () => {
    open({ ...PREFILL, purchase_date: '2026-11-29', first_seen: new Date(2026, 10, 28, 21, 0).toISOString() });
    expect(named('purchase_date')).toHaveValue('2026-11-28');
  });

  it('clears the prefill from history: a remount at the same path does not refill, ', async () => {
    const Toggle = () => {
      const [on, setOn] = useState(true);
      const l = useLocation();
      return (<><button type="button" onClick={() => setOn((v) => !v)}>toggle</button><i data-testid="state">{JSON.stringify(l.state)}</i>{on && <AddTransaction />}</>);
    };
    render(<MemoryRouter initialEntries={[{ pathname: '/add-transaction', state: { emailPrefill: PREFILL } }]}><Toggle /></MemoryRouter>);
    expect(named('order_number')).toHaveValue('111-1234567-1234567');
    await waitFor(() => expect(screen.getByTestId('state').textContent).toBe('null'));
    fireEvent.click(screen.getByText('toggle'));
    localStorage.clear();
    fireEvent.click(screen.getByText('toggle'));
    expect(named('order_number')).toHaveValue('');
    expect(marks()).toHaveLength(0);
  });
  it('an untouched email prefill is not kept as a draft: reopening the form later starts empty', async () => {
    const first = open(PREFILL);
    expect(named('order_number')).toHaveValue('111-1234567-1234567');
    await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalled());
    expect(localStorage.getItem('add_transaction_draft')).toBeNull();
    first.unmount();
    open();
    expect(named('order_number')).toHaveValue('');
    expect(document.querySelector('select[name="vendor_id"]')).toHaveValue('');
    expect(marks()).toHaveLength(0);
  });

  it('once the person types the item, the prefilled purchase is kept as a draft', async () => {
    open(PREFILL);
    fireEvent.change(named('product_name'), { target: { value: 'Echo Dot', name: 'product_name' } });
    await waitFor(() => expect(JSON.parse(localStorage.getItem('add_transaction_draft')).data).toMatchObject({ product_name: 'Echo Dot', order_number: '111-1234567-1234567' }));
  });

  it('a draft with no item comes back without its order number', () => {
    localStorage.setItem('add_transaction_draft', JSON.stringify({ data: { product_name: '', order_number: '111-1234567-1234567', vendor_id: 'amz' }, ts: Date.now() }));
    open();
    expect(named('order_number')).toHaveValue('');
    expect(document.querySelector('select[name="vendor_id"]')).toHaveValue('amz');
  });
});

// Returned, Disputed and Cancelled are actions on a saved purchase (refund,
// Cancel), so a new one can't start in them.
describe('AddTransaction status list', () => {
  it('offers no Returned, Disputed or Cancelled', () => {
    open();
    const values = Array.from(document.querySelector('select[name="status"]').options).map((o) => o.value);
    expect(values).toContain('PURCHASED');
    expect(values.filter((v) => ['RETURNED', 'DISPUTED', 'CANCELLED'].includes(v))).toEqual([]);
  });
});
