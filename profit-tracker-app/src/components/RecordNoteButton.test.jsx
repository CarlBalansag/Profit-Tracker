import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import RecordNoteButton from './RecordNoteButton';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

// Two purchases with the same name, and a sale of the first one.
const BUY_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const BUY_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const SALE_A = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const note = (entity_type, entity_id, id, body) => ({
  id, entity_type, entity_id, body, author: 'carl', pinned: false,
  created_at: '2026-12-01T10:00:00.000Z', updated_at: '2026-12-01T10:00:00.000Z',
});

const json = (data, status = 200) => Promise.resolve(new Response(JSON.stringify(data), { status }));
let fetchMock;
let store;

function route(url, opts = {}) {
  const method = opts.method || 'GET';
  if (url.includes('/api/transaction-notes/counts')) {
    const counts = { purchase: {}, sale: {} };
    for (const n of store) counts[n.entity_type][n.entity_id] = (counts[n.entity_type][n.entity_id] || 0) + 1;
    return json(counts);
  }
  if (url.includes('/api/transaction-notes?') && method === 'GET') {
    const q = new URL(url, 'http://x').searchParams;
    return json(store.filter((n) => n.entity_type === q.get('entity_type') && n.entity_id === q.get('entity_id')));
  }
  if (method === 'POST') {
    const b = JSON.parse(opts.body);
    const created = note(b.entity_type, b.entity_id, `n${store.length + 1}`, b.body);
    store.push(created);
    return json(created, 201);
  }
  return json({ error: 'unexpected' }, 500);
}

function renderRows(rows) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      {rows.map((p) => <div key={p.entityId} data-testid={`row-${p.entityId}`}><RecordNoteButton {...p} /></div>)}
    </QueryClientProvider>,
  );
}

const buyA = { entityType: 'purchase', entityId: BUY_A, name: 'Widget', linked: [{ entityType: 'sale', entityId: SALE_A, label: 'On the sale' }] };
const buyB = { entityType: 'purchase', entityId: BUY_B, name: 'Widget', linked: [] };
const saleA = { entityType: 'sale', entityId: SALE_A, name: 'Widget', linked: [{ entityType: 'purchase', entityId: BUY_A, label: 'On the purchase' }] };
const button = (id) => within(screen.getByTestId(`row-${id}`)).getByRole('button');

beforeEach(() => {
  store = [];
  fetchMock = vi.fn(route);
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

describe('RecordNoteButton', () => {
  it('a note added on one row belongs to that record only, not every row with the same name', async () => {
    renderRows([buyA, buyB]);
    await waitFor(() => expect(button(BUY_A).getAttribute('data-has-notes')).toBe('none'));

    fireEvent.click(button(BUY_A));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Purchase notes')).toBeTruthy();
    expect(within(dialog).queryByTestId('product-note-block')).toBeNull();
    fireEvent.change(within(dialog).getByPlaceholderText('Add a note…'), { target: { value: 'Box dented' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add note' }));

    await waitFor(() => expect(store).toHaveLength(1));
    expect(store[0]).toMatchObject({ entity_type: 'purchase', entity_id: BUY_A, body: 'Box dented' });
    // The page-wide counts refresh, so only that row lights up.
    await waitFor(() => expect(button(BUY_A).getAttribute('data-has-notes')).toBe('own'));
    expect(button(BUY_B).getAttribute('data-has-notes')).toBe('none');
    expect(button(BUY_A).getAttribute('aria-label')).toBe('Notes for Widget (1)');
    expect(fetchMock.mock.calls.some(([u]) => u.includes('/api/product-notes'))).toBe(false);
  });

  it('shows the linked purchase notes on its sale, read-only, and marks the sale row', async () => {
    store = [note('purchase', BUY_A, 'n1', 'Bought on clearance')];
    renderRows([saleA]);
    await waitFor(() => expect(button(SALE_A).getAttribute('data-has-notes')).toBe('linked'));

    fireEvent.click(button(SALE_A));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText('No notes on this transaction yet.')).toBeTruthy();
    const linked = await within(dialog).findByTestId('linked-notes');
    expect(within(linked).getByText('On the purchase')).toBeTruthy();
    expect(await within(linked).findByText('Bought on clearance')).toBeTruthy();
    expect(within(linked).queryByRole('button')).toBeNull();
  });

  it('asks for linked notes only when that record has some, and closes with the X', async () => {
    renderRows([buyA]);
    await waitFor(() => expect(fetchMock.mock.calls.some(([u]) => u.includes('/counts'))).toBe(true));
    fireEvent.click(button(BUY_A));
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByText('No notes on this transaction yet.');
    expect(within(dialog).queryByTestId('linked-notes')).toBeNull();
    expect(fetchMock.mock.calls.some(([u]) => u.includes(`entity_id=${SALE_A}`))).toBe(false);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
