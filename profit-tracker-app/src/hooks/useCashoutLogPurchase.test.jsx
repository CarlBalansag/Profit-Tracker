import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useCashoutMutations } from './useApi';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('cash-out Log Purchase', () => {
  it('refreshes the To-Do, so a New Amazon Purchase item it logged goes away', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ id: 'inv-1' }), { status: 200 })));
    const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
    qc.setQueryData(['todos'], { items: [] });
    const { result } = renderHook(() => useCashoutMutations(), { wrapper: ({ children }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider> });
    await result.current.logPurchase.mutateAsync({ connectionId: 'c1', deal_id: 'd1' });
    await waitFor(() => expect(qc.getQueryState(['todos'])?.isInvalidated).toBe(true));
  });
});
