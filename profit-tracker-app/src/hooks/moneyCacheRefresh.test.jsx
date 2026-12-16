import { cleanup, renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useCashoutMutations, useEmailOrderMutations, useEmailRuleMutations } from './useApi';

// The Dashboard, Cash Flow, Credit Card and Goals keep their numbers for 10
// minutes (and on disk). A save that adds, pays or links money has to mark
// them out of date, or they show the old totals.
const MONEY_KEYS = [
  ['dashboard', 'all', 'This Month'],
  ['dashboard', 'cashflow', 'v2'],
  ['creditcard', '2026-12'],
  ['goals', 'progress'],
];

let qc;
const wrapper = ({ children }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
const stale = (key) => qc.getQueryState(key)?.isInvalidated;

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ok: true, paid: 1, linked: 1 }), { status: 200 })));
  qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  for (const key of [...MONEY_KEYS, ['todos']]) qc.setQueryData(key, { cached: true });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const expectMoneyRefreshed = () => {
  for (const key of MONEY_KEYS) expect(stale(key), JSON.stringify(key)).toBe(true);
};

describe('money saves refresh the money views', () => {
  it('cash-out Log Purchase', async () => {
    const { result } = renderHook(() => useCashoutMutations(), { wrapper });
    await result.current.logPurchase.mutateAsync({ connectionId: 'c1', deal_id: 'd1' });
    expectMoneyRefreshed();
    // A purchase logged from a New Amazon Purchase To-Do takes it off the list.
    expect(stale(['todos'])).toBe(true);
  });

  it('email To-Do: Mark paid', async () => {
    const { result } = renderHook(() => useEmailOrderMutations(), { wrapper });
    await result.current.payCheck.mutateAsync('o1');
    expectMoneyRefreshed();
  });

  it('email: Link one match, and Link all', async () => {
    const { result } = renderHook(() => useEmailOrderMutations(), { wrapper });
    await result.current.accept.mutateAsync('m1');
    expectMoneyRefreshed();
    for (const key of MONEY_KEYS) qc.setQueryData(key, { cached: true });
    await result.current.acceptAll.mutateAsync();
    expectMoneyRefreshed();
  });

  it('email To-Do: Add purchase and Add expense', async () => {
    const { result } = renderHook(() => useEmailRuleMutations(), { wrapper });
    await result.current.addPurchase.mutateAsync('o2');
    expectMoneyRefreshed();
    for (const key of MONEY_KEYS) qc.setQueryData(key, { cached: true });
    await result.current.addExpense.mutateAsync('o3');
    expectMoneyRefreshed();
  });

  it('answers that change no money leave the money views alone', async () => {
    const { result } = renderHook(() => useEmailOrderMutations(), { wrapper });
    await result.current.declineCheck.mutateAsync('o1');
    await result.current.dismiss.mutateAsync({ id: 'o2' });
    for (const key of MONEY_KEYS) expect(stale(key), JSON.stringify(key)).toBe(false);
  });
});
