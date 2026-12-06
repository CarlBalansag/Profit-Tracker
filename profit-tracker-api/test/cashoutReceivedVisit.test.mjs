// Each real LA / Points4Days deals check also reads the site's Received items
// (same signed-in session). The received read runs on its own: it never fails
// or delays the deals, a failed deals check skips it, and only one runs per
// connection at a time. In-memory harness.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const harness = require('../../qa/harness.cjs');
const { encryptKey } = require('../services/cashouts/crypto');
const laAdapter = require('../services/cashouts/la');
const p4dAdapter = require('../services/cashouts/p4d');
const ebAdapter = require('../services/cashouts/eb');
const { dealsCache, syncBlockedUntil, fetchConnectionDeals, receivedReads } = require('../services/cashouts/service');

const TEST_ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const HOUR = 60 * 60 * 1000;
const DEALS = [{ id: '700', name: 'Switch 2', payout: 410, retail: 450, status: 'active', items: [] }];
const RAW_ROW = {
  f_id: 'L1', f_receipt: 'R100', f_created: 'Wed Dec 02 2026 10:15:00 -0800', f_item: 'Some item', f_qty: 1,
  f_ext_total: null, f_price: 300, f_commission: 20, f_status: 'Received', f_verified: 1, f_void: 0, f_paid: 0,
  f_tracking: '1ZRECEIVEDVISIT01',
};
let server;
let baseUrl;

const addConnection = (id, provider, extra = {}) => {
  harness.db.cashoutConnection.push({
    id, user_id: harness.ids.user, provider, display_name: provider.toUpperCase(),
    encrypted_key: encryptKey(provider === 'eb' ? 'live_key_eb' : JSON.stringify({ email: 'qa@example.invalid', password: 'qa-only' })),
    key_last4: '1234', status: 'active', platform_id: null, last_synced_at: null, last_error: null, cached_deals: null,
    received_checked_at: null, received_last_error: null, created_at: new Date(), updated_at: new Date(), ...extra,
  });
};
const conn = (id) => harness.db.cashoutConnection.find((c) => c.id === id);
const settle = async (id) => { await receivedReads.get(id); };

beforeAll(async () => {
  server = harness.app().listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});
afterAll(() => server.close());

beforeEach(() => {
  harness.reset();
  dealsCache.clear();
  syncBlockedUntil.clear();
  receivedReads.clear();
  vi.restoreAllMocks();
  process.env.CASHOUT_KEY_ENCRYPTION_KEY = TEST_ENCRYPTION_KEY;
});

