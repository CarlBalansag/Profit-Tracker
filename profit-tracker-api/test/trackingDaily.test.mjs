import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';

const require = createRequire(import.meta.url);
const harness = require('../../qa/harness.cjs');
const daily = require('../services/trackingDaily');

const { ids } = harness;
const UPS = '1Z999AA10123456784';
const UPS_BOX = '1Z999AA10123456785';
const FEDEX = '123456789012';
const USPS = '9400111899561234567890';

// 17:30 UTC on 2026-12-16 is 12:30 in New York (EST).
const NOW = new Date('2026-12-16T17:30:00Z');
const at = (iso) => new Date(iso);

// A fake carrier client: answers per tracking number, counts lookups.
function client(answers = {}, fallback = { status: 'In Transit', events: [] }) {
  return {
    isConfigured: () => true,
    trackByNumber: vi.fn(async (n) => {
      const answer = answers[n] ?? fallback;
      if (answer instanceof Error) throw answer;
      return { events: [], deliveredAt: null, estimatedDelivery: null, ...answer };
    }),
  };
}
const lookups = (...clients) => clients.reduce((sum, c) => sum + c.trackByNumber.mock.calls.length, 0);

const purchase = (fields = {}) => {
  const row = {
    ...structuredClone(harness.db.inventory[0]), id: randomUUID(), user_id: ids.user, product_name: 'Test Purchase',
    tracking_number: UPS, receiving_status: 'INBOUND', cancelled_at: null, tracking_info: null,
    receiving_status_changed_at: at('2026-12-10T12:00:00Z'), purchase_date: at('2026-12-01T12:00:00Z'),
    qty_on_hand: 1, qty_purchased: 1, is_listed: false, ...fields,
  };
  harness.db.inventory.push(row);
  return row;
};
const sale = (inventoryId, fields = {}) => {
  const row = {
    ...structuredClone(harness.db.sales[0]), id: randomUUID(), inventory_id: inventoryId,
    workflow_type: 'STANDARD_MARKETPLACE', workflow_status: 'OUTBOUND', status: 'OUTBOUND',
    tracking_number: UPS, extra_tracking_numbers: [], extra_tracking_info: null, tracking_info: null,
    cancelled_at: null, workflow_status_changed_at: at('2026-12-10T12:00:00Z'), sale_date: at('2026-12-05T12:00:00Z'),
    delivery_reverted_at: null, delivery_reverted_tracking: null, ...fields,
  };
  harness.db.sales.push(row);
  return row;
};
const byId = (model, id) => harness.db[model].find((row) => row.id === id);
const run = (clients, extra = {}) => daily.runDailyTracking({ prisma: harness.prisma, now: NOW, clients, ...extra });
const activity = () => harness.db.activityLog.filter((entry) => entry.source === 'carrier');

