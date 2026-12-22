// Friends against a real (throwaway) Postgres with every migration applied:
// the tables, what a follower is allowed to see, and the /api/friends routes.
process.env.FRIENDS_RATE_LIMIT = '100000';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import EmbeddedPostgres from 'embedded-postgres';

const require = createRequire(import.meta.url);
const { PrismaClient } = require('@prisma/client');

const OWNER = '00000000-0000-4000-8000-0000000000f1';
const VIEWER = '00000000-0000-4000-8000-0000000000f2';
const STRANGER = '00000000-0000-4000-8000-0000000000f3';
let pg;
let db;

const freePort = () => new Promise((resolve, reject) => {
  const probe = createServer();
  probe.once('error', reject);
  probe.listen(0, '127.0.0.1', () => {
    const { port } = probe.address();
    probe.close(() => resolve(port));
  });
});

beforeAll(async () => {
  const directory = mkdtempSync(join(tmpdir(), 'profittracker-friends-'));
  const port = await freePort();
  pg = new EmbeddedPostgres({ databaseDir: join(directory, 'db'), port, user: 'postgres', password: 'isolated-qa-only', persistent: false, onLog: () => {}, onError: () => {} });
  await pg.initialise();
  await pg.start();
  await pg.createDatabase('friends_qa');
  const url = `postgresql://postgres:isolated-qa-only@127.0.0.1:${port}/friends_qa`;
  expect(new URL(url).hostname).toBe('127.0.0.1');
  execFileSync(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy'], {
    cwd: join(import.meta.dirname, '..'),
    env: { ...process.env, DATABASE_URL: url, DIRECT_URL: url },
    stdio: 'pipe',
  });
  db = new PrismaClient({ datasources: { db: { url } } });
  const prismaPath = require.resolve('../prisma.js');
  require.cache[prismaPath] = { id: prismaPath, filename: prismaPath, loaded: true, exports: db };
}, 180000);

afterAll(async () => {
  if (db) await db.$disconnect();
  if (pg) await pg.stop();
});

beforeEach(async () => {
  await db.$executeRaw`TRUNCATE "User" CASCADE`;
  await db.user.create({ data: { id: OWNER, username: 'owner-private', email: 'owner@example.invalid', handle: 'maya', display_name: 'Maya Chen' } });
  await db.user.create({ data: { id: VIEWER, username: 'viewer-private', email: 'viewer@example.invalid', handle: 'jordan', display_name: 'Jordan Reyes' } });
  await db.user.create({ data: { id: STRANGER, username: 'stranger-private', email: 'stranger@example.invalid', handle: 'dev', display_name: 'Dev Patel' } });
});

