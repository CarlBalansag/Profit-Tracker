// The Amazon order-number rule on every way a purchase is created, against real
// Postgres: the website (single + batch), cash-out Log Purchase and the MCP
// add_purchase / log_cashout_purchase tools. Edits are never blocked.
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

let pg, prisma, server, base, user, amazon, walmart, card, cashoutPlatform, conn;
const MESSAGE = 'Amazon purchases need the order number (Your Orders > order details, e.g. 111-1234567-1234567) because email automation reads your Amazon emails.';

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
let rpcId = 1;
const callTool = async (name, args) => {
  const res = await fetch(base + '/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: rpcId++, method: 'tools/call', params: { name, arguments: args } }) });
  const body = await res.json();
  const text = body.result?.content?.[0]?.text;
  return { isError: Boolean(body.result?.isError), text, data: text && !body.result.isError ? JSON.parse(text) : null };
};

describe('Amazon purchases need the order number', () => {
  beforeAll(async () => {
    const port = await freePort();
    const directory = await mkdtemp(join(tmpdir(), 'profittracker-amazonrule-qa-'));
    pg = new EmbeddedPostgres({
      databaseDir: join(directory, 'db'), port, user: 'postgres', password: 'isolated-qa-only',
      persistent: true, initdbFlags: ['--encoding=UTF8', '--locale=C'], onLog: () => {}, onError: () => {},
    });
    await pg.initialise();
    await pg.start();
    await pg.createDatabase('amazonrule_qa');
    const url = `postgresql://postgres:isolated-qa-only@127.0.0.1:${port}/amazonrule_qa`;
    execFileSync(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy'], {
      env: { ...process.env, DATABASE_URL: url, DIRECT_URL: url }, stdio: 'pipe',
    });
    prisma = new PrismaClient({ datasources: { db: { url } } });
    user = await prisma.user.create({ data: { email: 'amazonrule-qa@example.test' } });
    // Amazon starts off in the email settings; these tests have it turned on.
    await prisma.user.update({ where: { id: user.id }, data: { accounting_preferences: JSON.stringify({ emailAutomation: { enabledStores: ['amazon'] } }) } });
    amazon = await prisma.platform.create({ data: { user_id: user.id, name: 'Amazon', type: 'VENDOR' } });
    walmart = await prisma.platform.create({ data: { user_id: user.id, name: 'Walmart', type: 'VENDOR' } });
    cashoutPlatform = await prisma.platform.create({ data: { user_id: user.id, name: 'Los Angeles Cashout', type: 'Cashout' } });
    card = await prisma.paymentMethod.create({ data: { user_id: user.id, name: 'QA Card', type: 'CREDIT' } });
    conn = await prisma.cashoutConnection.create({ data: { user_id: user.id, provider: 'la', encrypted_key: 'x', key_last4: 'xxxx', platform_id: cashoutPlatform.id } });

    require.cache[require.resolve('../prisma.js')] = { id: 'prisma', filename: require.resolve('../prisma.js'), loaded: true, exports: prisma };
    const express = require('express');
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.user = user; req.apiKeyId = null; next(); });
    app.use('/api/inventory', require('../routes/inventory.js'));
    app.use('/mcp', require('../routes/mcp.js'));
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

  const connectEmail = () => prisma.emailAccount.create({ data: { user_id: user.id, provider: 'imap', preset: 'gmail', email_address: 'qa@example.test', sync_since: new Date('2026-01-01') } });
  const setSettings = (emailAutomation) => prisma.user.update({ where: { id: user.id }, data: { accounting_preferences: JSON.stringify({ emailAutomation }) } });
  const purchase = (vendor, extra = {}) => ({ vendor_id: vendor.id, payment_method_id: card.id, purchase_date: '2026-11-28', product_name: 'Echo Dot', unit_purchase_cost: 20, qty_purchased: 1, ...extra });
  const savedNumber = async (id) => (await prisma.inventory.findUnique({ where: { id } })).order_number;

  it('with no email connected, an Amazon purchase needs no number', async () => {
    const res = await send('POST', '/api/inventory', purchase(amazon));
    expect(res.status).toBe(200);
  });

  it('a user whose only email account is disconnected needs no number', async () => {
    const acct = await prisma.emailAccount.create({ data: { user_id: user.id, provider: 'imap', preset: 'gmail', email_address: 'gone@example.test', status: 'disconnected', sync_since: new Date('2026-01-01') } });
    expect((await send('POST', '/api/inventory', purchase(amazon))).status).toBe(200);
    expect((await callTool('add_purchase', { item: 'Echo', qty: 1, unit_cost: 20, store: 'Amazon', card_used: 'QA Card', purchase_date: '2026-11-28' })).isError).toBe(false);
    await prisma.emailAccount.update({ where: { id: acct.id }, data: { status: 'error' } });
    expect((await send('POST', '/api/inventory', purchase(amazon))).status).toBe(400);
    await prisma.emailAccount.delete({ where: { id: acct.id } });
  });

  describe('with email connected', () => {
    beforeAll(async () => { await connectEmail(); });

    it('refuses a new Amazon purchase with no valid order number, saving nothing', async () => {
      const before = await count();
      for (const extra of [{}, { order_number: '' }, { order_number: '   ' }, { order_number: 'R-1001' }]) {
        const res = await send('POST', '/api/inventory', purchase(amazon, extra));
        expect(res.status).toBe(400);
        expect(res.body.error).toBe(MESSAGE);
      }
      expect(await count()).toBe(before);
    });

    it('saves a typed number in the dashed form', async () => {
      const spaced = await send('POST', '/api/inventory', purchase(amazon, { order_number: ' 111 0000000 0000009 ' }));
      expect(spaced.status).toBe(200);
      expect(await savedNumber(spaced.body.id)).toBe('111-0000000-0000009');
      const plain = await send('POST', '/api/inventory', purchase(amazon, { order_number: '1110000000' + '0000009' }));
      expect(plain.status).toBe(200);
      expect(await savedNumber(plain.body.id)).toBe('111-0000000-0000009');
    });

    it('does not ask for a number on another store', async () => {
      expect((await send('POST', '/api/inventory', purchase(walmart))).status).toBe(200);
    });

    it('never blocks an edit of an Amazon purchase that has no number (PUT)', async () => {
      const old = await prisma.inventory.create({ data: { user_id: user.id, product_name: 'Old', vendor_id: amazon.id, payment_method_id: card.id, purchase_date: new Date(), unit_purchase_cost: 5, qty_purchased: 1, qty_on_hand: 1 } });
      const res = await send('PUT', `/api/inventory/${old.id}`, { product_name: 'Old renamed' });
      expect(res.status).toBe(200);
    });

    it('batch: the same refusal with nothing saved, and a typed number is saved on every row', async () => {
      const before = await count();
      const bad = await send('POST', '/api/inventory/batch', { items: [purchase(amazon), purchase(amazon, { product_name: 'Other' })] });
      expect(bad.status).toBe(400);
      expect(bad.body.error).toBe(MESSAGE);
      expect(await count()).toBe(before);
      const items = [purchase(amazon, { order_number: '111 2222222 3333333' }), purchase(amazon, { product_name: 'Other', order_number: '111 2222222 3333333' })];
      const ok = await send('POST', '/api/inventory/batch', { items });
      expect(ok.status).toBe(200);
      expect(ok.body.items.map((i) => i.order_number)).toEqual(['111-2222222-3333333', '111-2222222-3333333']);
      expect((await send('POST', '/api/inventory/batch', { items: [purchase(walmart)] })).status).toBe(200);
    });

    it('batch: the same order typed two ways is still one order', async () => {
      const items = [purchase(amazon, { order_number: '111 5555555 6666666' }), purchase(amazon, { product_name: 'Other', order_number: ' 111-5555555-6666666' })];
      const ok = await send('POST', '/api/inventory/batch', { items });
      expect(ok.status).toBe(200);
      expect(ok.body.items.map((i) => i.order_number)).toEqual(['111-5555555-6666666', '111-5555555-6666666']);
      const different = await send('POST', '/api/inventory/batch', { items: [purchase(amazon, { order_number: '111-5555555-6666666' }), purchase(amazon, { order_number: '111-5555555-6666667' })] });
      expect(different.status).toBe(400);
    });

    it('cash-out Log Purchase: the same refusal, nothing saved', async () => {
      const { logPurchase } = require('../services/cashouts/logPurchase');
      const before = await count();
      const args = { connectionId: conn.id, dealId: 'd1', itemId: 'i1', itemName: 'Echo', quantity: 1, vendorId: amazon.id, paymentMethodId: card.id, unitCost: 20, unitPayout: 25 };
      await expect(logPurchase(user.id, args)).rejects.toMatchObject({ status: 400, message: MESSAGE });
      await expect(logPurchase(user.id, { ...args, orderNumber: 'nope' })).rejects.toMatchObject({ status: 400, message: MESSAGE });
      expect(await count()).toBe(before);
      const ok = await logPurchase(user.id, { ...args, orderNumber: '111 3333333 4444444' });
      expect(ok.inventory.order_number).toBe('111-3333333-4444444');
    });

    it('MCP add_purchase and log_cashout_purchase: the error text comes back to the AI', async () => {
      const before = await count();
      const base = { item: 'Echo', qty: 1, unit_cost: 20, store: 'Amazon', card_used: 'QA Card', purchase_date: '2026-11-28' };
      const res = await callTool('add_purchase', base);
      expect(res.isError).toBe(true);
      expect(res.text).toBe(MESSAGE);
      expect(await count()).toBe(before);
      // A refused call leaves no new store behind either.
      const fresh = await callTool('add_purchase', { ...base, store: 'Amazon Fresh' });
      expect(fresh.isError).toBe(true);
      expect(fresh.text).toBe(MESSAGE);
      expect(await prisma.platform.count({ where: { user_id: user.id, name: 'Amazon Fresh' } })).toBe(0);
      const ok = await callTool('add_purchase', { ...base, order_number: '111 4444444 5555555' });
      expect(ok.isError).toBe(false);
      expect(ok.data.order_number).toBe('111-4444444-5555555');
      expect((await callTool('add_purchase', { ...base, store: 'Walmart' })).isError).toBe(false);
      const cashout = await callTool('log_cashout_purchase', { cashout: 'la', deal_id: 'd9', item_id: 'i9', item_name: 'Echo', quantity: 1, store: 'Amazon', payment_method: 'QA Card', unit_cost: 20, unit_payout: 25 });
      expect(cashout.isError).toBe(true);
      expect(cashout.text).toContain(MESSAGE);
    });

    it('is off until Amazon is turned on in the email settings (it starts off)', async () => {
      await setSettings({});
      expect((await send('POST', '/api/inventory', purchase(amazon))).status).toBe(200);
      expect((await callTool('add_purchase', { item: 'Echo', qty: 1, unit_cost: 20, store: 'Amazon', card_used: 'QA Card', purchase_date: '2026-11-28' })).isError).toBe(false);
      await setSettings({ enabledStores: ['amazon'] });
      expect((await send('POST', '/api/inventory', purchase(amazon))).status).toBe(400);
    });
  });
});
