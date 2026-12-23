// Amazon "shipped" emails (no tracking number) move purchases to Inbound, and a
// To-Do asks for the tracking number (cash-out orders, or all Amazon orders).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:net';
import EmbeddedPostgres from 'embedded-postgres';
import { readAllStores } from './fixtures/emails.mjs';

const require = createRequire(import.meta.url);
readAllStores(require);
const { PrismaClient } = require('@prisma/client');

let pg, prisma, server, base, user, other, amazon, acct, applyOrderUpdates, listTodos, saveSettings, getSettings, statusTransitions;
let actingUser;

const freePort = async () => {
  const socket = createServer();
  await new Promise((r) => socket.listen(0, '127.0.0.1', r));
  const { port } = socket.address();
  await new Promise((r) => socket.close(r));
  return port;
};
const send = async (method, path, body, who) => {
  actingUser = who || user;
  const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
};
const row = (extra = {}) => prisma.inventory.create({ data: {
  user_id: user.id, product_name: 'Amazon order 111', purchase_date: new Date('2026-11-28T12:00:00Z'), unit_purchase_cost: 20, qty_purchased: 2, qty_on_hand: 2, receiving_status: 'PURCHASED', vendor_id: amazon.id, ...extra,
} });
const linkedOrder = async (rows, extra = {}) => {
  const o = await prisma.emailOrder.create({ data: {
    user_id: user.id, key: `k-${Math.random()}`, merchant: 'amazon', type: 'purchase', status: 'shipped', order_number: '111-2223334-5556667',
    first_seen: new Date('2026-11-28T12:00:00Z'), last_seen: new Date(), match_state: 'linked', tracking_numbers: [], store_account_id: acct.id,
    ship_name: 'CSG', ship_to: 'LAS VEGAS, NV', arriving: 'December 10', items: [{ name: 'Electronics', quantity: 10, category: true }], ...extra,
  } });
  await prisma.emailMatch.create({ data: { user_id: user.id, order_id: o.id, record_type: 'purchase', record_ids: rows.map((r) => r.id), score: 100, band: 'high', reasons: [], state: 'linked', auto: true } });
  return o;
};
const rowOf = (r) => prisma.inventory.findUnique({ where: { id: r.id } });
const todoOf = async (o) => (await listTodos(prisma, user.id, '2026-11-30')).items.find((t) => t.key === `email-tracking:${o.id}`);
const run = async () => applyOrderUpdates(prisma, user.id, await getSettings(prisma, user.id));

