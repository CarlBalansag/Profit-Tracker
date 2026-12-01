// The whole Amazon email flow on real Postgres with a fake mail server serving
// the scrubbed fixtures: sync, two orders from one email, ship-to name sorting
// (cash-out To-Do, personal set aside), logging with the order number links it
// and clears the To-Do, and a shipped email moves the purchase to Inbound with
// a tracking To-Do.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { mkdtemp } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:net';
import EmbeddedPostgres from 'embedded-postgres';
import { passingAuth, readAllStores } from './fixtures/emails.mjs';

const require = createRequire(import.meta.url);
readAllStores(require);
const { PrismaClient } = require('@prisma/client');

const CSG_ORDER = '111-0000001-0000001';
const TESTY_ORDER = '111-0000002-0000002';
const SHIPPED_ORDER = '111-0000004-0000004';

let pg, prisma, server, base, user, amazon, card, acct, conn, sync, listTodos, saveSettings, emailAccount;
let mailbox = [];
let nextUid = 1;

const freePort = async () => {
  const socket = createServer();
  await new Promise((r) => socket.listen(0, '127.0.0.1', r));
  const { port } = socket.address();
  await new Promise((r) => socket.close(r));
  return port;
};
const send = async (method, path, body) => {
  const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
};
const fixtureText = (name) => readFileSync(new URL(`./fixtures/amazon/${name}.eml`, import.meta.url), 'utf8');
const fromOf = (text) => (text.match(/^From:.*<([^>]+)>/m) || [])[1];
// Deliver an email into the fake inbox, with the passing auth line Gmail adds.
const deliver = (name, edit = (t) => t) => {
  const text = edit(fixtureText(name));
  const from = fromOf(text);
  const uid = nextUid++;
  mailbox.push({ uid, from, messageId: `<${name}-${uid}@amazon.com>`, date: new Date(Date.now() - 3600000), raw: Buffer.from(`Authentication-Results: ${passingAuth(from)}\r\n${text}`) });
};
const fakeOpen = async () => ({
  async listFolders() { return [{ path: 'INBOX', specialUse: null }]; },
  async openReadOnly() { return { uidValidity: '100', exists: mailbox.length }; },
  async searchUids({ afterUid }) { return mailbox.filter((m) => m.uid > (afterUid || 0)).map((m) => m.uid); },
  async fetchHeaders(uids) {
    return mailbox.filter((m) => uids.includes(m.uid)).map((m) => ({ uid: m.uid, messageId: m.messageId, fromAddress: m.from, fromName: 'Amazon.com', subject: (m.raw.toString().match(/^Subject: (.*)$/m) || [])[1], date: m.date }));
  },
  async fetchSources(uids) { return mailbox.filter((m) => uids.includes(m.uid)).map((m) => ({ uid: m.uid, source: m.raw })); },
  async findUidByMessageId(id) { return mailbox.find((m) => m.messageId === id)?.uid || null; },
  async close() {},
});
const resolve = async () => '93.184.216.34';
const runSync = async () => {
  const result = await sync.syncAccount(emailAccount.id, { open: fakeOpen, resolve });
  expect(result).toMatchObject({ status: 'ok' });
  return result;
};
const orderOf = (number) => prisma.emailOrder.findFirst({ where: { user_id: user.id, order_number: number } });
const todos = async () => (await listTodos(prisma, user.id, new Date().toISOString().slice(0, 10))).items;
const purchase = (extra = {}) => ({
  vendor_id: amazon.id, account_id: acct.id, payment_method_id: card.id, purchase_date: '2026-11-30',
  product_name: 'Echo Show 5', unit_purchase_cost: 34.99, qty_purchased: 10, ...extra,
});

