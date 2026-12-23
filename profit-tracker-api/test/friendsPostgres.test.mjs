// Friends against a real (throwaway) Postgres with every migration applied:
// the tables, what a follower is allowed to see, and the /api/friends routes.
process.env.FRIENDS_RATE_LIMIT = '100000';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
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
let server;
let baseUrl;
let currentUser = VIEWER;
const sendToUser = vi.fn(async () => ({ sent: 1 }));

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
  const pushPath = require.resolve('../services/push.js');
  require.cache[pushPath] = { id: pushPath, filename: pushPath, loaded: true, exports: { sendToUser, pushConfig: () => ({ enabled: true }), setSender: () => {} } };

  const express = require('express');
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.user = currentUser ? { id: currentUser } : null; next(); });
  app.use('/api/friends', require('../routes/friends'));
  app.use((err, _req, res, _next) => res.status(err.status || 500).json({ error: err.message }));
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
}, 180000);

const request = async (method, path, body, as = currentUser) => {
  const previous = currentUser;
  currentUser = as;
  try {
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: await response.json().catch(() => null) };
  } finally {
    currentUser = previous;
  }
};

afterAll(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  if (db) await db.$disconnect();
  if (pg) await pg.stop();
});

beforeEach(async () => {
  currentUser = VIEWER;
  sendToUser.mockClear();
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
  let stats;
  let seed;

  beforeAll(() => {
    view = require('../services/friendsView');
    stats = require('../services/friendsStats');
  });
  const header = (viewer, owner) => { const now = new Date(); return view.personHeader(db, viewer, owner, stats.windowFor(null, now), now); };
  const peopleOf = (viewer = VIEWER) => { const now = new Date(); return view.peopleFor(db, viewer, stats.windowFor(null, now), now); };
  const mayaRow = async () => (await peopleOf()).people.find((p) => p.handle === 'maya');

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
    expect(await header(STRANGER, OWNER)).toBeNull();
    expect(await view.itemsFor(db, STRANGER, OWNER, { type: 'buys' })).toBeNull();
  });

  it('returns null when the owner blocked the viewer', async () => {
    await db.followBlock.create({ data: { blocker_id: OWNER, blocked_id: VIEWER } });
    expect(await header(VIEWER, OWNER)).toBeNull();
    expect((await peopleOf()).people).toEqual([]);
    expect(await view.itemsFor(db, VIEWER, OWNER, { type: 'sales' })).toBeNull();
  });

  it('still lets a blocker see the person they blocked', async () => {
    await db.followBlock.create({ data: { blocker_id: OWNER, blocked_id: VIEWER } });
    await db.follow.create({ data: { follower_id: OWNER, followee_id: VIEWER } });
    const summary = await header(OWNER, VIEWER);
    expect(summary).not.toBeNull();
    expect(summary.handle).toBe('jordan');
  });

  it('sends only allowlisted buy keys', async () => {
    const page = await view.itemsFor(db, VIEWER, OWNER, { type: 'buys' });
    const ps5 = page.items.find((item) => item.id === seed.ps5.id);
    expect(Object.keys(ps5).sort()).toEqual(['date', 'id', 'kind', 'logged_at', 'product_name', 'quantity', 'total', 'unit_price', 'where']);
    expect(ps5).toMatchObject({ kind: 'buy', product_name: 'PS5 Pro', quantity: 2, unit_price: 450, total: 900, where: 'Walmart' });
    const text = JSON.stringify([page, await header(VIEWER, OWNER), await peopleOf()]);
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
    const maya = await mayaRow();
    expect(maya.shares.buys).toBe(false);
    expect(maya.stats.units_bought).toBeNull();
    expect(maya.stats.spent).toBeNull();
    expect(maya.stats.units_sold).toBe(1);
  });

  it('profit is null unless sales and profit are both shared', async () => {
    await setFollow({ share_sales: false, share_profit: true });
    let summary = await mayaRow();
    expect(summary.stats.profit).toBeNull();
    expect(summary.stats.roi).toBeNull();
    expect(summary.stats.units_sold).toBeNull();
    expect(summary.shares.profit).toBe(false);
    expect((await view.itemsFor(db, VIEWER, OWNER, { type: 'sales' })).items).toEqual([]);

    await setFollow({ share_sales: true, share_profit: false });
    expect((await view.itemsFor(db, VIEWER, OWNER, { type: 'sales' })).items[0].profit).toBeNull();
    expect((await mayaRow()).stats.profit).toBeNull();

    await setFollow({ share_sales: true, share_profit: true });
    summary = await mayaRow();
    expect(summary.stats.profit).toBe(110);
    expect(summary.stats.roi).toBe(24.4);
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
    const summary = await mayaRow();
    expect(summary.stats).toMatchObject({ units_bought: 5, units_sold: 1, profit: 110 });
  });

  it('People: the buy delay hides a fresh buy and its sale from every number', async () => {
    await setSettings(OWNER, { buy_delay_minutes: 60 });
    const before = await mayaRow();
    const fresh = await addBuy(OWNER, 'Fresh Buy', { qty: 4, cost: 10, created: new Date(Date.now() - 30 * MINUTE) });
    const freshSale = await addSaleFor(fresh, { qty: 1, price: 999, date: new Date(Date.now() + MINUTE) });
    expect(ids(await view.itemsFor(db, VIEWER, OWNER, { type: 'buys' }))).not.toContain(fresh.id);
    expect(ids(await view.itemsFor(db, VIEWER, OWNER, { type: 'sales' }))).not.toContain(freshSale.id);
    const after = await mayaRow();
    expect(after.stats).toEqual(before.stats);
    expect(after.stats).toMatchObject({ units_bought: 5, units_sold: 1, profit: 110 });
    expect(after.most_bought.product_name).toBe('Switch OLED');
    expect(after.latest).toEqual(before.latest);
    expect(after.last_active_at).toBe(before.last_active_at);
    expect((await peopleOf()).totals.units_bought).toBe(5);
  });

  it('shows a buy logged exactly at the delay cutoff', async () => {
    await setSettings(OWNER, { buy_delay_minutes: 60 });
    const now = new Date();
    const edge = await addBuy(OWNER, 'Edge Buy', { created: new Date(now.getTime() - 60 * MINUTE) });
    expect(ids(await view.itemsFor(db, VIEWER, OWNER, { type: 'buys', now }))).toContain(edge.id);
  });

  it('pause shows only who they are', async () => {
    await setSettings(OWNER, { paused: true });
    const summary = await header(VIEWER, OWNER);
    expect(summary).toMatchObject({ handle: 'maya', display_name: 'Maya Chen', paused: true });
    expect(summary.shares).toEqual({ buys: false, sales: false, profit: false });
    expect(summary.last_active_at).toBeNull();
    const row = await mayaRow();
    expect(row.stats).toEqual({ units_bought: null, spent: null, units_sold: null, sales: null, profit: null, roi: null });
    expect(row.latest).toBeNull();
    expect(row.most_bought).toBeNull();
    expect(row.last_active_at).toBeNull();
    expect(await view.itemsFor(db, VIEWER, OWNER, { type: 'buys' })).toEqual({ items: [], next_cursor: null });
    expect(await view.itemsFor(db, VIEWER, OWNER, { type: 'sales' })).toEqual({ items: [], next_cursor: null });
  });

  it('30-day profit matches Goals over the same days', async () => {
    await addSaleFor(seed.sw, { qty: 2, price: 355.55, commission_fee: 31.17, sale_shipping: 12.4 });
    await addSaleFor(seed.ps5, { qty: 1, price: 541.99 });
    const { measure } = require('../services/goalProgress');
    const { roundCents } = await import('../../shared/finance.mjs');
    const win = stats.windowFor(null, new Date());
    const goals = roundCents(Number(await measure(db, OWNER, { metric: 'netProfit' }, win.start, win.end)));
    const summary = await mayaRow();
    expect(summary.stats.profit).toBe(goals);
    expect(summary.stats.units_sold).toBe(4);
  });

  it('People: 30-day numbers per person, as shared', async () => {
    const maya = await mayaRow();
    expect(maya.stats).toEqual({ units_bought: 5, spent: 1800, units_sold: 1, sales: 560, profit: 110, roi: 24.4 });
    expect(maya.latest).toMatchObject({ kind: 'sale', product_name: 'PS5 Pro' });
    expect(maya.most_bought).toEqual({ product_name: 'Switch OLED', units: 3, store: 'Walmart' });
    const follow = await db.follow.findFirst({ where: { follower_id: VIEWER, followee_id: OWNER } });
    expect(maya.since).toBe(follow.created_at.toISOString());
    expect(maya).toMatchObject({ user_id: OWNER, handle: 'maya', display_name: 'Maya Chen', follows_you: false, paused: false, color: 1 });
    expect(maya.last_active_at).not.toBeNull();
  });

  it('People: nulls and no latest for what isn’t shared', async () => {
    await setFollow({ share_buys: false, share_profit: false });
    const maya = await mayaRow();
    expect(maya.stats).toEqual({ units_bought: null, spent: null, units_sold: 1, sales: 560, profit: null, roi: null });
    expect(maya.most_bought).toBeNull();
    expect(maya.latest.kind).toBe('sale');
  });

  it('People: only the last 30 days, but a sale counts even when its buy is older', async () => {
    await db.inventory.deleteMany({ where: { user_id: OWNER } });
    await addBuy(OWNER, 'Outside', { qty: 7, date: noonDaysAgo(30) });
    await addBuy(OWNER, 'Inside', { qty: 2, date: noonDaysAgo(29) });
    const old = await addBuy(OWNER, 'Old Stock', { qty: 1, cost: 50, date: noonDaysAgo(40), created: noonDaysAgo(40) });
    await addSaleFor(old, { qty: 1, price: 75, date: noonDaysAgo(3) });
    const maya = await mayaRow();
    expect(maya.stats).toMatchObject({ units_bought: 2, units_sold: 1, profit: 25 });
    expect(maya.most_bought.product_name).toBe('Inside');
  });

  it('People: a partly returned sale counts only the units kept', async () => {
    await addSaleFor(seed.sw, { qty: 3, price: 100, refunded_qty: 1 });
    const maya = await mayaRow();
    expect(maya.stats.units_sold).toBe(3);
    expect(maya.stats.sales).toBe(760);
  });

  it('People: totals add up who shares what, and nobody’s private fields leak', async () => {
    await db.follow.create({ data: { follower_id: VIEWER, followee_id: STRANGER, share_buys: true, share_sales: true, share_profit: false } });
    await db.follow.create({ data: { follower_id: OWNER, followee_id: VIEWER } });
    const out = await peopleOf();
    expect(out.people.map((p) => p.handle)).toEqual(['dev', 'maya']);
    expect(out.people.map((p) => p.color)).toEqual([1, 2]);
    expect(out.totals).toEqual({ following: 2, followers: 1, units_bought: 7, units_sold: 2, profit: 110, sharing_profit: 1 });
    expect(out.people.find((p) => p.handle === 'maya').follows_you).toBe(true);
    const text = JSON.stringify(out);
    for (const marker of MARKERS) expect(text).not.toContain(marker);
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

  const walk = async (type) => {
    const pages = [];
    let cursor = null;
    do {
      const page = await view.itemsFor(db, VIEWER, OWNER, { type, cursor });
      pages.push(page);
      cursor = page.next_cursor;
    } while (cursor && pages.length < 6);
    return pages;
  };
  const newestFirst = (items, dateOf) => {
    const key = (item) => `${dateOf(item)}|${item.id}`;
    return [...items].sort((a, b) => (key(a) < key(b) ? 1 : -1)).map((item) => item.id);
  };

  it('pages buys by date then id without repeats when the break falls inside one day', async () => {
    await db.inventory.deleteMany({ where: { user_id: OWNER } });
    for (let i = 0; i < 20; i += 1) await addBuy(OWNER, `Day ${i}`, { date: noonDaysAgo(1 + i) });
    for (let i = 0; i < 40; i += 1) await addBuy(OWNER, `Same day ${i}`, { date: noonDaysAgo(25) });
    const pages = await walk('buys');
    expect(pages.map((page) => page.items.length)).toEqual([50, 10]);
    // The break splits the same-day group: 30 of its 40 on the first page.
    expect(pages[0].items.filter((item) => item.product_name.startsWith('Same day'))).toHaveLength(30);
    const all = pages.flatMap((page) => page.items);
    expect(new Set(all.map((item) => item.id)).size).toBe(60);
    expect(all.map((item) => item.id)).toEqual(newestFirst(all, (item) => item.date));
  });

  it('pages sales across 100-row batches on one day, skipping cancelled ones, without repeats', async () => {
    await db.inventory.deleteMany({ where: { user_id: OWNER } });
    const buy = await addBuy(OWNER, 'Bulk item', { qty: 200 });
    const sameDay = noonDaysAgo(3);
    await db.sales.createMany({
      data: Array.from({ length: 120 }, (_, i) => ({ inventory_id: buy.id, quantity: 1, unit_price: 70, sale_date: sameDay, status: i % 10 === 3 ? 'CANCELLED' : 'SOLD' })),
    });
    const cancelled = new Set((await db.sales.findMany({ where: { status: 'CANCELLED' }, select: { id: true } })).map((row) => row.id));
    expect(cancelled.size).toBe(12);
    const pages = await walk('sales');
    expect(pages.map((page) => page.items.length)).toEqual([50, 50, 8]);
    const all = pages.flatMap((page) => page.items);
    expect(new Set(all.map((item) => item.id)).size).toBe(108);
    expect(all.filter((item) => cancelled.has(item.id))).toEqual([]);
    expect(all.map((item) => item.id)).toEqual(newestFirst(all, (item) => item.date));
  });

  it('lists only the last 30 days', async () => {
    const old = await addBuy(OWNER, 'Too Old', { date: noonDaysAgo(30) });
    const recent = await addBuy(OWNER, 'Recent Enough', { date: noonDaysAgo(29) });
    const listed = ids(await view.itemsFor(db, VIEWER, OWNER, { type: 'buys' }));
    expect(listed).not.toContain(old.id);
    expect(listed).toContain(recent.id);
  });
});

