// Delivery emails for packages shipped straight to a cash-out (Amazon to
// "NEW CASTLE, DE" while the user lives in CA): the cash-out sale moves to
// Delivered to Provider and the purchase is not put On Hand. Past ones put
// On Hand are taken back by the repair pass. On Postgres.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:net';
import EmbeddedPostgres from 'embedded-postgres';

const require = createRequire(import.meta.url);
const { PrismaClient } = require('@prisma/client');

let pg, prisma, automations, review, automation, tracking, user, p4d;
const SETTINGS = { updateShipping: true, returnReminders: false, homeState: 'CA' };
const TRACKING = '1ZCASH0UT0000001';

const freePort = async () => {
  const socket = createServer();
  await new Promise((r) => socket.listen(0, '127.0.0.1', r));
  const { port } = socket.address();
  await new Promise((r) => socket.close(r));
  return port;
};

let n = 0;
// A purchase on its way, its order email (delivered) linked to it, and
// optionally a cash-out sale committed for it.
async function setup({ shipTo, sale = 'AWAITING_SHIPMENT', saleTracking = null, receiving = 'INBOUND', status = 'delivered' } = {}) {
  n += 1;
  const inv = await prisma.inventory.create({ data: {
    user_id: user.id, product_name: `Apple Watch ${n}`, purchase_date: new Date('2026-11-20T12:00:00Z'), unit_purchase_cost: 299, qty_purchased: 1,
    qty_on_hand: sale ? 0 : 1, receiving_status: receiving, tracking_number: receiving === 'INBOUND' ? TRACKING : null,
  } });
  const s = sale ? await prisma.sales.create({ data: {
    inventory_id: inv.id, platform_id: p4d.id, quantity: 1, unit_price: 320, unit_price_decimal: 320, sale_date: new Date('2026-11-20T12:00:00Z'),
    workflow_type: 'CASHOUT', workflow_status: sale, tracking_number: saleTracking,
  } }) : null;
  const order = await prisma.emailOrder.create({ data: {
    user_id: user.id, key: `amazon:113-${n}`, merchant: 'amazon', order_number: `113-000000${n}`, type: 'purchase', status,
    last_seen: new Date('2026-11-24T19:30:00Z'), tracking_numbers: [TRACKING], ship_to: shipTo, match_state: 'linked',
  } });
  await prisma.emailMatch.create({ data: { user_id: user.id, order_id: order.id, record_type: 'purchase', record_ids: [inv.id], score: 90, band: 'high', reasons: [], state: 'linked', auto: true } });
  return { inv, sale: s, order };
}
const reload = async ({ inv, sale }) => ({
  inv: await prisma.inventory.findUnique({ where: { id: inv.id } }),
  sale: sale ? await prisma.sales.findUnique({ where: { id: sale.id } }) : null,
});