describe('Amazon email flow with the scrubbed fixtures', () => {
  beforeAll(async () => {
    process.env.EMAIL_TOKEN_KEY = 'b'.repeat(64);
    const port = await freePort();
    const directory = await mkdtemp(join(tmpdir(), 'profittracker-amazonflow-qa-'));
    pg = new EmbeddedPostgres({ databaseDir: join(directory, 'db'), port, user: 'postgres', password: 'isolated-qa-only', persistent: true, initdbFlags: ['--encoding=UTF8', '--locale=C'], onLog: () => {}, onError: () => {} });
    await pg.initialise();
    await pg.start();
    await pg.createDatabase('amazonflow_qa');
    const url = `postgresql://postgres:isolated-qa-only@127.0.0.1:${port}/amazonflow_qa`;
    execFileSync(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy'], { env: { ...process.env, DATABASE_URL: url, DIRECT_URL: url }, stdio: 'pipe' });
    prisma = new PrismaClient({ datasources: { db: { url } } });

    user = await prisma.user.create({ data: { email: 'amazonflow-qa@example.test' } });
    amazon = await prisma.platform.create({ data: { user_id: user.id, name: 'Amazon', type: 'VENDOR' } });
    const ebPlatform = await prisma.platform.create({ data: { user_id: user.id, name: 'EB Cashout', type: 'Cashout' } });
    card = await prisma.paymentMethod.create({ data: { user_id: user.id, name: 'QA Card', type: 'CREDIT' } });
    // The fixtures are addressed to AMZ1@example.com: case doesn't matter.
    acct = await prisma.account.create({ data: { user_id: user.id, platform_id: amazon.id, name: 'Amz One', email: 'amz1@example.com' } });
    conn = await prisma.cashoutConnection.create({ data: { user_id: user.id, provider: 'eb', display_name: 'EB', encrypted_key: 'x', key_last4: 'xxxx', platform_id: ebPlatform.id } });

    require.cache[require.resolve('../prisma.js')] = { id: 'prisma', filename: require.resolve('../prisma.js'), loaded: true, exports: prisma };
    sync = require('../services/email/sync.js');
    ({ listTodos } = require('../services/todos.js'));
    ({ saveSettings } = require('../services/email/settings.js'));
    const { encryptSecret } = require('../services/email/crypto');
    emailAccount = await prisma.emailAccount.create({
      data: { user_id: user.id, provider: 'imap', preset: 'gmail', email_address: 'me@gmail.com', imap_host: 'imap.gmail.com', imap_port: 993, imap_username: 'me@gmail.com', encrypted_secret: encryptSecret('x'), sync_since: new Date('2026-01-01'), status: 'active' },
    });

    const express = require('express');
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.user = user; req.apiKeyId = null; next(); });
    app.use('/api/inventory', require('../routes/inventory.js'));
    app.use('/api/email', require('../routes/email.js'));
    app.use((err, _req, res, _next) => res.status(err.status || err.statusCode || 500).json({ error: err.message }));
    server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    base = `http://127.0.0.1:${server.address().port}`;
  }, 120000);

  afterAll(async () => {
    if (server) await new Promise((r) => server.close(r));
    await prisma?.$disconnect();
    await pg?.stop();
  });

  // The steps build on each other, in order, like a user's day.
  it('1. syncing the two-order email gives two orders, both on the account it was sent to', async () => {
    deliver('ordered-two-orders');
    await runSync();
    const orders = await prisma.emailOrder.findMany({ where: { user_id: user.id }, orderBy: { order_number: 'asc' } });
    expect(orders.map((o) => [o.order_number, o.ship_name, o.store_account_id])).toEqual([
      [CSG_ORDER, 'CSG', acct.id],
      [TESTY_ORDER, 'Testy', acct.id],
    ]);
    // No names set up yet: both are "ask" and both have a New Amazon Purchase To-Do.
    const adds = (await todos()).filter((t) => t.type === 'email_add_purchase');
    expect(adds.map((t) => t.title)).toEqual(['New Amazon Purchase', 'New Amazon Purchase']);
  });

  it('2. with CSG as an EB cash-out name, the CSG order leans cash-out and its To-Do says so', async () => {
    await saveSettings(prisma, user.id, { cashoutNames: [{ name: 'CSG', connectionId: conn.id }] });
    await sync.organize(prisma, user.id);
    const csg = await orderOf(CSG_ORDER);
    expect([csg.leaning, csg.cashout_connection_id, csg.match_state]).toEqual(['cashout', conn.id, 'unmatched']);
    const todo = (await todos()).find((t) => t.key === `email-add:${csg.id}`);
    expect(todo).toMatchObject({
      type: 'email_add_purchase', title: 'New Amazon Purchase',
      email_order: { id: csg.id, kind: 'purchase', merchant: 'amazon', cashout_connection_id: conn.id },
    });
    // The order number leads; under it the account, what's in it and the cash-out. The price is the amount.
    expect(todo.headline).toBe(`10 Electronics · Amz One · Order #${CSG_ORDER}`);
    expect(todo.detail).toBe('Ships to cash-out EB (CSG - BEAR, DE)');
    expect(todo.amount).toBe(349.9);
    expect(todo.fold_key).toBe('amazon_add');
  });

  it('3. with Testy as a personal name, the Testy order is set aside quietly', async () => {
    await saveSettings(prisma, user.id, { personalNames: ['Testy'] });
    await sync.organize(prisma, user.id);
    const testy = await orderOf(TESTY_ORDER);
    expect([testy.leaning, testy.match_state]).toEqual(['personal', 'dismissed']);
    expect((await todos()).some((t) => t.key === `email-add:${testy.id}`)).toBe(false);
    const logged = await prisma.activityLog.findMany({ where: { record_type: 'email_sort', record_id: testy.id } });
    expect(logged.map((l) => l.detail?.action)).toEqual(['personal']);
    // The CSG order still asks.
    expect((await todos()).some((t) => t.type === 'email_add_purchase')).toBe(true);
  });

  it('4. an Amazon purchase without the order number is refused while email reads Amazon', async () => {
    const res = await send('POST', '/api/inventory', purchase());
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/order/i);
    expect(await prisma.inventory.count({ where: { user_id: user.id } })).toBe(0);
  });

  it('5. logging the CSG order with its number links it and the To-Do clears', async () => {
    const csg = await orderOf(CSG_ORDER);
    // Typed without dashes still counts.
    const res = await send('POST', '/api/inventory', purchase({ order_number: CSG_ORDER.replace(/-/g, '') }));
    expect(res.status).toBe(200);
    const after = await orderOf(CSG_ORDER);
    expect(after.match_state).toBe('linked');
    const match = await prisma.emailMatch.findFirst({ where: { order_id: csg.id, state: 'linked' } });
    expect(match.record_ids).toEqual([res.body.id]);
    expect((await todos()).some((t) => t.key === `email-add:${csg.id}`)).toBe(false);
    expect((await todos()).some((t) => t.type === 'email_add_purchase')).toBe(false);
    // A sync after that changes nothing: still linked, no new To-Do.
    await runSync();
    expect((await orderOf(CSG_ORDER)).match_state).toBe('linked');
    expect((await todos()).some((t) => t.type === 'email_add_purchase')).toBe(false);
  });

  it('6. the shipped email (pointed at the CSG order) moves it to Inbound and asks for tracking', async () => {
    const [row] = await prisma.inventory.findMany({ where: { user_id: user.id } });
    expect(row.receiving_status).toBe('PURCHASED');
    // The shipped fixture, for the cash-out order: same order number and ship-to.
    deliver('shipped', (t) => t.split(SHIPPED_ORDER).join(CSG_ORDER).split('Testy - SAMPLETOWN, CA').join('CSG - BEAR, DE'));
    await runSync();
    const order = await orderOf(CSG_ORDER);
    expect(order.status).toBe('shipped');
    const after = await prisma.inventory.findUnique({ where: { id: row.id } });
    expect([after.receiving_status, after.tracking_number]).toEqual(['INBOUND', null]);
    const todo = (await todos()).find((t) => t.key === `email-tracking:${order.id}`);
    expect(todo).toMatchObject({ type: 'email_add_tracking', title: 'Amazon Shipped · Add Tracking Number', email_tracking: { order_id: order.id } });
    // The email says "10 Electronics"; the To-Do names what was logged.
    expect(todo.headline).toBe(`10× Echo Show 5 · Amz One · Order #${CSG_ORDER}`);
    expect(todo.email_tracking).toMatchObject({ order_number: CSG_ORDER, account: 'Amz One', items: '10× Echo Show 5', cashout: 'EB' });
    // The generic Add tracking item doesn't double up.
    expect((await todos()).some((t) => t.key === `purchase-tracking:${row.id}`)).toBe(false);

    // Saving the number from the To-Do puts it on the purchase and clears it.
    const saved = await send('POST', `/api/email/orders/${order.id}/tracking`, { tracking_number: '1Z999AA10123456784' });
    expect(saved).toEqual({ status: 200, body: { updated: 1 } });
    expect((await prisma.inventory.findUnique({ where: { id: row.id } })).tracking_number).toBe('1Z999AA10123456784');
    expect((await todos()).some((t) => t.key === `email-tracking:${order.id}`)).toBe(false);
  });

  it('7. the shipped fixture as-is: its personal order comes back when logged, goes Inbound, and asks for tracking only with "all"', async () => {
    deliver('shipped');
    await runSync();
    const shipped = await orderOf(SHIPPED_ORDER);
    expect([shipped.ship_name, shipped.leaning, shipped.match_state]).toEqual(['Testy', 'personal', 'dismissed']);

    const res = await send('POST', '/api/inventory', purchase({ order_number: SHIPPED_ORDER, product_name: 'Inspection camera', qty_purchased: 1, unit_purchase_cost: 427.21 }));
    expect(res.status).toBe(200);
    expect((await orderOf(SHIPPED_ORDER)).match_state).toBe('linked');
    const restored = await prisma.activityLog.findMany({ where: { record_type: 'email_sort', detail: { path: ['action'], equals: 'restored' } } });
    expect(restored).toHaveLength(1);

    await runSync();
    const row = await prisma.inventory.findUnique({ where: { id: res.body.id } });
    expect([row.receiving_status, row.tracking_number]).toEqual(['INBOUND', null]);
    expect((await todos()).some((t) => t.key === `email-tracking:${shipped.id}`)).toBe(false); // not a cash-out name
    await saveSettings(prisma, user.id, { trackingTodos: 'all' });
    expect((await todos()).some((t) => t.key === `email-tracking:${shipped.id}`)).toBe(true);
  });
});