// ---------------------------------------------------------------------------
// /api/friends: your identity, lookup and follow
// ---------------------------------------------------------------------------
describe('friends routes: identity and follow', () => {
  const NEWBIE = '00000000-0000-4000-8000-0000000000f4';
  let HANDLE_MESSAGES;
  let DEFAULT_SETTINGS;

  beforeAll(() => {
    ({ HANDLE_MESSAGES } = require('../services/friendsHandle'));
    ({ DEFAULT_SETTINGS } = require('../services/friendsView'));
  });

  beforeEach(async () => {
    await db.user.create({ data: { id: NEWBIE, username: 'newbie-private', email: 'newbie@example.invalid' } });
  });

  it('GET /me before setup', async () => {
    const res = await request('GET', '/api/friends/me', undefined, NEWBIE);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ handle: null, display_name: null, settings: DEFAULT_SETTINGS, followers: [], removed: [], following_count: 0 });
  });

  it('PUT /me sets up a handle and name', async () => {
    const res = await request('PUT', '/api/friends/me', { handle: '@Newbie', display_name: ' Sam Lee ' }, NEWBIE);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ handle: 'newbie', display_name: 'Sam Lee', settings: DEFAULT_SETTINGS });
  });

  it('PUT /me needs both the first time', async () => {
    const res = await request('PUT', '/api/friends/me', { handle: 'newbie' }, NEWBIE);
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'Pick a username and a name first.' });
  });

  it('PUT /me refuses a taken handle', async () => {
    const taken = await request('PUT', '/api/friends/me', { handle: 'MAYA', display_name: 'Sam' }, NEWBIE);
    expect(taken.status).toBe(409);
    expect(taken.body).toEqual({ error: 'That username is taken.' });
    const bad = await request('PUT', '/api/friends/me', { handle: 'no spaces', display_name: 'Sam' }, NEWBIE);
    expect(bad.status).toBe(400);
    expect(bad.body).toEqual({ error: HANDLE_MESSAGES.shape });
  });

  it('PUT /me refuses Profit without Sales', async () => {
    const res = await request('PUT', '/api/friends/me', { default_sales: false, default_profit: true }, OWNER);
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'Profit can only be shared when Sales is.' });
  });

  it("PUT /me refuses a delay that isn't a choice", async () => {
    expect((await request('PUT', '/api/friends/me', { buy_delay_minutes: 45 }, OWNER)).status).toBe(400);
    const ok = await request('PUT', '/api/friends/me', { buy_delay_minutes: 360, paused: true }, OWNER);
    expect(ok.status).toBe(200);
    expect(ok.body.settings).toMatchObject({ buy_delay_minutes: 360, paused: true });
  });

  it('PUT /me refuses an empty or too-long name', async () => {
    for (const name of ['   ', 'x'.repeat(41)]) {
      const res = await request('PUT', '/api/friends/me', { display_name: name }, OWNER);
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ error: 'Use a name of 1 to 40 characters.' });
    }
  });

  it('PUT /me refuses fields it does not know', async () => {
    expect((await request('PUT', '/api/friends/me', { email: 'x@example.invalid' }, OWNER)).status).toBe(400);
  });

  it('lookup is exact and ignores case', async () => {
    const found = await request('GET', '/api/friends/lookup?handle=MAYA');
    expect(found.status).toBe(200);
    expect(found.body).toEqual({ handle: 'maya', display_name: 'Maya Chen', following: false });
    const partial = await request('GET', '/api/friends/lookup?handle=may');
    expect(partial.status).toBe(404);
    expect(partial.body).toEqual({ error: 'No one has that username.' });
  });

  it('lookup of yourself', async () => {
    const res = await request('GET', '/api/friends/lookup?handle=jordan');
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: "That's you." });
  });

  it('lookup by someone the owner blocked is 404', async () => {
    await db.followBlock.create({ data: { blocker_id: OWNER, blocked_id: VIEWER } });
    const res = await request('GET', '/api/friends/lookup?handle=maya');
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'No one has that username.' });
  });

  it('follow needs your own setup first', async () => {
    const res = await request('POST', '/api/friends/follow', { handle: 'maya' }, NEWBIE);
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'Pick your username first.' });
  });

  it("follow uses the followee's defaults and is harmless twice", async () => {
    await db.friendSettings.create({ data: { user_id: OWNER, default_buys: true, default_sales: false, default_profit: false } });
    const first = await request('POST', '/api/friends/follow', { handle: '@Maya' });
    expect(first.status).toBe(201);
    expect(first.body).toEqual({ handle: 'maya', display_name: 'Maya Chen' });
    const row = await db.follow.findUnique({ where: { follower_id_followee_id: { follower_id: VIEWER, followee_id: OWNER } } });
    expect(row).toMatchObject({ share_buys: true, share_sales: false, share_profit: false });
    const again = await request('POST', '/api/friends/follow', { handle: 'maya' });
    expect(again.status).toBe(200);
    expect(await db.follow.count({ where: { follower_id: VIEWER } })).toBe(1);
    expect((await request('GET', '/api/friends/lookup?handle=maya')).body.following).toBe(true);
  });

  it('follow notifies unless new_follower is off', async () => {
    await request('POST', '/api/friends/follow', { handle: 'maya' });
    expect(sendToUser).toHaveBeenCalledTimes(1);
    expect(sendToUser).toHaveBeenCalledWith(OWNER, { title: 'New follower', body: 'Jordan Reyes (@jordan) started following you', url: '/friends?sharing=1', tag: `follow-${VIEWER}` });

    sendToUser.mockClear();
    await db.notificationSettings.upsert({ where: { user_id: OWNER }, create: { user_id: OWNER, new_follower: false }, update: { new_follower: false } });
    await request('DELETE', '/api/friends/follow/maya');
    await request('POST', '/api/friends/follow', { handle: 'maya' });
    expect(sendToUser).not.toHaveBeenCalled();
  });

  it('a push failure never fails the follow', async () => {
    sendToUser.mockRejectedValueOnce(new Error('push down'));
    expect((await request('POST', '/api/friends/follow', { handle: 'maya' })).status).toBe(201);
  });

  it('unfollow', async () => {
    await request('POST', '/api/friends/follow', { handle: 'maya' });
    const res = await request('DELETE', '/api/friends/follow/maya');
    expect(res.status).toBe(204);
    expect(await db.follow.count({ where: { follower_id: VIEWER } })).toBe(0);
  });

  it('signed out is 401', async () => {
    expect((await request('GET', '/api/friends/me', undefined, null)).status).toBe(401);
  });
});

