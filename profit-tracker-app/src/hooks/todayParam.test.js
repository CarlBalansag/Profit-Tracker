// Dashboard and Cash Flow ranges are counted from the user's own day, so the
// requests send the device's date (the API uses it with no saved time zone).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { dashboardQuery } from './useApi';

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('today on dashboard requests', () => {
  it('sends the local date late on December 31, whatever the computer’s time zone', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 31, 23, 30));
    const fetch = vi.fn(async () => new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetch);
    await dashboardQuery('All', 'YTD').queryFn();
    await dashboardQuery('All', 'Custom', { from: '2026-12-01', to: '2026-12-02' }).queryFn();
    const urls = fetch.mock.calls.map(([url]) => String(url));
    expect(urls).toHaveLength(2);
    for (const url of urls) expect(url).toContain('today=2026-12-31');
  });
});
