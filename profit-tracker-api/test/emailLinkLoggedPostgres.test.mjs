// A logged purchase links its email order right away and pulls it back from Personal.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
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

let pg, prisma, server, base, user, amazon, walmart, card, acctA, acctB, linkLogged, sync;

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
const purchase = (extra = {}) => ({ vendor_id: amazon.id, payment_method_id: card.id, purchase_date: '2026-11-28', product_name: 'Echo Dot', unit_purchase_cost: 20, qty_purchased: 1, ...extra });
const order = (data = {}) => prisma.emailOrder.create({
  data: { user_id: user.id, key: `k-${Math.random()}`, merchant: 'amazon', type: 'purchase', status: 'order', order_number: '111-1234567-1234567', first_seen: new Date('2026-11-28T12:00:00Z'), last_seen: new Date(), ...data },
});
const reload = (o) => prisma.emailOrder.findUnique({ where: { id: o.id } });
const matches = (o) => prisma.emailMatch.findMany({ where: { order_id: o.id } });

describe('a logged purchase links its email order', () => {
  beforeAll(async () => {
    const port = await freePort();
    const directory = await mkdtemp(join(tmpdir(), 'profittracker-linklogged-'));
    pg = new EmbeddedPostgres({ databaseDir: join(directory, 'db'), port, user: 'postgres', password: 'isolated-qa-only', persistent: true, initdbFlags: ['--encoding=UTF8', '--locale=C'], onLog: () => {}, onError: () => {} });
    await pg.initialise();
    await pg.start();
    await pg.createDatabase('linklogged_qa');
    const url = `postgresql://postgres:isolated-qa-only@127.0.0.1:${port}/linklogged_qa`;
    execFileSync(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy'], { env: { ...process.env, DATABASE_URL: url, DIRECT_URL: url }, stdio: 'pipe' });
    prisma = new PrismaClient({ datasources: { db: { url } } });
    user = await prisma.user.create({ data: { email: 'linklogged-qa@example.test' } });
    amazon = await prisma.platform.create({ data: { user_id: user.id, name: 'Amazon', type: 'VENDOR' } });
    walmart = await prisma.platform.create({ data: { user_id: user.id, name: 'Walmart', type: 'VENDOR' } });
    card = await prisma.paymentMethod.create({ data: { user_id: user.id, name: 'QA Card', type: 'CREDIT' } });
    acctA = await prisma.account.create({ data: { user_id: user.id, platform_id: amazon.id, name: 'A', email: 'a@example.com' } });
    acctB = await prisma.account.create({ data: { user_id: user.id, platform_id: amazon.id, name: 'B', email: 'b@example.com' } });

    require.cache[require.resolve('../prisma.js')] = { id: 'prisma', filename: require.resolve('../prisma.js'), loaded: true, exports: prisma };
    linkLogged = require('../services/email/linkLogged.js');
    sync = require('../services/email/sync.js');
    const express = require('express');
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.user = user; req.apiKeyId = null; next(); });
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
    vi.restoreAllMocks();
    await prisma.emailOrder.deleteMany({});
    await prisma.activityLog.deleteMany({});
    await prisma.inventory.deleteMany({});
  });

  it('a dismissed order is linked and moved back from Personal, with an activity entry', async () => {
    const o = await order({ match_state: 'dismissed', leaning: 'personal' });
    const res = await send('POST', '/api/inventory', purchase({ order_number: '111-1234567-1234567' }));
    expect(res.status).toBe(200);
    expect((await reload(o)).match_state).toBe('linked');
    const [m] = await matches(o);
    expect(m).toMatchObject({ state: 'linked', record_type: 'purchase', record_ids: [res.body.id], score: 100 });
    expect(m.reasons).toEqual([{ code: 'logged', text: 'You logged this order', points: 100 }]);
    const events = await prisma.activityLog.findMany({ where: { record_type: 'email_sort' } });
    expect(events).toHaveLength(1);
    expect(events[0].detail).toMatchObject({ action: 'restored', product_name: 'Moved from Personal: you logged this order' });
  });

  it('an unmatched order with an open Add purchase To-Do leaves the To-Do', async () => {
    const o = await order({ leaning: 'resale', leaning_reason: 'looks like resale' });
    const before = await send('GET', '/api/todos');
    expect(before.body.items.some((i) => i.type === 'email_add_purchase' && i.email_order?.id === o.id)).toBe(true);
    const res = await send('POST', '/api/inventory', purchase({ order_number: '111-1234567-1234567' }));
    expect(res.status).toBe(200);
    expect((await reload(o)).match_state).toBe('linked');
    const after = await send('GET', '/api/todos');
    expect(after.body.items.some((i) => i.type === 'email_add_purchase' && i.email_order?.id === o.id)).toBe(false);
    // Not dismissed before, so nothing is "restored".
    expect(await prisma.activityLog.count({ where: { record_type: 'email_sort' } })).toBe(0);
  });

  it('two rows from one batch make one match with both ids', async () => {
    const o = await order({ match_state: 'review' });
    const res = await send('POST', '/api/inventory/batch', { items: [
      purchase({ order_number: '111-1234567-1234567', product_name: 'Echo Dot' }),
      purchase({ order_number: '111-1234567-1234567', product_name: 'Fire Stick' }),
    ] });
    expect(res.status).toBe(200);
    const ms = (await matches(o)).filter((m) => m.state === 'linked');
    expect(ms).toHaveLength(1);
    expect(ms[0].record_ids).toEqual(res.body.items.map((i) => i.id).sort());
    expect((await reload(o)).match_state).toBe('linked');
  });

  it('another store is left to the usual matching: a Walmart purchase with its order number does not link at save', async () => {
    const o = await order({ merchant: 'walmart', order_number: '2000123-456789', match_state: 'unmatched' });
    const res = await send('POST', '/api/inventory', purchase({ vendor_id: walmart.id, order_number: '2000123-456789' }));
    expect(res.status).toBe(200);
    expect((await reload(o)).match_state).toBe('unmatched');
    expect(await matches(o)).toHaveLength(0);
    expect(await linkLogged.relinkLogged(prisma, user.id)).toBe(0);
    expect((await reload(o)).match_state).toBe('unmatched');
  });

  it('with "link sure matches" off, a logged Amazon purchase is a suggestion and the order goes to review', async () => {
    const prefs = (linkMatches) => prisma.user.update({ where: { id: user.id }, data: { accounting_preferences: JSON.stringify({ emailAutomation: { linkMatches } }) } });
    await prefs(false);
    try {
      const o = await order({ match_state: 'dismissed' });
      const res = await send('POST', '/api/inventory', purchase({ order_number: '111-1234567-1234567' }));
      expect(res.status).toBe(200);
      expect((await reload(o)).match_state).toBe('review');
      const ms = await matches(o);
      expect(ms).toHaveLength(1);
      expect(ms[0]).toMatchObject({ state: 'suggested', record_ids: [res.body.id] });
      // Moved out of Personal, so it's logged.
      expect(await prisma.activityLog.count({ where: { record_type: 'email_sort' } })).toBe(1);
      // A later sync doesn't link it either, or suggest it twice.
      expect(await linkLogged.relinkLogged(prisma, user.id)).toBe(0);
      expect(await matches(o)).toHaveLength(1);
    } finally {
      await prefs(true);
    }
  });

  it('an Amazon order number typed without dashes still links', async () => {
    const o = await order({ match_state: 'dismissed' });
    const res = await send('POST', '/api/inventory', purchase({ order_number: '11112345671234567' }));
    expect(res.status).toBe(200);
    expect((await reload(o)).match_state).toBe('linked');
  });

  it('a failure inside linking never fails the create', async () => {
    const o = await order();
    vi.spyOn(linkLogged, 'linkLoggedPurchases').mockRejectedValue(Object.assign(new Error('boom'), { code: 'X1' }));
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await send('POST', '/api/inventory', purchase({ order_number: '111-1234567-1234567' }));
    expect(res.status).toBe(200);
    expect(await prisma.inventory.count()).toBe(1);
    expect((await reload(o)).match_state).toBe('unmatched');
    expect(spy).toHaveBeenCalled();
    expect(String(spy.mock.calls[0].join(' '))).not.toContain('111-1234567');
  });

  it('a different store account is not linked: a suggestion, and the order goes to review', async () => {
    const o = await order({ match_state: 'dismissed', store_account_id: acctB.id, recipient: 'b@example.com' });
    const res = await send('POST', '/api/inventory', purchase({ order_number: '111-1234567-1234567', account_id: acctA.id }));
    expect(res.status).toBe(200);
    expect((await reload(o)).match_state).toBe('review');
    const [m] = await matches(o);
    expect(m.state).toBe('suggested');
    expect(m.reasons.some((r) => r.code === 'account_conflict')).toBe(true);
  });

  it('rows already linked to another order are skipped', async () => {
    const first = await order();
    const res1 = await send('POST', '/api/inventory', purchase({ order_number: '111-1234567-1234567' }));
    expect((await reload(first)).match_state).toBe('linked');
    const second = await order({ match_state: 'dismissed' });
    const out = await linkLogged.linkLoggedPurchases(prisma, user.id, [res1.body.id]);
    expect(out.linked).toBe(0);
    expect((await reload(second)).match_state).toBe('dismissed');
  });

  it('relinkLogged links a recent unlinked purchase and then has nothing left to do', async () => {
    const o = await order({ match_state: 'dismissed' });
    await prisma.inventory.create({ data: { user_id: user.id, vendor_id: amazon.id, payment_method_id: card.id, purchase_date: new Date(), product_name: 'Old way', unit_purchase_cost: 5, qty_purchased: 1, qty_on_hand: 1, order_number: '111-1234567-1234567' } });
    expect(await linkLogged.relinkLogged(prisma, user.id)).toBe(1);
    expect((await reload(o)).match_state).toBe('linked');
    expect(await linkLogged.relinkLogged(prisma, user.id)).toBe(0);
  });

  it('relinkLogged looks at the newest purchases first (its 500-row cap drops the oldest)', async () => {
    const row = (n, purchase_date, order_number) => ({
      user_id: user.id, vendor_id: amazon.id, payment_method_id: card.id, purchase_date, product_name: `Row ${n}`,
      unit_purchase_cost: 1, qty_purchased: 1, qty_on_hand: 1, order_number,
    });
    // 3000 older purchases saved before the new one (row order without a sort is not by date).
    const old = (n) => new Date(Date.now() - (55 - n / 1000) * 86400000);
    await prisma.inventory.createMany({ data: [
      ...Array.from({ length: 3000 }, (_, n) => row(n, old(n), `111-9${String(n).padStart(6, '0')}-0000000`)),
      row('new', new Date(), '111-1234567-1234567'),
    ] });
    const o = await order({ match_state: 'dismissed' });
    expect(await linkLogged.relinkLogged(prisma, user.id)).toBe(1);
    expect((await reload(o)).match_state).toBe('linked');
  });

  it('finds the right order among many open decoys, exactly', async () => {
    for (let n = 0; n < 5; n += 1) await order({ order_number: `111-000000${n}-0000000`, match_state: n % 2 ? 'dismissed' : 'unmatched', last_seen: new Date(Date.now() + n * 1000) });
    const target = await order({ order_number: '111-7654321-7654321', match_state: 'dismissed', last_seen: new Date('2026-01-01') });
    const res = await send('POST', '/api/inventory', purchase({ order_number: '111 7654321 7654321' }));
    expect(res.status).toBe(200);
    expect((await reload(target)).match_state).toBe('linked');
    expect(await prisma.emailOrder.count({ where: { match_state: 'linked' } })).toBe(1);
  });

  it('a conflict suggests once: re-dismissed after it, a later sync leaves it dismissed', async () => {
    const o = await order({ match_state: 'dismissed', store_account_id: acctB.id, recipient: 'b@example.com' });
    const res = await send('POST', '/api/inventory', purchase({ order_number: '111-1234567-1234567', account_id: acctA.id }));
    expect((await reload(o)).match_state).toBe('review');
    // Moving it out of Personal is logged like a link would be.
    expect(await prisma.activityLog.count({ where: { record_type: 'email_sort' } })).toBe(1);
    await prisma.emailOrder.update({ where: { id: o.id }, data: { match_state: 'dismissed' } });
    expect(await linkLogged.relinkLogged(prisma, user.id)).toBe(0);
    expect(await linkLogged.linkLoggedPurchases(prisma, user.id, [res.body.id])).toEqual({ linked: 0, restored: 0 });
    expect((await reload(o)).match_state).toBe('dismissed');
    expect(await prisma.emailMatch.count({ where: { order_id: o.id } })).toBe(1);
    expect(await prisma.activityLog.count({ where: { record_type: 'email_sort' } })).toBe(1);
  });

  it('a conflict suggestion survives the next sync: still in review, no Add purchase To-Do, one match', async () => {
    const o = await order({ store_account_id: acctB.id, recipient: 'b@example.com', leaning: 'resale' });
    // Logged two days after the email: 60 + 5 + 10 - 40 = 35, under review's 40.
    const res = await send('POST', '/api/inventory', purchase({ order_number: '111-1234567-1234567', account_id: acctA.id, purchase_date: '2026-11-30' }));
    expect((await reload(o)).match_state).toBe('review');
    await sync.organize(prisma, user.id);
    expect((await reload(o)).match_state).toBe('review');
    const ms = await matches(o);
    expect(ms).toHaveLength(1);
    expect(ms[0]).toMatchObject({ state: 'suggested', record_ids: [res.body.id] });
    const todos = await send('GET', '/api/todos');
    expect(todos.body.items.some((i) => i.type === 'email_add_purchase' && i.email_order?.id === o.id)).toBe(false);
  });

  it('a link from logging is on the Automation page; after a No there, a sync never links it again', async () => {
    const o = await order({ tracking_numbers: ['TBA000000000001'] });
    const res = await send('POST', '/api/inventory', purchase({ order_number: '111-1234567-1234567' }));
    expect((await reload(o)).match_state).toBe('linked');
    const link = await prisma.activityLog.findFirst({ where: { record_type: 'email_link', record_id: o.id } });
    expect(link).toMatchObject({ kind: 'event', source: 'email', review_state: null });
    expect(link.detail).toMatchObject({ action: 'link', order_number: '111-1234567-1234567', linked_to: 'purchase', count: 1 });
    const { rejectEntry } = require('../services/email/review.js');
    await rejectEntry(user.id, link.id);
    expect((await reload(o)).match_state).toBe('unmatched');
    // The tracking number the link filled in is taken back.
    expect((await prisma.inventory.findUnique({ where: { id: res.body.id } })).tracking_number).toBeNull();
    expect(await linkLogged.relinkLogged(prisma, user.id)).toBe(0);
    expect(await linkLogged.linkLoggedPurchases(prisma, user.id, [res.body.id])).toEqual({ linked: 0, restored: 0 });
    expect((await reload(o)).match_state).toBe('unmatched');
    expect((await matches(o)).map((m) => m.state)).toEqual(['rejected']);
  });

  it('a rejected match for the same order and purchases is never turned back into a link', async () => {
    const o = await order({ match_state: 'review' });
    const p = await prisma.inventory.create({ data: { user_id: user.id, vendor_id: amazon.id, payment_method_id: card.id, purchase_date: new Date(), product_name: 'Said no', unit_purchase_cost: 5, qty_purchased: 1, qty_on_hand: 1, order_number: '111-1234567-1234567' } });
    await prisma.emailMatch.create({ data: { user_id: user.id, order_id: o.id, record_type: 'purchase', record_ids: [p.id], score: 90, band: 'high', reasons: [], state: 'rejected' } });
    expect(await linkLogged.relinkLogged(prisma, user.id)).toBe(0);
    expect((await reload(o)).match_state).toBe('review');
    expect((await matches(o)).map((m) => m.state)).toEqual(['rejected']);
  });

  it('a No on "Moved from Personal" unlinks the order and sets it aside again, for good', async () => {
    const o = await order({ match_state: 'dismissed', leaning: 'personal' });
    const res = await send('POST', '/api/inventory', purchase({ order_number: '111-1234567-1234567' }));
    expect((await reload(o)).match_state).toBe('linked');
    const restored = await prisma.activityLog.findFirst({ where: { record_type: 'email_sort', record_id: o.id } });
    expect(restored.detail.action).toBe('restored');
    const { rejectEntry } = require('../services/email/review.js');
    await rejectEntry(user.id, restored.id);
    expect((await reload(o)).match_state).toBe('dismissed');
    expect((await matches(o)).map((m) => m.state)).toEqual(['rejected']);
    // The link entry for the same order is answered too.
    expect((await prisma.activityLog.findFirst({ where: { record_type: 'email_link', record_id: o.id } })).review_state).toBe('rejected');
    expect(await linkLogged.relinkLogged(prisma, user.id)).toBe(0);
    expect(await linkLogged.linkLoggedPurchases(prisma, user.id, [res.body.id])).toEqual({ linked: 0, restored: 0 });
    expect((await reload(o)).match_state).toBe('dismissed');
  });

  it('a second purchase logged later for a linked order links too, and the shipped email moves both to Inbound', async () => {
    const o = await order();
    const first = await send('POST', '/api/inventory', purchase({ order_number: '111-1234567-1234567', product_name: 'Echo Dot' }));
    expect((await reload(o)).match_state).toBe('linked');
    // Shipped (no tracking, as Amazon sends it) and applied to the first purchase.
    await prisma.emailOrder.update({ where: { id: o.id }, data: { status: 'shipped' } });
    await sync.organize(prisma, user.id);
    expect((await prisma.inventory.findUnique({ where: { id: first.body.id } })).receiving_status).toBe('INBOUND');
    expect((await reload(o)).applied_status).toBe('shipped');

    const second = await send('POST', '/api/inventory', purchase({ order_number: '111 1234567 1234567', product_name: 'Fire Stick' }));
    expect(second.status).toBe(200);
    const linked = (await matches(o)).filter((m) => m.state === 'linked');
    expect(linked.map((m) => m.record_ids).sort()).toEqual([[first.body.id], [second.body.id]].sort());
    expect((await reload(o)).match_state).toBe('linked');
    await sync.organize(prisma, user.id);
    expect((await prisma.inventory.findUnique({ where: { id: second.body.id } })).receiving_status).toBe('INBOUND');
    // Nothing more on a later sync.
    expect(await linkLogged.relinkLogged(prisma, user.id)).toBe(0);
    expect((await matches(o)).filter((m) => m.state === 'linked')).toHaveLength(2);
  });

  it('two saves before the shipped email: both linked, both go Inbound', async () => {
    const o = await order();
    const a = await send('POST', '/api/inventory', purchase({ order_number: '111-1234567-1234567', product_name: 'Echo Dot' }));
    const b = await send('POST', '/api/inventory', purchase({ order_number: '111-1234567-1234567', product_name: 'Fire Stick' }));
    expect((await matches(o)).filter((m) => m.state === 'linked')).toHaveLength(2);
    await prisma.emailOrder.update({ where: { id: o.id }, data: { status: 'shipped' } });
    await sync.organize(prisma, user.id);
    for (const r of [a, b]) expect((await prisma.inventory.findUnique({ where: { id: r.body.id } })).receiving_status).toBe('INBOUND');
  });

  it('a later purchase on another store account is not added to the linked order', async () => {
    const o = await order({ store_account_id: acctA.id, recipient: 'a@example.com' });
    await send('POST', '/api/inventory', purchase({ order_number: '111-1234567-1234567', account_id: acctA.id }));
    expect((await reload(o)).match_state).toBe('linked');
    const other = await send('POST', '/api/inventory', purchase({ order_number: '111-1234567-1234567', account_id: acctB.id }));
    expect((await matches(o)).filter((m) => m.record_ids.includes(other.body.id))).toHaveLength(0);
    expect((await reload(o)).match_state).toBe('linked');
  });

  it('a set-aside order picks up a store account added later before the account check', async () => {
    const o = await order({ match_state: 'dismissed', recipient: 'late@example.com' });
    const late = await prisma.account.create({ data: { user_id: user.id, platform_id: amazon.id, name: 'Late', email: 'late@example.com' } });
    try {
      const res = await send('POST', '/api/inventory', purchase({ order_number: '111-1234567-1234567', account_id: acctA.id }));
      expect(res.status).toBe(200);
      const now = await reload(o);
      expect(now.store_account_id).toBe(late.id);
      expect(now.match_state).toBe('review');
      const [m] = await matches(o);
      expect(m.state).toBe('suggested');
      expect(m.reasons.some((r) => r.code === 'account_conflict')).toBe(true);
    } finally {
      await prisma.inventory.deleteMany({});
      await prisma.account.delete({ where: { id: late.id } });
    }
  });

  it('two orders racing for one purchase: only one links it', async () => {
    const x = await order({ key: 'x', match_state: 'review' });
    const y = await order({ key: 'y', match_state: 'dismissed' });
    const p = await prisma.inventory.create({ data: { user_id: user.id, vendor_id: amazon.id, payment_method_id: card.id, purchase_date: new Date(), product_name: 'Race', unit_purchase_cost: 5, qty_purchased: 1, qty_on_hand: 1, order_number: '111-1234567-1234567' } });
    const m = await prisma.emailMatch.create({ data: { user_id: user.id, order_id: x.id, record_type: 'purchase', record_ids: [p.id], score: 90, band: 'high', reasons: [] } });
    const { linkMatch } = require('../services/email/match.js');
    await Promise.all([linkMatch(prisma, user.id, m.id), linkLogged.linkLoggedPurchases(prisma, user.id, [p.id])]);
    const linked = await prisma.emailMatch.findMany({ where: { user_id: user.id, state: 'linked', record_ids: { has: p.id } } });
    expect(linked).toHaveLength(1);
  });
});
