import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ebAdapter = require('../services/cashouts/eb');

afterEach(() => {
  vi.unstubAllGlobals();
});

const FUTURE = Math.floor(Date.now() / 1000) + 7 * 24 * 3600;
const PAST = Math.floor(Date.now() / 1000) - 3600;

function ebDeal(overrides = {}, items = [{}]) {
  return {
    id: 1,
    name: 'iPad',
    payout: 590,
    retail: 599,
    status: 'active',
    expires_at: FUTURE,
    items: items.map((item, i) => ({ id: i + 1, name: 'iPad', upcs: ['195950823578'], ...item })),
    ...overrides,
  };
}

async function fetchWith(deals) {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
    ok: true,
    status: 200,
    headers: { get: () => null },
    json: async () => ({ data: deals }),
  }));
  return ebAdapter.fetchDeals('test-key');
}

describe('ElectronicsBuyer capacity and availability', () => {
  it('turns the remaining percentage into % taken and a per-person limit', async () => {
    const [deal] = await fetchWith([ebDeal({}, [{ remaining_percentage: 54.4, vendor_limit: 52 }])]);
    expect(deal.capacity).toEqual({ pct: 45.6, committed: null, total: null, full: false, locked: false, userLimit: 52 });
    expect(deal.available).toBe(true);
  });

  it('marks a deal with nothing remaining as full and not available', async () => {
    const [deal] = await fetchWith([ebDeal({}, [{ remaining_percentage: 0 }])]);
    expect(deal.capacity).toMatchObject({ pct: 100, full: true });
    expect(deal.available).toBe(false);
  });

  it('uses the fullest item of a several-item deal', async () => {
    const [deal] = await fetchWith([ebDeal({}, [{ remaining_percentage: 80, vendor_limit: 10 }, { remaining_percentage: 30, vendor_limit: 4 }])]);
    expect(deal.capacity).toMatchObject({ pct: 70, userLimit: 4 });
  });

  it('stays available while any item of a several-item deal has units left', async () => {
    const [some, none] = await fetchWith([
      ebDeal({ id: 1 }, [{ remaining_percentage: 0 }, { remaining_percentage: 80 }]),
      ebDeal({ id: 2 }, [{ remaining_percentage: 0 }, { remaining_percentage: 0 }]),
    ]);
    expect(some.available).toBe(true);
    expect(some.capacity.full).toBe(false);
    expect(none.available).toBe(false);
    expect(none.capacity).toMatchObject({ full: true, pct: 100 });
  });

  it('leaves the fill unknown, not empty or full, when EB sends no percentage', async () => {
    const [deal] = await fetchWith([ebDeal({}, [{ remaining_percentage: null }])]);
    expect(deal.capacity).toMatchObject({ pct: null, full: false, userLimit: null });
    expect(deal.available).toBe(true);
  });

  it('is not available when closed or past its end date', async () => {
    const deals = await fetchWith([ebDeal({ id: 1, status: 'closed' }), ebDeal({ id: 2, expires_at: PAST })]);
    expect(deals.map((d) => d.available)).toEqual([false, false]);
  });
});