// ---------------------------------------------------------------------------
// /api/friends: the list, person pages, follower controls and preview
// ---------------------------------------------------------------------------
describe('friends routes: pages and followers', () => {
  let buy;
  let sale;

  beforeEach(async () => {
    const shop = await db.platform.create({ data: { user_id: OWNER, name: 'Target', type: 'Vendor' } });
    buy = await addBuy(OWNER, 'Lego Set', { qty: 2, cost: 80, vendor_id: shop.id });
    sale = await addSaleFor(buy, { qty: 1, price: 120 });
    const strangerBuy = await addBuy(STRANGER, 'Stranger Thing', { qty: 1, cost: 10 });
    await addSaleFor(strangerBuy, { qty: 1, price: 30 });
    await db.follow.create({ data: { follower_id: VIEWER, followee_id: OWNER, share_buys: true, share_sales: false, share_profit: false } });
    await db.follow.create({ data: { follower_id: VIEWER, followee_id: STRANGER, share_buys: true, share_sales: true, share_profit: true } });
  });

  it('lists people you follow with locked numbers as null', async () => {
    const res = await request('GET', '/api/friends');
    expect(res.status).toBe(200);
    expect(res.body.set_up).toBe(true);
    expect(res.body.people.map((p) => p.handle)).toEqual(['dev', 'maya']);
    const maya = res.body.people.find((p) => p.handle === 'maya');
    expect(maya.stats.sales).toBeNull();
    expect(maya.stats.profit).toBeNull();
    expect(maya.stats.units_bought).toBe(2);
    expect(res.body.totals).toEqual({ following: 2, followers: 0, units_bought: 3, units_sold: 1, profit: 20, sharing_profit: 1 });
  });

  it('GET / answers the 30-day People rows and window', async () => {
    const today = new Date().toISOString().slice(0, 10);
    const res = await request('GET', '/api/friends');
    expect(res.body.window.to).toBe(today);
    expect(res.body.people.find((p) => p.handle === 'dev').stats).toEqual({ units_bought: 1, spent: 10, units_sold: 1, sales: 30, profit: 20, roi: 200 });
    expect((await request('GET', '/api/friends?today=2026-1-5')).status).toBe(400);
    expect((await request('GET', '/api/friends?period=month')).status).toBe(400);
    const far = await request('GET', '/api/friends?today=2001-01-01');
    expect(far.status).toBe(200);
    expect(far.body.window.to).toBe(today);
  });

  it('GET /people/:handle/stats and the preview stats', async () => {
    await addBuy(VIEWER, 'Lego Set', { qty: 1, cost: 70 });
    const res = await request('GET', '/api/friends/people/maya/stats');
    expect(res.status).toBe(200);
    expect(res.body.stats).toMatchObject({ units_bought: 2, spent: 160, units_sold: null });
    expect(res.body.both_bought).toEqual([{ product_name: 'Lego Set', you_paid: 70, they_paid: 80 }]);
    expect(res.body.daily).toHaveLength(30);
    expect((await request('GET', '/api/friends/people/nobody/stats')).status).toBe(404);
    expect((await request('GET', '/api/friends/people/maya/stats?type=buys')).status).toBe(400);

    const preview = await request('GET', `/api/friends/preview/${VIEWER}/stats`, undefined, OWNER);
    expect(preview.status).toBe(200);
    expect(preview.body.both_bought).toBeNull();
    expect(preview.body.stats).toEqual(res.body.stats);
    expect((await request('GET', `/api/friends/preview/${STRANGER}/stats`, undefined, OWNER)).status).toBe(404);
  });

  it('the stats reads need you signed in', async () => {
    expect((await request('GET', '/api/friends/people/maya/stats', undefined, null)).status).toBe(401);
    expect((await request('GET', `/api/friends/preview/${VIEWER}/stats`, undefined, null)).status).toBe(401);
  });

  it('opens a person page', async () => {
    await db.follow.update({ where: { follower_id_followee_id: { follower_id: VIEWER, followee_id: OWNER } }, data: { share_sales: true } });
    const res = await request('GET', '/api/friends/people/maya?type=sales');
    expect(res.status).toBe(200);
    expect(res.body.person).toMatchObject({ handle: 'maya', display_name: 'Maya Chen' });
    expect(res.body.items.map((i) => i.id)).toEqual([sale.id]);
    expect(res.body.next_cursor).toBeNull();
    const buys = await request('GET', '/api/friends/people/maya');
    expect(buys.body.items.map((i) => i.id)).toEqual([buy.id]);
  });

  it('only the first page of a person list sends the header', async () => {
    const cursor = Buffer.from(JSON.stringify({ t: new Date().toISOString(), id: '00000000-0000-4000-8000-000000000000' })).toString('base64url');
    const later = await request('GET', `/api/friends/people/maya?cursor=${cursor}`);
    expect(later.status).toBe(200);
    expect(later.body.person).toBeNull();
    expect(later.body.items.map((i) => i.id)).toEqual([buy.id]);
    expect((await request('GET', `/api/friends/people/maya?cursor=${cursor}`, undefined, OWNER)).status).toBe(404);
  });

  it('a later page reads none of the 30 days for its header', async () => {
    const { personHeader } = require('../services/friendsView');
    const { windowFor } = require('../services/friendsStats');
    const calls = [];
    const counted = new Proxy(db, {
      get(target, key) {
        const model = target[key];
        if (!['sales', 'inventory', 'follow'].includes(key)) return typeof model === 'function' ? model.bind(target) : model;
        return new Proxy(model, {
          get(m, op) {
            if (op === 'findMany') return (...args) => { calls.push(key); return m.findMany(...args); };
            return typeof m[op] === 'function' ? m[op].bind(m) : m[op];
          },
        });
      },
    });
    const now = new Date();
    const head = await personHeader(counted, VIEWER, OWNER, windowFor(null, now), now, { activity: false });
    expect(head).toMatchObject({ handle: 'maya' });
    expect(calls).toEqual([]);
  });

  it("the preview header never reads the follower's follow list", async () => {
    // The viewer follows dev and maya, so maya is 2nd in their People list.
    const res = await request('GET', `/api/friends/preview/${VIEWER}`, undefined, OWNER);
    expect(res.status).toBe(200);
    expect(res.body.person.color).toBe(7);
    expect((await request('GET', '/api/friends/people/maya')).body.person.color).toBe(2);
  });

  it("a person you don't follow is 404", async () => {
    const res = await request('GET', '/api/friends/people/jordan', undefined, OWNER);
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'No one has that username.' });
    expect((await request('GET', '/api/friends/people/maya?type=nonsense')).status).toBe(400);
  });

  it('a renamed handle is 404, the new one works', async () => {
    expect((await request('PUT', '/api/friends/me', { handle: 'mayaflips' }, OWNER)).status).toBe(200);
    expect((await request('GET', '/api/friends/people/maya')).status).toBe(404);
    expect((await request('GET', '/api/friends/people/mayaflips')).status).toBe(200);
    const taken = await request('PUT', '/api/friends/me', { handle: 'maya' }, STRANGER);
    expect(taken.status).toBe(200);
    expect(taken.body.handle).toBe('maya');
  });

  it('changing what a follower sees', async () => {
    const res = await request('PUT', `/api/friends/followers/${VIEWER}`, { buys: false, sales: true, profit: true }, OWNER);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ shares: { buys: false, sales: true, profit: true } });
    expect((await request('GET', '/api/friends/people/maya')).body.person.shares.buys).toBe(false);
    const bad = await request('PUT', `/api/friends/followers/${VIEWER}`, { buys: true, sales: false, profit: true }, OWNER);
    expect(bad.status).toBe(400);
    expect(bad.body).toEqual({ error: 'Profit can only be shared when Sales is.' });
    expect((await request('PUT', `/api/friends/followers/${STRANGER}`, { buys: true, sales: true, profit: false }, OWNER)).status).toBe(404);
  });

  it('remove blocks them, and your follow of them stays', async () => {
    await db.follow.create({ data: { follower_id: OWNER, followee_id: VIEWER } });
    expect((await request('POST', `/api/friends/followers/${VIEWER}/remove`, undefined, OWNER)).status).toBe(204);
    expect(await db.follow.count({ where: { follower_id: VIEWER, followee_id: OWNER } })).toBe(0);
    expect((await request('POST', '/api/friends/follow', { handle: 'maya' })).status).toBe(404);
    expect((await request('GET', '/api/friends/people/maya')).status).toBe(404);
    expect((await request('GET', '/api/friends/people/jordan', undefined, OWNER)).status).toBe(200);
    const me = await request('GET', '/api/friends/me', undefined, OWNER);
    expect(me.body.removed).toEqual([{ user_id: VIEWER, handle: 'jordan', display_name: 'Jordan Reyes' }]);
    expect(me.body.followers).toEqual([]);
    expect((await request('POST', `/api/friends/followers/${STRANGER}/remove`, undefined, OWNER)).status).toBe(404);
  });

  it('allow again removes the block without restoring the follow', async () => {
    await request('POST', `/api/friends/followers/${VIEWER}/remove`, undefined, OWNER);
    expect((await request('DELETE', `/api/friends/blocks/${VIEWER}`, undefined, OWNER)).status).toBe(204);
    const me = await request('GET', '/api/friends/me', undefined, OWNER);
    expect(me.body.removed).toEqual([]);
    expect(me.body.followers).toEqual([]);
    expect((await request('POST', '/api/friends/follow', { handle: 'maya' })).status).toBe(201);
  });

  it('preview equals what the follower gets', async () => {
    const preview = await request('GET', `/api/friends/preview/${VIEWER}?type=buys`, undefined, OWNER);
    const real = await request('GET', '/api/friends/people/maya?type=buys');
    expect(preview.status).toBe(200);
    // Everything but the colour: the preview always uses yours (7), since the
    // follower's own colour for you would hint at who else they follow.
    expect(preview.body.person.color).toBe(7);
    expect({ ...preview.body, person: { ...preview.body.person, color: null } }).toEqual({ ...real.body, person: { ...real.body.person, color: null } });
    expect((await request('GET', `/api/friends/preview/${STRANGER}`, undefined, OWNER)).status).toBe(404);
  });
});

