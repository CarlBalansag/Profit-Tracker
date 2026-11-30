// Add Transaction and Record Sale after the redesign: the saved screen, the
// inline field errors, the sold switch and the restored-draft notice.
import '@testing-library/jest-dom/vitest';
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import AddSale from './AddSale';
import AddTransaction from './AddTransaction';

const mocks = vi.hoisted(() => ({ apiFetch: vi.fn(), inventory: [], cards: [], platforms: [] }));
vi.mock('../hooks/useApi', () => ({
  apiFetch: mocks.apiFetch,
  useInventory: () => ({ data: mocks.inventory }),
  usePlatforms: () => ({ data: mocks.platforms }),
  usePaymentMethods: () => ({ data: mocks.cards }),
  useBuyers: () => ({ data: [] }),
  useProductNames: () => ({ data: [] }),
  useRecentTransaction: () => ({ data: null }),
  useProductNote: () => ({ data: null }),
  useProductNoteMutations: () => ({ upsert: { mutate: vi.fn() }, remove: { mutate: vi.fn() } }),
  useInvalidate: () => ({ all: vi.fn() }),
}));

const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
const purchase = {
  id: 'purchase', product_name: 'Fixture item', qty_purchased: 2, qty_on_hand: 2, unit_purchase_cost: 100,
  sales_tax: 0, shipping_cost_inbound: 0, fees: 0, gift_card_amount: 0, purchase_date: '2026-09-01', sales: [],
};
const Where = () => <p data-testid="where">{useLocation().pathname}</p>;
const mount = (page) => render(
  <MemoryRouter><Routes><Route path="*" element={<>{createElement(page)}<Where /></>} /></Routes></MemoryRouter>,
);

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  mocks.inventory = [purchase];
  mocks.cards = [{ id: 'card', name: 'Card', default_cashback_rate: 2 }];
  mocks.platforms = [{ id: 'store', name: 'Store A', type: 'Vendor' }, { id: 'mkt', name: 'Market', type: 'Marketplace', fee_pct: 10 }];
  mocks.apiFetch.mockResolvedValue(json({ id: 'new' }));
});
afterEach(cleanup);

