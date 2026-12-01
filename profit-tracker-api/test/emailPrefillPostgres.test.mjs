// The "New Amazon Purchase" To-Do and the prefill that fills Add Transaction.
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

describe('New Amazon Purchase To-Do and prefill', () => {
  beforeAll(async () => {
    const port = await freePort();
    const directory = await mkdtemp(join(tmpdir(), 'profittracker-prefill-'));
    pg = new EmbeddedPostgres({ databaseDir: join(directory, 'db'), port, user: 'postgres', password: 'isolated-qa-only', persistent: true, initdbFlags: ['--encoding=UTF8', '--locale=C'], onLog: () => {}, onError: () => {} });
    await pg.initialise();
    await pg.start();
    await pg.createDatabase('prefill_qa');
    const url = `postgresql://postgres:isolated-qa-only@127.0.0.1:${port}/prefill_qa`;
    execFileSync(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy'], { env: { ...process.env, DATABASE_URL: url, DIRECT_URL: url }, stdio: 'pipe' });
    prisma = new PrismaClient({ datasources: { db: { url } } });
    user = await prisma.user.create({ data: { email: 'prefill-qa@example.test' } });
    other = await prisma.user.create({ data: { email: 'prefill-other@example.test' } });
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

  it('prefill without a store account', async () => {
    const o = await order({ total: '349.90', first_seen: new Date('2026-11-28T15:00:00Z'), ship_name: 'Nick', ship_to: 'SACRAMENTO, CA', items: [{ name: 'Jewelry', quantity: 3, category: true }] });
    const res = await send('GET', `/api/email/orders/${o.id}/prefill`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      order_id: o.id, order_number: '111-1234567-1234567', purchase_date: '2026-11-28', first_seen: '2026-11-28T15:00:00.000Z', vendor_id: amazon.id, account_id: null,
      qty: 3, total: '349.90', ship: 'Nick - SACRAMENTO, CA', cashout_connection_id: null, cashout_name: null, cashout_platform_id: null,
    });
  });

  it('prefill with a store account, a cash-out and two categories summing the quantity', async () => {
    const conn = await prisma.cashoutConnection.create({ data: { user_id: user.id, provider: 'eb', display_name: 'EB', encrypted_key: 'x', key_last4: '1234' } });
    const o = await order({
      total: '349.90', store_account_id: acct.id, cashout_connection_id: conn.id, ship_name: 'CSG', ship_to: 'MIDDLETOWN, DE', leaning: 'cashout',
      items: [{ name: 'Jewelry', quantity: 6, category: true }, { name: 'Toys', quantity: 4, category: true }],
    });
    const res = await send('GET', `/api/email/orders/${o.id}/prefill`);
    expect(res.body).toMatchObject({ account_id: acct.id, qty: 10, total: '349.90', cashout_connection_id: conn.id, ship: 'CSG - MIDDLETOWN, DE', cashout_name: 'EB', cashout_platform_id: null });
  });

  it('prefill names the cash-out group the sale goes to: by name, LA as its "EarnFromBuying" group', async () => {
    const eb = await prisma.cashoutConnection.create({ data: { user_id: user.id, provider: 'eb', display_name: 'EB', encrypted_key: 'x', key_last4: '1234' } });
    const la = await prisma.cashoutConnection.create({ data: { user_id: user.id, provider: 'la', encrypted_key: 'x', key_last4: '1234' } });
    const ebGroup = await prisma.platform.create({ data: { user_id: user.id, name: 'EB', type: 'Cashout' } });
    const laGroup = await prisma.platform.create({ data: { user_id: user.id, name: 'EarnFromBuying', type: 'Cashout' } });
    try {
      const a = await order({ cashout_connection_id: eb.id, leaning: 'cashout' });
      const b = await order({ key: 'amazon:b', order_number: '111-7654321-7654321', cashout_connection_id: la.id, leaning: 'cashout' });
      expect((await send('GET', `/api/email/orders/${a.id}/prefill`)).body).toMatchObject({ cashout_name: 'EB', cashout_platform_id: ebGroup.id });
      expect((await send('GET', `/api/email/orders/${b.id}/prefill`)).body).toMatchObject({ cashout_name: 'LA', cashout_platform_id: laGroup.id });
    } finally {
      await prisma.platform.deleteMany({ where: { id: { in: [ebGroup.id, laGroup.id] } } });
    }
  });

  it('prefill gives nulls for what the email lacks, and no vendor when none matches', async () => {
    await prisma.platform.update({ where: { id: amazon.id }, data: { name: 'Target' } });
    try {
      const o = await order({ order_number: null, items: undefined });
      const res = await send('GET', `/api/email/orders/${o.id}/prefill`);
      expect(res.body).toMatchObject({ order_number: null, vendor_id: null, qty: null, total: null, ship: null });
    } finally {
      await prisma.platform.update({ where: { id: amazon.id }, data: { name: 'Amazon' } });
    }
  });

  it('prefill drops an account that belongs to another store', async () => {
    const walmart = await prisma.platform.create({ data: { user_id: user.id, name: 'Walmart', type: 'VENDOR' } });
    const wAcct = await prisma.account.create({ data: { user_id: user.id, platform_id: walmart.id, name: 'W', email: 'w@example.com' } });
    const o = await order({ total: '10.00', store_account_id: wAcct.id, items: [{ name: 'Toys', quantity: 1, category: true }] });
    const res = await send('GET', `/api/email/orders/${o.id}/prefill`);
    expect(res.body.account_id).toBeNull();
    expect(res.body.vendor_id).toBe(amazon.id);
  });

  it('prefill returns first_seen as an ISO time (02:00Z is still the evening before in the US)', async () => {
    const o = await order({ first_seen: new Date('2026-11-29T02:00:00Z') });
    const res = await send('GET', `/api/email/orders/${o.id}/prefill`);
    expect(res.body.first_seen).toBe('2026-11-29T02:00:00.000Z');
  });

  it('todos detail skips the "more" rows', async () => {
    const o = await order({ total: '10.00', items: [{ name: 'Toys', quantity: 2, category: true }, { name: '3 more items', quantity: 1, more: true }] });
    const t = (await send('GET', '/api/todos')).body.items.find((i) => i.key === `email-add:${o.id}`);
    expect(t.headline).toBe('2 Toys · Order #111-1234567-1234567');
  });

  it('prefill is 404 for another users order or an unknown id', async () => {
    const theirs = await prisma.emailOrder.create({ data: { user_id: other.id, key: 'theirs', merchant: 'amazon', type: 'purchase', status: 'order' } });
    expect((await send('GET', `/api/email/orders/${theirs.id}/prefill`)).status).toBe(404);
    expect((await send('GET', '/api/email/orders/nope/prefill')).status).toBe(404);
  });

  it('prefill is 409 for an order that is already linked, so it cannot be logged twice', async () => {
    const o = await order({ match_state: 'linked' });
    const res = await send('GET', `/api/email/orders/${o.id}/prefill`);
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('This order is already logged.');
  });

  it('todos lists an Amazon order with the new title and detail', async () => {
    const conn = await prisma.cashoutConnection.create({ data: { user_id: user.id, provider: 'eb', display_name: 'EB', encrypted_key: 'x', key_last4: '1234' } });
    const o = await order({
      total: '349.9', store_account_id: acct.id, cashout_connection_id: conn.id, ship_name: 'CSG', ship_to: 'MIDDLETOWN, DE', leaning: 'cashout',
      items: [{ name: 'Jewelry', quantity: 10, category: true }],
    });
    const res = await send('GET', '/api/todos');
    const t = res.body.items.find((i) => i.key === `email-add:${o.id}`);
    expect(t).toMatchObject({
      type: 'email_add_purchase', title: 'New Amazon Purchase', amount: 349.9,
      headline: '10 Jewelry · Main Amazon · Order #111-1234567-1234567',
      detail: 'Ships to cash-out EB (CSG - MIDDLETOWN, DE)',
      email_order: { id: o.id, kind: 'purchase', merchant: 'amazon', cashout_connection_id: conn.id },
    });
  });

  it('saving the prefilled purchase links the order and clears the To-Do', async () => {
    const o = await order({ total: '40.00', first_seen: new Date('2026-11-28T15:00:00Z'), store_account_id: acct.id, items: [{ name: 'Toys', quantity: 2, category: true }] });
    expect((await send('GET', '/api/todos')).body.items.some((i) => i.key === `email-add:${o.id}`)).toBe(true);
    const pre = (await send('GET', `/api/email/orders/${o.id}/prefill`)).body;
    const saved = await send('POST', '/api/inventory', {
      vendor_id: pre.vendor_id, account_id: pre.account_id, payment_method_id: card.id, purchase_date: pre.purchase_date,
      order_number: pre.order_number, qty_purchased: pre.qty, unit_purchase_cost: 20, product_name: 'Toys',
    });
    expect(saved.status).toBe(200);
    expect((await prisma.emailOrder.findUnique({ where: { id: o.id } })).match_state).toBe('linked');
    expect((await send('GET', '/api/todos')).body.items.some((i) => i.key === `email-add:${o.id}`)).toBe(false);
  });
});