beforeEach(() => {
  harness.reset();
  daily.resetDailyTracking();
  // The fixture rows would be picked up too; start from nothing on the way.
  harness.db.inventory[0].tracking_number = null;
  harness.db.sales.length = 0;
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('runDailyTracking window', () => {
  it('does nothing before 12:00 or from 21:00 user time', async () => {
    purchase();
    const ups = client();
    for (const iso of ['2026-12-16T16:59:00Z', '2026-12-17T02:00:00Z']) {
      const result = await daily.runDailyTracking({ prisma: harness.prisma, now: at(iso), clients: { UPS: ups } });
      expect(result.looked_up).toBe(0);
    }
    expect(lookups(ups)).toBe(0);
    expect(harness.db.notificationSent).toHaveLength(0);
  });

  it('missing or invalid time zone uses New York', async () => {
    purchase();
    const ups = client();
    // No settings row: 17:30Z is 12:30 in New York, so it runs.
    expect((await run({ UPS: ups })).looked_up).toBe(1);
    harness.db.inventory.at(-1).tracking_info = null;
    harness.db.notificationSettings.push({ user_id: ids.user, timezone: 'Not/AZone' });
    daily.resetDailyTracking();
    expect((await run({ UPS: ups })).looked_up).toBe(1);
    // A real far-east zone is still before noon at 17:30Z the other way round: 02:30 next day in Tokyo is past 21:00.
    harness.db.notificationSettings[0].timezone = 'Asia/Tokyo';
    daily.resetDailyTracking();
    harness.db.inventory.at(-1).tracking_info = null;
    expect((await run({ UPS: ups })).looked_up).toBe(0);
  });

  it("uses each user's own zone", async () => {
    purchase();
    harness.db.notificationSettings.push({ user_id: ids.user, timezone: 'America/Los_Angeles' }); // 09:30
    const ups = client();
    expect((await run({ UPS: ups })).looked_up).toBe(0);
    harness.db.notificationSettings[0].timezone = 'Europe/London'; // 17:30
    daily.resetDailyTracking();
    expect((await run({ UPS: ups })).looked_up).toBe(1);
  });

  it('writes the tracking-run status row once a day', async () => {
    purchase();
    await run({ UPS: client() });
    await run({ UPS: client() });
    expect(harness.db.notificationSent.filter((row) => row.key === 'tracking-run:2026-12-16')).toHaveLength(1);
  });
});

describe('runDailyTracking lookups', () => {
  it('looks up OUTBOUND sales and PRE_ORDER/PURCHASED/INBOUND purchases once per tracking number', async () => {
    const a = purchase({ tracking_number: UPS, receiving_status: 'INBOUND' });
    purchase({ tracking_number: UPS, receiving_status: 'PURCHASED' }); // same box, one lookup
    purchase({ tracking_number: FEDEX, receiving_status: 'PRE_ORDER' });
    purchase({ tracking_number: USPS, receiving_status: 'ON_HAND' }); // not on its way
    purchase({ tracking_number: '1Z999AA10123456799', receiving_status: 'INBOUND', cancelled_at: new Date() });
    sale(a.id, { tracking_number: '999999999998' });
    const awaiting = purchase({ tracking_number: null });
    sale(awaiting.id, { tracking_number: '1Z999AA10123456788', workflow_status: 'AWAITING_SHIPMENT' });
    const ups = client();
    const fedex = client();
    const usps = client();
    const result = await run({ UPS: ups, FedEx: fedex, USPS: usps });
    expect(ups.trackByNumber.mock.calls.map(([n]) => n)).toEqual([UPS]);
    expect(fedex.trackByNumber.mock.calls.map(([n]) => n).sort()).toEqual(['999999999998', FEDEX].sort());
    expect(usps.trackByNumber).not.toHaveBeenCalled();
    expect(result.looked_up).toBe(3);
    expect(result.users).toBeGreaterThanOrEqual(1);
    expect(byId('inventory', a.id).tracking_info).toMatchObject({ carrier: 'UPS', status: 'In Transit' });
  });

  it("moves delivered records and logs them with source carrier and the carrier's reason", async () => {
    const p = purchase();
    const owner = purchase({ tracking_number: FEDEX });
    const s = sale(owner.id, { tracking_number: FEDEX });
    const ups = client({ [UPS]: { status: 'Delivered', deliveredAt: '2026-12-15T15:00:00Z' } });
    const fedex = client({ [FEDEX]: { status: 'Delivered', deliveredAt: '2026-12-15T16:00:00Z' } });
    const result = await run({ UPS: ups, FedEx: fedex });
    expect(byId('inventory', p.id).receiving_status).toBe('ON_HAND');
    expect(byId('sales', s.id).workflow_status).toBe('WAITING_FOR_PAYMENT');
    expect(result.delivered).toBe(3);
    const entries = activity();
    expect(entries).toHaveLength(3);
    expect(entries.find((e) => e.record_id === p.id).detail.reason).toMatchObject({ kind: 'carrier', carrier: 'UPS', tracking_number: UPS, carrier_status: 'Delivered' });
  });

  it('skips packages already looked up since noon today, older than 60 days, restricted or unrecognized, and carriers without keys', async () => {
    const fresh = purchase({ tracking_number: UPS, tracking_info: { carrier: 'UPS', trackable: true, status: 'In Transit', checkedAt: '2026-12-16T17:10:00Z' } });
    // Yesterday afternoon and this morning (before noon) don't count as "since noon today".
    const yesterday = purchase({ tracking_number: '1Z999AA10123456786', tracking_info: { carrier: 'UPS', trackable: true, status: 'In Transit', checkedAt: '2026-12-15T20:00:00Z' } });
    const morning = purchase({ tracking_number: '1Z999AA10123456787', tracking_info: { carrier: 'UPS', trackable: true, status: 'In Transit', checkedAt: '2026-12-16T15:00:00Z' } });
    purchase({ tracking_number: '1Z999AA10123456790', receiving_status_changed_at: at('2026-09-01T12:00:00Z') });
    purchase({ tracking_number: '1Z999AA10123456791', receiving_status_changed_at: null, purchase_date: at('2026-09-01T12:00:00Z') });
    purchase({ tracking_number: '1Z999AA10123456792', tracking_info: { carrier: 'UPS', trackable: false, reason: 'restricted', checkedAt: '2026-12-01T12:00:00Z' } });
    purchase({ tracking_number: '1Z999AA10123456793', tracking_info: { carrier: 'UPS', trackable: false, reason: 'unrecognized', checkedAt: '2026-12-01T12:00:00Z' } });
    purchase({ tracking_number: 'not-a-real-number' });
    purchase({ tracking_number: FEDEX }); // FedEx has no keys
    const ups = client();
    const fedex = { isConfigured: () => false, trackByNumber: vi.fn() };
    const result = await run({ UPS: ups, FedEx: fedex });
    expect(ups.trackByNumber.mock.calls.map(([n]) => n).sort()).toEqual(['1Z999AA10123456786', '1Z999AA10123456787']);
    expect(fedex.trackByNumber).not.toHaveBeenCalled();
    expect(result.looked_up).toBe(2);
    expect(result.skipped).toBe(7);
    expect(byId('inventory', fresh.id).tracking_info.checkedAt).toBe('2026-12-16T17:10:00Z');
    expect(byId('inventory', yesterday.id).tracking_info.checkedAt).toBe(NOW.toISOString());
    expect(byId('inventory', morning.id).tracking_info.checkedAt).toBe(NOW.toISOString());
  });

  it('looks up the oldest check first', async () => {
    purchase({ tracking_number: '1Z999AA10123456786', tracking_info: { trackable: true, checkedAt: '2026-12-15T20:00:00Z' } });
    purchase({ tracking_number: '1Z999AA10123456787', tracking_info: null });
    purchase({ tracking_number: '1Z999AA10123456788', tracking_info: { trackable: true, checkedAt: '2026-12-14T20:00:00Z' } });
    const ups = client();
    await run({ UPS: ups });
    expect(ups.trackByNumber.mock.calls.map(([n]) => n)).toEqual(['1Z999AA10123456787', '1Z999AA10123456788', '1Z999AA10123456786']);
  });

  it('pauses a carrier for an hour after rate_limited (longer with Retry-After) and keeps going with others', async () => {
    purchase({ tracking_number: UPS });
    purchase({ tracking_number: '1Z999AA10123456786' });
    purchase({ tracking_number: FEDEX });
    const limited = Object.assign(new Error('slow down'), { status: 429, retryAfter: 7200 });
    const ups = client({}, limited);
    const fedex = client();
    const result = await run({ UPS: ups, FedEx: fedex });
    // One UPS lookup hit the limit, the second UPS package was not tried, FedEx went on.
    expect(lookups(ups)).toBe(1);
    expect(lookups(fedex)).toBe(1);
    expect(result.paused).toBeGreaterThanOrEqual(1);
    expect(harness.db.inventory.filter((row) => row.tracking_number === UPS && row.tracking_info)).toHaveLength(0);
    // Still paused 30 minutes and 90 minutes later (2 hours from Retry-After), free again after.
    const later = (minutes) => daily.runDailyTracking({ prisma: harness.prisma, now: new Date(NOW.getTime() + minutes * 60000), clients: { UPS: ups, FedEx: fedex } });
    await later(30);
    await later(90);
    expect(lookups(ups)).toBe(1);
    await later(125);
    expect(lookups(ups)).toBe(2);
  });

  it('pauses for an hour when the carrier gave no Retry-After', async () => {
    purchase({ tracking_number: UPS });
    const limited = Object.assign(new Error('slow down'), { status: 429 });
    const ups = client({}, limited);
    await run({ UPS: ups });
    const later = (minutes) => daily.runDailyTracking({ prisma: harness.prisma, now: new Date(NOW.getTime() + minutes * 60000), clients: { UPS: ups } });
    await later(30);
    expect(lookups(ups)).toBe(1);
    await later(61);
    expect(lookups(ups)).toBe(2);
  });

  it('a lookup error writes nothing and moves nothing', async () => {
    const p = purchase();
    const ups = client({}, new Error('network down'));
    const result = await run({ UPS: ups });
    expect(result.looked_up).toBe(1);
    expect(byId('inventory', p.id).tracking_info).toBeNull();
    expect(byId('inventory', p.id).receiving_status).toBe('INBOUND');
    expect(activity()).toHaveLength(0);
    // Not retried every 5 minutes: once per local day, then again the next day.
    await run({ UPS: ups });
    await daily.runDailyTracking({ prisma: harness.prisma, now: new Date(NOW.getTime() + 3600000), clients: { UPS: ups } });
    expect(lookups(ups)).toBe(1);
    const tomorrow = new Date(NOW.getTime() + 86400000);
    await daily.runDailyTracking({ prisma: harness.prisma, now: tomorrow, clients: { UPS: ups } });
    expect(lookups(ups)).toBe(2);
  });

  it('saves a restricted answer so the next run skips it', async () => {
    const p = purchase({ tracking_number: USPS });
    const usps = client({}, Object.assign(new Error('denied'), { restricted: true }));
    await run({ USPS: usps });
    expect(byId('inventory', p.id).tracking_info).toMatchObject({ trackable: false, reason: 'restricted' });
    byId('inventory', p.id).tracking_info.checkedAt = '2026-12-10T12:00:00Z';
    await run({ USPS: usps });
    expect(lookups(usps)).toBe(1);
  });

  it('skips a reverted delivery', async () => {
    const p = purchase({
      receiving_status_changed_at: at('2026-12-10T12:00:00Z'),
      delivery_reverted_at: at('2026-12-11T12:00:00Z'), delivery_reverted_tracking: UPS,
    });
    const ups = client({ [UPS]: { status: 'Delivered', deliveredAt: '2026-12-15T15:00:00Z' } });
    const result = await run({ UPS: ups });
    expect(byId('inventory', p.id).receiving_status).toBe('INBOUND');
    expect(byId('inventory', p.id).tracking_info).toMatchObject({ status: 'Delivered' });
    expect(result.delivered).toBe(0);
    expect(activity()).toHaveLength(0);
  });

  it("purchase shipped to a cash-out isn't put On Hand; its cash-out sale moves", async () => {
    const p = purchase({ tracking_number: UPS });
    const s = sale(p.id, { tracking_number: UPS, workflow_type: 'CASHOUT' });
    const ups = client({ [UPS]: { status: 'Delivered', deliveredAt: '2026-12-15T15:00:00Z' } });
    await run({ UPS: ups });
    expect(byId('inventory', p.id).receiving_status).toBe('INBOUND');
    expect(byId('sales', s.id).workflow_status).toBe('DELIVERED_TO_PROVIDER');
  });

  it('a sale with an extra box not yet delivered stays OUTBOUND', async () => {
    const owner = purchase({ tracking_number: null });
    const s = sale(owner.id, { tracking_number: FEDEX, extra_tracking_numbers: [UPS_BOX] });
    const ups = client({ [UPS_BOX]: { status: 'In Transit' } });
    const fedex = client({ [FEDEX]: { status: 'Delivered', deliveredAt: '2026-12-15T15:00:00Z' } });
    const result = await run({ UPS: ups, FedEx: fedex });
    expect(lookups(ups)).toBe(1);
    expect(byId('sales', s.id).workflow_status).toBe('OUTBOUND');
    expect(byId('sales', s.id).extra_tracking_info[UPS_BOX]).toMatchObject({ status: 'In Transit' });
    expect(byId('sales', s.id).tracking_info).toMatchObject({ status: 'Delivered' });
    expect(result.delivered).toBe(0);
    // Next day the box arrives too, and the sale moves.
    ups.trackByNumber.mockResolvedValue({ status: 'Delivered', events: [], deliveredAt: '2026-12-16T15:00:00Z' });
    const tomorrow = new Date(NOW.getTime() + 86400000);
    const next = await daily.runDailyTracking({ prisma: harness.prisma, now: tomorrow, clients: { UPS: ups, FedEx: fedex } });
    expect(next.delivered).toBe(1);
    expect(byId('sales', s.id).workflow_status).toBe('WAITING_FOR_PAYMENT');
  });

  it("a box's rate limit pauses that carrier too", async () => {
    const owner = purchase({ tracking_number: null });
    sale(owner.id, { tracking_number: FEDEX, extra_tracking_numbers: [UPS_BOX] });
    purchase({ tracking_number: UPS });
    const ups = client({}, Object.assign(new Error('slow'), { status: 429 }));
    const fedex = client();
    await run({ UPS: ups, FedEx: fedex });
    expect(lookups(ups)).toBe(1); // the box; the UPS purchase was not tried
  });

  it('stops starting new lookups once the budget is used up', async () => {
    purchase({ tracking_number: UPS });
    purchase({ tracking_number: '1Z999AA10123456786' });
    const ups = client();
    const result = await run({ UPS: ups }, { budgetMs: 0 });
    expect(lookups(ups)).toBe(0);
    expect(result.looked_up).toBe(0);
  });

  it("one user's failure doesn't stop the next user", async () => {
    purchase({ tracking_number: UPS });
    harness.db.user.push({ id: ids.other, email: 'other@example.com', username: 'other' });
    purchase({ user_id: ids.other, tracking_number: '1Z999AA10123456786' });
    const ups = client();
    ups.trackByNumber.mockRejectedValueOnce(new Error('boom'));
    const real = harness.prisma.inventory.findMany;
    harness.prisma.inventory.findMany = vi.fn(async (args) => {
      if (args?.where?.user_id === harness.db.user[0].id) throw new Error('db down for first user');
      return real(args);
    });
    try {
      const result = await run({ UPS: ups });
      expect(result.looked_up).toBe(1);
    } finally {
      harness.prisma.inventory.findMany = real;
    }
    expect(console.error).toHaveBeenCalled();
  });
});

describe('daily memory and reads', () => {
  const packageReads = () => harness.calls.filter((c) => (c.model === 'inventory' || c.model === 'sales') && c.op === 'findMany').length;

  it('a second call the same afternoon after a finished pass makes no package reads', async () => {
    purchase();
    const ups = client();
    await run({ UPS: ups });
    const before = packageReads();
    expect(before).toBeGreaterThan(0);
    await daily.runDailyTracking({ prisma: harness.prisma, now: new Date(NOW.getTime() + 300000), clients: { UPS: ups } });
    expect(packageReads()).toBe(before);
    // The next local day starts again.
    await daily.runDailyTracking({ prisma: harness.prisma, now: new Date(NOW.getTime() + 86400000), clients: { UPS: ups } });
    expect(packageReads()).toBeGreaterThan(before);
  });

  it('a user with a paused carrier is not marked finished', async () => {
    purchase({ tracking_number: UPS });
    purchase({ tracking_number: '1Z999AA10123456786' });
    const ups = client({}, Object.assign(new Error('slow'), { status: 429 }));
    await run({ UPS: ups });
    const before = packageReads();
    // While the pause lasts the user's packages are not read again...
    await daily.runDailyTracking({ prisma: harness.prisma, now: new Date(NOW.getTime() + 300000), clients: { UPS: ups } });
    await daily.runDailyTracking({ prisma: harness.prisma, now: new Date(NOW.getTime() + 30 * 60000), clients: { UPS: ups } });
    expect(packageReads()).toBe(before);
    // ...and once it ends they are.
    await daily.runDailyTracking({ prisma: harness.prisma, now: new Date(NOW.getTime() + 65 * 60000), clients: { UPS: ups } });
    expect(packageReads()).toBeGreaterThan(before);
  });

  it('a purchase without a tracking number is not read from the database', async () => {
    purchase({ tracking_number: null });
    await run({ UPS: client() });
    const read = harness.calls.find((c) => c.model === 'inventory' && c.op === 'findMany' && c.args.select);
    expect(read.args.where.tracking_number).toEqual({ not: null });
  });

  it('writes no status row when no carrier is configured', async () => {
    purchase();
    await run({ UPS: { isConfigured: () => false, trackByNumber: vi.fn() } });
    expect(harness.db.notificationSent.filter((row) => row.key.startsWith('tracking-run:'))).toHaveLength(0);
  });

  it('reads only the columns it needs', async () => {
    purchase();
    await run({ UPS: client() });
    const reads = harness.calls.filter((c) => (c.model === 'inventory' || c.model === 'sales') && c.op === 'findMany' && c.args.select);
    expect(reads.length).toBeGreaterThanOrEqual(2);
  });

  it('writes the status row even when the user has nothing to look up', async () => {
    await run({ UPS: client() });
    expect(harness.db.notificationSent.filter((row) => row.key === 'tracking-run:2026-12-16')).toHaveLength(1);
  });

  it("doesn't move a cancelled purchase that shares a number with a live one", async () => {
    const live = purchase();
    const cancelled = purchase({ cancelled_at: new Date('2026-12-12T12:00:00Z') });
    const ups = client({ [UPS]: { status: 'Delivered', deliveredAt: '2026-12-15T15:00:00Z' } });
    await run({ UPS: ups });
    expect(byId('inventory', live.id).receiving_status).toBe('ON_HAND');
    expect(byId('inventory', cancelled.id).receiving_status).toBe('INBOUND');
    expect(byId('inventory', cancelled.id).tracking_info).toMatchObject({ status: 'Delivered' });
  });
});

describe('carrier problems', () => {
  it('an Exception logs one problem entry, and not again the next day', async () => {
    const p = purchase({ product_name: 'Broken Box' });
    const ups = client({ [UPS]: { status: 'Exception' } });
    const result = await run({ UPS: ups });
    expect(result.problems).toBe(1);
    const entries = activity();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ kind: 'event', record_type: 'purchase', record_id: p.id });
    expect(entries[0].detail).toMatchObject({
      action: 'carrier_problem', product_name: 'Broken Box',
      reason: { kind: 'carrier', carrier: 'UPS', tracking_number: UPS, carrier_status: 'Exception' },
    });
    const tomorrow = new Date(NOW.getTime() + 86400000);
    const next = await daily.runDailyTracking({ prisma: harness.prisma, now: tomorrow, clients: { UPS: ups } });
    expect(lookups(ups)).toBe(2);
    expect(next.problems).toBe(0);
    expect(activity()).toHaveLength(1);
    // After it recovers and fails again, it is a new problem.
    ups.trackByNumber.mockResolvedValueOnce({ status: 'In Transit', events: [] });
    const third = new Date(NOW.getTime() + 2 * 86400000);
    await daily.runDailyTracking({ prisma: harness.prisma, now: third, clients: { UPS: ups } });
    const fourth = new Date(NOW.getTime() + 3 * 86400000);
    await daily.runDailyTracking({ prisma: harness.prisma, now: fourth, clients: { UPS: ups } });
    expect(activity()).toHaveLength(2);
  });

  it('goes on the OUTBOUND sale when the number has one, one entry per package', async () => {
    const p = purchase({ tracking_number: UPS });
    const s = sale(p.id, { tracking_number: UPS });
    const ups = client({ [UPS]: { status: 'Exception' } });
    await run({ UPS: ups });
    const entries = activity();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ record_type: 'sale', record_id: s.id });
  });
});

