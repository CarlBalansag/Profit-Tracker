// A status action saves with apiFetch, not a react-query mutation, so the
// app's "any save marks the To-Do list stale" hook (main.jsx) never sees it.
// The To-Do list on screen (the nav badges) asks again right after it instead
// of keeping the old count until the 15-minute poll.
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useTodos } from './useApi';
import useRecordActions from './useRecordActions';

vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

// Matches with or without a VITE_API_URL in front (a local .env.local can set one).
const isTodos = (url) => new URL(String(url), 'http://x').pathname === '/api/todos';
const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });

describe('status actions and the To-Do badges', () => {
  it('the To-Do list on screen asks again right after a status action', async () => {
    let open = 1;
    const fetchMock = vi.fn(async (url) => {
      if (isTodos(url)) return json({ items: [], counts: { total: open } });
      open = 0; // marking the sale paid finishes its To-Do
      return json({ id: 'sale1', allowed_actions: [] });
    });
    vi.stubGlobal('fetch', fetchMock);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result } = renderHook(() => ({
      todos: useTodos(),
      actions: useRecordActions({ kind: 'sale', record: { id: 'sale1', workflow_status: 'WAITING_FOR_PAYMENT' } }),
    }), { wrapper: ({ children }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider> });
    await waitFor(() => expect(result.current.todos.data?.counts.total).toBe(1));

    await act(() => result.current.actions.runAction('mark_paid', { paid_date: '2026-12-15', amount: '10.00' }, { label: 'Mark Paid' }));

    await waitFor(() => expect(result.current.todos.data?.counts.total).toBe(0));
    expect(fetchMock.mock.calls.filter(([url]) => isTodos(url))).toHaveLength(2);
  });
});
