// "Not charged yet" on real Postgres: the migration over saved purchases, and
// the flip and its undo through real booleans, dates and row locks.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTestDatabase } from './setup/testDatabase.mjs';

const require = createRequire(import.meta.url);
const { PrismaClient } = require('@prisma/client');
let db;
let activityLog;
let transitions;
let user;
let card;
beforeAll(async () => {
  const { url } = await createTestDatabase();
  db = new PrismaClient({ datasources: { db: { url } } });
  const path = require.resolve('../prisma.js');
  require.cache[path] = { id: path, filename: path, loaded: true, exports: db };
  activityLog = require('../services/activityLog');
  transitions = require('../services/statusTransitions');
  user = await db.user.create({ data: { email: `not-charged-${Date.now()}@example.invalid` } });
  card = await db.paymentMethod.create({ data: { user_id: user.id, name: 'QA Card', type: 'Credit', due_day: 10, statement_close_day: 15 } });
}, 180000);
afterAll(async () => { await db?.$disconnect(); });

const buy = (over = {}) => db.inventory.create({ data: { user_id: user.id, payment_method_id: card.id, product_name: 'Item', qty_purchased: 1, qty_on_hand: 1, unit_purchase_cost: 10.55, purchase_date: new Date('2026-12-10T12:00:00Z'), receiving_status: 'PURCHASED', ...over } });
const again = (id) => db.inventory.findUnique({ where: { id } });

describe('not charged yet on Postgres', () => {
  it('the migration leaves saved purchases charged, with nothing else touched', async () => {
    const made = await buy();
    const read = async () => (await db.$queryRaw`SELECT to_jsonb(t) AS row FROM "Inventory" t WHERE id = ${made.id}`)[0].row;
    const { not_charged_yet: _f, card_charged_date: _d, ...before } = await read();
    for (const c of ['not_charged_yet', 'card_charged_date']) await db.$executeRawUnsafe(`ALTER TABLE "Inventory" DROP COLUMN "${c}"`);
    const sql = readFileSync(join(import.meta.dirname, '../prisma/migrations/20261228000000_not_charged_yet/migration.sql'), 'utf8');
    for (const step of sql.replace(/^--.*$/gm, '').split(';').map((s) => s.trim()).filter(Boolean)) await db.$executeRawUnsafe(step);
    expect(await read()).toEqual({ ...before, not_charged_yet: false, card_charged_date: null });
  });

  it('tracking on a sale charges the purchase; undo and redo carry it along', async () => {
    const made = await buy({ not_charged_yet: true, qty_on_hand: 0 });
    const market = await db.platform.create({ data: { user_id: user.id, name: 'QA Market', type: 'Marketplace' } });
    const sale = await db.sales.create({ data: { inventory_id: made.id, platform_id: market.id, quantity: 1, unit_price: 20, sale_date: new Date('2026-12-11T12:00:00Z'), workflow_type: 'STANDARD_MARKETPLACE', workflow_status: 'AWAITING_SHIPMENT' } });
    const entry = await db.$transaction(async (tx) => {
      const result = await transitions.applyTransition(tx, 'sale', sale, 'add_outbound_tracking', { tracking_number: 'T1', user_id: user.id });
      return activityLog.logStatus(tx, user.id, 'sale', sale, result);
    });
    const charged = await again(made.id);
    expect(charged.not_charged_yet).toBe(false);
    expect(charged.card_charged_date).toBeInstanceOf(Date);
    await activityLog.undoActivity(user.id, entry.id);
    expect(await again(made.id)).toMatchObject({ not_charged_yet: true, card_charged_date: null });
    await activityLog.undoActivity(user.id, (await db.activityLog.findUnique({ where: { id: entry.id } })).undone_by);
    expect(await again(made.id)).toMatchObject({ not_charged_yet: false, card_charged_date: charged.card_charged_date });
  });

  it('shipping a sale while its purchase is being edited waits, instead of a deadlock', async () => {
    const made = await buy({ not_charged_yet: true, qty_on_hand: 0 });
    const market = await db.platform.create({ data: { user_id: user.id, name: 'QA Market 2', type: 'Marketplace' } });
    const sale = await db.sales.create({ data: { inventory_id: made.id, platform_id: market.id, quantity: 1, unit_price: 20, sale_date: new Date('2026-12-11T12:00:00Z'), workflow_type: 'STANDARD_MARKETPLACE', workflow_status: 'AWAITING_SHIPMENT' } });
    const pause = () => new Promise((resolve) => setTimeout(resolve, 600));
    const edit = db.$transaction(async (tx) => {
      await tx.inventory.update({ where: { id: made.id }, data: { order_number: 'A-1' } });
      await pause();
      await tx.sales.update({ where: { id: sale.id }, data: { unit_price: 21 } });
    }, { timeout: 15000 });
    await new Promise((resolve) => setTimeout(resolve, 150));
    const ship = db.$transaction(async (tx) => {
      const result = await transitions.applyTransition(tx, 'sale', sale, 'add_outbound_tracking', { tracking_number: 'T2', user_id: user.id });
      await pause();
      return activityLog.logStatus(tx, user.id, 'sale', sale, result);
    }, { timeout: 15000 });
    expect((await Promise.allSettled([edit, ship])).map((r) => r.reason?.message ?? r.status)).toEqual(['fulfilled', 'fulfilled']);
    expect(await again(made.id)).toMatchObject({ order_number: 'A-1', not_charged_yet: false });
  });

  it('the day it is charged is the user\'s own day', async () => {
    await db.notificationSettings.create({ data: { user_id: user.id, timezone: 'America/Los_Angeles' } });
    const made = await buy({ not_charged_yet: true });
    const { settleShipped } = require('../services/cardCharge');
    await db.inventory.update({ where: { id: made.id }, data: { receiving_status: 'INBOUND' } });
    // 11 pm on Dec 31 in Los Angeles.
    await db.$transaction((tx) => settleShipped(tx, user.id, { inventory: [made.id] }, { now: new Date('2027-01-01T07:00:00Z') }));
    expect((await again(made.id)).card_charged_date.toISOString().slice(0, 10)).toBe('2026-12-31');
  });
});
