// EB committing from the app is paused (appCommits.js) until the EB rework:
// Log Purchase only records the purchase and sale, adding tracking asks
// nothing, a pending purchase can't be committed from here (only marked
// committed, after the user commits on EB's own site), and To-Do stops asking
// to commit.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const harness = require('../../qa/harness.cjs');
const { encryptKey } = require('../services/cashouts/crypto');
const ebAdapter = require('../services/cashouts/eb');
const { logPurchase } = require('../services/cashouts/logPurchase');
const { dealsCache, syncBlockedUntil } = require('../services/cashouts/service');
const { PAUSED_PROVIDERS, appCommitsPaused } = require('../services/cashouts/appCommits');
const { listAvailableCashouts } = require('../services/cashouts/registry');
const todos = require('../services/todos.js');

const TEST_ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const CASHOUT_PLATFORM_ID = 'cashout-platform-1';
const TRACKING = '1Z999AA10123456784';

function seed() {
  harness.db.platform.push({
    id: CASHOUT_PLATFORM_ID, user_id: harness.ids.user, name: 'EB (cashout)', type: 'Cashout',
    fee_pct: 0, workflow_preset: 'CASHOUT',
  });
  const conn = {
    id: 'conn-1', user_id: harness.ids.user, provider: 'eb', display_name: 'EB Primary',
    encrypted_key: encryptKey('live_test_key_1234'), key_last4: '1234', status: 'active',
    platform_id: CASHOUT_PLATFORM_ID, last_synced_at: new Date(), last_error: null,
    created_at: new Date(), updated_at: new Date(),
  };
  harness.db.cashoutConnection.push(conn);
  return conn;
}

const liveDeal = () => ({
  id: '2000', name: 'PS5 Pro', payout: 495, retail: 400, status: 'active',
  expiresAt: new Date(Date.now() + 86400000).toISOString(),
  items: [{ id: '101', name: 'PS5 Pro' }],
});

const log = (conn, trackingCodes = []) => logPurchase(harness.ids.user, {
  connectionId: conn.id, dealId: '2000', itemId: '101', dealName: 'PS5 Pro', itemName: 'PS5 Pro',
  quantity: 2, trackingCodes,
  vendorId: harness.ids.vendor, paymentMethodId: harness.ids.card,
  unitCost: 400, taxExempt: false, salesTax: 10,
  unitPayout: 480, purchaseDate: '2026-11-08',
}).finally(() => dealsCache.clear());

// A purchase logged before the pause, still waiting to be committed.
async function pendingFromBeforeThePause(conn) {
  PAUSED_PROVIDERS.delete('eb');
  try {
    return await log(conn);
  } finally {
    PAUSED_PROVIDERS.add('eb');
  }
}

let server;
let baseUrl;
beforeAll(async () => {
  server = harness.app().listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});
afterAll(() => server.close());

beforeEach(() => {
  harness.reset();
  vi.restoreAllMocks();
  dealsCache.clear();
  syncBlockedUntil.clear();
  PAUSED_PROVIDERS.clear();
  PAUSED_PROVIDERS.add('eb');
  process.env.CASHOUT_KEY_ENCRYPTION_KEY = TEST_ENCRYPTION_KEY;
  vi.spyOn(ebAdapter, 'fetchDeals').mockResolvedValue([liveDeal()]);
});

const call = async (method, path, body) => {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
};

