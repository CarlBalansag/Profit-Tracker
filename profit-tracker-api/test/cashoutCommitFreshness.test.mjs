// Committing sells at the cashout's payout right now. The deal list on screen
// can be up to 30 minutes old (EB), so before anything is sent the deal is
// re-checked: an unreachable cashout, or a payout that moved, stops the commit
// with nothing sent and nothing saved.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
// The commit code is paused for EB in the app (appCommits.js); these cover the code kept for the rework.
require('../services/cashouts/appCommits').PAUSED_PROVIDERS.delete('eb');
const harness = require('../../qa/harness.cjs');
const { encryptKey } = require('../services/cashouts/crypto');
const { dealsCache, syncBlockedUntil } = require('../services/cashouts/service');
const ebAdapter = require('../services/cashouts/eb');
const commits = require('../services/cashouts/commits');
const { logPurchase } = require('../services/cashouts/logPurchase');

const KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const PLATFORM = 'cashout-platform-1';
const deal = (payout) => [{ id: '2000', name: 'PS5 Pro', payout, status: 'active', expiresAt: null, items: [{ id: '101', name: 'PS5 Pro' }, { id: '102', name: 'PS5 Digital' }] }];

function seed() {
  process.env.CASHOUT_KEY_ENCRYPTION_KEY = KEY;
  harness.db.platform.push({ id: PLATFORM, user_id: harness.ids.user, name: 'EB (cashout)', type: 'Cashout', fee_pct: 0, workflow_preset: 'CASHOUT' });
  const conn = {
    id: 'conn-1', user_id: harness.ids.user, provider: 'eb', display_name: 'EB Primary',
    encrypted_key: encryptKey('live_test_key_1234'), key_last4: '1234', status: 'active',
    platform_id: PLATFORM, last_synced_at: new Date(), last_error: null, created_at: new Date(), updated_at: new Date(),
  };
  harness.db.cashoutConnection.push(conn);
  return conn;
}

const purchase = (connectionId, extra = {}) => ({
  connectionId, dealId: '2000', itemId: '101', dealName: 'PS5 Pro', itemName: 'PS5 Pro',
  quantity: 2, trackingCodes: ['1Z999AA10123456784'], insuredValue: 500,
  vendorId: harness.ids.vendor, paymentMethodId: harness.ids.card,
  unitCost: 400, taxExempt: false, salesTax: 10, unitPayout: 480, purchaseDate: '2026-11-08', saleDate: '2026-11-08', ...extra,
});

beforeEach(() => {
  harness.reset();
  vi.restoreAllMocks();
  dealsCache.clear();
  syncBlockedUntil.clear();
});

describe('commit freshness checks', () => {
  it('re-reads the deal before committing even when the list is only minutes old', async () => {
    const conn = seed();
    const fetchDeals = vi.spyOn(ebAdapter, 'fetchDeals').mockResolvedValue(deal(480));
    vi.spyOn(ebAdapter, 'createCommit').mockResolvedValue({ id: 'c1', item_id: 101, quantity: 1, created_at: 1732924800 });
    await commits.createCommitment(harness.ids.user, conn.id, { dealId: '2000', itemId: '101', quantity: 1 });
    expect(fetchDeals).toHaveBeenCalledTimes(1);
    dealsCache.get(conn.id).fetchedAt = Date.now() - 5 * 60 * 1000; // 5 min old: fine to show, too old to commit on
    await commits.createCommitment(harness.ids.user, conn.id, { dealId: '2000', itemId: '102', quantity: 1 });
    expect(fetchDeals).toHaveBeenCalledTimes(2);
  });

  it('refuses to commit on older deals when the cashout cannot be reached, and sends nothing', async () => {
    const conn = seed();
    const fetchDeals = vi.spyOn(ebAdapter, 'fetchDeals').mockResolvedValueOnce(deal(480));
    const commitSpy = vi.spyOn(ebAdapter, 'createCommit');
    await commits.createCommitment(harness.ids.user, conn.id, { dealId: '2000', itemId: '101', quantity: 1 }).catch(() => {});
    commitSpy.mockClear();
    dealsCache.get(conn.id).fetchedAt = Date.now() - 5 * 60 * 1000;
    fetchDeals.mockRejectedValue(new Error('ElectronicsBuyer returned HTTP 503'));
    await expect(commits.createCommitment(harness.ids.user, conn.id, { dealId: '2000', itemId: '101', quantity: 1 }))
      .rejects.toMatchObject({ status: 503, message: expect.stringContaining('Nothing was sent.') });
    expect(commitSpy).not.toHaveBeenCalled();
  });

  it('Log Purchase refuses, saves nothing and sends nothing when the payout moved since the page loaded', async () => {
    const conn = seed();
    vi.spyOn(ebAdapter, 'fetchDeals').mockResolvedValue(deal(455)); // page said 480
    const commitSpy = vi.spyOn(ebAdapter, 'createCommit');
    await expect(logPurchase(harness.ids.user, purchase(conn.id)))
      .rejects.toMatchObject({ status: 409, message: expect.stringContaining('now pays $455.00 each, not $480.00') });
    expect(commitSpy).not.toHaveBeenCalled();
    expect(harness.db.inventory).toHaveLength(1); // fixture only
    expect(harness.db.sales).toHaveLength(1);
    expect(harness.db.cashoutCommitment).toHaveLength(0);
  });

  it('Log Purchase goes through when the payout is unchanged', async () => {
    const conn = seed();
    vi.spyOn(ebAdapter, 'fetchDeals').mockResolvedValue(deal(480));
    vi.spyOn(ebAdapter, 'createCommit').mockResolvedValue({ id: 'c2', item_id: 101, quantity: 2, created_at: 1732924800 });
    vi.spyOn(ebAdapter, 'submitTracking').mockResolvedValue({ received_tracking_codes: [] });
    const result = await logPurchase(harness.ids.user, purchase(conn.id));
    expect(result.sale.unit_price).toBe(480);
    expect(harness.db.cashoutCommitment).toHaveLength(1);
  });
});