// ---------------------------------------------------------------------------
// /api/friends/invites: one-use links that make two people follow each other
// ---------------------------------------------------------------------------
describe('friend invites', () => {
  const NEWBIE = '00000000-0000-4000-8000-0000000000f5';
  const tokenOf = (res) => res.body.path.split('/').pop();
  const makeLink = (as = OWNER) => request('POST', '/api/friends/invites', {}, as);
  const accept = (token, as = VIEWER) => request('POST', '/api/friends/invites/accept', { token }, as);
  const peek = (token, as = VIEWER) => request('POST', '/api/friends/invites/peek', { token }, as);

  beforeEach(async () => {
    await db.user.create({ data: { id: NEWBIE, username: 'newbie2-private', email: 'newbie2@example.invalid' } });
  });

  it('makes a one-use link and voids the previous one', async () => {
    const first = await makeLink();
    expect(first.status).toBe(201);
    expect(first.body.path).toMatch(/^\/friends\/join\/[A-Za-z0-9_-]{32}$/);
    expect(new Date(first.body.expires_at).getTime()).toBeGreaterThan(Date.now() + 6 * DAY);
    const second = await makeLink();
    expect(tokenOf(second)).not.toBe(tokenOf(first));
    const res = await accept(tokenOf(first));
    expect(res.status).toBe(410);
    expect(res.body).toEqual({ error: 'This link has been used or has expired.' });
    expect((await accept(tokenOf(second))).status).toBe(200);
    expect(JSON.stringify(await db.friendInvite.findMany())).not.toContain(tokenOf(second));
  });

  it("accepting follows both ways with each side's defaults", async () => {
    await db.friendSettings.create({ data: { user_id: OWNER, default_buys: true, default_sales: false, default_profit: false } });
    await db.friendSettings.create({ data: { user_id: VIEWER, default_buys: false, default_sales: true, default_profit: true } });
    const res = await accept(tokenOf(await makeLink()));
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ handle: 'maya', display_name: 'Maya Chen' });
    const pair = (follower, followee) => db.follow.findUnique({ where: { follower_id_followee_id: { follower_id: follower, followee_id: followee } } });
    expect(await pair(VIEWER, OWNER)).toMatchObject({ share_buys: true, share_sales: false, share_profit: false });
    expect(await pair(OWNER, VIEWER)).toMatchObject({ share_buys: false, share_sales: true, share_profit: true });
    expect(sendToUser).toHaveBeenCalledWith(OWNER, expect.objectContaining({ body: 'Jordan Reyes (@jordan) started following you' }));
  });

  it('a used link is 410', async () => {
    const token = tokenOf(await makeLink());
    expect((await accept(token)).status).toBe(200);
    expect((await accept(token, STRANGER)).status).toBe(410);
  });

  it('an expired link is 410', async () => {
    const token = tokenOf(await makeLink());
    await db.friendInvite.updateMany({ data: { expires_at: new Date(Date.now() - MINUTE) } });
    expect((await accept(token)).status).toBe(410);
    expect(await db.follow.count()).toBe(0);
  });

  it('an unknown link is 410', async () => {
    expect((await accept('x'.repeat(32))).status).toBe(410);
  });

  it('your own link is 400', async () => {
    const token = tokenOf(await makeLink());
    const res = await accept(token, OWNER);
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: "That's your own link." });
    expect((await accept(token)).status).toBe(200);
  });

  it('accept needs your setup first', async () => {
    const token = tokenOf(await makeLink());
    const res = await accept(token, NEWBIE);
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'Pick your username first.' });
    expect((await makeLink(NEWBIE)).status).toBe(400);
  });

  it('a link from someone who blocked you is 410', async () => {
    const token = tokenOf(await makeLink());
    await db.followBlock.create({ data: { blocker_id: OWNER, blocked_id: VIEWER } });
    expect((await accept(token)).status).toBe(410);
    expect(await db.follow.count()).toBe(0);
  });

  it('peek names who sent the link and uses up nothing', async () => {
    const token = tokenOf(await makeLink());
    const res = await peek(token);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ handle: 'maya', display_name: 'Maya Chen', removed_by_you: false });
    expect(await db.friendInvite.findFirst()).toMatchObject({ consumed_at: null, consumed_by_id: null });
    expect(await db.follow.count()).toBe(0);
    expect((await accept(token)).status).toBe(200);
  });

  it('peek works before your setup, so the setup screen can name the sender', async () => {
    const res = await peek(tokenOf(await makeLink()), NEWBIE);
    expect(res.status).toBe(200);
    expect(res.body.display_name).toBe('Maya Chen');
  });

  it('peek of a used, expired, unknown or blocked link is 410, and your own is 400', async () => {
    const used = tokenOf(await makeLink());
    expect((await accept(used)).status).toBe(200);
    expect((await peek(used, STRANGER)).status).toBe(410);
    expect((await peek('x'.repeat(32))).status).toBe(410);
    const expired = tokenOf(await makeLink());
    await db.friendInvite.updateMany({ where: { consumed_at: null }, data: { expires_at: new Date(Date.now() - MINUTE) } });
    expect((await peek(expired, STRANGER)).status).toBe(410);
    const blocked = tokenOf(await makeLink());
    await db.followBlock.create({ data: { blocker_id: OWNER, blocked_id: STRANGER } });
    const res = await peek(blocked, STRANGER);
    expect(res.status).toBe(410);
    expect(res.body).toEqual({ error: 'This link has been used or has expired.' });
    const own = await peek(blocked, OWNER);
    expect(own.status).toBe(400);
    expect(own.body).toEqual({ error: "That's your own link." });
  });

  it('a link from someone you removed is refused, keeps your block and stays unused', async () => {
    await db.followBlock.create({ data: { blocker_id: VIEWER, blocked_id: OWNER } });
    const token = tokenOf(await makeLink());
    expect((await peek(token)).body).toMatchObject({ display_name: 'Maya Chen', removed_by_you: true });
    const res = await accept(token);
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: 'You removed Maya Chen. Allow them again under Sharing first.' });
    expect(await db.followBlock.count()).toBe(1);
    expect(await db.follow.count()).toBe(0);
    expect(await db.friendInvite.findFirst()).toMatchObject({ consumed_at: null });
    await db.followBlock.deleteMany();
    expect((await accept(token)).status).toBe(200);
    expect(await db.follow.count()).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// The Feed: everyone you follow, merged into one list (friendsView.feedFor)
