// The "New Amazon Purchase" To-Do and the prefill that fills Add Transaction.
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

let pg, prisma, server, base, user, other, amazon, card, acct, actingUser;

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
const order = (data = {}) => prisma.emailOrder.create({
  data: { user_id: user.id, key: `k-${Math.random()}`, merchant: 'amazon', type: 'purchase', status: 'order', order_number: '111-1234567-1234567', first_seen: new Date(), last_seen: new Date(), leaning: 'resale', ...data },
});

describe('Recent Amazon orders', () => {
  beforeAll(async () => {
    const port = await freePort();
    const directory = await mkdtemp(join(tmpdir(), 'profittracker-recent-'));
    pg = new EmbeddedPostgres({ databaseDir: join(directory, 'db'), port, user: 'postgres', password: 'isolated-qa-only', persistent: true, initdbFlags: ['--encoding=UTF8', '--locale=C'], onLog: () => {}, onError: () => {} });
    await pg.initialise();
    await pg.start();
    await pg.createDatabase('recent_qa');
    const url = `postgresql://postgres:isolated-qa-only@127.0.0.1:${port}/recent_qa`;
    execFileSync(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy'], { env: { ...process.env, DATABASE_URL: url, DIRECT_URL: url }, stdio: 'pipe' });
    prisma = new PrismaClient({ datasources: { db: { url } } });
    user = await prisma.user.create({ data: { email: 'recent-qa@example.test' } });
    other = await prisma.user.create({ data: { email: 'recent-other@example.test' } });
    actingUser = user;
    amazon = await prisma.platform.create({ data: { user_id: user.id, name: 'Amazon', type: 'VENDOR' } });
    card = await prisma.paymentMethod.create({ data: { user_id: user.id, name: 'QA Card', type: 'CREDIT' } });
    acct = await prisma.account.create({ data: { user_id: user.id, platform_id: amazon.id, name: 'Main Amazon', email: 'a@example.com' } });

    require.cache[require.resolve('../prisma.js')] = { id: 'prisma', filename: require.resolve('../prisma.js'), loaded: true, exports: prisma };
    const express = require('express');
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.user = actingUser; req.apiKeyId = null; next(); });
    app.use('/api/email', require('../routes/email.js'));
    app.use('/api/inventory', require('../routes/inventory.js'));
    app.use('/api/todos', require('../routes/todos.js'));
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

  beforeEach(async () => {
    actingUser = user;
    await prisma.emailOrder.deleteMany({});
    await prisma.activityLog.deleteMany({});
    await prisma.inventory.deleteMany({});
    await prisma.cashoutConnection.deleteMany({});
  });

  const day = 86400000;
  it('lists recent unlinked, uncancelled orders newest first with the prefill shape plus items and ship_to', async () => {
    const older = await order({ total: '10.00', order_number: 'A', first_seen: new Date(Date.now() - 2 * day) });
    const newer = await order({ total: '349.90', order_number: 'B', first_seen: new Date(Date.now() - day), store_account_id: acct.id, ship_name: 'Nick', ship_to: 'SACRAMENTO, CA', items: [{ name: 'Jewelry', quantity: 3, category: true }, { name: '2 more', quantity: 1, more: true }] });
    const res = await send('GET', '/api/email/orders/recent?merchant=amazon');
    expect(res.status).toBe(200);
    expect(res.body.map((o) => o.order_id)).toEqual([newer.id, older.id]);
    expect(res.body[0]).toMatchObject({ order_number: 'B', vendor_id: amazon.id, account_id: acct.id, qty: 3, total: '349.90', ship: 'Nick - SACRAMENTO, CA', ship_to: 'SACRAMENTO, CA', items: [{ name: 'Jewelry', quantity: 3, category: true }] });
    expect(res.body[1].items).toEqual([]);
  });

  it('excludes linked, in review, cancelled, older than 30 days, non-purchase, other merchants and other users', async () => {
    const keep = await order({ order_number: 'KEEP' });
    await order({ match_state: 'linked' });
    await order({ match_state: 'review' });
    await order({ status: 'cancelled' });
    await order({ first_seen: new Date(Date.now() - 31 * day) });
    await order({ type: 'receipt' });
    await order({ merchant: 'walmart' });
    await prisma.emailOrder.create({ data: { user_id: other.id, key: 'theirs', merchant: 'amazon', type: 'purchase', status: 'order', first_seen: new Date() } });
    const res = await send('GET', '/api/email/orders/recent?merchant=amazon');
    expect(res.body.map((o) => o.order_id)).toEqual([keep.id]);
  });

  it('returns at most 20', async () => {
    for (let i = 0; i < 22; i += 1) await order({ order_number: `N${i}` });
    expect((await send('GET', '/api/email/orders/recent?merchant=amazon')).body).toHaveLength(20);
  });

  it('drops an account that belongs to another store', async () => {
    const walmart = await prisma.platform.create({ data: { user_id: user.id, name: 'Walmart', type: 'VENDOR' } });
    const wAcct = await prisma.account.create({ data: { user_id: user.id, platform_id: walmart.id, name: 'W', email: 'w@example.com' } });
    await order({ store_account_id: wAcct.id });
    const res = await send('GET', '/api/email/orders/recent?merchant=amazon');
    expect(res.body[0].account_id).toBeNull();
    expect(res.body[0].vendor_id).toBe(amazon.id);
  });

  it('a picked order drops out once its purchase is saved', async () => {
    const o = await order({ total: '40.00', store_account_id: acct.id, items: [{ name: 'Toys', quantity: 2, category: true }] });
    const pre = (await send('GET', '/api/email/orders/recent?merchant=amazon')).body[0];
    await send('POST', '/api/inventory', { vendor_id: pre.vendor_id, account_id: pre.account_id, payment_method_id: card.id, purchase_date: pre.purchase_date, order_number: pre.order_number, qty_purchased: pre.qty, unit_purchase_cost: 20, product_name: 'Toys' });
    expect((await prisma.emailOrder.findUnique({ where: { id: o.id } })).match_state).toBe('linked');
    expect((await send('GET', '/api/email/orders/recent?merchant=amazon')).body).toEqual([]);
  });

  it('lists an order set aside as personal', async () => {
    const o = await order({ match_state: 'dismissed', leaning: 'personal' });
    const res = await send('GET', '/api/email/orders/recent?merchant=amazon');
    expect(res.body.map((x) => x.order_id)).toEqual([o.id]);
  });

  it('defaults a missing merchant to amazon and rejects an unknown one with 400', async () => {
    const o = await order({});
    await order({ merchant: 'walmart' });
    expect((await send('GET', '/api/email/orders/recent')).body.map((x) => x.order_id)).toEqual([o.id]);
    const bad = await send('GET', '/api/email/orders/recent?merchant=nope');
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBeTruthy();
  });
});
