import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useCardBillMutations, useCardBills } from './useApi';
import { localToday } from '../utils/returnWindow';

let calls;
let client;
let status;
const wrapper = ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;

beforeEach(() => {
  calls = [];
  status = 200;
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  vi.stubGlobal('fetch', vi.fn(async (url, options = {}) => {
    const { pathname, search } = new URL(url, 'http://app.test');
    calls.push([options.method || 'GET', pathname + search, options.body ? JSON.parse(options.body) : null]);
    return { ok: status < 300, status, headers: new Headers(), json: async () => (status < 300 ? { bills: [] } : { error: 'That card no longer exists.' }), clone() { return this; } };
  }));
});
afterEach(() => { client.clear(); vi.unstubAllGlobals(); });

describe('card bill requests', () => {
  it('asks for the next bills, or one month, with the device date', async () => {
    renderHook(() => [useCardBills(), useCardBills('2026-10')], { wrapper });
    await waitFor(() => expect(calls.map((c) => c[1]).sort()).toEqual([
      `/api/creditcard/bills?today=${localToday()}`, `/api/creditcard/bills?today=${localToday()}&month=2026-10`,
    ]));
  });

  it('saves payments, removals and statements, then refreshes what shows them', async () => {
    const refreshed = vi.spyOn(client, 'invalidateQueries');
    const { result } = renderHook(() => useCardBillMutations(), { wrapper });
    await result.current.pay.mutateAsync({ payment_method_id: 'a', amount: 5 });
    await result.current.remove.mutateAsync('p 1');
    await result.current.setBill.mutateAsync({ payment_method_id: 'a', statement_balance: 0 });
    expect(calls).toEqual([
      ['POST', '/api/creditcard/payments', { payment_method_id: 'a', amount: 5, today: localToday() }],
      ['DELETE', '/api/creditcard/payments/p%201', null],
      ['PUT', '/api/creditcard/bills', { payment_method_id: 'a', statement_balance: 0, today: localToday() }],
    ]);
    const keys = refreshed.mock.calls.map(([filter]) => filter.queryKey[0]);
    for (const key of ['creditcard', 'dashboard', 'todos', 'activity', 'payment-methods']) expect(keys).toContain(key);
  });

  it('passes the server\'s reason on when a save is refused', async () => {
    status = 404;
    const { result } = renderHook(() => useCardBillMutations(), { wrapper });
    await expect(result.current.pay.mutateAsync({ payment_method_id: 'gone', amount: 5 })).rejects.toThrow('That card no longer exists.');
  });
});
