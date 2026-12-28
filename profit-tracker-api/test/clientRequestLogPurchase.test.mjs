// Cashout Log Purchase sent twice with the same request_id (a double tap, or a
// retry after the reply was lost): one purchase, one commit with the cashout,
// and the second reply is the first one.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
// EB committing from the app is paused for users until the EB rework
// (appCommits.js); these tests cover the commit code kept for it.
require('../services/cashouts/appCommits').PAUSED_PROVIDERS.delete('eb');
const harness = require('../../qa/harness.cjs');
const { encryptKey } = require('../services/cashouts/crypto');
const ebAdapter = require('../services/cashouts/eb');
const { dealsCache, syncBlockedUntil } = require('../services/cashouts/service');

const TEST_ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const GROUP = 'cashout-platform-1';
const REQUEST = '6f1c3c1e-8a4b-4d61-9d0e-2f6a7b8c9d01';

function seed() {
  harness.db.platform.push({ id: GROUP, user_id: harness.ids.user, name: 'EB (cashout)', type: 'Cashout', fee_pct: 0, workflow_preset: 'CASHOUT' });
  harness.db.cashoutConnection.push({
    id: 'conn-1', user_id: harness.ids.user, provider: 'eb', display_name: 'EB Primary',
    encrypted_key: encryptKey('live_test_key_1234'), key_last4: '1234', status: 'active',
    platform_id: GROUP, last_synced_at: new Date(), last_error: null, created_at: new Date(), updated_at: new Date(),
  });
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
  process.env.CASHOUT_KEY_ENCRYPTION_KEY = TEST_ENCRYPTION_KEY;
  vi.spyOn(ebAdapter, 'fetchDeals').mockResolvedValue([{
    id: '2000', name: 'PS5 Pro', payout: 495, retail: 400, status: 'active',
    expiresAt: new Date(Date.now() + 86400000).toISOString(), items: [{ id: '101', name: 'PS5 Pro' }],
  }]);
  seed();
});

const logPurchase = async (extra = {}) => {
  const res = await fetch(`${baseUrl}/api/cashouts/connections/conn-1/log-purchase`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      deal_id: '2000', item_id: '101', deal_name: 'PS5 Pro', item_name: 'PS5 Pro', quantity: 2,
      tracking_codes: [], vendor_id: harness.ids.vendor, payment_method_id: harness.ids.card,
      unit_cost: 400, sales_tax: 10, unit_payout: 480, purchase_date: '2026-11-08', ...extra,
    }),
  });
  return { status: res.status, body: await res.json() };
};
const purchases = () => harness.db.inventory.filter((i) => i.product_name === 'PS5 Pro');

describe('Log Purchase with a request_id', () => {
  it('a repeat with the same request_id saves one purchase and returns the first reply', async () => {
    const first = await logPurchase({ request_id: REQUEST });
    const second = await logPurchase({ request_id: REQUEST });
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.body).toEqual(first.body);
    expect(purchases()).toHaveLength(1);
    expect(harness.db.cashoutCommitment).toHaveLength(1);
  });

  it('a repeat after a commit does not raise the commitment', async () => {
    const commit = vi.spyOn(ebAdapter, 'createCommit').mockResolvedValue({ id: 'commit-uuid-1', item_id: 101, quantity: 2, created_at: 1732924800 });
    vi.spyOn(ebAdapter, 'submitTracking').mockResolvedValue({ ok: true });
    const update = vi.spyOn(ebAdapter, 'updateCommit');
    // The commit checks the payout against the deal's current one ($495).
    const first = await logPurchase({ request_id: REQUEST, tracking_codes: ['1Z999AA10123456784'], unit_payout: 495 });
    const second = await logPurchase({ request_id: REQUEST, tracking_codes: ['1Z999AA10123456784'], unit_payout: 495 });
    expect(first.status).toBe(201);
    expect(second.body).toEqual(first.body);
    expect(commit).toHaveBeenCalledTimes(1);
    expect(update).not.toHaveBeenCalled();
    expect(purchases()).toHaveLength(1);
  });

  it('two at once with the same request_id save one purchase', async () => {
    const [a, b] = await Promise.all([logPurchase({ request_id: REQUEST }), logPurchase({ request_id: REQUEST })]);
    expect(purchases()).toHaveLength(1);
    expect([a.status, b.status].sort()).toContain(201);
    expect([a.status, b.status].every((s) => s === 201 || s === 409)).toBe(true);
  });

  it('a failed log frees the request_id for a retry', async () => {
    const bad = await logPurchase({ request_id: REQUEST, unit_payout: 0 });
    expect(bad.status).toBe(400);
    const retry = await logPurchase({ request_id: REQUEST });
    expect(retry.status).toBe(201);
    expect(purchases()).toHaveLength(1);
  });

  it('refuses a request_id that is not a uuid', async () => {
    expect((await logPurchase({ request_id: 'nope' })).status).toBe(400);
    expect(purchases()).toHaveLength(0);
  });
});

describe('Log Purchase of an order not charged yet', () => {
  it.each([
    ['not charged yet', { not_charged_yet: true }, true, null],
    ['charged on another day', { card_charged_date: '2026-11-20' }, false, '2026-11-20'],
  ])('saves %s from the website form', async (_label, extra, flag, date) => {
    expect((await logPurchase(extra)).status).toBe(201);
    const [saved] = purchases();
    expect(saved.not_charged_yet).toBe(flag);
    expect(saved.card_charged_date?.toISOString().slice(0, 10) ?? null).toBe(date);
  });

  it('refuses the tick with a tracking number, and saves nothing', async () => {
    const res = await logPurchase({ not_charged_yet: true, tracking_codes: ['1Z999AA10123456784'] });
    expect(res.status).toBe(400);
    expect(purchases()).toHaveLength(0);
    expect(harness.db.cashoutCommitment).toHaveLength(0);
  });
});