describe('EB committing from the app is paused', () => {
  it('is paused for EB only, and the provider list says Log Purchase cannot commit through EB', () => {
    expect(appCommitsPaused('eb')).toBe(true);
    expect(appCommitsPaused('p4d')).toBe(false);
    const eb = listAvailableCashouts().find((p) => p.id === 'eb');
    expect(eb.supportsCommits).toBe(false);
  });

  it('Log Purchase with a tracking number only records the purchase and sale, sending nothing to EB', async () => {
    const conn = seed();
    const commitSpy = vi.spyOn(ebAdapter, 'createCommit');
    const trackSpy = vi.spyOn(ebAdapter, 'submitTracking');

    const result = await log(conn, [TRACKING]);

    expect(commitSpy).not.toHaveBeenCalled();
    expect(trackSpy).not.toHaveBeenCalled();
    expect(result).toMatchObject({ recordedOnly: true, commitPending: false, commitment: null });
    expect(result.sale.tracking_number).toBe(TRACKING);
    expect(result.inventory.qty_purchased).toBe(2);
    expect(harness.db.cashoutCommitment).toHaveLength(0);
  });

  it('Log Purchase with no tracking saves no pending commitment, and adding tracking later asks nothing', async () => {
    const conn = seed();
    const result = await log(conn);
    expect(result).toMatchObject({ recordedOnly: true, commitPending: false, commitment: null });
    expect(harness.db.cashoutCommitment).toHaveLength(0);

    const edited = await call('PUT', `/api/sales/${result.sale.id}`, { tracking_number: TRACKING });
    expect(edited.status).toBe(200);
    expect(edited.body.cashout_commit_pending).toBeUndefined();
  });

  it('a purchase pending from before the pause is not offered for commit when tracking is added', async () => {
    const conn = seed();
    const commitSpy = vi.spyOn(ebAdapter, 'createCommit');
    const { sale } = await pendingFromBeforeThePause(conn);

    const edited = await call('PUT', `/api/sales/${sale.id}`, { tracking_number: TRACKING });
    expect(edited.status).toBe(200);
    expect(edited.body.cashout_commit_pending).toBeUndefined();

    const action = await call('POST', `/api/sales/${sale.id}/actions/add_outbound_tracking`, { tracking_number: '9400111899223397521787' });
    expect(action.body.cashout_commit_pending).toBeUndefined();
    expect(commitSpy).not.toHaveBeenCalled();
    expect(harness.db.cashoutCommitment[0].status).toBe('pending');
  });

  it('refuses to commit a pending purchase from the app, sending nothing to EB', async () => {
    const conn = seed();
    const commitSpy = vi.spyOn(ebAdapter, 'createCommit');
    const trackSpy = vi.spyOn(ebAdapter, 'submitTracking');
    const { sale, commitment } = await pendingFromBeforeThePause(conn);
    await call('PUT', `/api/sales/${sale.id}`, { tracking_number: TRACKING });

    const res = await call('POST', `/api/cashouts/commitments/${commitment.id}/commit`, {});

    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/paused/i);
    expect(commitSpy).not.toHaveBeenCalled();
    expect(trackSpy).not.toHaveBeenCalled();
    expect(harness.db.cashoutCommitment[0].status).toBe('pending');
  });

  it('Mark committed works with Commit on, and offers no tracking send', async () => {
    const conn = seed();
    vi.spyOn(ebAdapter, 'listCommits').mockResolvedValue({ commits: [] });
    const trackSpy = vi.spyOn(ebAdapter, 'submitTracking');
    const { sale, commitment } = await pendingFromBeforeThePause(conn);
    await call('PUT', `/api/sales/${sale.id}`, { tracking_number: TRACKING });

    const marked = await call('POST', `/api/cashouts/commitments/${commitment.id}/mark-committed`);

    expect(marked.status).toBe(200);
    expect(marked.body.commitment).toMatchObject({ status: 'active' });
    expect(marked.body.tracking_send).toBeNull();
    expect(trackSpy).not.toHaveBeenCalled();
  });

  it('To-Do does not ask to commit a pending EB purchase', async () => {
    const conn = seed();
    const { sale } = await pendingFromBeforeThePause(conn);
    await call('PUT', `/api/sales/${sale.id}`, { tracking_number: TRACKING });

    const res = await call('GET', '/api/todos?today=2026-11-10');

    expect(res.status).toBe(200);
    const all = JSON.stringify(res.body);
    expect(all).not.toMatch(/commit_pending|deal_closed_unshipped/);
    expect(todos).toBeTruthy();
  });

  it('LA and Points4Days are unaffected: still record-only, as before', () => {
    const p4d = listAvailableCashouts().find((p) => p.id === 'p4d');
    expect(p4d.supportsCommits).toBe(false);
  });
});