describe('received items are read on each real LA / Points4Days check', () => {
  it('a Points4Days deals check also reads received items', async () => {
    vi.spyOn(p4dAdapter, 'fetchDeals').mockResolvedValue(DEALS);
    const received = vi.spyOn(p4dAdapter, 'fetchReceivedItems').mockResolvedValue([RAW_ROW]);
    addConnection('conn-p4d', 'p4d');

    const result = await fetchConnectionDeals(harness.ids.user, 'conn-p4d');
    await settle('conn-p4d');

    expect(result.deals).toEqual(DEALS);
    expect(received).toHaveBeenCalledTimes(1);
    expect(harness.db.cashoutReceivedItem).toHaveLength(1);
    expect(harness.db.cashoutReceivedItem[0]).toMatchObject({ connection_id: 'conn-p4d', line_id: 'L1' });
    expect(conn('conn-p4d').received_checked_at).toBeTruthy();
    expect(receivedReads.has('conn-p4d')).toBe(false);
  });

  it('Sync now reads both', async () => {
    vi.spyOn(laAdapter, 'fetchDeals').mockResolvedValue(DEALS);
    const received = vi.spyOn(laAdapter, 'fetchReceivedItems').mockResolvedValue([RAW_ROW]);
    addConnection('conn-la', 'la');

    const res = await fetch(`${baseUrl}/api/cashouts/connections/conn-la/sync`, { method: 'POST', headers: { 'Content-Type': 'application/json' } });
    expect(res.status).toBe(200);
    expect((await res.json()).deals).toEqual(DEALS);
    await settle('conn-la');

    expect(received).toHaveBeenCalledTimes(1);
    expect(harness.db.cashoutReceivedItem).toHaveLength(1);
  });

  it('a received-items failure keeps the deals and records the error', async () => {
    vi.spyOn(p4dAdapter, 'fetchDeals').mockResolvedValue(DEALS);
    vi.spyOn(p4dAdapter, 'fetchReceivedItems').mockRejectedValue(new Error('Points4Days Received items page is down.'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    addConnection('conn-p4d', 'p4d');

    const result = await fetchConnectionDeals(harness.ids.user, 'conn-p4d');
    await settle('conn-p4d');

    expect(result.deals).toEqual(DEALS);
    expect(result.isStale).toBe(false);
    expect(conn('conn-p4d').received_last_error).toBe('Points4Days Received items page is down.');
    expect(conn('conn-p4d').last_error).toBeNull();
    expect(conn('conn-p4d').last_synced_at).toBeTruthy();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(receivedReads.has('conn-p4d')).toBe(false);
  });

  it('a deals failure skips the received read', async () => {
    vi.spyOn(p4dAdapter, 'fetchDeals').mockRejectedValue(new Error('Points4Days returned HTTP 503.'));
    const received = vi.spyOn(p4dAdapter, 'fetchReceivedItems').mockResolvedValue([RAW_ROW]);
    addConnection('conn-p4d', 'p4d');

    await expect(fetchConnectionDeals(harness.ids.user, 'conn-p4d')).rejects.toThrow('HTTP 503');

    expect(received).not.toHaveBeenCalled();
    expect(receivedReads.has('conn-p4d')).toBe(false);
  });

  it('a cached (not due) deals answer reads nothing', async () => {
    const deals = vi.spyOn(p4dAdapter, 'fetchDeals').mockResolvedValue(DEALS);
    const received = vi.spyOn(p4dAdapter, 'fetchReceivedItems').mockResolvedValue([RAW_ROW]);
    addConnection('conn-p4d', 'p4d', { last_synced_at: new Date(Date.now() - HOUR), cached_deals: DEALS });

    const result = await fetchConnectionDeals(harness.ids.user, 'conn-p4d');

    expect(result.deals).toEqual(DEALS);
    expect(deals).not.toHaveBeenCalled();
    expect(received).not.toHaveBeenCalled();
  });

  it('EB never reads received items', async () => {
    vi.spyOn(ebAdapter, 'fetchDeals').mockResolvedValue(DEALS);
    addConnection('conn-eb', 'eb');
    expect(ebAdapter.fetchReceivedItems).toBeUndefined();

    const result = await fetchConnectionDeals(harness.ids.user, 'conn-eb');

    expect(result.deals).toEqual(DEALS);
    expect(receivedReads.size).toBe(0);
    expect(harness.db.cashoutReceivedItem).toHaveLength(0);
  });

  it('a read still running for the connection is not started twice', async () => {
    vi.spyOn(p4dAdapter, 'fetchDeals').mockResolvedValue(DEALS);
    let release;
    const received = vi.spyOn(p4dAdapter, 'fetchReceivedItems').mockImplementation(() => new Promise((resolve) => { release = () => resolve([RAW_ROW]); }));
    addConnection('conn-p4d', 'p4d');

    const first = await fetchConnectionDeals(harness.ids.user, 'conn-p4d');
    const second = await fetchConnectionDeals(harness.ids.user, 'conn-p4d', { forceRefresh: true });

    // The deals came back while the received read was still waiting.
    expect(first.deals).toEqual(DEALS);
    expect(second.deals).toEqual(DEALS);
    expect(received).toHaveBeenCalledTimes(1);
    release();
    await settle('conn-p4d');
    expect(harness.db.cashoutReceivedItem).toHaveLength(1);
    expect(receivedReads.has('conn-p4d')).toBe(false);
  });
});

describe('GET /api/cashouts/received', () => {
  const addRow = (extra) => harness.db.cashoutReceivedItem.push({
    id: `row-${harness.db.cashoutReceivedItem.length + 1}`, user_id: harness.ids.user, connection_id: 'conn-p4d', provider: 'p4d',
    line_id: `L${harness.db.cashoutReceivedItem.length + 1}`, qty: 1, void: false, sale_id: null, tracking_numbers: [],
    created_on: new Date('2026-12-02T18:15:00Z'), verified: true, paid: false, match_state: 'unmatched', baseline: false,
    first_seen_at: new Date(), updated_at: new Date(), ...extra,
  });

  it('summarises checks and received quantities per sale, only for the signed-in user', async () => {
    const checkedAt = new Date('2026-12-02T22:05:00Z');
    addConnection('conn-p4d', 'p4d', { received_checked_at: checkedAt, received_last_error: 'Sign-in failed' });
    addConnection('conn-eb', 'eb');
    addConnection('conn-other', 'la', { user_id: harness.ids.other });
    addRow({ sale_id: harness.ids.sale, qty: 1 });
    addRow({ sale_id: harness.ids.sale, qty: 1, created_on: new Date('2026-12-03T18:15:00Z') });
    addRow({ sale_id: harness.ids.sale, qty: 5, void: true });
    addRow({ sale_id: null, qty: 4 });
    addRow({ user_id: harness.ids.other, connection_id: 'conn-other', provider: 'la', sale_id: harness.ids.sale, qty: 9 });

    const res = await fetch(`${baseUrl}/api/cashouts/received`);
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.connections).toEqual([{
      id: 'conn-p4d', name: 'Points4Days', provider: 'p4d', checked_at: checkedAt.toISOString(), error: 'Sign-in failed',
    }]);
    expect(Object.keys(body.sales)).toEqual([harness.ids.sale]);
    expect(body.sales[harness.ids.sale]).toEqual({
      provider_name: 'Points4Days', received_on: '2026-12-03T18:15:00.000Z', received_qty: 2, quantity: 2,
    });
    expect(JSON.stringify(body)).not.toMatch(/encrypted|key_last4|qa-only/);
  });

  it('returns empty lists when nothing is connected', async () => {
    const body = await (await fetch(`${baseUrl}/api/cashouts/received`)).json();
    expect(body).toEqual({ connections: [], sales: {} });
  });
});
