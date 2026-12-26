import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Pages from '../pages/lazyPages';
import { PREFETCH_PATHS, preloadOpeningPage, prefetchPage, prefetchSharedData, resetSharedDataPrefetch } from './pagePrefetch';
import { CACHE_OWNER_KEY } from './persistedCache';

// Page modules are big; the prefetch only needs to call import().
vi.mock('../pages/Dashboard', () => ({ default: () => null }));
vi.mock('../pages/Expenses', () => ({ default: () => null }));
vi.mock('../pages/Inventory', () => ({ default: () => null }));
vi.mock('../pages/Settings', () => ({ default: () => null }));

const fakeClient = () => ({ prefetchQuery: vi.fn(() => Promise.resolve()) });
const keys = (client) => client.prefetchQuery.mock.calls.map(([q]) => JSON.stringify(q.queryKey));

describe('prefetchPage', () => {
  it('warms the same cache entries the page reads', () => {
    const client = fakeClient();
    prefetchPage(client, '/expenses');
    expect(keys(client)).toEqual(['["expenses","page"]', '["payment-methods"]']);

    const inv = fakeClient();
    prefetchPage(inv, '/inventory');
    expect(keys(inv)).toEqual(['["inventory"]']);
  });

  it('asks for the goals alone on Goals, not the heavy Dashboard totals', () => {
    const client = fakeClient();
    prefetchPage(client, '/goals');
    expect(keys(client)).toEqual(['["goals","progress"]']);
  });

  it('never refetches data loaded in the last 30 seconds', () => {
    const client = fakeClient();
    prefetchPage(client, '/inventory');
    expect(client.prefetchQuery.mock.calls[0][0].staleTime).toBeGreaterThanOrEqual(30_000);
  });

  it('ignores paths with no page, and works with no query client', () => {
    const client = fakeClient();
    prefetchPage(client, '/nope');
    expect(client.prefetchQuery).not.toHaveBeenCalled();
    expect(() => prefetchPage(null, '/settings')).not.toThrow();
  });

  describe('prefetchSharedData', () => {
    afterEach(() => { resetSharedDataPrefetch(); vi.unstubAllGlobals(); });

    it('loads only the cheap shared data, one request at a time, once per session', async () => {
      let inFlight = 0;
      let maxInFlight = 0;
      const client = {
        prefetchQuery: vi.fn(async () => {
          inFlight += 1; maxInFlight = Math.max(maxInFlight, inFlight);
          await Promise.resolve();
          inFlight -= 1;
        }),
      };

      await prefetchSharedData(client);
      await prefetchSharedData(client);

      expect(keys(client)).toEqual([
        '["inventory"]', '["sales"]', '["expenses","page"]', '["receipts","page"]',
        '["payment-methods"]', '["platforms"]', '["buyers"]',
      ]);
      expect(maxInFlight).toBe(1);
      expect(keys(client).some((k) => k.includes('dashboard') || k.includes('cashout'))).toBe(false);
    });

    it('skips everything when data saver is on or the connection is very slow', async () => {
      for (const connection of [{ saveData: true }, { effectiveType: '2g' }]) {
        resetSharedDataPrefetch();
        vi.stubGlobal('navigator', { ...navigator, connection });
        const client = fakeClient();
        await prefetchSharedData(client);
        expect(client.prefetchQuery).not.toHaveBeenCalled();
      }
    });
  });

  describe('preloadOpeningPage', () => {
    const watch = () => {
      const pages = { dashboard: Pages.Dashboard, inventory: Pages.Inventory, landing: Pages.Landing, login: Pages.Login };
      const asked = [];
      for (const [name, page] of Object.entries(pages)) vi.spyOn(page, 'preload').mockImplementation(async () => { asked.push(name); });
      return asked;
    };
    afterEach(() => { vi.restoreAllMocks(); localStorage.clear(); });

    it('gets a signed-out visitor the landing or sign-in page', () => {
      const asked = watch();
      preloadOpeningPage('/');
      preloadOpeningPage('/inventory');
      preloadOpeningPage('/login');
      expect(asked).toEqual(['landing', 'login', 'login']);
    });

    it('gets someone who was signed in the page they are opening', () => {
      localStorage.setItem(CACHE_OWNER_KEY, 'me');
      const asked = watch();
      preloadOpeningPage('/');
      preloadOpeningPage('/inventory');
      preloadOpeningPage('/login');
      expect(asked).toEqual(['dashboard', 'inventory', 'login']);
    });

    it('works for an address with no page', () => {
      localStorage.setItem(CACHE_OWNER_KEY, 'me');
      const asked = watch();
      expect(() => preloadOpeningPage('/nope')).not.toThrow();
      preloadOpeningPage('/welcome');
      expect(asked).toEqual(['landing']);
    });
  });

  it('covers every page in the sidebar', () => {
    for (const path of ['/', '/add-transaction', '/add-sale', '/transactions', '/inventory', '/shipping', '/statuses',
      '/expenses', '/receipts', '/invoices', '/tax-exempt', '/analytics', '/cashflow', '/creditcard', '/goals',
      '/calendar', '/cashout', '/guide']) {
      expect(PREFETCH_PATHS).toContain(path);
    }
  });
});