describe('cash-out deliveries from email', () => {
  beforeAll(async () => {
    const port = await freePort();
    const dir = await mkdtemp(join(tmpdir(), 'profittracker-cashout-delivery-qa-'));
    pg = new EmbeddedPostgres({ databaseDir: join(dir, 'db'), port, user: 'postgres', password: 'isolated-qa-only', persistent: true, initdbFlags: ['--encoding=UTF8', '--locale=C'], onLog: () => {}, onError: () => {} });
    await pg.initialise();
    await pg.start();
    await pg.createDatabase('cashout_delivery_qa');
    const url = `postgresql://postgres:isolated-qa-only@127.0.0.1:${port}/cashout_delivery_qa`;
    execFileSync(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy'], { env: { ...process.env, DATABASE_URL: url, DIRECT_URL: url }, stdio: 'pipe' });
    prisma = new PrismaClient({ datasources: { db: { url } } });
    require.cache[require.resolve('../prisma.js')] = { id: 'prisma', filename: require.resolve('../prisma.js'), loaded: true, exports: prisma };
    automations = require('../services/email/automations.js');
    review = require('../services/email/review.js');
    automation = require('../services/automation.js');
    tracking = require('../services/tracking.js');
  }, 120000);

  afterAll(async () => {
    await prisma?.$disconnect();
    await pg?.stop();
  });

  beforeEach(async () => {
    for (const t of ['emailMatch', 'emailOrder', 'activityLog', 'sales', 'inventory', 'platform']) await prisma[t].deleteMany({});
    await prisma.user.deleteMany({});
    user = await prisma.user.create({ data: { email: 'cashout-delivery-qa@example.test' } });
    p4d = await prisma.platform.create({ data: { user_id: user.id, name: 'Points4Days', type: 'Cashout' } });
  });

  it('shipped to another state: the cash-out sale is Delivered to Provider and the purchase stays off On Hand', async () => {
    const rec = await setup({ shipTo: 'NEW CASTLE, DE' });
    const summary = await automations.applyOrderUpdates(prisma, user.id, SETTINGS);
    expect(summary).toMatchObject({ delivered: 0, toProvider: 1 });
    const { inv, sale } = await reload(rec);
    expect(inv.receiving_status).toBe('INBOUND');
    expect(sale).toMatchObject({ workflow_status: 'DELIVERED_TO_PROVIDER', tracking_number: TRACKING });
    expect(sale.delivered_at.toISOString()).toBe('2026-11-24T19:30:00.000Z');
    // Two steps tagged with the order; only the one the sale is at now is in To check.
    const log = await prisma.activityLog.findMany({ where: { user_id: user.id, source: 'email' }, orderBy: { created_at: 'asc' } });
    expect(log.map((e) => [e.record_type, e.detail.action, e.detail.to])).toEqual([
      ['sale', 'add_outbound_tracking', 'OUTBOUND'], ['sale', 'mark_delivered', 'DELIVERED_TO_PROVIDER'],
    ]);
    expect(log.every((e) => e.detail.email_order_id === rec.order.id)).toBe(true);
    expect(log.map((e) => e.review_via)).toEqual(['replaced', null]);
    // Applied once: a second run changes nothing.
    expect(await automations.applyOrderUpdates(prisma, user.id, SETTINGS)).toMatchObject({ delivered: 0, toProvider: 0 });
  });

  it('shipped to another state with no cash-out sale yet: nothing is put On Hand', async () => {
    const rec = await setup({ shipTo: 'NEW CASTLE, DE', sale: null });
    expect(await automations.applyOrderUpdates(prisma, user.id, SETTINGS)).toMatchObject({ delivered: 0, toProvider: 0 });
    expect((await reload(rec)).inv.receiving_status).toBe('INBOUND');
  });

  it('shipped home: On Hand as before, and a cash-out sale waiting to be shipped by the user is left alone', async () => {
    const rec = await setup({ shipTo: 'SACRAMENTO, CA' });
    expect(await automations.applyOrderUpdates(prisma, user.id, SETTINGS)).toMatchObject({ delivered: 1, toProvider: 0 });
    const { inv, sale } = await reload(rec);
    expect(inv.receiving_status).toBe('ON_HAND');
    expect(sale.workflow_status).toBe('AWAITING_SHIPMENT');
  });

  it('no ship-to in the email: a cash-out sale with the same tracking number counts; without it, On Hand as before', async () => {
    const same = await setup({ shipTo: null, sale: 'OUTBOUND', saleTracking: TRACKING });
    const other = await setup({ shipTo: null, sale: 'OUTBOUND', saleTracking: '1ZSOMETHINGELSE01' });
    await automations.applyOrderUpdates(prisma, user.id, SETTINGS);
    const a = await reload(same);
    expect([a.inv.receiving_status, a.sale.workflow_status]).toEqual(['INBOUND', 'DELIVERED_TO_PROVIDER']);
    const b = await reload(other);
    expect([b.inv.receiving_status, b.sale.workflow_status]).toEqual(['ON_HAND', 'OUTBOUND']);
  });

  it('no home state set: an unknown destination keeps the old behaviour', async () => {
    const rec = await setup({ shipTo: 'NEW CASTLE, DE' });
    await automations.applyOrderUpdates(prisma, user.id, { ...SETTINGS, homeState: null });
    expect((await reload(rec)).inv.receiving_status).toBe('ON_HAND');
  });

  it('the repair takes back a past On Hand from a cash-out delivery and moves the sale on; home ones are kept', async () => {
    // As the old code did it: both put On Hand.
    const away = await setup({ shipTo: 'NEW CASTLE, DE' });
    const home = await setup({ shipTo: 'SACRAMENTO, CA', sale: null });
    await automations.applyOrderUpdates(prisma, user.id, { ...SETTINGS, homeState: null });
    expect((await reload(away)).inv.receiving_status).toBe('ON_HAND');
    expect((await reload(home)).inv.receiving_status).toBe('ON_HAND');
    // The user had already said it looked right.
    const wrong = await prisma.activityLog.findFirst({ where: { record_id: away.inv.id, detail: { path: ['action'], equals: 'mark_delivered' } } });
    await automation.confirmEntries(user.id, [wrong.id]);

    expect(await automations.repairCashoutDeliveries(prisma, user.id, SETTINGS)).toBe(1);
    const fixed = await reload(away);
    expect(fixed.inv.receiving_status).toBe('INBOUND');
    expect(fixed.inv.received_at).toBeNull();
    expect(fixed.sale.workflow_status).toBe('DELIVERED_TO_PROVIDER');
    expect((await reload(home)).inv.receiving_status).toBe('ON_HAND');

    const old = await prisma.activityLog.findUnique({ where: { id: wrong.id } });
    expect(old).toMatchObject({ review_state: 'rejected', review_via: 'repair' });
    expect(old.undone_at).not.toBeNull();
    const undo = await prisma.activityLog.findFirst({ where: { reverts_id: wrong.id } });
    expect(undo).toMatchObject({ source: 'email', review_state: 'confirmed', review_via: 'repair' });
    // The sale's latest step waits in To check.
    const open = await prisma.activityLog.findMany({ where: { user_id: user.id, source: 'email', review_state: null, undone_at: null, record_type: 'sale' } });
    expect(open.map((e) => e.detail.action).sort()).toEqual(['mark_delivered']);

    // Nothing left to repair.
    expect(await automations.repairCashoutDeliveries(prisma, user.id, SETTINGS)).toBe(0);
  });

  it('the repair leaves a purchase changed by hand since', async () => {
    const away = await setup({ shipTo: 'NEW CASTLE, DE' });
    await automations.applyOrderUpdates(prisma, user.id, { ...SETTINGS, homeState: null });
    await prisma.inventory.update({ where: { id: away.inv.id }, data: { received_at: new Date('2026-11-26T12:00:00Z') } });
    expect(await automations.repairCashoutDeliveries(prisma, user.id, SETTINGS)).toBe(0);
    const { inv, sale } = await reload(away);
    expect([inv.receiving_status, sale.workflow_status]).toEqual(['ON_HAND', 'AWAITING_SHIPMENT']);
  });

  it('confirming records how: one check mark, or All look right', async () => {
    const a = await setup({ shipTo: 'SACRAMENTO, CA', sale: null });
    const b = await setup({ shipTo: 'SACRAMENTO, CA', sale: null });
    const c = await setup({ shipTo: 'SACRAMENTO, CA', sale: null });
    await automations.applyOrderUpdates(prisma, user.id, SETTINGS);
    const ids = (await prisma.activityLog.findMany({ where: { user_id: user.id }, orderBy: { created_at: 'asc' } })).map((e) => e.id);
    expect(ids).toHaveLength(3);
    await automation.confirmEntries(user.id, [ids[0]]);
    await automation.confirmEntries(user.id, ids.slice(1));
    const via = await prisma.activityLog.findMany({ where: { id: { in: ids } } });
    expect(Object.fromEntries(via.map((e) => [e.id, e.review_via]))).toEqual({ [ids[0]]: 'one', [ids[1]]: 'all', [ids[2]]: 'all' });
    // A confirmed one can still be taken back.
    await review.rejectEntry(user.id, ids[0]);
    const back = await prisma.inventory.findFirst({ where: { id: { in: [a.inv.id, b.inv.id, c.inv.id] }, receiving_status: 'INBOUND' } });
    expect(back).not.toBeNull();
  });

  describe('the carrier tracking check', () => {
    const UPS = '1Z999AA10123456784';
    const delivered = { UPS: { isConfigured: () => true, trackByNumber: async () => ({ status: 'Delivered', events: [], deliveredAt: '2026-11-24T19:30:00.000Z' }) } };
    const check = () => tracking.refreshSharedTracking({ prisma, userId: user.id, trackingNumber: UPS, clients: delivered });
    const inbound = (data = {}) => prisma.inventory.create({ data: {
      user_id: user.id, product_name: 'Apple Watch', purchase_date: new Date('2026-11-20T12:00:00Z'), unit_purchase_cost: 299, qty_purchased: 1, qty_on_hand: 0,
      receiving_status: 'INBOUND', tracking_number: UPS, ...data,
    } });
    const cashoutSale = (inv, data = {}) => prisma.sales.create({ data: {
      inventory_id: inv.id, platform_id: p4d.id, quantity: 1, unit_price: 320, unit_price_decimal: 320, sale_date: new Date('2026-11-20T12:00:00Z'),
      workflow_type: 'CASHOUT', workflow_status: 'OUTBOUND', ...data,
    } });
    const homeState = (state) => prisma.user.update({ where: { id: user.id }, data: { accounting_preferences: JSON.stringify({ emailAutomation: { homeState: state } }) } });

    it('a cash-out sale shares the tracking number: the sale is Delivered to Provider, the purchase is not On Hand', async () => {
      const inv = await inbound();
      const sale = await cashoutSale(inv, { tracking_number: UPS });
      const result = await check();
      expect(result.advanced).toEqual([{ kind: 'sale', id: sale.id, from: 'OUTBOUND', to: 'DELIVERED_TO_PROVIDER' }]);
      expect((await prisma.inventory.findUnique({ where: { id: inv.id } })).receiving_status).toBe('INBOUND');
      expect((await prisma.sales.findUnique({ where: { id: sale.id } })).workflow_status).toBe('DELIVERED_TO_PROVIDER');
    });

    it("the order email ships to another state than home: not On Hand", async () => {
      await homeState('CA');
      const inv = await inbound({ qty_on_hand: 1 });
      await prisma.emailOrder.create({ data: { user_id: user.id, key: 'amazon:113-77', merchant: 'amazon', type: 'purchase', status: 'shipped', tracking_numbers: [UPS], ship_to: 'NEW CASTLE, DE' } });
      const result = await check();
      expect(result.advanced).toEqual([]);
      expect((await prisma.inventory.findUnique({ where: { id: inv.id } })).receiving_status).toBe('INBOUND');
    });

    it('shipped home, or nothing says otherwise: On Hand as before', async () => {
      await homeState('CA');
      const inv = await inbound({ qty_on_hand: 1 });
      await prisma.emailOrder.create({ data: { user_id: user.id, key: 'amazon:113-78', merchant: 'amazon', type: 'purchase', status: 'shipped', tracking_numbers: [UPS], ship_to: 'SACRAMENTO, CA' } });
      // A cash-out sale the user will ship themselves (no tracking yet) doesn't count.
      await cashoutSale(inv, { workflow_status: 'AWAITING_SHIPMENT' });
      await check();
      expect((await prisma.inventory.findUnique({ where: { id: inv.id } })).receiving_status).toBe('ON_HAND');
    });

    it('two purchases in one box: only the one going to the cash-out stays off On Hand', async () => {
      const toCashout = await inbound();
      await cashoutSale(toCashout, { tracking_number: UPS });
      const mine = await inbound({ product_name: 'Charger', qty_on_hand: 1 });
      await check();
      expect((await prisma.inventory.findUnique({ where: { id: toCashout.id } })).receiving_status).toBe('INBOUND');
      expect((await prisma.inventory.findUnique({ where: { id: mine.id } })).receiving_status).toBe('ON_HAND');
    });
  });
});
