// Add Transaction: Save tapped twice sends one request, and each form fill
// carries its own request_id so a retry the server already saved isn't saved again.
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
const posts = (url) => mocks.apiFetch.mock.calls.filter(([u]) => u === url);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

let release;
beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  mocks.apiFetch.mockImplementation((url) => {
    if (url !== '/api/inventory' && url !== '/api/inventory/batch') return Promise.resolve(json({}));
    // The save answers only when the test lets it, like a slow phone.
    return new Promise((resolve) => { release = () => resolve(json(url === '/api/inventory' ? { id: 'new' } : { items: [{ id: 'a' }, { id: 'b' }] })); });
  });
});
afterEach(cleanup);

describe('Add Transaction double tap', () => {
  it('two taps on Save send one request, and the Save button is off while it runs', async () => {
    render(<MemoryRouter><AddTransaction /></MemoryRouter>);
    type(named('product_name'), 'Speaker');
    const form = named('product_name').closest('form');
    fireEvent.submit(form);
    fireEvent.submit(form);
    await waitFor(() => expect(posts('/api/inventory')).toHaveLength(1));
    expect(screen.getAllByRole('button', { name: /Add Transaction|Saving/ }).filter((b) => b.type === 'submit').every((b) => b.disabled)).toBe(true);
    release();
    await waitFor(() => expect(screen.getAllByRole('button').filter((b) => b.type === 'submit').every((b) => !b.disabled)).toBe(true));
    expect(posts('/api/inventory')).toHaveLength(1);
  });

  it('sends a request_id, the same one on a retry and a new one for the next purchase', async () => {
    let fail = true;
    mocks.apiFetch.mockImplementation((url) => {
      if (url !== '/api/inventory') return Promise.resolve(json({}));
      if (fail) { fail = false; return Promise.resolve(json({ error: 'Network hiccup' }, 500)); }
      return Promise.resolve(json({ id: 'new' }));
    });
    render(<MemoryRouter><AddTransaction /></MemoryRouter>);
    type(named('product_name'), 'Speaker');
    const form = named('product_name').closest('form');
    fireEvent.submit(form);
    await waitFor(() => expect(posts('/api/inventory')).toHaveLength(1));
    await waitFor(() => expect(screen.getAllByRole('button').filter((b) => b.type === 'submit').every((b) => !b.disabled)).toBe(true));
    fireEvent.submit(form);
    await waitFor(() => expect(posts('/api/inventory')).toHaveLength(2));
    const [first, retry] = posts('/api/inventory').map(([, init]) => JSON.parse(init.body).request_id);
    expect(first).toMatch(UUID);
    expect(retry).toBe(first);

    fireEvent.click(await screen.findByRole('button', { name: /Log another/ }));
    type(named('product_name'), 'Second');
    fireEvent.submit(named('product_name').closest('form'));
    await waitFor(() => expect(posts('/api/inventory')).toHaveLength(3));
    expect(JSON.parse(posts('/api/inventory')[2][1].body).request_id).not.toBe(first);
  });
});