describe('server log lines', () => {
  const lines = (spy) => spy.mock.calls.map((call) => call.join(' '));

  it('a pause names the carrier and when it ends, and the totals count it per carrier', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    purchase({ tracking_number: UPS });
    purchase({ tracking_number: '1Z999AA10123456786' });
    const result = await run({ UPS: client({}, Object.assign(new Error('slow'), { status: 429 })) });
    expect(result.paused_by_carrier).toEqual({ UPS: 2 });
    expect(lines(warn).some((line) => line.includes('[tracking] UPS rate limited'))).toBe(true);
    expect(lines(warn).some((line) => line.includes(UPS))).toBe(false);
    expect(lines(warn).some((line) => line.includes('[tracking-daily]') && line.includes('UPS') && line.includes('2026-12-16T18:30:00.000Z'))).toBe(true);
  });

  it('a run that did something logs one totals line without tracking numbers', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    purchase();
    daily.startDailyTracking({ prisma: harness.prisma, now: NOW, clients: { UPS: client() } });
    await daily.idle();
    const out = lines(log).filter((line) => line.includes('[tracking-daily]'));
    expect(out).toHaveLength(1);
    expect(out[0]).toContain('"looked_up":1');
    expect(out[0]).not.toContain(UPS);
  });

  it('a run that did nothing logs nothing', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    daily.startDailyTracking({ prisma: harness.prisma, now: NOW, clients: { UPS: client() } });
    await daily.idle();
    expect(lines(log).filter((line) => line.includes('[tracking-daily]'))).toHaveLength(0);
  });
});