// ---------------------------------------------------------------------------
const NOBODY = '00000000-0000-4000-8000-0000000000f4';
const FEED_BUY_KEYS = ['date', 'id', 'kind', 'logged_at', 'person', 'product_name', 'quantity', 'total', 'unit_price', 'where'];
const FEED_SALE_KEYS = ['date', 'id', 'kind', 'person', 'product_name', 'profit', 'quantity', 'total', 'unit_price', 'where'];
// Newest first by day, then id: every test row sits at noon UTC, so the day
// key orders them the same way the timestamp does.
const feedOrder = (items) => [...items].sort((a, b) => (`${a.date}|${a.id}` < `${b.date}|${b.id}` ? 1 : -1)).map((item) => item.id);

describe('friends feed', () => {
  let view;
  let shop;

  beforeAll(() => { view = require('../services/friendsView'); });

  beforeEach(async () => {
    await db.user.create({ data: { id: NOBODY, username: 'nobody-private', email: 'nobody@example.invalid', handle: 'nina', display_name: 'Nina Alvarez' } });
    shop = {
      walmart: await db.platform.create({ data: { user_id: OWNER, name: 'Walmart', type: 'Vendor' } }),
      ownerEbay: await db.platform.create({ data: { user_id: OWNER, name: 'eBay', type: 'Marketplace' } }),
      target: await db.platform.create({ data: { user_id: STRANGER, name: 'Target', type: 'Vendor' } }),
      ebay: await db.platform.create({ data: { user_id: STRANGER, name: 'eBay', type: 'Marketplace' } }),
    };
    await addBuy(NOBODY, 'Nina Private Buy', { date: noonDaysAgo(1) });
    for (const followee_id of [OWNER, STRANGER]) {
      await db.follow.create({ data: { follower_id: VIEWER, followee_id, share_buys: true, share_sales: true, share_profit: true } });
    }
  });

  const follow = (followee_id, data) => db.follow.update({ where: { follower_id_followee_id: { follower_id: VIEWER, followee_id } }, data });
  const walkFeed = async (options = {}) => {
    const pages = [];
    let cursor = null;
    do {
      const page = await view.feedFor(db, VIEWER, { ...options, cursor });
      pages.push(page);
      cursor = page.next_cursor;
    } while (cursor && pages.length < 6);
    return pages;
  };
  // Stock bought long ago (outside the 30-day list), so only its sales show.
  const oldStock = (userId, name, extra = {}) => addBuy(userId, name, { qty: 100, cost: 300, date: noonDaysAgo(70), created: new Date(Date.now() - 80 * DAY), ...extra });

  it('merges everyone you follow, newest first, with who it is', async () => {
    const ownerStock = await oldStock(OWNER, 'Lego Set', { cost: 80 });
    const strangerStock = await oldStock(STRANGER, 'Switch OLED');
    const ownerBuy = await addBuy(OWNER, 'PS5 Pro', { date: noonDaysAgo(1), vendor_id: shop.walmart.id, notes: 'SECRET-NOTE', order_number: 'ORDER-123', tracking_number: '1Z999SECRET' });
    const strangerSale = await addSaleFor(strangerStock, { date: noonDaysAgo(0), price: 350, platform_id: shop.ebay.id, notes: 'SALE-SECRET', payout_account: 'PAYOUT-SECRET' });
    const ownerSale = await addSaleFor(ownerStock, { date: noonDaysAgo(2), price: 120, platform_id: shop.ownerEbay.id });

    const page = await view.feedFor(db, VIEWER);
    expect(ids(page)).toEqual([strangerSale.id, ownerBuy.id, ownerSale.id]);
    expect(page.next_cursor).toBeNull();
    expect(page.items[0]).toMatchObject({ kind: 'sale', product_name: 'Switch OLED', where: 'eBay', profit: 50, person: { handle: 'dev', display_name: 'Dev Patel' } });
    expect(page.items[1]).toMatchObject({ kind: 'buy', product_name: 'PS5 Pro', where: 'Walmart', person: { handle: 'maya', display_name: 'Maya Chen' } });
    expect(Object.keys(page.items[0].person).sort()).toEqual(['display_name', 'handle']);
    for (const item of page.items) expect(Object.keys(item).sort()).toEqual(item.kind === 'buy' ? FEED_BUY_KEYS : FEED_SALE_KEYS);
    const text = JSON.stringify(page);
    for (const marker of [...MARKERS, 'nobody-private', 'viewer@example.invalid']) expect(text).not.toContain(marker);
  });

  it('shows only what each person shares with you', async () => {
    await follow(OWNER, { share_sales: false });
    await follow(STRANGER, { share_buys: false, share_profit: false });
    const ownerBuy = await addBuy(OWNER, 'Owner Buy', { date: noonDaysAgo(1) });
    const ownerSale = await addSaleFor(await oldStock(OWNER, 'Owner Stock'), { date: noonDaysAgo(1) });
    const strangerBuy = await addBuy(STRANGER, 'Stranger Buy', { date: noonDaysAgo(1) });
    const strangerSale = await addSaleFor(await oldStock(STRANGER, 'Stranger Stock'), { date: noonDaysAgo(1), price: 400 });

    const page = await view.feedFor(db, VIEWER);
    expect(ids(page).sort()).toEqual([ownerBuy.id, strangerSale.id].sort());
    expect(ids(page)).not.toContain(ownerSale.id);
    expect(ids(page)).not.toContain(strangerBuy.id);
    expect(page.items.find((item) => item.id === strangerSale.id).profit).toBeNull();
  });

  it('leaves out paused people, people who blocked you and people you do not follow', async () => {
    await addBuy(OWNER, 'Owner Buy', { date: noonDaysAgo(1) });
    await addBuy(STRANGER, 'Stranger Buy', { date: noonDaysAgo(1) });
    expect((await view.feedFor(db, VIEWER)).items.map((item) => item.product_name).sort()).toEqual(['Owner Buy', 'Stranger Buy']);

    await setSettings(STRANGER, { paused: true });
    await db.followBlock.create({ data: { blocker_id: OWNER, blocked_id: VIEWER } });
    expect(await view.feedFor(db, VIEWER)).toEqual({ items: [], next_cursor: null });
  });

  it("hides fresh buys and their sales by each person's delay", async () => {
    await setSettings(OWNER, { buy_delay_minutes: 60 });
    const ownerFresh = await addBuy(OWNER, 'Owner Fresh', { created: new Date(Date.now() - 30 * MINUTE) });
    const ownerFreshSale = await addSaleFor(ownerFresh, { price: 99 });
    const strangerFresh = await addBuy(STRANGER, 'Stranger Fresh', { created: new Date(Date.now() - 30 * MINUTE) });

    const listed = ids(await view.feedFor(db, VIEWER));
    expect(listed).not.toContain(ownerFresh.id);
    expect(listed).not.toContain(ownerFreshSale.id);
    expect(listed).toContain(strangerFresh.id);
  });

  it('filters by type and by one person', async () => {
    const ownerBuy = await addBuy(OWNER, 'Owner Buy', { date: noonDaysAgo(1) });
    await addSaleFor(ownerBuy, { date: noonDaysAgo(1) });
    const strangerBuy = await addBuy(STRANGER, 'Stranger Buy', { date: noonDaysAgo(2) });
    const strangerSale = await addSaleFor(strangerBuy, { date: noonDaysAgo(2) });
    const kinds = async (options) => [...new Set((await view.feedFor(db, VIEWER, options)).items.map((item) => item.kind))];

    expect(await kinds({ type: 'buys' })).toEqual(['buy']);
    expect(await kinds({ type: 'sales' })).toEqual(['sale']);
    expect(ids(await view.feedFor(db, VIEWER, { handle: 'DEV' })).sort()).toEqual([strangerBuy.id, strangerSale.id].sort());
    expect(ids(await view.feedFor(db, VIEWER, { handle: 'dev', type: 'sales' }))).toEqual([strangerSale.id]);
    expect(await view.feedFor(db, VIEWER, { handle: 'nina' })).toEqual({ items: [], next_cursor: null });
    expect(await view.feedFor(db, VIEWER, { handle: 'nobody-here' })).toEqual({ items: [], next_cursor: null });
  });

  it('searches product and store names in any case, with % and _ as plain text', async () => {
    const ps5 = await addBuy(OWNER, 'PS5 Pro', { date: noonDaysAgo(1), vendor_id: shop.walmart.id });
    const bundle = await addBuy(OWNER, '50% Off Bundle', { date: noonDaysAgo(2), vendor_id: shop.walmart.id });
    const sale = await addSaleFor(await oldStock(STRANGER, 'Switch OLED', { vendor_id: shop.target.id }), { date: noonDaysAgo(1), platform_id: shop.ebay.id });
    const found = async (q) => ids(await view.feedFor(db, VIEWER, { q }));

    expect(await found('ps5')).toEqual([ps5.id]);
    expect(await found('EBAY')).toEqual([sale.id]);
    expect(await found('walmart')).toEqual([ps5.id, bundle.id]);
    expect(await found('oled')).toEqual([sale.id]);
    expect(await found('50%')).toEqual([bundle.id]);
    expect(await found('%')).toEqual([bundle.id]);
    expect(await found('_')).toEqual([]);
    expect(await found('\\')).toEqual([]);
  });

  const sixtyItems = async () => {
    const stock = await oldStock(STRANGER, 'Stock');
    // 10:00 on each of the last 30 days (today included), so all are listed.
    for (let i = 0; i < 30; i += 1) {
      const at = new Date(noonDaysAgo(i).getTime() - 120 * MINUTE);
      await addBuy(OWNER, `Buy ${i + 1}`, { date: at });
      await addSaleFor(stock, { date: at });
    }
  };

  it('pages across people without repeats, including two items at the same moment', async () => {
    await sixtyItems();
    const pages = await walkFeed();
    expect(pages.map((page) => page.items.length)).toEqual([50, 10]);
    const all = pages.flatMap((page) => page.items);
    expect(new Set(all.map((item) => item.id)).size).toBe(60);
    expect(all.map((item) => item.id)).toEqual(feedOrder(all));
  });

  it('splits two items at the same moment across pages without losing either', async () => {
    await sixtyItems();
    // One newer item (tomorrow, a day of its own), so page 1 (50) ends on the
    // first of a tied buy and sale.
    await addBuy(OWNER, 'Newest Buy', { date: noonDaysAgo(-1) });
    const pages = await walkFeed();
    expect(pages.map((page) => page.items.length)).toEqual([50, 11]);
    const [first, second] = pages;
    const lastOfFirst = first.items[49];
    const firstOfSecond = second.items[0];
    expect(lastOfFirst.date).toBe(firstOfSecond.date);
    expect(new Set([lastOfFirst.kind, firstOfSecond.kind])).toEqual(new Set(['buy', 'sale']));
    const all = pages.flatMap((page) => page.items);
    expect(all).toHaveLength(61);
    expect(new Set(all.map((item) => item.id)).size).toBe(61);
    expect(all.map((item) => item.id)).toEqual(feedOrder(all));
  });

  it('drops a person who pauses between pages', async () => {
    await sixtyItems();
    const first = await view.feedFor(db, VIEWER);
    const ownerOnFirst = first.items.filter((item) => item.person.handle === 'maya').length;
    await setSettings(STRANGER, { paused: true });
    const second = await view.feedFor(db, VIEWER, { cursor: first.next_cursor });
    expect(second.items.every((item) => item.person.handle === 'maya')).toBe(true);
    expect(second.items).toHaveLength(30 - ownerOnFirst);
    expect(second.next_cursor).toBeNull();
  });

  it('lists only the last 30 days', async () => {
    const old = await addBuy(OWNER, 'Too Old', { date: noonDaysAgo(30) });
    const recent = await addBuy(OWNER, 'Recent Enough', { date: noonDaysAgo(29) });
    const listed = ids(await view.feedFor(db, VIEWER));
    expect(listed).not.toContain(old.id);
    expect(listed).toContain(recent.id);
  });
});