describe('Amazon shipped without tracking', () => {
  beforeAll(async () => {
    const port = await freePort();
    const dir = await mkdtemp(join(tmpdir(), 'profittracker-emailshipped-'));
    pg = new EmbeddedPostgres({ databaseDir: join(dir, 'db'), port, user: 'postgres', password: 'isolated-qa-only', persistent: true, initdbFlags: ['--encoding=UTF8', '--locale=C'], onLog: () => {}, onError: () => {} });
    await pg.initialise();
    await pg.start();
    await pg.createDatabase('emailshipped_qa');
    const url = `postgresql://postgres:isolated-qa-only@127.0.0.1:${port}/emailshipped_qa`;
    execFileSync(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy'], { env: { ...process.env, DATABASE_URL: url, DIRECT_URL: url }, stdio: 'pipe' });
    prisma = new PrismaClient({ datasources: { db: { url } } });
    require.cache[require.resolve('../prisma.js')] = { id: 'prisma', filename: require.resolve('../prisma.js'), loaded: true, exports: prisma };
    ({ applyOrderUpdates } = require('../services/email/automations.js'));
    ({ listTodos } = require('../services/todos.js'));
    ({ saveSettings, getSettings } = require('../services/email/settings.js'));
    statusTransitions = require('../services/statusTransitions.js');
    const express = require('express');
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.user = actingUser; next(); });
    app.use('/api/email', require('../routes/email.js'));
    app.use('/api/inventory', require('../routes/inventory.js'));
    app.use((err, _req, res, _next) => res.status(err.status || 500).json({ error: err.message }));
    server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    base = `http://127.0.0.1:${server.address().port}`;
  }, 120000);

  afterAll(async () => {
    await new Promise((r) => server?.close(r));
    await prisma?.$disconnect();
    await pg?.stop();
  });

  beforeEach(async () => {
    for (const t of ['emailMatch', 'emailOrder', 'activityLog', 'inventory', 'account', 'platform']) await prisma[t].deleteMany({});
    await prisma.user.deleteMany({});
    user = await prisma.user.create({ data: { email: 'shipped-qa@example.test' } });
    other = await prisma.user.create({ data: { email: 'shipped-other@example.test' } });
    actingUser = user;
    amazon = await prisma.platform.create({ data: { user_id: user.id, name: 'Amazon', type: 'Vendor' } });
    acct = await prisma.account.create({ data: { user_id: user.id, platform_id: amazon.id, name: 'Amz One', email: 'amz1@example.com' } });
  });

  it('registers mark_shipped for Pre-order and Purchased only', () => {
    expect(statusTransitions.SYSTEM_ACTION_FROM.inventory.mark_shipped).toEqual(['PRE_ORDER', 'PURCHASED']);
    expect(statusTransitions.INVENTORY_TRANSITIONS.mark_shipped().data).toEqual({ receiving_status: 'INBOUND' });
  });

  it('a shipped email with no tracking moves the purchase to Inbound, logged, tracking stays empty', async () => {
    const r = await row();
    await linkedOrder([r]);
    await run();
    const after = await rowOf(r);
    expect(after.receiving_status).toBe('INBOUND');
    expect(after.tracking_number).toBeNull();
    const log = await prisma.activityLog.findMany({ where: { source: 'email', record_id: r.id } });
    expect(log).toHaveLength(1);
    expect(log[0].detail).toMatchObject({ action: 'mark_shipped', from: 'PURCHASED', to: 'INBOUND' });
    await run();
    expect(await prisma.activityLog.count({ where: { source: 'email' } })).toBe(1);
  });

  it('another store\'s shipped email with no tracking number leaves the purchase as it is', async () => {
    const r = await row();
    await linkedOrder([r], { merchant: 'walmart', order_number: '2000123-45678901' });
    await run();
    expect((await rowOf(r)).receiving_status).toBe('PURCHASED');
    expect(await prisma.activityLog.count({ where: { source: 'email', record_id: r.id } })).toBe(0);
  });

  const UPS = '1Z999AA10123456784';
  const step = (r, action) => prisma.activityLog.findFirst({ where: { record_id: r.id, detail: { path: ['action'], equals: action }, reverts_id: null } });

  it('a sold-out purchase is not moved to Inbound; a tracking number is still saved', async () => {
    const bare = await row({ qty_on_hand: 0 });
    const numbered = await row({ qty_on_hand: 0 });
    const own = await row({ qty_on_hand: 0, tracking_number: 'MINE' });
    const partly = await row({ qty_on_hand: 1 });
    await linkedOrder([bare]);
    await linkedOrder([numbered, own, partly], { merchant: 'target', order_number: '902000000000001', tracking_numbers: [UPS] });
    await run();
    const state = async (r) => { const x = await rowOf(r); return [x.receiving_status, x.tracking_number]; };
    expect(await state(bare)).toEqual(['PURCHASED', null]);
    expect(await state(numbered)).toEqual(['PURCHASED', UPS]);
    expect(await state(own)).toEqual(['PURCHASED', 'MINE']);
    expect(await state(partly)).toEqual(['INBOUND', UPS]);
    const saved = await prisma.activityLog.findFirst({ where: { record_id: numbered.id } });
    await require('../services/activityLog.js').undoActivity(user.id, saved.id);
    expect(await state(numbered)).toEqual(['PURCHASED', null]);
    // The To-Do's own number follows the same rule.
    const o = await prisma.emailOrder.findFirst({ where: { merchant: 'amazon' } });
    expect((await send('POST', `/api/email/orders/${o.id}/tracking`, { tracking_number: UPS })).body).toEqual({ updated: 1 });
    expect(await state(bare)).toEqual(['PURCHASED', UPS]);
  });

  it('a step the purchase moved past leaves To check, and comes back when the later step is reverted', async () => {
    const { toConfirmCount, revertEntry } = require('../services/automation.js');
    const r = await row();
    const untouched = await row();
    await linkedOrder([r], { status: 'delivered', merchant: 'target', order_number: '902000000000002', tracking_numbers: [UPS] });
    await linkedOrder([untouched], { merchant: 'target', order_number: '902000000000003', tracking_numbers: ['1Z999AA10123456785'] });
    await run();
    expect((await rowOf(r)).receiving_status).toBe('ON_HAND');
    expect(await step(r, 'add_tracking')).toMatchObject({ review_state: 'confirmed', review_via: 'replaced' });
    expect((await step(r, 'mark_delivered')).review_state).toBeNull();
    expect((await step(untouched, 'add_tracking')).review_state).toBeNull();

    await revertEntry(user.id, (await step(r, 'mark_delivered')).id);
    expect((await rowOf(r)).receiving_status).toBe('INBOUND');
    expect(await step(r, 'add_tracking')).toMatchObject({ review_state: null, review_via: null });

    // The user moving it themselves counts too, and what they checked stays as they left it.
    const before = await toConfirmCount(user.id);
    expect((await send('POST', `/api/inventory/${untouched.id}/actions/mark_on_hand`, {})).status).toBe(200);
    expect(await step(untouched, 'add_tracking')).toMatchObject({ review_via: 'replaced' });
    expect(await toConfirmCount(user.id)).toBe(before - 1);
  });

  it('the migration clears only waiting steps whose record has moved on', async () => {
    const { readFileSync } = await import('node:fs');
    const sql = readFileSync(new URL('../prisma/migrations/20261222200000_clear_replaced_steps/migration.sql', import.meta.url), 'utf8');
    const moved = await row({ receiving_status: 'ON_HAND' });
    const still = await row({ receiving_status: 'INBOUND' });
    const sale = await prisma.sales.create({ data: { inventory_id: moved.id, quantity: 1, unit_price: 30, sale_date: new Date(), workflow_type: 'CASHOUT', workflow_status: 'PAID' } });
    const add = (record_id, record_type, to, extra = {}) => prisma.activityLog.create({ data: { user_id: user.id, kind: 'status', record_type, record_id, source: 'email', detail: { action: 'x', from: 'PURCHASED', to }, ...extra } });
    const old = await add(moved.id, 'purchase', 'INBOUND');
    const oldSale = await add(sale.id, 'sale', 'OUTBOUND');
    const keep = [await add(moved.id, 'purchase', 'ON_HAND'), await add(still.id, 'purchase', 'INBOUND'), await add(sale.id, 'sale', 'PAID'), await add(moved.id, 'purchase', 'INBOUND', { source: 'web' })];
    const mine = await add(moved.id, 'purchase', 'INBOUND', { review_state: 'confirmed', review_via: 'one' });
    for (const statement of sql.split(';').filter((x) => /UPDATE/.test(x))) await prisma.$executeRawUnsafe(statement);
    const via = async (e) => (await prisma.activityLog.findUnique({ where: { id: e.id } })).review_via;
    expect([await via(old), await via(oldSale), await via(mine)]).toEqual(['replaced', 'replaced', 'one']);
    for (const e of keep) expect(await via(e)).toBeNull();
    await prisma.sales.deleteMany({});
  });

  it('the Details window gets the purchase as it is today', async () => {
    const r = await row({ receiving_status: 'ON_HAND', qty_on_hand: 1 });
    await prisma.sales.create({ data: { inventory_id: r.id, quantity: 1, unit_price: 30, sale_date: new Date(), workflow_type: 'CASHOUT', workflow_status: 'OUTBOUND' } });
    await prisma.sales.create({ data: { inventory_id: r.id, quantity: 1, unit_price: 30, sale_date: new Date(), workflow_type: 'CASHOUT', workflow_status: 'CANCELLED' } });
    const entry = { id: 'e', kind: 'status', record_type: 'purchase', record_id: r.id, source: 'carrier', detail: { to: 'INBOUND' } };
    const { attachRecords } = require('../services/email/review.js');
    expect((await attachRecords(user.id, [entry]))[0].record.purchase).toMatchObject({ receiving_status: 'ON_HAND', sold_qty: 1, kept_qty: 2, cancelled: false });
    expect((await attachRecords(other.id, [entry]))[0].record).toBeUndefined();
    await prisma.sales.deleteMany({});
  });

  it('a purchase already On Hand is left alone', async () => {
    const r = await row({ receiving_status: 'ON_HAND' });
    await linkedOrder([r]);
    await run();
    expect((await rowOf(r)).receiving_status).toBe('ON_HAND');
  });

  it('the tracking To-Do shows only for a cash-out order by default, and for every order with "all"', async () => {
    const a = await row();
    const b = await row();
    const cash = await linkedOrder([a], { cashout_connection_id: 'conn-1' });
    const plain = await linkedOrder([b], { order_number: '111-0000000-0000001', ship_name: 'Me' });
    await run();
    expect(await todoOf(cash)).toMatchObject({
      type: 'email_add_tracking', title: 'Amazon Shipped · Add Tracking Number', group: 'purchases',
      // The logged purchase's name, not the email's "10 Electronics".
      headline: '2× Amazon order 111 · Amz One · Order #111-2223334-5556667',
      detail: 'Ships to CSG - LAS VEGAS, NV · arriving December 10',
      email_tracking: { order_id: cash.id },
    });
    expect(await todoOf(plain)).toBeUndefined();
    await saveSettings(prisma, user.id, { trackingTodos: 'all' });
    expect(await todoOf(plain)).toBeDefined();
    expect(await todoOf(cash)).toBeDefined();
  });

  it('the To-Do is not shown for an unlinked order, a non-shipped one, or one that already has tracking', async () => {
    const a = await row();
    const o = await linkedOrder([a], { cashout_connection_id: 'c' });
    await prisma.emailOrder.update({ where: { id: o.id }, data: { match_state: 'unmatched' } });
    expect(await todoOf(o)).toBeUndefined();
    await prisma.emailOrder.update({ where: { id: o.id }, data: { match_state: 'linked', status: 'order' } });
    expect(await todoOf(o)).toBeUndefined();
    await prisma.emailOrder.update({ where: { id: o.id }, data: { status: 'shipped' } });
    expect(await todoOf(o)).toBeDefined();
    await prisma.inventory.update({ where: { id: a.id }, data: { tracking_number: '1Z999AA10123456784' } });
    expect(await todoOf(o)).toBeUndefined();
  });

  it('newer orders that already have tracking do not crowd an older untracked one out of the To-Do', async () => {
    const old = await linkedOrder([await row()], { cashout_connection_id: 'c', last_seen: new Date('2026-11-01T12:00:00Z') });
    for (let n = 0; n < 31; n += 1) {
      await linkedOrder([await row({ tracking_number: `1Z9990000000000${String(n).padStart(3, '0')}`, receiving_status: 'INBOUND' })], { cashout_connection_id: 'c', order_number: `111-0000000-0000${String(n).padStart(3, '0')}` });
    }
    expect(await todoOf(old)).toBeDefined();
  });

  it('POST tracking puts it on every linked row, logs each with Undo, and clears the To-Do', async () => {
    const a = await row();
    const b = await row({ receiving_status: 'INBOUND' });
    const o = await linkedOrder([a, b], { cashout_connection_id: 'c' });
    await run();
    expect(await todoOf(o)).toBeDefined();
    const res = await send('POST', `/api/email/orders/${o.id}/tracking`, { tracking_number: ' 1Z999AA10123456784 ' });
    expect(res).toEqual({ status: 200, body: { updated: 2 } });
    for (const r of [a, b]) {
      const after = await rowOf(r);
      expect([after.receiving_status, after.tracking_number]).toEqual(['INBOUND', '1Z999AA10123456784']);
    }
    expect(await todoOf(o)).toBeUndefined();
    const logs = await prisma.activityLog.findMany({ where: { source: 'email', record_id: { in: [a.id, b.id] }, detail: { path: ['action'], not: 'mark_shipped' } } });
    expect(new Set(logs.map((l) => l.record_id))).toEqual(new Set([a.id, b.id]));
    const activity = require('../services/activityLog.js');
    await activity.undoActivity(user.id, logs.find((l) => l.record_id === b.id).id);
    expect((await rowOf(b)).tracking_number).toBeNull();
  });

  it('POST tracking rejects empty input, other users orders and unlinked orders, changing nothing', async () => {
    const a = await row();
    const o = await linkedOrder([a]);
    expect((await send('POST', `/api/email/orders/${o.id}/tracking`, { tracking_number: '  ' })).status).toBe(400);
    expect((await send('POST', `/api/email/orders/${o.id}/tracking`, {})).status).toBe(400);
    expect((await send('POST', `/api/email/orders/${o.id}/tracking`, { tracking_number: '1Z1' }, other)).status).toBe(404);
    await prisma.emailOrder.update({ where: { id: o.id }, data: { match_state: 'unmatched' } });
    expect((await send('POST', `/api/email/orders/${o.id}/tracking`, { tracking_number: '1Z1' })).status).toBe(409);
    expect((await rowOf(a)).tracking_number).toBeNull();
    expect((await rowOf(a)).receiving_status).toBe('PURCHASED');
  });

  it('an Inbound purchase with no number can get its first one (Shipping page, edit form), and offers Add Tracking, not Check Tracking', async () => {
    const r = await row({ receiving_status: 'INBOUND' });
    const shown = await send('GET', `/api/inventory/${r.id}`);
    const actions = (shown.body.allowed_actions || []).map((a) => a.action);
    expect(actions).toContain('add_tracking');
    expect(actions).not.toContain('check_tracking');
    expect((await send('POST', `/api/inventory/${r.id}/track`, {})).status).toBe(400);
    const put = await send('PUT', `/api/inventory/${r.id}`, { tracking_number: '1Z999AA10123456784' });
    expect(put.status).toBe(200);
    const after = await rowOf(r);
    expect([after.receiving_status, after.tracking_number]).toEqual(['INBOUND', '1Z999AA10123456784']);
    expect(after.receiving_status_changed_at).toBeNull();
  });

  const genericOf = async (r) => (await listTodos(prisma, user.id, '2026-11-30')).items.find((t) => t.key === `purchase-tracking:${r.id}`);

  it('a cash-out order has one To-Do per purchase: the email one, not also the generic Add tracking', async () => {
    const a = await row();
    const o = await linkedOrder([a], { cashout_connection_id: 'c' });
    await run();
    expect((await rowOf(a)).receiving_status).toBe('INBOUND');
    expect(await todoOf(o)).toBeDefined();
    expect(await genericOf(a)).toBeUndefined();
  });

  it('with "cash-out only", a non-cash-out Amazon email-Inbound row gets no generic Add tracking either', async () => {
    const a = await row();
    const o = await linkedOrder([a]);
    await run();
    expect((await rowOf(a)).receiving_status).toBe('INBOUND');
    expect(await todoOf(o)).toBeUndefined();
    expect(await genericOf(a)).toBeUndefined();
  });

  it('a Purchased row with no number and no email order still gets the generic Add tracking', async () => {
    const a = await row();
    expect(await genericOf(a)).toMatchObject({ type: 'purchase_tracking' });
    const b = await row({ receiving_status: 'INBOUND' });
    expect(await genericOf(b)).toMatchObject({ type: 'purchase_tracking' });
  });

  it('PUT cannot replace an Inbound number through the new path: it behaves as before (replace allowed, status kept)', async () => {
    const r = await row({ receiving_status: 'INBOUND', tracking_number: '1Z999AA10123456784' });
    expect((await send('PUT', `/api/inventory/${r.id}`, { tracking_number: '1Z999AA10123456785' })).status).toBe(200);
    const after = await rowOf(r);
    expect([after.receiving_status, after.tracking_number]).toEqual(['INBOUND', '1Z999AA10123456785']);
    expect((await send('POST', `/api/email/orders/none/tracking`, { tracking_number: 'x' })).status).toBe(404);
    const o = await linkedOrder([r]);
    expect(await send('POST', `/api/email/orders/${o.id}/tracking`, { tracking_number: 'NEW' })).toEqual({ status: 200, body: { updated: 0 } });
    expect((await rowOf(r)).tracking_number).toBe('1Z999AA10123456785');
  });

  it('setOrderTracking leaves an On Hand row untouched', async () => {
    const r = await row({ receiving_status: 'ON_HAND' });
    const o = await linkedOrder([r]);
    expect(await send('POST', `/api/email/orders/${o.id}/tracking`, { tracking_number: '1Z1' })).toEqual({ status: 200, body: { updated: 0 } });
    const after = await rowOf(r);
    expect([after.receiving_status, after.tracking_number]).toEqual(['ON_HAND', null]);
  });

  it('a Pre-order purchase goes Inbound on a shipped email', async () => {
    const r = await row({ receiving_status: 'PRE_ORDER' });
    await linkedOrder([r]);
    await run();
    const after = await rowOf(r);
    expect([after.receiving_status, after.tracking_number]).toEqual(['INBOUND', null]);
    expect(await prisma.activityLog.count({ where: { source: 'email', record_id: r.id } })).toBe(1);
  });

  it('a delivered email makes the To-Do go away', async () => {
    const a = await row();
    const o = await linkedOrder([a], { cashout_connection_id: 'c' });
    await run();
    expect(await todoOf(o)).toBeDefined();
    await prisma.emailOrder.update({ where: { id: o.id }, data: { status: 'delivered' } });
    expect(await todoOf(o)).toBeUndefined();
  });

  it('delivered to another state with no cash-out sale: nothing changes on its own, the To-Do asks, and it clears once received', async () => {
    await saveSettings(prisma, user.id, { homeState: 'CA' });
    try {
      const a = await row();
      const o = await linkedOrder([a], { status: 'delivered' });
      await run();
      expect((await rowOf(a)).receiving_status).toBe('PURCHASED');
      const away = async () => (await listTodos(prisma, user.id, '2026-11-30')).items.find((t) => t.key === `email-delivered_away:${o.id}`);
      expect(await away()).toMatchObject({
        type: 'email_delivered_away', title: 'Amazon delivered to CSG - LAS VEGAS, NV', actions: ['handled', 'snooze', 'dismiss'],
        email_attention: { order_id: o.id, kind: 'delivered_away' },
      });
      expect((await away()).detail).toContain('No cash-out sale is logged');
      // The user marks it received (it was theirs): the To-Do clears on its own.
      await prisma.inventory.update({ where: { id: a.id }, data: { receiving_status: 'ON_HAND' } });
      expect(await away()).toBeUndefined();
    } finally {
      await saveSettings(prisma, user.id, { homeState: null });
    }
  });

  it('delivered to another state with an open cash-out sale: the sale is Delivered to Provider, the purchase and its quantities stay, and no away To-Do or attention is left', async () => {
    await saveSettings(prisma, user.id, { homeState: 'CA' });
    try {
      const a = await row({ qty_on_hand: 0 });
      const p4d = await prisma.platform.create({ data: { user_id: user.id, name: 'Points4Days', type: 'Cashout' } });
      const sale = await prisma.sales.create({ data: {
        inventory_id: a.id, platform_id: p4d.id, quantity: 2, unit_price: 25, unit_price_decimal: 25, sale_date: new Date('2026-11-28T12:00:00Z'),
        workflow_type: 'CASHOUT', workflow_status: 'AWAITING_SHIPMENT',
      } });
      const o = await linkedOrder([a], { status: 'delivered', tracking_numbers: ['1ZEXAMPLE0000001'] });
      await run();
      expect((await prisma.sales.findUnique({ where: { id: sale.id } })).workflow_status).toBe('DELIVERED_TO_PROVIDER');
      expect(await rowOf(a)).toMatchObject({ receiving_status: 'PURCHASED', qty_on_hand: 0, qty_purchased: 2 });
      expect((await prisma.emailOrder.findUnique({ where: { id: o.id } })).attention).toBeNull();
      expect((await listTodos(prisma, user.id, '2026-11-30')).items.find((t) => t.key === `email-delivered_away:${o.id}`)).toBeUndefined();
    } finally {
      await saveSettings(prisma, user.id, { homeState: null });
    }
  });

  it('delivered-away To-Do clears once the purchase has any sale, with the purchase left as it was', async () => {
    await saveSettings(prisma, user.id, { homeState: 'CA' });
    try {
      const a = await row();
      const o = await linkedOrder([a], { status: 'delivered' });
      await run();
      const away = async () => (await listTodos(prisma, user.id, '2026-11-30')).items.find((t) => t.key === `email-delivered_away:${o.id}`);
      expect(await away()).toBeDefined();
      await prisma.sales.create({ data: {
        inventory_id: a.id, quantity: 1, unit_price: 30, unit_price_decimal: 30, sale_date: new Date('2026-11-29T12:00:00Z'),
      } });
      expect(await away()).toBeUndefined();
      expect(await rowOf(a)).toMatchObject({ receiving_status: 'PURCHASED', qty_purchased: 2 });
    } finally {
      await saveSettings(prisma, user.id, { homeState: null });
    }
  });

  it('delivered in the home state is marked received as before, with no To-Do', async () => {
    await saveSettings(prisma, user.id, { homeState: 'NV' });
    try {
      const a = await row();
      const o = await linkedOrder([a], { status: 'delivered' });
      await run();
      expect((await rowOf(a)).receiving_status).toBe('ON_HAND');
      expect((await prisma.emailOrder.findUnique({ where: { id: o.id } })).attention).toBeNull();
    } finally {
      await saveSettings(prisma, user.id, { homeState: null });
    }
  });

  it('a cancel email on an unlinked order removes its Add purchase To-Do and adds no cancel To-Do', async () => {
    const o = await prisma.emailOrder.create({ data: {
      user_id: user.id, key: 'k-unlinked', merchant: 'amazon', type: 'purchase', status: 'order', order_number: '111-9', total: '30.00',
      first_seen: new Date(), last_seen: new Date(), match_state: 'unmatched', leaning: 'resale', leaning_reason: 'Looks like resale',
      items: [{ name: 'Electronics', quantity: 3, category: true }],
    } });
    const keys = async () => (await listTodos(prisma, user.id, '2026-11-30')).items.map((t) => t.key);
    expect(await keys()).toContain(`email-add:${o.id}`);
    await prisma.emailOrder.update({ where: { id: o.id }, data: { status: 'cancelled' } });
    await run();
    const after = await keys();
    expect(after.filter((k) => k.includes(o.id))).toEqual([]);
    expect(await prisma.inventory.count({ where: { user_id: user.id } })).toBe(0);
  });
});