describe('startDailyTracking', () => {
  it('a second start while running answers running', async () => {
    purchase();
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const ups = { isConfigured: () => true, trackByNumber: vi.fn(async () => { await gate; return { status: 'In Transit', events: [] }; }) };
    const deps = { prisma: harness.prisma, now: NOW, clients: { UPS: ups } };
    expect(daily.startDailyTracking(deps)).toEqual({ status: 'started' });
    expect(daily.startDailyTracking(deps)).toEqual({ status: 'running' });
    release();
    await daily.idle();
    expect(harness.db.notificationSent).toHaveLength(1);
    expect(daily.startDailyTracking({ ...deps, clients: {} })).toEqual({ status: 'started' });
    await daily.idle();
  });
});

describe('a box that changes carrier (FedEx, then USPS)', () => {
  const handoff = (fields = {}) => {
    const owner = purchase({ receiving_status: 'ON_HAND', tracking_number: null });
    return sale(owner.id, { tracking_number: FEDEX, handoff_tracking_numbers: [USPS], ...fields });
  };

  it('is delivered when USPS says so', async () => {
    const s = handoff();
    const result = await run({ FedEx: client(), USPS: client({ [USPS]: { status: 'Delivered' } }) });
    expect(result.delivered).toBe(1);
    expect(byId('sales', s.id).workflow_status).not.toBe('OUTBOUND');
    expect(activity().at(-1).detail.reason).toMatchObject({ carrier: 'USPS', tracking_number: USPS });
  });

  it('USPS asking to slow down pauses USPS only: FedEx is saved and nothing is held', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const s = handoff();
    const other = handoff({ tracking_number: '123456789013' });
    const usps = client({ [USPS]: Object.assign(new Error('slow'), { status: 429 }) });
    const result = await run({ FedEx: client(), USPS: usps });
    expect(result.paused).toBe(0);
    expect(lookups(usps)).toBe(1);
    expect(byId('sales', s.id).tracking_info).toMatchObject({ status: 'In Transit' });
    expect(byId('sales', other.id).tracking_info).toMatchObject({ status: 'In Transit' });
  });

  it('is followed by USPS alone when the first carrier cannot be looked up, once a day', async () => {
    const s = handoff({ tracking_number: '1234567890' }); // DHL: no API
    const usps = client({ [USPS]: { status: 'In Transit' } });
    await run({ USPS: usps });
    daily.resetDailyTracking();
    await run({ USPS: usps });
    expect(lookups(usps)).toBe(1);
    expect(byId('sales', s.id).extra_tracking_info[USPS]).toMatchObject({ status: 'In Transit' });
  });

  it('USPS is still asked when the FedEx lookup fails, and FedEx\'s last answer stays', async () => {
    const s = handoff({ tracking_info: { trackable: true, status: 'In Transit', checkedAt: '2026-12-01T17:30:00Z' } });
    const result = await run({ FedEx: client({ [FEDEX]: new Error('down') }), USPS: client({ [USPS]: { status: 'Out for Delivery' } }) });
    expect(result.delivered).toBe(0);
    expect(byId('sales', s.id).extra_tracking_info[USPS]).toMatchObject({ status: 'Out for Delivery' });
    expect(byId('sales', s.id).tracking_info).toMatchObject({ trackable: true, status: 'In Transit' });
  });

  it('a first carrier that refused the number is not asked again; USPS is', async () => {
    const s = handoff({ tracking_info: { trackable: false, reason: 'restricted', checkedAt: '2026-12-01T17:30:00Z' } });
    const fedex = client(); const usps = client({ [USPS]: { status: 'Delivered' } });
    await run({ FedEx: fedex, USPS: usps });
    expect(lookups(fedex)).toBe(0);
    expect(byId('sales', s.id).workflow_status).not.toBe('OUTBOUND');
  });

  it('a USPS problem is logged once, under the USPS number', async () => {
    handoff();
    const clients = { FedEx: client(), USPS: client({ [USPS]: { status: 'Exception' } }) };
    await run(clients);
    daily.resetDailyTracking();
    await run(clients, { now: at('2026-12-17T17:30:00Z') });
    const problems = activity().filter((entry) => entry.detail.action === 'carrier_problem');
    expect(problems).toHaveLength(1);
    expect(problems[0].detail.reason).toMatchObject({ carrier: 'USPS', tracking_number: USPS });
  });
});
