// Add Transaction: a purchase saved whose receipt didn't attach. The form
// locks to that purchase (Retry or Skip only), so the next purchase can't be
// swallowed by the retry or have the old receipt put on it.
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import AddTransaction from './AddTransaction';

const mocks = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock('../hooks/useApi', () => ({
  apiFetch: mocks.apiFetch,
  usePlatforms: () => ({ data: [{ id: 'v1', name: 'Best Buy', type: 'Vendor' }] }),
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
const type = (el, value) => fireEvent.change(el, { target: { name: el.name, value } });
const calls = (url) => mocks.apiFetch.mock.calls.filter(([u]) => u === url);
const receipt = () => new File(['receipt'], 'receipt.png', { type: 'image/png' });
const attach = () => fireEvent.change(document.getElementById('transaction-receipt'), { target: { files: [receipt()] } });

let attachFails;
let saved;
beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  attachFails = true;
  saved = 0;
  mocks.apiFetch.mockImplementation((url) => {
    if (url === '/api/inventory') { saved += 1; return Promise.resolve(json({ id: `inv-${saved}` })); }
    if (url === '/api/receipts/attach') return Promise.resolve(attachFails ? json({ error: 'Upload failed' }, 500) : json({ ok: true }));
    return Promise.resolve(json({}));
  });
});
afterEach(cleanup);

async function saveWithFailedReceipt() {
  render(<MemoryRouter><AddTransaction /></MemoryRouter>);
  type(named('product_name'), 'Speaker');
  attach();
  fireEvent.submit(named('product_name').closest('form'));
  await screen.findByRole('button', { name: 'Retry receipt' });
}

describe('Add Transaction receipt that did not attach', () => {
  it('locks the form to the saved purchase: fields read-only, only Retry and Skip', async () => {
    await saveWithFailedReceipt();
    expect(calls('/api/inventory')).toHaveLength(1);
    expect(named('product_name')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Skip receipt' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Add Transaction$/ })).not.toBeInTheDocument();
  });

  it('Retry attaches the receipt to the saved purchase without saving it again', async () => {
    await saveWithFailedReceipt();
    attachFails = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry receipt' }));
    await waitFor(() => expect(calls('/api/receipts/attach')).toHaveLength(2));
    expect(JSON.parse(calls('/api/receipts/attach')[1][1].body).itemId).toBe('inv-1');
    expect(calls('/api/inventory')).toHaveLength(1);
    expect(await screen.findByText('Purchase added')).toBeInTheDocument();
  });

  it('Skip, then the next purchase is saved as a new purchase with a new request_id', async () => {
    await saveWithFailedReceipt();
    fireEvent.click(screen.getByRole('button', { name: 'Skip receipt' }));
    expect(named('product_name')).not.toBeDisabled();
    expect(named('product_name')).toHaveValue('');
    type(named('product_name'), 'Headphones');
    fireEvent.submit(named('product_name').closest('form'));
    await waitFor(() => expect(calls('/api/inventory')).toHaveLength(2));
    const [first, second] = calls('/api/inventory').map(([, init]) => JSON.parse(init.body));
    expect(second.product_name).toBe('Headphones');
    expect(second.request_id).not.toBe(first.request_id);
    // The skipped receipt doesn't ride along with the new purchase.
    expect(calls('/api/receipts/attach')).toHaveLength(1);
  });

  it('a reload after the purchase saved does not bring it back as a draft', async () => {
    await saveWithFailedReceipt();
    cleanup();
    render(<MemoryRouter><AddTransaction /></MemoryRouter>);
    expect(named('product_name')).toHaveValue('');
    expect(screen.queryByText(/Picked up where you left off/)).not.toBeInTheDocument();
  });
});
