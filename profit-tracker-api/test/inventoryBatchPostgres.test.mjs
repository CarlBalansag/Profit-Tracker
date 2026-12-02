// POST /api/inventory/batch against real Postgres: several purchases from one
// receipt are saved together, logged as one change that one Undo removes, and
// a bad line or another user's store saves nothing at all.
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

describe('several purchases from one receipt', () => {
  beforeAll(async () => {
    const port = await freePort();
    const directory = await mkdtemp(join(tmpdir(), 'profittracker-batch-qa-'));
    pg = new EmbeddedPostgres({
      databaseDir: join(directory, 'db'), port, user: 'postgres', password: 'isolated-qa-only',
      persistent: true, initdbFlags: ['--encoding=UTF8', '--locale=C'], onLog: () => {}, onError: () => {},
    });
    await pg.initialise();
    await pg.start();
    await pg.createDatabase('batch_qa');
    const url = `postgresql://postgres:isolated-qa-only@127.0.0.1:${port}/batch_qa`;
    execFileSync(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy'], {
      env: { ...process.env, DATABASE_URL: url, DIRECT_URL: url }, stdio: 'pipe',
    });
    prisma = new PrismaClient({ datasources: { db: { url } } });
    user = await prisma.user.create({ data: { email: 'batch-qa@example.test' } });
    other = await prisma.user.create({ data: { email: 'batch-other@example.test' } });
    store = await prisma.platform.create({ data: { user_id: user.id, name: 'QA Store', type: 'VENDOR' } });
    foreignStore = await prisma.platform.create({ data: { user_id: other.id, name: 'Not Yours', type: 'VENDOR' } });
    card = await prisma.paymentMethod.create({ data: { user_id: user.id, name: 'QA Card', type: 'CREDIT' } });

    require.cache[require.resolve('../prisma.js')] = { id: 'prisma', filename: require.resolve('../prisma.js'), loaded: true, exports: prisma };
    const express = require('express');
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.user = user; req.apiKeyId = null; next(); });
    app.use('/api/inventory', require('../routes/inventory.js'));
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

  const shared = () => ({ vendor_id: store.id, payment_method_id: card.id, purchase_date: '2026-11-28', order_number: 'R-1001' });
  const line = (name, cost, tax, extra = {}) => ({ ...shared(), product_name: name, unit_purchase_cost: cost, qty_purchased: 1, sales_tax: tax, ...extra });

  it('saves every item as its own purchase, in order, and one Undo removes them all', async () => {
    const res = await send('POST', '/api/inventory/batch', { items: [
      line('Speaker - Black', 49.99, '4.13'),
      line('Speaker - White', 49.99, '4.12', { qty_purchased: 2, category: 'Electronics' }),
    ] });
    expect(res.status).toBe(200);
    expect(res.body.items.map((i) => i.product_name)).toEqual(['Speaker - Black', 'Speaker - White']);
    expect(res.body.activity_id).toBeTruthy();

    const rows = await prisma.inventory.findMany({ where: { order_number: 'R-1001' }, orderBy: { created_at: 'asc' } });
    expect(rows.map((r) => [r.product_name, r.qty_purchased, r.qty_on_hand, r.sales_tax_decimal.toFixed(2), r.vendor_id, r.payment_method_id]))
      .toEqual([
        ['Speaker - Black', 1, 1, '4.13', store.id, card.id],
        ['Speaker - White', 2, 2, '4.12', store.id, card.id],
      ]);
    expect(rows[1].category).toBe('Electronics');

    const activity = await prisma.activityLog.findUnique({ where: { id: res.body.activity_id } });
    expect(activity.detail.product_name).toBe('Speaker - Black + 1 more');
    expect(await prisma.activityLog.count({ where: { user_id: user.id } })).toBe(1);

    const undo = await send('POST', `/api/activity/${res.body.activity_id}/undo`);
    expect(undo.status).toBe(200);
    expect(await count()).toBe(0);
  });

  it('treats an order number typed with dashes and with spaces as the same one', async () => {
    const res = await send('POST', '/api/inventory/batch', { items: [
      line('Mixed A', 5, '0', { order_number: '111-7777777-8888888' }),
      line('Mixed B', 5, '0', { order_number: '111 7777777 8888888' }),
    ] });
    expect(res.status).toBe(200);
    expect(res.body.items).toHaveLength(2);
  });

  it('drops sale fields: a receipt of several items records no sale', async () => {
    const res = await send('POST', '/api/inventory/batch', { items: [
      line('A', 10, 0, { sale_price: 20 }), line('B', 10, 0),
    ] });
    expect(res.status).toBe(200);
    expect(await prisma.sales.count({ where: { inventory_id: { in: res.body.items.map((i) => i.id) } } })).toBe(0);
    await prisma.inventory.deleteMany({ where: { user_id: user.id } });
  });

  it('saves nothing when a line is invalid, the lines disagree, or the store is not yours', async () => {
    const bad = await send('POST', '/api/inventory/batch', { items: [line('Good', 10, 0), line('', 10, 0)] });
    expect(bad.status).toBe(400);
    const mixed = await send('POST', '/api/inventory/batch', { items: [line('A', 10, 0), line('B', 10, 0, { order_number: 'R-2' })] });
    expect(mixed.status).toBe(400);
    expect(mixed.body.error).toMatch(/same store/);
    const foreign = await send('POST', '/api/inventory/batch', { items: [
      line('A', 10, 0, { vendor_id: foreignStore.id }), line('B', 10, 0, { vendor_id: foreignStore.id }),
    ] });
    expect(foreign.status).toBeGreaterThanOrEqual(400);
    expect((await send('POST', '/api/inventory/batch', { items: [] })).status).toBe(400);
    expect((await send('POST', '/api/inventory/batch', { items: Array.from({ length: 26 }, (_, i) => line(`I${i}`, 1, 0)) })).status).toBe(400);
    expect(await count()).toBe(0);
  });

  it('keeps the single-item save working after sharing its row builder', async () => {
    const res = await send('POST', '/api/inventory', {
      product_name: 'Solo', unit_purchase_cost: 12, qty_purchased: 3, purchase_date: '2026-11-28',
      tracking_number: '1Z999AA10123456784', has_sale: true, sale_price: 20, qty_sold: 1,
    });
    expect(res.status).toBe(200);
    const row = await prisma.inventory.findUnique({ where: { id: res.body.id } });
    expect([row.qty_purchased, row.qty_on_hand, row.tracking_number]).toEqual([3, 2, '1Z999AA10123456784']);
    expect(row.status).not.toBe('PURCHASED');
    expect(await prisma.sales.count({ where: { inventory_id: row.id } })).toBe(1);
  });
});
