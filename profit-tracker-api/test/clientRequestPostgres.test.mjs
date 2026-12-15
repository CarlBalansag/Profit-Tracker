// POST /api/inventory, /api/inventory/batch, /api/sales and /api/sales/batch
// with a request_id, against real Postgres: the same request sent again (a
// double tap, a retry after a lost reply, two at once) saves once and gets the
// first answer back.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:net';
import EmbeddedPostgres from 'embedded-postgres';

const require = createRequire(import.meta.url);
const { PrismaClient } = require('@prisma/client');

let pg, prisma, server, base, user, other, store, card, foreignStore;

const freePort = async () => {
  const socket = createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const { port } = socket.address();
  await new Promise(resolve => socket.close(resolve));
  return port;
};
const send = async (method, path, body) => {
  const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
};
const count = () => prisma.inventory.count({ where: { user_id: user.id } });

describe('one save per tap', () => {
  beforeAll(async () => {
    const port = await freePort();
    const directory = await mkdtemp(join(tmpdir(), 'profittracker-clientreq-qa-'));
    pg = new EmbeddedPostgres({
      databaseDir: join(directory, 'db'), port, user: 'postgres', password: 'isolated-qa-only',
      persistent: true, initdbFlags: ['--encoding=UTF8', '--locale=C'], onLog: () => {}, onError: () => {},
    });
    await pg.initialise();
    await pg.start();
    await pg.createDatabase('clientreq_qa');
    const url = `postgresql://postgres:isolated-qa-only@127.0.0.1:${port}/clientreq_qa`;
    execFileSync(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy'], {
      env: { ...process.env, DATABASE_URL: url, DIRECT_URL: url }, stdio: 'pipe',
    });
    prisma = new PrismaClient({ datasources: { db: { url } } });
    user = await prisma.user.create({ data: { email: 'clientreq-qa@example.test' } });
    other = await prisma.user.create({ data: { email: 'clientreq-other@example.test' } });
    store = await prisma.platform.create({ data: { user_id: user.id, name: 'QA Store', type: 'VENDOR' } });
    foreignStore = await prisma.platform.create({ data: { user_id: other.id, name: 'Not Yours', type: 'VENDOR' } });
    card = await prisma.paymentMethod.create({ data: { user_id: user.id, name: 'QA Card', type: 'CREDIT' } });

    require.cache[require.resolve('../prisma.js')] = { id: 'prisma', filename: require.resolve('../prisma.js'), loaded: true, exports: prisma };
    const express = require('express');
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.user = user; req.apiKeyId = null; next(); });
    app.use('/api/inventory', require('../routes/inventory.js'));
    app.use('/api/sales', require('../routes/sales.js'));
    app.use('/api/activity', require('../routes/activity.js'));
    app.use((err, _req, res, _next) => res.status(err.status || err.statusCode || 500).json({ error: err.message }));
    server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
  }, 120000);

  afterAll(async () => {
    if (server) await new Promise(resolve => server.close(resolve));
    if (prisma) await prisma.$disconnect();
    if (pg) await pg.stop();
  });

  const R1 = '0b6f3f0e-1c2d-4e5f-8a9b-0c1d2e3f4a51';
  const R2 = '0b6f3f0e-1c2d-4e5f-8a9b-0c1d2e3f4a52';
  const R3 = '0b6f3f0e-1c2d-4e5f-8a9b-0c1d2e3f4a53';
  const R4 = '0b6f3f0e-1c2d-4e5f-8a9b-0c1d2e3f4a54';
  const one = (name, extra = {}) => ({ product_name: name, vendor_id: store.id, payment_method_id: card.id, unit_purchase_cost: 25, qty_purchased: 2, purchase_date: '2026-11-28', ...extra });
  const named = (name) => prisma.inventory.count({ where: { user_id: user.id, product_name: name } });

  it('the same purchase sent twice with one request_id saves once and answers the same', async () => {
    const first = await send('POST', '/api/inventory', one('Twice', { request_id: R1, has_sale: true, sale_price: 40, qty_sold: 1 }));
    const second = await send('POST', '/api/inventory', one('Twice', { request_id: R1, has_sale: true, sale_price: 40, qty_sold: 1 }));
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.body).toEqual(first.body);
    expect(await named('Twice')).toBe(1);
    expect(await prisma.sales.count({ where: { inventory_id: first.body.id } })).toBe(1);
    expect(await prisma.activityLog.count({ where: { user_id: user.id, record_id: first.body.id } })).toBe(1);
  });

  it('a receipt of several items sent twice with one request_id saves once', async () => {
    const items = [one('Batch A', { order_number: 'R-9' }), one('Batch B', { order_number: 'R-9' })];
    const first = await send('POST', '/api/inventory/batch', { items, request_id: R2 });
    const second = await send('POST', '/api/inventory/batch', { items, request_id: R2 });
    expect(first.status).toBe(200);
    expect(second.body).toEqual(first.body);
    expect(await named('Batch A')).toBe(1);
    expect(await named('Batch B')).toBe(1);
  });

  it('two at once with the same request_id save one purchase and both get it', async () => {
    const [a, b] = await Promise.all([
      send('POST', '/api/inventory', one('Racing', { request_id: R3 })),
      send('POST', '/api/inventory', one('Racing', { request_id: R3 })),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(b.body.id).toBe(a.body.id);
    expect(await named('Racing')).toBe(1);
  });

  it('a request_id is per user, and no request_id keeps saving every time', async () => {
    await send('POST', '/api/inventory', one('Plain'));
    await send('POST', '/api/inventory', one('Plain'));
    expect(await named('Plain')).toBe(2);
    await prisma.clientRequest.create({ data: { user_id: other.id, request_id: R4, kind: 'inventory', result: { id: 'theirs' } } });
    const mine = await send('POST', '/api/inventory', one('Mine', { request_id: R4 }));
    expect(mine.body.id).not.toBe('theirs');
    expect(await named('Mine')).toBe(1);
  });

  it('a failed save keeps the request_id free for the retry', async () => {
    const bad = await send('POST', '/api/inventory', one('Retry', { request_id: '0b6f3f0e-1c2d-4e5f-8a9b-0c1d2e3f4a55', vendor_id: foreignStore.id }));
    expect(bad.status).toBeGreaterThanOrEqual(400);
    const ok = await send('POST', '/api/inventory', one('Retry', { request_id: '0b6f3f0e-1c2d-4e5f-8a9b-0c1d2e3f4a55' }));
    expect(ok.status).toBe(200);
    expect(await named('Retry')).toBe(1);
  });

  it('refuses a request_id that is not a uuid', async () => {
    expect((await send('POST', '/api/inventory', one('Bad id', { request_id: 'abc' }))).status).toBe(400);
    expect((await send('POST', '/api/inventory/batch', { items: [one('Bad id')], request_id: 'abc' })).status).toBe(400);
  });

  // Record Sale: two taps at the same moment save one sale and take its stock once.
  const inStock = async (name) => (await send('POST', '/api/inventory', one(name, { qty_purchased: 3 }))).body.id;
  const onHand = async (id) => (await prisma.inventory.findUnique({ where: { id } })).qty_on_hand;
  const sell = (inventory_id, extra = {}) => ({ inventory_id, quantity: 1, unit_price: '60.00', sale_date: '2026-12-15', ...extra });

  it('the same sale sent twice at once saves one sale and takes its stock once', async () => {
    const id = await inStock('Sell once');
    const request_id = '0b6f3f0e-1c2d-4e5f-8a9b-0c1d2e3f4a61';
    const [a, b] = await Promise.all([
      send('POST', '/api/sales', sell(id, { request_id })),
      send('POST', '/api/sales', sell(id, { request_id })),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(b.body).toEqual(a.body);
    expect(await prisma.sales.count({ where: { inventory_id: id } })).toBe(1);
    expect(await onHand(id)).toBe(2);
  });

  it('the same sale of the last unit sent twice at once: both get the one sale', async () => {
    const id = (await send('POST', '/api/inventory', one('Last one', { qty_purchased: 1 }))).body.id;
    const request_id = '0b6f3f0e-1c2d-4e5f-8a9b-0c1d2e3f4a63';
    const [a, b] = await Promise.all([
      send('POST', '/api/sales', sell(id, { request_id })),
      send('POST', '/api/sales', sell(id, { request_id })),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(b.body).toEqual(a.body);
    expect(await prisma.sales.count({ where: { inventory_id: id } })).toBe(1);
    expect(await onHand(id)).toBe(0);
  });

  it('the same sale of several items sent twice at once saves one group', async () => {
    const first = await inStock('Group one');
    const second = await inStock('Group two');
    const body = { items: [sell(first, { quantity: 2 }), sell(second)], request_id: '0b6f3f0e-1c2d-4e5f-8a9b-0c1d2e3f4a62' };
    const [a, b] = await Promise.all([send('POST', '/api/sales/batch', body), send('POST', '/api/sales/batch', body)]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(b.body.sale_group_id).toBe(a.body.sale_group_id);
    expect(await prisma.sales.count({ where: { inventory_id: { in: [first, second] } } })).toBe(2);
    expect([await onHand(first), await onHand(second)]).toEqual([1, 2]);
  });
});