describe('friends schema', () => {
  it('stores each handle once', async () => {
    await expect(db.user.create({ data: { email: 'dupe@example.invalid', handle: 'maya', display_name: 'Other Maya' } }))
      .rejects.toMatchObject({ code: 'P2002' });
  });

  it('allows one follow per pair', async () => {
    await db.follow.create({ data: { follower_id: VIEWER, followee_id: OWNER } });
    await expect(db.follow.create({ data: { follower_id: VIEWER, followee_id: OWNER } }))
      .rejects.toMatchObject({ code: 'P2002' });
  });

  it('removes follows, blocks, settings and invites with the user', async () => {
    await db.follow.create({ data: { follower_id: STRANGER, followee_id: OWNER } });
    await db.follow.create({ data: { follower_id: OWNER, followee_id: STRANGER } });
    await db.followBlock.create({ data: { blocker_id: STRANGER, blocked_id: OWNER } });
    await db.followBlock.create({ data: { blocker_id: OWNER, blocked_id: STRANGER } });
    await db.friendSettings.create({ data: { user_id: STRANGER } });
    await db.friendInvite.create({ data: { user_id: STRANGER, token_hash: 'hash-1', expires_at: new Date(Date.now() + 86400000) } });

    await db.user.delete({ where: { id: STRANGER } });

    expect(await db.follow.count({ where: { OR: [{ follower_id: STRANGER }, { followee_id: STRANGER }] } })).toBe(0);
    expect(await db.followBlock.count({ where: { OR: [{ blocker_id: STRANGER }, { blocked_id: STRANGER }] } })).toBe(0);
    expect(await db.friendSettings.count({ where: { user_id: STRANGER } })).toBe(0);
    expect(await db.friendInvite.count({ where: { user_id: STRANGER } })).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// What a follower sees (services/friendsView.js)
// ---------------------------------------------------------------------------
const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
const MARKERS = ['SECRET-NOTE', 'ORDER-123', '1Z999SECRET', 'receipt.example', 'Buyer Secret', 'SALE-SECRET', 'PAYOUT-SECRET', 'Secret Card', 'secret-account', 'owner@example.invalid', 'owner-private'];
const noonDaysAgo = (n) => { const d = new Date(Date.now() - n * DAY); d.setUTCHours(12, 0, 0, 0); return d; };

async function addBuy(userId, name, { qty = 2, cost = 40, date = new Date(), created = new Date(Date.now() - 2 * DAY), ...extra } = {}) {
  return db.inventory.create({
    data: { user_id: userId, product_name: name, purchase_date: date, created_at: created, unit_purchase_cost: cost, qty_purchased: qty, qty_on_hand: qty, ...extra },
  });
}
async function addSaleFor(purchase, { qty = 1, price = 70, date = new Date(), ...extra } = {}) {
  return db.sales.create({ data: { inventory_id: purchase.id, quantity: qty, unit_price: price, sale_date: date, status: 'SOLD', ...extra } });
}
const setSettings = (userId, data) => db.friendSettings.upsert({ where: { user_id: userId }, create: { user_id: userId, ...data }, update: data });
const setFollow = (data) => db.follow.update({ where: { follower_id_followee_id: { follower_id: VIEWER, followee_id: OWNER } }, data });
const ids = (page) => page.items.map((item) => item.id);

describe('friendsView', () => {
  let view;
  let seed;

  beforeAll(() => { view = require('../services/friendsView'); });

  beforeEach(async () => {
    const walmart = await db.platform.create({ data: { user_id: OWNER, name: 'Walmart', type: 'Vendor' } });
    const ebay = await db.platform.create({ data: { user_id: OWNER, name: 'eBay', type: 'Marketplace' } });
    const card = await db.paymentMethod.create({ data: { user_id: OWNER, name: 'Secret Card 1234', type: 'Credit' } });
    const account = await db.account.create({ data: { user_id: OWNER, platform_id: walmart.id, name: 'secret-account' } });
    const buyer = await db.buyer.create({ data: { user_id: OWNER, name: 'Buyer Secret' } });
    const secrets = { notes: 'SECRET-NOTE', order_number: 'ORDER-123', tracking_number: '1Z999SECRET', receipt_url: 'https://receipt.example/x', payment_method_id: card.id, account_id: account.id, vendor_id: walmart.id };
    const ps5 = await addBuy(OWNER, 'PS5 Pro', { qty: 2, cost: 450, ...secrets });
    const sw = await addBuy(OWNER, 'Switch OLED', { qty: 3, cost: 300, vendor_id: walmart.id });
    const ps5Sale = await addSaleFor(ps5, { qty: 1, price: 560, platform_id: ebay.id, buyer_id: buyer.id, notes: 'SALE-SECRET', payout_account: 'PAYOUT-SECRET', paid_at: new Date() });
    const strangerShop = await db.platform.create({ data: { user_id: STRANGER, name: 'StrangerMart', type: 'Vendor' } });
    const strangerBuy = await addBuy(STRANGER, 'Stranger Item', { vendor_id: strangerShop.id });
    const strangerSale = await addSaleFor(strangerBuy);
    await db.follow.create({ data: { follower_id: VIEWER, followee_id: OWNER, share_buys: true, share_sales: true, share_profit: true } });
    seed = { walmart, ebay, ps5, sw, ps5Sale, strangerBuy, strangerSale };
  });

  it('returns null without a follow', async () => {
    expect(await view.summaryFor(db, STRANGER, OWNER)).toBeNull();
    expect(await view.itemsFor(db, STRANGER, OWNER, { type: 'buys' })).toBeNull();
  });

  it('returns null when the owner blocked the viewer', async () => {
    await db.followBlock.create({ data: { blocker_id: OWNER, blocked_id: VIEWER } });
    expect(await view.summaryFor(db, VIEWER, OWNER)).toBeNull();
    expect(await view.itemsFor(db, VIEWER, OWNER, { type: 'sales' })).toBeNull();
  });

  it('still lets a blocker see the person they blocked', async () => {
    await db.followBlock.create({ data: { blocker_id: OWNER, blocked_id: VIEWER } });
    await db.follow.create({ data: { follower_id: OWNER, followee_id: VIEWER } });
    const summary = await view.summaryFor(db, OWNER, VIEWER);
    expect(summary).not.toBeNull();
    expect(summary.handle).toBe('jordan');
  });

  it('sends only allowlisted buy keys', async () => {
    const page = await view.itemsFor(db, VIEWER, OWNER, { type: 'buys' });
    const ps5 = page.items.find((item) => item.id === seed.ps5.id);
    expect(Object.keys(ps5).sort()).toEqual(['date', 'id', 'kind', 'logged_at', 'product_name', 'quantity', 'total', 'unit_price', 'where']);
    expect(ps5).toMatchObject({ kind: 'buy', product_name: 'PS5 Pro', quantity: 2, unit_price: 450, total: 900, where: 'Walmart' });
    const text = JSON.stringify([page, await view.summaryFor(db, VIEWER, OWNER)]);
    for (const marker of MARKERS) expect(text).not.toContain(marker);
  });

  it('sends only allowlisted sale keys', async () => {
    const page = await view.itemsFor(db, VIEWER, OWNER, { type: 'sales' });
    expect(page.items).toHaveLength(1);
    const [sale] = page.items;
    expect(Object.keys(sale).sort()).toEqual(['date', 'id', 'kind', 'product_name', 'profit', 'quantity', 'total', 'unit_price', 'where']);
    expect(sale).toMatchObject({ id: seed.ps5Sale.id, kind: 'sale', product_name: 'PS5 Pro', quantity: 1, unit_price: 560, total: 560, where: 'eBay', profit: 110 });
    const text = JSON.stringify(page);
    for (const marker of MARKERS) expect(text).not.toContain(marker);
  });

  it('hides an unshared type', async () => {
    await setFollow({ share_buys: false });
    expect(await view.itemsFor(db, VIEWER, OWNER, { type: 'buys' })).toEqual({ items: [], next_cursor: null });
    const summary = await view.summaryFor(db, VIEWER, OWNER);
    expect(summary.shares.buys).toBe(false);
    expect(summary.month.buys).toBeNull();
    expect(summary.week.units_bought).toBeNull();
    expect(summary.month.sales).toBe(1);
  });

  it('profit is null unless sales and profit are both shared', async () => {
    await setFollow({ share_sales: false, share_profit: true });
    let summary = await view.summaryFor(db, VIEWER, OWNER);
    expect(summary.month.profit).toBeNull();
    expect(summary.month.roi).toBeNull();
    expect(summary.shares.profit).toBe(false);
    expect((await view.itemsFor(db, VIEWER, OWNER, { type: 'sales' })).items).toEqual([]);

    await setFollow({ share_sales: true, share_profit: false });
    expect((await view.itemsFor(db, VIEWER, OWNER, { type: 'sales' })).items[0].profit).toBeNull();
    expect((await view.summaryFor(db, VIEWER, OWNER)).month.profit).toBeNull();

    await setFollow({ share_sales: true, share_profit: true });
    summary = await view.summaryFor(db, VIEWER, OWNER);
    expect(summary.month.profit).toBe(110);
    expect(summary.month.roi).toBe(24.4);
  });

  it('leaves out cancelled, returned and disputed rows', async () => {
    const cancelled = await addBuy(OWNER, 'Never Charged', { qty: 5, cancel_kind: 'not_charged', cancelled_at: new Date() });
    const bad = [
      await addSaleFor(seed.sw, { workflow_status: 'CANCELLED' }),
      await addSaleFor(seed.sw, { status: 'RETURNED' }),
      await addSaleFor(seed.sw, { status: 'DISPUTED' }),
    ];
    const buys = await view.itemsFor(db, VIEWER, OWNER, { type: 'buys' });
    const sales = await view.itemsFor(db, VIEWER, OWNER, { type: 'sales' });
    expect(ids(buys)).not.toContain(cancelled.id);
    for (const sale of bad) expect(ids(sales)).not.toContain(sale.id);
    const summary = await view.summaryFor(db, VIEWER, OWNER);
    expect(summary.month).toMatchObject({ buys: 5, sales: 1, profit: 110 });
    expect(summary.week).toEqual({ units_bought: 5, units_sold: 1 });
  });

  it('delay hides fresh buys and their sales', async () => {
    await setSettings(OWNER, { buy_delay_minutes: 60 });
    const fresh = await addBuy(OWNER, 'Fresh Buy', { qty: 4, created: new Date(Date.now() - 30 * MINUTE) });
    const freshSale = await addSaleFor(fresh, { qty: 1, price: 999 });
    expect(ids(await view.itemsFor(db, VIEWER, OWNER, { type: 'buys' }))).not.toContain(fresh.id);
    expect(ids(await view.itemsFor(db, VIEWER, OWNER, { type: 'sales' }))).not.toContain(freshSale.id);
    const summary = await view.summaryFor(db, VIEWER, OWNER);
    expect(summary.month).toMatchObject({ buys: 5, sales: 1, profit: 110 });
    expect(summary.week).toEqual({ units_bought: 5, units_sold: 1 });
  });

  it('shows a buy logged exactly at the delay cutoff', async () => {
    await setSettings(OWNER, { buy_delay_minutes: 60 });
    const now = new Date();
    const edge = await addBuy(OWNER, 'Edge Buy', { created: new Date(now.getTime() - 60 * MINUTE) });
    expect(ids(await view.itemsFor(db, VIEWER, OWNER, { type: 'buys', now }))).toContain(edge.id);
  });

  it('pause shows only who they are', async () => {
    await setSettings(OWNER, { paused: true });
    const summary = await view.summaryFor(db, VIEWER, OWNER);
    expect(summary).toMatchObject({ handle: 'maya', display_name: 'Maya Chen', paused: true });
    expect(summary.shares).toEqual({ buys: false, sales: false, profit: false });
    expect(summary.month).toEqual({ buys: null, sales: null, profit: null, roi: null });
    expect(summary.week).toEqual({ units_bought: null, units_sold: null });
    expect(summary.last_active_at).toBeNull();
    expect(await view.itemsFor(db, VIEWER, OWNER, { type: 'buys' })).toEqual({ items: [], next_cursor: null });
    expect(await view.itemsFor(db, VIEWER, OWNER, { type: 'sales' })).toEqual({ items: [], next_cursor: null });
  });

  it('month profit matches Goals', async () => {
    await addSaleFor(seed.sw, { qty: 2, price: 355.55, commission_fee: 31.17, sale_shipping: 12.4 });
    await addSaleFor(seed.ps5, { qty: 1, price: 541.99 });
    const { goalWindow, measure } = require('../services/goalProgress');
    const { roundCents } = await import('../../shared/finance.mjs');
    const { from, toExclusive } = goalWindow({ repeat: 'month' }, new Date().toISOString().slice(0, 10));
    const goals = roundCents(Number(await measure(db, OWNER, { metric: 'netProfit' }, from, toExclusive)));
    const summary = await view.summaryFor(db, VIEWER, OWNER);
    expect(summary.month.profit).toBe(goals);
    expect(summary.month.sales).toBe(4);
  });

  it("never shows another user's records", async () => {
    await db.follow.create({ data: { follower_id: VIEWER, followee_id: STRANGER } });
    const all = [
      ...ids(await view.itemsFor(db, VIEWER, OWNER, { type: 'buys' })),
      ...ids(await view.itemsFor(db, VIEWER, OWNER, { type: 'sales' })),
    ];
    expect(all).not.toContain(seed.strangerBuy.id);
    expect(all).not.toContain(seed.strangerSale.id);
    expect(ids(await view.itemsFor(db, VIEWER, STRANGER, { type: 'buys' }))).toEqual([seed.strangerBuy.id]);
  });

  it('pages by date then id without repeats', async () => {
    await db.inventory.deleteMany({ where: { user_id: OWNER } });
    const sameDay = noonDaysAgo(10);
    for (let i = 0; i < 20; i += 1) await addBuy(OWNER, `Same day ${i}`, { date: sameDay });
    for (let i = 0; i < 35; i += 1) await addBuy(OWNER, `Day ${i}`, { date: noonDaysAgo(11 + i) });
    const first = await view.itemsFor(db, VIEWER, OWNER, { type: 'buys' });
    expect(first.items).toHaveLength(50);
    expect(first.next_cursor).toEqual(expect.any(String));
    const second = await view.itemsFor(db, VIEWER, OWNER, { type: 'buys', cursor: first.next_cursor });
    expect(second.items).toHaveLength(5);
    expect(second.next_cursor).toBeNull();
    const all = [...first.items, ...second.items];
    expect(new Set(all.map((item) => item.id)).size).toBe(55);
    const key = (item) => `${item.date}|${item.id}`;
    const sorted = [...all].sort((a, b) => (key(a) < key(b) ? 1 : -1));
    expect(all.map(key)).toEqual(sorted.map(key));
  });

  it('lists only the last 60 days', async () => {
    const old = await addBuy(OWNER, 'Too Old', { date: noonDaysAgo(61) });
    const recent = await addBuy(OWNER, 'Recent Enough', { date: noonDaysAgo(59) });
    const listed = ids(await view.itemsFor(db, VIEWER, OWNER, { type: 'buys' }));
    expect(listed).not.toContain(old.id);
    expect(listed).toContain(recent.id);
  });
});