// ---------------------------------------------------------------------------
// The Board: profit ranking for the week, month or year (friendsView.boardFor)
// ---------------------------------------------------------------------------
describe('friends board', () => {
  const NOW = new Date('2026-12-22T12:00:00Z');
  const LONG_AGO = new Date('2026-01-01T00:00:00Z');
  let view;
  let win;

  beforeAll(() => {
    view = require('../services/friendsView');
    win = require('../services/friendsStats').windowFor(null, NOW);
  });
  const boardOf = (at = db) => view.boardFor(at, VIEWER, win, NOW);
  const at = (on) => new Date(`${on}T12:00:00Z`);

  beforeEach(async () => {
    await db.follow.create({ data: { follower_id: VIEWER, followee_id: OWNER, share_buys: true, share_sales: true, share_profit: true } });
    await db.follow.create({ data: { follower_id: VIEWER, followee_id: STRANGER, share_buys: true, share_sales: true, share_profit: false } });
  });

  // One unit bought at `cost` long before NOW and sold for `price` on `on`.
  const sell = async (userId, on, { cost = 50, price = 70, created = LONG_AGO, ...extra } = {}) => {
    const buy = await addBuy(userId, `Item ${on}`, { qty: 1, cost, date: LONG_AGO, created });
    return addSaleFor(buy, { qty: 1, price, date: at(on), ...extra });
  };

  it('ranks you and profit sharers for 7 and 30 days', async () => {
    await sell(OWNER, '2026-12-20', { cost: 80, price: 190 });
    await sell(OWNER, '2026-12-02', { cost: 50, price: 100 });
    await sell(OWNER, '2026-11-20', { cost: 50, price: 500 });
    await sell(VIEWER, '2026-12-21', { cost: 60, price: 100 });
    await sell(STRANGER, '2026-12-12', { cost: 10, price: 900 });

    const board = await boardOf();
    expect(board.window).toEqual({ from: '2026-11-23', to: '2026-12-22' });
    expect(board.ranking[30].map((r) => [r.handle, r.profit, r.you])).toEqual([['maya', 160, false], ['jordan', 40, true]]);
    expect(board.ranking[30][0]).toEqual({ handle: 'maya', display_name: 'Maya Chen', you: false, profit: 160, roi: 123.1, units_sold: 2 });
    expect(board.ranking[7].map((r) => [r.handle, r.profit])).toEqual([['maya', 110], ['jordan', 40]]);
    expect(board.not_ranked).toEqual([{ handle: 'dev', display_name: 'Dev Patel' }]);
  });

  it('matches the People row for the 30 days', async () => {
    await sell(OWNER, '2026-12-05', { cost: 300, price: 355.55, commission_fee: 31.17, sale_shipping: 12.4 });
    await sell(OWNER, '2026-12-18', { cost: 450, price: 541.99 });
    const maya = (await boardOf()).ranking[30].find((r) => r.handle === 'maya');
    const row = (await view.peopleFor(db, VIEWER, win, NOW)).people.find((p) => p.handle === 'maya');
    expect([maya.profit, maya.roi, maya.units_sold]).toEqual([row.stats.profit, row.stats.roi, row.stats.units_sold]);
    expect(maya.profit).toBe(103.97);
  });

  it('the trend has one line per profit sharer, not you', async () => {
    await sell(OWNER, '2026-12-20', { cost: 80, price: 190 });
    await sell(OWNER, '2026-12-02', { cost: 50, price: 100 });
    await sell(VIEWER, '2026-12-21', { cost: 60, price: 100 });
    const { trend } = await boardOf();
    expect(trend.days).toHaveLength(30);
    expect(trend.lines.map((l) => l.handle)).toEqual(['maya']);
    const [maya] = trend.lines;
    expect(maya.color).toBe(2);
    expect(maya.daily[trend.days.indexOf('2026-12-20')]).toBe(110);
    expect(maya.daily[trend.days.indexOf('2026-12-02')]).toBe(50);
    expect(maya.daily.reduce((a, b) => a + b, 0)).toBe(160);
    expect(trend.left_out).toEqual([]);
  });

  it('what friends are buying follows each person’s shares', async () => {
    const mayaBuy = await addBuy(OWNER, 'PS5 Pro', { qty: 2, cost: 450, date: at('2026-12-19'), created: LONG_AGO });
    await addSaleFor(mayaBuy, { qty: 1, price: 560, date: at('2026-12-20') });
    const devBuy = await addBuy(STRANGER, 'ps5 pro', { qty: 1, cost: 440, date: at('2026-12-18'), created: LONG_AGO });
    await addSaleFor(devBuy, { qty: 1, price: 580, date: at('2026-12-21') });
    const { buying } = await boardOf();
    for (const period of [7, 30]) {
      const [item] = buying[period];
      expect(item).toMatchObject({ product_name: 'PS5 Pro', buyers: 2, units_bought: 3, avg_paid: 446.67, avg_sold: 570 });
      const maya = item.people.find((p) => p.handle === 'maya');
      const dev = item.people.find((p) => p.handle === 'dev');
      expect(maya).toMatchObject({ bought: { units: 2, avg_each: 450, total: 900, mixed_prices: false }, profit: 110 });
      expect(dev.profit).toBeNull();
      expect(dev.sold).toEqual({ units: 1, avg_each: 580, total: 580, mixed_prices: false });
    }
  });

  it('the buy delay hides a fresh buy and its sale everywhere on the board', async () => {
    await setSettings(OWNER, { buy_delay_minutes: 60 });
    const fresh = await addBuy(OWNER, 'Fresh Drop', { qty: 1, cost: 50, date: at('2026-12-22'), created: new Date(NOW.getTime() - 30 * MINUTE) });
    await addSaleFor(fresh, { qty: 1, price: 999, date: at('2026-12-22') });
    const board = await boardOf();
    expect(board.ranking[30].find((r) => r.handle === 'maya')).toMatchObject({ profit: 0, units_sold: 0 });
    expect(board.trend.lines[0].daily.every((v) => v === 0)).toBe(true);
    expect(JSON.stringify(board.buying)).not.toContain('Fresh Drop');
  });

  it('with nobody sharing profit there is no ranking or trend, but buying stays', async () => {
    await db.follow.update({ where: { follower_id_followee_id: { follower_id: VIEWER, followee_id: OWNER } }, data: { share_profit: false } });
    await sell(VIEWER, '2026-12-11');
    await addBuy(STRANGER, 'Switch OLED', { qty: 3, cost: 300, date: at('2026-12-10'), created: LONG_AGO });
    const board = await boardOf();
    expect(board.ranking).toEqual({ 7: [], 30: [] });
    expect(board.trend.lines).toEqual([]);
    expect(board.buying[30].map((i) => i.product_name)).toEqual(['Switch OLED']);
    expect(board.buying[7]).toEqual([]);
    expect(board.not_ranked).toEqual([{ handle: 'dev', display_name: 'Dev Patel' }, { handle: 'maya', display_name: 'Maya Chen' }]);
  });

  it('paused people are not ranked and people who blocked you are gone', async () => {
    await addBuy(OWNER, 'Maya Only', { qty: 1, date: at('2026-12-10'), created: LONG_AGO });
    await setSettings(OWNER, { paused: true });
    let board = await boardOf();
    expect(board.ranking[30]).toEqual([]);
    expect(board.not_ranked.map((p) => p.handle)).toEqual(['dev', 'maya']);
    expect(JSON.stringify(board.buying)).not.toContain('Maya Only');

    await setSettings(OWNER, { paused: false });
    await db.followBlock.create({ data: { blocker_id: OWNER, blocked_id: VIEWER } });
    board = await boardOf();
    expect(board.not_ranked.map((p) => p.handle)).toEqual(['dev']);
    expect(board.ranking[30]).toEqual([]);
    expect(JSON.stringify(board.buying)).not.toContain('Maya Only');
  });

  it('ranks your row with no sales at zero, above a loss', async () => {
    await sell(OWNER, '2026-12-15', { cost: 100, price: 80 });
    const board = await boardOf();
    expect(board.ranking[30]).toEqual([
      { handle: 'jordan', display_name: 'Jordan Reyes', you: true, profit: 0, roi: 0, units_sold: 0 },
      { handle: 'maya', display_name: 'Maya Chen', you: false, profit: -20, roi: -20, units_sold: 1 },
    ]);
  });

  // Counts db.sales.findMany and db.inventory.findMany calls made through it.
  const counting = () => {
    const calls = { sales: 0, inventory: 0 };
    const wrap = (model, name) => new Proxy(model, {
      get(target, key) {
        if (key === 'findMany') return (...args) => { calls[name] += 1; return target.findMany(...args); };
        const value = target[key];
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const sales = wrap(db.sales, 'sales');
    const inventory = wrap(db.inventory, 'inventory');
    const counted = new Proxy(db, {
      get(target, key) {
        if (key === 'sales') return sales;
        if (key === 'inventory') return inventory;
        const value = target[key];
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    return { counted, calls };
  };

  it("reads everyone's buys and sales in one query each, however many people", async () => {
    await db.follow.update({ where: { follower_id_followee_id: { follower_id: VIEWER, followee_id: STRANGER } }, data: { share_profit: true } });
    await setSettings(STRANGER, { buy_delay_minutes: 60 });
    await sell(OWNER, '2026-12-10', { cost: 80, price: 190 });
    await sell(STRANGER, '2026-12-12', { cost: 10, price: 60 });
    await sell(STRANGER, '2026-12-22', { cost: 10, price: 900, created: new Date(NOW.getTime() - 30 * MINUTE) });
    await sell(VIEWER, '2026-12-11', { cost: 60, price: 100, created: new Date(NOW.getTime() - 5 * MINUTE) });

    const { counted, calls } = counting();
    const board = await boardOf(counted);
    expect(calls).toEqual({ sales: 1, inventory: 1 });
    expect(board.ranking[30].map((r) => [r.handle, r.profit, r.units_sold])).toEqual([['maya', 110, 1], ['dev', 50, 1], ['jordan', 40, 1]]);
    expect(board.not_ranked).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// A friend's 30-day stats (friendsView.statsFor)
// ---------------------------------------------------------------------------
describe('friend stats', () => {
  let view;
  let stats;

  beforeAll(() => {
    view = require('../services/friendsView');
    stats = require('../services/friendsStats');
  });
  const win = () => stats.windowFor(null, new Date());
  const statsOf = (viewer = VIEWER, owner = OWNER, options) => view.statsFor(db, viewer, owner, win(), new Date(), options);

  beforeEach(async () => {
    const walmart = await db.platform.create({ data: { user_id: OWNER, name: 'Walmart', type: 'Vendor' } });
    const ebay = await db.platform.create({ data: { user_id: OWNER, name: 'eBay', type: 'Marketplace' } });
    const card = await db.paymentMethod.create({ data: { user_id: OWNER, name: 'Secret Card 1234', type: 'Credit' } });
    const account = await db.account.create({ data: { user_id: OWNER, platform_id: walmart.id, name: 'secret-account' } });
    const buyer = await db.buyer.create({ data: { user_id: OWNER, name: 'Buyer Secret' } });
    const secrets = { notes: 'SECRET-NOTE', order_number: 'ORDER-123', tracking_number: '1Z999SECRET', receipt_url: 'https://receipt.example/x', payment_method_id: card.id, account_id: account.id, vendor_id: walmart.id };
    const ps5 = await addBuy(OWNER, 'PS5 Pro', { qty: 2, cost: 450, ...secrets });
    await addBuy(OWNER, 'Switch OLED', { qty: 3, cost: 300, vendor_id: walmart.id });
    await addSaleFor(ps5, { qty: 1, price: 560, platform_id: ebay.id, buyer_id: buyer.id, notes: 'SALE-SECRET', payout_account: 'PAYOUT-SECRET', paid_at: new Date() });
    await db.follow.create({ data: { follower_id: VIEWER, followee_id: OWNER, share_buys: true, share_sales: true, share_profit: true } });
  });

  it('tiles match the People row', async () => {
    const now = new Date();
    const row = (await view.peopleFor(db, VIEWER, stats.windowFor(null, now), now)).people[0];
    const out = await statsOf();
    expect(out.stats).toEqual(row.stats);
    expect(out.stats).toEqual({ units_bought: 5, spent: 1800, units_sold: 1, sales: 560, profit: 110, roi: 24.4 });
    expect(out.shares).toEqual({ buys: true, sales: true, profit: true });
    expect(out.window).toEqual({ from: win().from, to: win().to });
  });

  it('daily, stores and marketplaces, as shared', async () => {
    let out = await statsOf();
    expect(out.daily).toHaveLength(30);
    expect(out.daily[29]).toEqual({ date: win().today, spent: 1800, sales: 560, profit: 110 });
    expect(out.stores).toEqual([{ name: 'Walmart', value: 1800 }]);
    expect(out.marketplaces).toEqual([{ name: 'eBay', value: 560 }]);
    expect(out.best_flips).toEqual([{ id: expect.any(String), product_name: 'PS5 Pro', quantity: 1, unit_price: 560, where: 'eBay', date: win().today, roi: 24.4, profit: 110 }]);

    await setFollow({ share_sales: false });
    out = await statsOf();
    expect(out.marketplaces).toBeNull();
    expect(out.best_flips).toBeNull();
    expect(out.daily.every((d) => d.sales === null && d.profit === null)).toBe(true);
    expect(out.stores).toEqual([{ name: 'Walmart', value: 1800 }]);
  });

  it('top products sort by units when profit isn’t shared', async () => {
    let out = await statsOf();
    expect(out.top_products.sort).toBe('profit');
    expect(out.top_products.rows[0]).toMatchObject({ product_name: 'PS5 Pro', units_bought: 2, avg_paid: 450, units_sold: 1, avg_sold: 560, profit: 110 });
    await setFollow({ share_profit: false });
    out = await statsOf();
    expect(out.top_products.sort).toBe('units');
    expect(out.top_products.rows.map((r) => r.product_name)).toEqual(['Switch OLED', 'PS5 Pro']);
    expect(out.top_products.rows.every((r) => r.profit === null)).toBe(true);
    expect(out.best_flips).toBeNull();
    expect(out.stats.profit).toBeNull();
  });

  it('you both bought compares your price with theirs', async () => {
    await addBuy(VIEWER, 'ps5  pro', { qty: 1, cost: 430 });
    expect((await statsOf()).both_bought).toEqual([{ product_name: 'PS5 Pro', you_paid: 430, they_paid: 450 }]);
    await setFollow({ share_buys: false });
    expect((await statsOf()).both_bought).toBeNull();
  });

  it('the preview never reads the follower’s buys', async () => {
    // OWNER follows VIEWER; VIEWER looks at what OWNER (the follower) sees of them.
    await db.follow.create({ data: { follower_id: OWNER, followee_id: VIEWER, share_buys: true, share_sales: true, share_profit: true } });
    await addBuy(OWNER, 'Lego Set', { qty: 1, cost: 123.45 });
    await addBuy(VIEWER, 'Lego Set', { qty: 1, cost: 99 });
    const preview = await statsOf(OWNER, VIEWER, { compare: false });
    expect(preview.both_bought).toBeNull();
    expect(preview.stats.units_bought).toBe(1);
    expect(JSON.stringify(preview)).not.toContain('123.45');
    // The same call comparing would show it, so the check above can fail.
    expect(JSON.stringify(await statsOf(OWNER, VIEWER))).toContain('123.45');
  });

  it('the delay, pauses and blocks apply', async () => {
    await setSettings(OWNER, { buy_delay_minutes: 60 });
    const before = await statsOf();
    const fresh = await addBuy(OWNER, 'Fresh Drop', { qty: 1, cost: 10, created: new Date(Date.now() - 30 * MINUTE) });
    await addSaleFor(fresh, { qty: 1, price: 999 });
    const after = await statsOf();
    expect(JSON.stringify(after)).not.toContain('Fresh Drop');
    expect(after).toEqual(before);

    await setSettings(OWNER, { paused: true });
    const paused = await statsOf();
    expect(paused.stats).toEqual({ units_bought: null, spent: null, units_sold: null, sales: null, profit: null, roi: null });
    for (const key of ['daily', 'stores', 'marketplaces', 'top_products', 'best_flips', 'both_bought']) expect(paused[key]).toBeNull();

    expect(await statsOf(STRANGER, OWNER)).toBeNull();
    await db.followBlock.create({ data: { blocker_id: OWNER, blocked_id: VIEWER } });
    expect(await statsOf()).toBeNull();
  });

  it('nothing private leaks', async () => {
    await addBuy(VIEWER, 'PS5 Pro', { qty: 1, cost: 430 });
    const text = JSON.stringify(await statsOf());
    for (const marker of MARKERS) expect(text).not.toContain(marker);
  });
});

// ---------------------------------------------------------------------------
// /api/friends/feed and /api/friends/board
// ---------------------------------------------------------------------------
describe('friends routes: feed and board', () => {
  beforeEach(async () => {
    await db.follow.create({ data: { follower_id: VIEWER, followee_id: OWNER, share_buys: true, share_sales: true, share_profit: true } });
  });

  it('GET /feed answers items and a next cursor', async () => {
    const buy = await addBuy(OWNER, 'Lego Set', { date: noonDaysAgo(1) });
    const res = await request('GET', '/api/friends/feed');
    expect(res.status).toBe(200);
    expect(res.body.items.map((item) => [item.id, item.person.handle])).toEqual([[buy.id, 'maya']]);
    expect(res.body.next_cursor).toBeNull();
    const filtered = await request('GET', '/api/friends/feed?type=sales&handle=maya&q=lego');
    expect(filtered).toEqual({ status: 200, body: { items: [], next_cursor: null } });
  });

  it('GET /feed refuses a bad type, a one-letter search and unknown fields', async () => {
    for (const query of ['type=everything', 'q=a', 'page=2']) {
      expect((await request('GET', `/api/friends/feed?${query}`)).status).toBe(400);
    }
  });

  it('GET /board answers both periods and refuses period', async () => {
    const res = await request('GET', '/api/friends/board');
    expect(res.status).toBe(200);
    expect(res.body.ranking['30'].map((row) => row.handle)).toEqual(['jordan', 'maya']);
    expect(res.body.ranking['7'].map((row) => row.handle)).toEqual(['jordan', 'maya']);
    expect(res.body.trend.days).toHaveLength(30);
    expect(Object.keys(res.body.buying)).toEqual(['7', '30']);
    expect((await request('GET', '/api/friends/board?period=month')).status).toBe(400);
    expect((await request('GET', `/api/friends/board?today=${res.body.window.to}`)).status).toBe(200);
    expect((await request('GET', '/api/friends/board?today=soon')).status).toBe(400);
  });

  it('feed and board need you signed in', async () => {
    expect((await request('GET', '/api/friends/feed', undefined, null)).status).toBe(401);
    expect((await request('GET', '/api/friends/board', undefined, null)).status).toBe(401);
  });
});