describe('Record Sale', () => {
  it('stays on the page after saving and shows what the sale came to', async () => {
    mount(AddSale);
    fireEvent.click(screen.getByRole('button', { name: /Fixture item/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Open sale' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Marketplace' }));
    fireEvent.change(document.querySelector('select[name="platform_id"]'), { target: { name: 'platform_id', value: 'mkt' } });
    fireEvent.change(document.querySelector('input[name="unit_price"]'), { target: { name: 'unit_price', value: '150' } });
    // The platform's 10% fee fills itself in, and says so.
    expect(document.querySelector('input[name="commission_fee"]').value).toBe('15.00');
    expect(screen.getByText('Filled in at 10% for Market. You can change it.')).toBeInTheDocument();
    fireEvent.submit(document.querySelector('form'));

    expect(await screen.findByRole('heading', { name: 'Sale recorded' })).toBeInTheDocument();
    expect(screen.getByText('1 × Fixture item on Market')).toBeInTheDocument();
    // $150 - $15 fee - $100 cost
    expect(screen.getByText('+$35.00')).toBeInTheDocument();
    expect(screen.getByTestId('where').textContent).toBe('/');

    fireEvent.click(screen.getByRole('button', { name: 'Record another sale' }));
    expect(screen.getByTestId('sale-picker')).toBeInTheDocument();
  });

  it('goes to Transactions only when asked', async () => {
    mount(AddSale);
    fireEvent.click(screen.getByRole('button', { name: /Fixture item/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Open sale' }));
    fireEvent.change(document.querySelector('input[name="unit_price"]'), { target: { name: 'unit_price', value: '150' } });
    fireEvent.submit(document.querySelector('form'));
    fireEvent.click(await screen.findByRole('button', { name: 'View in Transactions' }));
    expect(screen.getByTestId('where').textContent).toBe('/transactions');
  });

  it('names an empty required field beside it instead of a browser bubble', () => {
    mount(AddSale);
    fireEvent.click(screen.getByRole('button', { name: /Fixture item/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Open sale' }));
    const price = document.querySelector('input[name="unit_price"]');
    fireEvent.invalid(price);
    expect(screen.getByText('Enter what each unit sold for.')).toBeInTheDocument();
    expect(price).toHaveAttribute('aria-invalid', 'true');
  });
});

describe('Add Transaction', () => {
  it('shows the net cost after saving, and Log another keeps the store and card', async () => {
    mount(AddTransaction);
    fireEvent.change(document.querySelector('input[name="product_name"]'), { target: { name: 'product_name', value: 'Lego set' } });
    fireEvent.change(document.querySelector('input[name="unit_purchase_cost"]'), { target: { name: 'unit_purchase_cost', value: '50' } });
    fireEvent.change(document.querySelector('input[name="sales_tax"]'), { target: { name: 'sales_tax', value: '4' } });
    fireEvent.change(document.querySelector('select[name="vendor_id"]'), { target: { name: 'vendor_id', value: 'store' } });
    fireEvent.change(document.querySelector('select[name="payment_method_id"]'), { target: { name: 'payment_method_id', value: 'card' } });
    fireEvent.submit(document.querySelector('form'));

    expect(await screen.findByRole('heading', { name: 'Purchase added' })).toBeInTheDocument();
    expect(screen.getByText('Lego set from Store A')).toBeInTheDocument();
    expect(screen.getByText('$54.00')).toBeInTheDocument();
    expect(screen.getByText('+$1.08')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Log another' }));
    expect(document.querySelector('input[name="product_name"]').value).toBe('');
    expect(document.querySelector('input[name="unit_purchase_cost"]').value).toBe('');
    expect(document.querySelector('select[name="vendor_id"]').value).toBe('store');
    expect(document.querySelector('select[name="payment_method_id"]').value).toBe('card');
  });

  it('keeps the tax field in the essentials, and the sold switch reports its state', () => {
    mount(AddTransaction);
    expect(document.querySelector('input[name="sales_tax"]').closest('.phone-extra')).toBeNull();
    expect(document.querySelector('input[name="shipping_cost_inbound"]').closest('.phone-extra')).not.toBeNull();
    const sold = screen.getByRole('switch', { name: /Has this item been sold/ });
    expect(sold).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(sold);
    expect(sold).toHaveAttribute('aria-checked', 'true');
    // Plain text now, not a checkbox that did nothing.
    expect(screen.getByText(/Sale price is per unit/).closest('label')).toBeNull();
  });

  it('only reminds about a receipt once there is a purchase to remind about', () => {
    mount(AddTransaction);
    expect(screen.queryByText(/No receipt or tracking number yet/)).toBeNull();
    fireEvent.change(document.querySelector('input[name="unit_purchase_cost"]'), { target: { name: 'unit_purchase_cost', value: '50' } });
    fireEvent.change(document.querySelector('select[name="vendor_id"]'), { target: { name: 'vendor_id', value: 'store' } });
    expect(screen.getByText(/No receipt or tracking number yet/)).toBeInTheDocument();
  });

  it('says when it picked up an unsaved purchase, and Start over clears it', () => {
    localStorage.setItem('add_transaction_draft', JSON.stringify({ ts: Date.now(), data: { product_name: 'Old item', unit_purchase_cost: '9', qty_purchased: 3, extra_items: [] } }));
    mount(AddTransaction);
    expect(screen.getByText(/Picked up where you left off/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Start over' }));
    expect(screen.queryByText(/Picked up where you left off/)).toBeNull();
    expect(document.querySelector('input[name="product_name"]').value).toBe('');
  });

  it('asks for the product name and price beside the fields', () => {
    mount(AddTransaction);
    fireEvent.invalid(document.querySelector('input[name="product_name"]'));
    fireEvent.invalid(document.querySelector('input[name="unit_purchase_cost"]'));
    expect(screen.getByText('Enter what you bought.')).toBeInTheDocument();
    expect(screen.getByText('Enter the price of one.')).toBeInTheDocument();
    expect(mocks.apiFetch).not.toHaveBeenCalled();
  });
});

describe('More details button', () => {
  const setWidth = (narrow) => {
    window.matchMedia = (query) => ({ matches: narrow && query.includes('max-width: 767px'), media: query, addEventListener() {}, removeEventListener() {} });
  };
  afterEach(() => { delete window.matchMedia; });

  it('is not shown on wider screens, where every field already shows', () => {
    setWidth(false);
    mount(AddTransaction);
    expect(screen.queryByRole('button', { name: /More details/ })).toBeNull();
  });

  it('shows on phone widths below Payment & Cashback, and opens the rest', () => {
    setWidth(true);
    mount(AddTransaction);
    const more = screen.getByRole('button', { name: /More details: shipping, order number, cashback/ });
    const payment = screen.getByText('Payment & Cashback');
    expect(payment.compareDocumentPosition(more) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(more);
    expect(document.querySelector('form').dataset.showExtra).toBe('true');
    expect(screen.getByRole('button', { name: 'Fewer details' })).toBeInTheDocument();
  });

  it('Record Sale shows its button only on phone widths', () => {
    setWidth(false);
    mount(AddSale);
    fireEvent.click(screen.getByRole('button', { name: /Fixture item/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Open sale' }));
    expect(screen.queryByRole('button', { name: /Dates, tax and note/ })).toBeNull();
  });
});