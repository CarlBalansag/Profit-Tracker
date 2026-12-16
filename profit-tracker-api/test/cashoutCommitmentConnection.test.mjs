// A commitment row names its cash-out, so lookups join the connection. Only
// its id, provider and name are read: never the saved key (encrypted_key) or
// the saved deal list (cached_deals, ~100 KB for EB), so neither reaches the
// browser or an AI assistant, and the database doesn't send them each time.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const harness = require('../../qa/harness.cjs');
const { encryptKey } = require('../services/cashouts/crypto');
const { dealsCache } = require('../services/cashouts/service');
const ebAdapter = require('../services/cashouts/eb');
const commits = require('../services/cashouts/commits');
const pendingCommit = require('../services/cashouts/pendingCommit');
const { ids } = harness;

let server;
let baseUrl;
beforeAll(async () => {
  server = harness.app().listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});
afterAll(() => server.close());

const SALE_B = '44444444-4444-4444-8444-4444444444bb';
let encrypted;
beforeEach(() => {
  harness.reset();
  vi.restoreAllMocks();
  dealsCache.clear();
  process.env.CASHOUT_KEY_ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  encrypted = encryptKey('live_test_key_1234');
  const { db } = harness;
  db.apiKey.push({ id: 'qa-api-key', user_id: ids.user, allow_cashout_writes: true });
  db.cashoutConnection.push({
    id: 'conn-1', user_id: ids.user, provider: 'eb', display_name: 'EB Primary', encrypted_key: encrypted,
    key_last4: '1234', status: 'active', platform_id: ids.platform, last_error: null,
    cached_deals: { deals: [{ id: '2000', name: 'Saved deal list', items: [{ id: '101', name: 'PS5 Pro' }] }] },
    created_at: new Date(), updated_at: new Date(),
  });
  // The fixture sale is committed; a second sale of the same purchase is
  // logged but not committed yet (no tracking).
  Object.assign(db.sales[0], { tracking_number: '1Z999AA10123456784' });
  db.sales.push({ ...db.sales[0], id: SALE_B, quantity: 1, tracking_number: null });
  const row = (id, saleId, status, extra = {}) => ({
    id, user_id: ids.user, connection_id: 'conn-1', sale_id: saleId, external_deal_id: '2000', external_item_id: '101',
    open_item_id: '101', external_commitment_id: null, quantity: 1, status, tracking_codes: [], commit_error: null,
    created_at: new Date('2026-12-01T10:00:00Z'), updated_at: new Date('2026-12-01T10:00:00Z'), ...extra,
  });
  db.cashoutCommitment.push(
    row('cm-a', ids.sale, 'active', { external_commitment_id: 'eb-1', tracking_codes: ['1Z999AA10123456784'] }),
    row('cm-p', SALE_B, 'pending'),
  );
  vi.spyOn(ebAdapter, 'fetchDeals').mockResolvedValue([]);
});

const send = async (method, path, body) => {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  return { status: res.status, text, body: text ? JSON.parse(text) : null };
};
let rpc = 1;
const callTool = async (name, args = {}) => {
  const { body } = await send('POST', '/mcp', { jsonrpc: '2.0', id: rpc++, method: 'tools/call', params: { name, arguments: args } });
  return { isError: Boolean(body.result?.isError), text: body.result?.content?.[0]?.text || '' };
};

const expectNoSecrets = (text) => {
  expect(text).not.toContain('encrypted_key');
  expect(text).not.toContain('cached_deals');
  expect(text).not.toContain(encrypted);
  expect(text).not.toContain('Saved deal list');
};

describe('commitment rows and their cash-out connection', () => {
  it('GET /api/cashouts/commitments names the cash-out without its key or saved deals', async () => {
    const res = await send('GET', '/api/cashouts/commitments');
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(2);
    for (const commitment of res.body) {
      expect(commitment.connection).toEqual({ id: 'conn-1', provider: 'eb', display_name: 'EB Primary' });
    }
    expectNoSecrets(res.text);
  });

  it('list_cashout_commitments and commit_cashout_purchase send no key or saved deals to the assistant', async () => {
    const list = await callTool('list_cashout_commitments');
    expect(list.isError).toBe(false);
    expect(JSON.parse(list.text).map((c) => c.id).sort()).toEqual(['cm-a', 'cm-p']);
    expectNoSecrets(list.text);

    // EB commits are paused, so nothing is sent; the lookup still runs.
    const commit = await callTool('commit_cashout_purchase', { commitment_id: 'cm-p', tracking_codes: ['9400111899223397521787'] });
    expectNoSecrets(commit.text);
  });

  it('every commitment lookup reads only the connection id, provider and name', async () => {
    await send('GET', '/api/cashouts/commitments');
    await pendingCommit.previewPending(ids.user, 'cm-p');
    expect(await pendingCommit.pendingForSale(SALE_B)).toBeNull(); // EB commits are paused
    expect(await pendingCommit.pendingForPurchase(ids.inventory, '9400111899223397521787')).toBeNull();
    expect(await commits.trackingChangedForSale(ids.sale, '9400111899223397521787')).toMatchObject({ commitment_id: 'cm-a', cashout: 'EB Primary' });
    expect(await commits.lowerOfferForSale(ids.sale)).toMatchObject({ commitment_id: 'cm-a', cashout: 'EB Primary' });
    await callTool('commit_cashout_purchase', { commitment_id: 'cm-p', tracking_codes: ['9400111899223397521787'] });
    await callTool('commit_cashout_purchase', { purchase_id: ids.inventory, tracking_codes: ['9400111899223397521787'] });
    // Deleting a sale or purchase with an active commitment warns by name.
    const saleDelete = await send('DELETE', `/api/sales/${ids.sale}`);
    expect(saleDelete.status).toBe(200);
    expect(saleDelete.text).toContain('EB Primary');
    const purchaseDelete = await send('DELETE', `/api/inventory/${ids.inventory}`);
    expect(purchaseDelete.status).toBe(200);

    const lookups = harness.calls
      .filter((c) => c.model === 'cashoutCommitment')
      .map((c) => c.args?.include?.connection ?? c.args?.select?.connection)
      .filter(Boolean);
    expect(lookups.length).toBeGreaterThanOrEqual(10);
    for (const connection of lookups) {
      expect(connection).toEqual({ select: expect.any(Object) });
      expect(Object.keys(connection.select).every((key) => ['id', 'provider', 'display_name'].includes(key))).toBe(true);
    }
  });
});
