// A delivered email must not redo a delivery the user reverted (the mark on the
// record): neither the purchase to On Hand nor the cash-out sale to Delivered to
// Provider. On Postgres.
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

let pg, prisma, automations, review, tracking, user, p4d;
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

describe('delivered emails leave a reverted delivery alone', () => {
  beforeAll(async () => {
    const port = await freePort();
    const dir = await mkdtemp(join(tmpdir(), 'profittracker-email-revert-qa-'));
    pg = new EmbeddedPostgres({ databaseDir: join(dir, 'db'), port, user: 'postgres', password: 'isolated-qa-only', persistent: true, initdbFlags: ['--encoding=UTF8', '--locale=C'], onLog: () => {}, onError: () => {} });
    await pg.initialise();
    await pg.start();
    await pg.createDatabase('email_revert_qa');
    const url = `postgresql://postgres:isolated-qa-only@127.0.0.1:${port}/email_revert_qa`;
    execFileSync(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy'], { env: { ...process.env, DATABASE_URL: url, DIRECT_URL: url }, stdio: 'pipe' });
    prisma = new PrismaClient({ datasources: { db: { url } } });
    require.cache[require.resolve('../prisma.js')] = { id: 'prisma', filename: require.resolve('../prisma.js'), loaded: true, exports: prisma };
    automations = require('../services/email/automations.js');
  }, 120000);

  afterAll(async () => {
    await prisma?.$disconnect();
    await pg?.stop();
  });

  beforeEach(async () => {
    for (const t of ['emailMatch', 'emailOrder', 'activityLog', 'sales', 'inventory', 'platform']) await prisma[t].deleteMany({});
    await prisma.user.deleteMany({});
    user = await prisma.user.create({ data: { email: 'email-revert-qa@example.test' } });
    p4d = await prisma.platform.create({ data: { user_id: user.id, name: 'Points4Days', type: 'Cashout' } });
  });

  const MARK = { delivery_reverted_at: new Date(), delivery_reverted_tracking: TRACKING };

  it('does not put a reverted purchase On Hand', async () => {
    const rec = await setup({ shipTo: 'SACRAMENTO, CA', sale: null });
    await prisma.inventory.update({ where: { id: rec.inv.id }, data: MARK });
    expect(await automations.applyOrderUpdates(prisma, user.id, SETTINGS)).toMatchObject({ delivered: 0, toProvider: 0 });
    expect((await reload(rec)).inv.receiving_status).toBe('INBOUND');
    expect(await prisma.activityLog.count({ where: { user_id: user.id } })).toBe(0);
  });

  it('does not move a reverted cash-out sale to Delivered to Provider', async () => {
    const rec = await setup({ shipTo: 'NEW CASTLE, DE', sale: 'OUTBOUND', saleTracking: TRACKING });
    await prisma.sales.update({ where: { id: rec.sale.id }, data: MARK });
    expect(await automations.applyOrderUpdates(prisma, user.id, SETTINGS)).toMatchObject({ delivered: 0, toProvider: 0 });
    const { inv, sale } = await reload(rec);
    expect(sale.workflow_status).toBe('OUTBOUND');
    expect(inv.receiving_status).toBe('INBOUND');
    expect(await prisma.activityLog.count({ where: { user_id: user.id } })).toBe(0);
  });

  it('an automatic Inbound move keeps the mark, so the delivered email does not put it On Hand', async () => {
    const rec = await setup({ shipTo: 'SACRAMENTO, CA', sale: null });
    // Reverted back to Purchased by the user's undo, with its tracking number.
    const reverted = new Date(Date.now() - 60000);
    await prisma.inventory.update({ where: { id: rec.inv.id }, data: {
      receiving_status: 'PURCHASED', receiving_status_changed_at: new Date(Date.now() - 120000),
      delivery_reverted_at: reverted, delivery_reverted_tracking: TRACKING,
    } });
    const summary = await automations.applyOrderUpdates(prisma, user.id, SETTINGS);
    expect(summary).toMatchObject({ tracking: 1, delivered: 0 });
    const { inv } = await reload(rec);
    expect(inv.receiving_status).toBe('INBOUND');
    expect(require('../services/deliveryRevert').isDeliveryReverted('inventory', inv)).toBe(true);
  });

  it('without the mark it still moves', async () => {
    const rec = await setup({ shipTo: 'SACRAMENTO, CA', sale: null });
    expect(await automations.applyOrderUpdates(prisma, user.id, SETTINGS)).toMatchObject({ delivered: 1 });
    expect((await reload(rec)).inv.receiving_status).toBe('ON_HAND');
  });
});
