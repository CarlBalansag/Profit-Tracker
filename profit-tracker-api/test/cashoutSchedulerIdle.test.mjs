// The scheduled cashout sync idles in memory until a connection is due.
// Guards the edges the main scheduler tests don't: a failed refresh is retried
// on the next call (not idled for 30 minutes), deal alerts go out only after a
// real check, and a connection blocked by a cooldown isn't hammered.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const harness = require('../../qa/harness.cjs');
const { encryptKey } = require('../services/cashouts/crypto');
const ebAdapter = require('../services/cashouts/eb');
const dealAlerts = require('../services/cashouts/dealAlerts');
const { dealsCache, syncBlockedUntil } = require('../services/cashouts/service');
const { runScheduledSync, wakeScheduledSync } = require('../services/cashouts/syncScheduler');

const MIN = 60 * 1000;
const addEb = (id, lastSyncedMinAgo) => harness.db.cashoutConnection.push({
  id, user_id: harness.ids.user, provider: 'eb', display_name: 'EB',
  encrypted_key: encryptKey('live_key_x'), key_last4: '1234', status: 'active', platform_id: null,
  last_synced_at: lastSyncedMinAgo == null ? null : new Date(Date.now() - lastSyncedMinAgo * MIN),
  last_error: null, cached_deals: null, created_at: new Date(), updated_at: new Date(),
});

beforeEach(() => {
  harness.reset();
  dealsCache.clear();
  syncBlockedUntil.clear();
  wakeScheduledSync();
  vi.restoreAllMocks();
  process.env.CASHOUT_KEY_ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
});

describe('scheduled cashout sync idle memory', () => {
  it('does not push deal alerts when nothing was actually checked', async () => {
    const alerts = vi.spyOn(dealAlerts, 'dispatchDealAlerts').mockResolvedValue({});
    addEb('eb-fresh', 5); // checked 5 min ago: not due
    const summary = await runScheduledSync();
    expect(summary).toMatchObject({ total: 1, synced: 0, skipped: 1 });
    expect(alerts).not.toHaveBeenCalled();
  });

  it('pushes deal alerts after a real check', async () => {
    const alerts = vi.spyOn(dealAlerts, 'dispatchDealAlerts').mockResolvedValue({ sent: 0 });
    vi.spyOn(ebAdapter, 'fetchDeals').mockResolvedValue([]);
    addEb('eb-due', 40);
    const summary = await runScheduledSync();
    expect(summary.synced).toBe(1);
    expect(alerts).toHaveBeenCalledTimes(1);
  });

  it('a failed refresh is not hammered: the next calls idle and do not ask the cashout again', async () => {
    vi.spyOn(dealAlerts, 'dispatchDealAlerts').mockResolvedValue({});
    const fetchDeals = vi.spyOn(ebAdapter, 'fetchDeals').mockRejectedValue(new Error('ElectronicsBuyer returned HTTP 503'));
    addEb('eb-down', 40);
    const first = await runScheduledSync();
    expect(first.synced).toBe(0);
    expect(fetchDeals).toHaveBeenCalledTimes(1);
    const second = await runScheduledSync();
    expect(second.status).toBe('idle');
    expect(fetchDeals).toHaveBeenCalledTimes(1);
    // ...but it still looks again within 15 minutes.
    expect(new Date(second.nextDueAt).getTime()).toBeLessThanOrEqual(Date.now() + 15 * MIN + 1000);
  });

  it('idles until a cooldown-blocked connection can be tried again, not for the whole interval', async () => {
    addEb('eb-blocked', 120);
    syncBlockedUntil.set('eb-blocked', Date.now() + 10 * MIN);
    const first = await runScheduledSync();
    expect(first.synced).toBe(0);
    const second = await runScheduledSync();
    expect(second.status).toBe('idle');
    const at = new Date(second.nextDueAt).getTime();
    expect(at).toBeGreaterThan(Date.now() + 9 * MIN);
    expect(at).toBeLessThanOrEqual(Date.now() + 10 * MIN + 1000);
  });

  it('never idles longer than 15 minutes, so a connection added another way is still found', async () => {
    const first = await runScheduledSync(); // no connections at all
    expect(first.total).toBe(0);
    const second = await runScheduledSync();
    expect(second.status).toBe('idle');
    expect(new Date(second.nextDueAt).getTime()).toBeLessThanOrEqual(Date.now() + 15 * MIN + 1000);
  });
});
