// Email connections on real Postgres with a fake mail server: connect (with a
// password test), sync with cursors, renumbered folders, dedupe, ownership,
// disconnect, disconnect-and-delete, the cron secret and concurrent syncs.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:net';
import EmbeddedPostgres from 'embedded-postgres';
import { mime, makePdf, mimeWithPdf, readAllStores } from './fixtures/emails.mjs';

const require = createRequire(import.meta.url);
readAllStores(require);
const { PrismaClient } = require('@prisma/client');

let pg, prisma, server, base, user, other, actingUser, router, sync;

const freePort = async () => {
  const socket = createServer();
  await new Promise((resolve) => socket.listen(0, '127.0.0.1', resolve));
  const { port } = socket.address();
  await new Promise((resolve) => socket.close(resolve));
  return port;
};
const send = async (method, path, body) => {
  const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
};

// ---- fake mail server ------------------------------------------------------
const mail = {};
const log = [];
let goodPassword = 'app-pass-1234';
function resetMail() {
  for (const k of Object.keys(mail)) delete mail[k];
  log.length = 0;
  mail.INBOX = { uidValidity: '100', messages: [] };
  mail['[Gmail]/Spam'] = { uidValidity: '200', messages: [], specialUse: '\\Junk' };
}
let nextUid = 1;
// auth: the mail provider's Authentication-Results line (default: Gmail's, passing); null for none.
function addMail(folder, from, subject, date, messageId = `<m${nextUid}@x>`, html = '<p>Hello</p>', auth) {
  mail[folder].messages.push({ uid: nextUid++, from, subject, date: new Date(date), messageId, raw: mime({ from, subject, html, id: messageId, ...(auth !== undefined ? { auth } : {}) }) });
}
async function fakeOpen(target) {
  log.push(['open', target]);
  if (target.pass !== goodPassword) throw Object.assign(new Error('NO auth'), { authenticationFailed: true });
  let current = null;
  return {
    async listFolders() { return Object.entries(mail).map(([path, f]) => ({ path, specialUse: f.specialUse || null })); },
    async openReadOnly(path) {
      if (!mail[path]) throw new Error('no such folder');
      current = mail[path];
      log.push(['examine', path]);
      return { uidValidity: current.uidValidity, exists: current.messages.length };
    },
    async searchUids({ domains, since, afterUid }) {
      log.push(['search', afterUid]);
      return current.messages
        .filter((m) => m.uid > (afterUid || 0) && m.date >= since && (!domains.length || domains.some((d) => m.from.includes(d))))
        .map((m) => m.uid).sort((a, b) => a - b);
    },
    async fetchHeaders(uids) {
      return current.messages.filter((m) => uids.includes(m.uid)).map((m) => ({
        uid: m.uid, messageId: m.messageId, fromAddress: m.from, fromName: null, subject: m.subject, date: m.date,
      }));
    },
    async fetchSources(uids) {
      log.push(['body', uids.length]);
      return current.messages.filter((m) => uids.includes(m.uid)).map((m) => ({ uid: m.uid, source: m.raw }));
    },
    async findUidByMessageId(id) { return current.messages.find((m) => m.messageId === id)?.uid || null; },
    async close() { log.push(['close']); },
  };
}
const resolve = async (host) => { if (host.includes('internal')) throw Object.assign(new Error('That mail server is not on the public internet.'), { userFacing: true }); return '93.184.216.34'; };

const connectBody = (over = {}) => ({ preset: 'gmail', email_address: 'me@gmail.com', password: goodPassword, sync_since: '2026-01-01', ...over });
const waitIdle = async (id) => {
  for (let i = 0; i < 400; i += 1) {
    const a = await prisma.emailAccount.findUnique({ where: { id } });
    if (!a.sync_started_at && (a.last_synced_at || a.last_error)) return a;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('sync did not finish');
};

describe('email connections on Postgres', () => {
  beforeAll(async () => {
    process.env.EMAIL_TOKEN_KEY = 'b'.repeat(64);
    process.env.EMAIL_SYNC_SECRET = 'cron-secret-qa';
    const port = await freePort();
    const directory = await mkdtemp(join(tmpdir(), 'profittracker-email-qa-'));
    pg = new EmbeddedPostgres({
      databaseDir: join(directory, 'db'), port, user: 'postgres', password: 'isolated-qa-only',
      persistent: true, initdbFlags: ['--encoding=UTF8', '--locale=C'], onLog: () => {}, onError: () => {},
    });
    await pg.initialise();
    await pg.start();
    await pg.createDatabase('email_qa');
    const url = `postgresql://postgres:isolated-qa-only@127.0.0.1:${port}/email_qa`;
    execFileSync(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy'], {
      env: { ...process.env, DATABASE_URL: url, DIRECT_URL: url }, stdio: 'pipe',
    });
    prisma = new PrismaClient({ datasources: { db: { url } } });
    user = await prisma.user.create({ data: { email: 'email-qa@example.test' } });
    other = await prisma.user.create({ data: { email: 'email-qa-other@example.test' } });
    actingUser = user;

    require.cache[require.resolve('../prisma.js')] = { id: 'prisma', filename: require.resolve('../prisma.js'), loaded: true, exports: prisma };
    router = require('../routes/email.js');
    Object.assign(router._deps, { open: fakeOpen, resolve, catchUpRuns: 1 });
    sync = require('../services/email/sync.js');
    const express = require('express');
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.user = actingUser; next(); });
    app.use('/api/email', router);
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
    actingUser = user;
    goodPassword = 'app-pass-1234';
    router._resetLimits();
    resetMail();
    await prisma.emailMatch.deleteMany({});
    await prisma.emailMessage.deleteMany({});
    await prisma.emailOrder.deleteMany({});
    await prisma.emailAccount.deleteMany({});
    await prisma.emailStoreCandidate.deleteMany({});
  });

  it('reports setup and refuses a bad password without saving anything', async () => {
    const setup = await send('GET', '/api/email/setup');
    expect(setup.body.configured).toBe(true);
    expect(setup.body.presets.map((p) => p.id)).toEqual(['gmail', 'icloud', 'yahoo', 'aol', 'other']);

    const bad = await send('POST', '/api/email/accounts', connectBody({ password: 'wrong' }));
    expect(bad.status).toBe(400);
    expect(bad.body.error).toMatch(/app password/);
    expect(await prisma.emailAccount.count()).toBe(0);

    const internal = await send('POST', '/api/email/accounts', connectBody({ preset: 'other', host: 'mail.internal.example', email_address: 'x@example.com' }));
    expect(internal.status).toBe(400);
    expect(internal.body.error).toMatch(/public internet/);
    const noHost = await send('POST', '/api/email/accounts', connectBody({ preset: 'other', email_address: 'y@example.com' }));
    expect(noHost.status).toBe(400);
    const future = await send('POST', '/api/email/accounts', connectBody({ sync_since: '2999-01-01' }));
    expect(future.status).toBe(400);
  });

  it('connects, stores the password encrypted, and the first sync saves only allow-listed headers', async () => {
    addMail('INBOX', 'auto-confirm@amazon.com', 'Your Amazon.com order', '2026-02-01');
    addMail('INBOX', 'friend@gmail.com', 'Dinner?', '2026-02-02');
    addMail('INBOX', 'deals@notamazon.com', 'Fake amazon', '2026-02-03');
    addMail('INBOX', 'orders@walmart.com', 'Old order', '2025-12-01'); // before the start date
    addMail('INBOX', 'help@walmart.com', 'Walmart order', '2026-02-04');
    addMail('[Gmail]/Spam', 'alerts@bestbuy.com', 'Best Buy in spam', '2026-02-05');

    const created = await send('POST', '/api/email/accounts', connectBody());
    expect(created.status).toBe(201);
    expect(JSON.stringify(created.body)).not.toMatch(/app-pass|encrypted_secret/);
    const row = await waitIdle(created.body.id);
    expect(row.encrypted_secret).toMatch(/^v1:/);
    expect(row.encrypted_secret).not.toContain('app-pass');
    expect(row.status).toBe('active');
    expect(log.some((e) => e[0] === 'open' && e[1].servername === 'imap.gmail.com' && e[1].address === '93.184.216.34')).toBe(true);

    const messages = await send('GET', '/api/email/messages?show=all');
    expect(messages.body.total).toBe(2);
    expect(messages.body.messages.map((m) => [m.merchant, m.subject, m.link?.startsWith('https://mail.google.com/')])).toEqual([['walmart', 'Walmart order', true], ['amazon', 'Your Amazon.com order', true]]);
    expect(log.filter((e) => e[0] === 'examine').map((e) => e[1])).toEqual(['INBOX', 'INBOX', 'INBOX']); // test, find, read bodies; spam off
    const list = await send('GET', '/api/email/accounts');
    expect(list.body[0]).toMatchObject({ email_address: 'me@gmail.com', message_count: 2, status: 'active', syncing: false });

    const dup = await send('POST', '/api/email/accounts', connectBody());
    expect(dup.status).toBe(409);
  });

  it('picks up only new mail on the next run, and rescans a renumbered folder without duplicates', async () => {
    addMail('INBOX', 'a@amazon.com', 'Order 1', '2026-03-01');
    const { body } = await send('POST', '/api/email/accounts', connectBody());
    await waitIdle(body.id);
    addMail('INBOX', 'b@amazon.com', 'Order 2', '2026-03-02');
    log.length = 0;
    expect(await sync.syncAccount(body.id, { open: fakeOpen, resolve })).toMatchObject({ status: 'ok', found: 1 });
    expect(log.find((e) => e[0] === 'search')[1]).toBeGreaterThan(0); // resumed from the cursor

    mail.INBOX.uidValidity = '999';
    log.length = 0;
    expect(await sync.syncAccount(body.id, { open: fakeOpen, resolve })).toMatchObject({ status: 'ok', found: 0 });
    expect(log.find((e) => e[0] === 'search')[1]).toBe(0);
    expect(await prisma.emailMessage.count()).toBe(2);
    const cursor = await prisma.emailFolderCursor.findFirst({ where: { account_id: body.id } });
    expect(cursor.uid_validity).toBe('999');
  });

  it('never keeps the subject of a sign-in code email or downloads it', async () => {
    addMail('INBOX', 'help@walmart.com', 'Your verification code is 555000', '2026-03-01');
    const { body } = await send('POST', '/api/email/accounts', connectBody());
    await waitIdle(body.id);
    const [row] = await prisma.emailMessage.findMany();
    expect(row).toMatchObject({ subject: null, status: 'ignored', kind: 'other' });
    expect(row.parser_version).toBeGreaterThan(0);
    // Already ignored and up to date: a later sync doesn't fetch it.
    log.length = 0;
    await sync.syncAccount(body.id, { open: fakeOpen, resolve });
    expect(log.some((e) => e[0] === 'body')).toBe(false);
  });

  it('reads spam folders when turned on, and an earlier start date rescans', async () => {
    addMail('INBOX', 'a@amazon.com', 'Inbox order', '2026-03-01');
    addMail('[Gmail]/Spam', 'alerts@bestbuy.com', 'Spam order', '2026-03-02');
    addMail('INBOX', 'c@target.com', 'Older order', '2025-11-01');
    const { body } = await send('POST', '/api/email/accounts', connectBody());
    await waitIdle(body.id);
    expect(await prisma.emailMessage.count()).toBe(1);

    const patched = await send('PATCH', `/api/email/accounts/${body.id}`, { include_spam: true, sync_since: '2025-10-01' });
    expect(patched.status).toBe(200);
    expect(await prisma.emailFolderCursor.count({ where: { account_id: body.id } })).toBe(0);
    await sync.syncAccount(body.id, { open: fakeOpen, resolve });
    const subjects = (await prisma.emailMessage.findMany({ orderBy: { sent_at: 'asc' } })).map((m) => [m.folder, m.subject]);
    expect(subjects).toEqual([['INBOX', 'Older order'], ['INBOX', 'Inbox order'], ['[Gmail]/Spam', 'Spam order']]);
  });

  it('marks the account for attention when the password stops working, and a new one fixes it', async () => {
    const { body } = await send('POST', '/api/email/accounts', connectBody());
    await waitIdle(body.id);
    goodPassword = 'new-pass';
    expect(await sync.syncAccount(body.id, { open: fakeOpen, resolve })).toMatchObject({ status: 'error' });
    let row = await prisma.emailAccount.findUnique({ where: { id: body.id } });
    expect(row.status).toBe('error');
    expect(row.last_error).toMatch(/app password/);
    expect(await sync.runScheduledEmailSync({ open: fakeOpen, resolve })).toMatchObject({ accounts: 0 }); // not retried automatically

    const wrong = await send('PATCH', `/api/email/accounts/${body.id}`, { password: 'still-wrong' });
    expect(wrong.status).toBe(400);
    const fixed = await send('PATCH', `/api/email/accounts/${body.id}`, { password: 'new-pass' });
    expect(fixed.body).toMatchObject({ status: 'active', last_error: null });
    row = await prisma.emailAccount.findUnique({ where: { id: body.id } });
    expect(row.encrypted_secret).not.toContain('new-pass');
  });

  it('keeps accounts private to their owner', async () => {
    const { body } = await send('POST', '/api/email/accounts', connectBody());
    await waitIdle(body.id);
    actingUser = other;
    expect((await send('GET', '/api/email/accounts')).body).toEqual([]);
    expect((await send('GET', '/api/email/messages?show=all')).body).toEqual({ total: 0, messages: [] });
    expect((await send('PATCH', `/api/email/accounts/${body.id}`, { include_spam: true })).status).toBe(404);
    expect((await send('POST', `/api/email/accounts/${body.id}/sync`)).status).toBe(404);
    expect((await send('DELETE', `/api/email/accounts/${body.id}?delete_data=true`)).status).toBe(404);
    expect(await prisma.emailAccount.count()).toBe(1);
  });

  it('disconnect erases the password and keeps found emails; delete removes both', async () => {
    addMail('INBOX', 'a@amazon.com', 'Order', '2026-03-01');
    const { body } = await send('POST', '/api/email/accounts', connectBody());
    await waitIdle(body.id);
    const off = await send('DELETE', `/api/email/accounts/${body.id}`);
    expect(off.body).toEqual({ disconnected: true });
    const row = await prisma.emailAccount.findUnique({ where: { id: body.id } });
    expect([row.status, row.encrypted_secret]).toEqual(['disconnected', null]);
    expect(await prisma.emailMessage.count()).toBe(1);
    expect((await send('POST', `/api/email/accounts/${body.id}/sync`)).status).toBe(409);
    expect((await send('POST', '/api/email/accounts', connectBody())).body.error).toMatch(/Reconnect/);

    const back = await send('PATCH', `/api/email/accounts/${body.id}`, { password: goodPassword });
    expect(back.body.status).toBe('active');

    const gone = await send('DELETE', `/api/email/accounts/${body.id}?delete_data=true`);
    expect(gone.body).toEqual({ deleted: true, messages_deleted: 1 });
    expect(await prisma.emailAccount.count()).toBe(0);
    expect(await prisma.emailMessage.count()).toBe(0);
  });

  it('runs one sync per account at a time and limits Sync now', async () => {
    addMail('INBOX', 'a@amazon.com', 'Order', '2026-03-01');
    const { body } = await send('POST', '/api/email/accounts', connectBody());
    await waitIdle(body.id);
    const slowOpen = async (t) => { await new Promise((r) => setTimeout(r, 300)); return fakeOpen(t); };
    const results = await Promise.all([1, 2, 3].map(() => sync.syncAccount(body.id, { open: slowOpen, resolve })));
    expect(results.filter((r) => r.status === 'ok')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'busy')).toHaveLength(2);
    const again = await send('POST', `/api/email/accounts/${body.id}/sync`);
    expect(again.status).toBe(429);
  });

  it('a disconnect during a running sync stays disconnected', async () => {
    const { body } = await send('POST', '/api/email/accounts', connectBody());
    await waitIdle(body.id);
    await prisma.emailAccount.update({ where: { id: body.id }, data: { last_synced_at: null } });
    const slowOpen = async (t) => { await new Promise((r) => setTimeout(r, 300)); return fakeOpen(t); };
    const running = sync.syncAccount(body.id, { open: slowOpen, resolve });
    await new Promise((r) => setTimeout(r, 50));
    await send('DELETE', `/api/email/accounts/${body.id}`);
    await running;
    const row = await prisma.emailAccount.findUnique({ where: { id: body.id } });
    expect([row.status, row.encrypted_secret]).toEqual(['disconnected', null]);
  });

  it('reads order details from the body, keeps only the details, and re-finds renumbered emails', async () => {
    addMail('INBOX', 'auto-confirm@amazon.com', 'Your Amazon.com order of "Switch"', '2026-03-01', '<o1@amazon.com>',
      '<p>Order #112-1234567-7654321</p><table><tr><td>Order Total:</td><td>$449.99</td></tr></table><p>Visa ending in 4242</p>');
    addMail('INBOX', 'store-news@amazon.com', 'Black Friday deals: 50% off', '2026-03-02', '<n1@amazon.com>', '<p>Shop now</p><p>Unsubscribe</p>');
    const { body } = await send('POST', '/api/email/accounts', connectBody());
    await waitIdle(body.id);
    const rows = await prisma.emailMessage.findMany({ orderBy: { sent_at: 'asc' } });
    expect(rows.map((r) => [r.status, r.kind, r.order_number, r.total?.toString(), r.payment_hint])).toEqual([
      ['extracted', 'order', '112-1234567-7654321', '449.99', 'Visa 4242'],
      ['ignored', 'other', null, undefined, null],
    ]);
    expect(Object.keys(rows[0])).not.toContain('body');
    const listed = await send('GET', '/api/email/messages?kind=orders');
    expect(listed.body.messages.map((m) => [m.kind, m.total, m.order_number])).toEqual([['order', '449.99', '112-1234567-7654321']]);
    expect((await send('GET', '/api/email/messages')).body.total).toBe(1); // the newsletter is hidden
    expect((await send('GET', '/api/email/messages?show=all')).body.total).toBe(2);

    // A newer reader version re-reads; a renumbered folder is found again by Message-ID.
    await prisma.emailMessage.updateMany({ data: { parser_version: 1 } });
    mail.INBOX.uidValidity = '555';
    mail.INBOX.messages.forEach((m) => { m.uid += 100; });
    expect(await sync.syncAccount(body.id, { open: fakeOpen, resolve })).toMatchObject({ status: 'ok', read: 2 });
    const again = await prisma.emailMessage.findFirst({ where: { message_id: '<o1@amazon.com>' } });
    expect([again.uid_validity, again.status, again.parser_version > 1]).toEqual(['555', 'extracted', true]);

    // An email deleted from the mailbox before it was read is marked, not retried forever.
    await prisma.emailMessage.updateMany({ data: { status: 'new' } });
    mail.INBOX.messages.length = 0;
    await sync.syncAccount(body.id, { open: fakeOpen, resolve });
    expect(new Set((await prisma.emailMessage.findMany()).map((r) => r.status))).toEqual(new Set(['failed']));
  });

  it('reads a PDF invoice, then saves it privately as the expense receipt (E6)', async () => {
    const pdf = makePdf(['Pirate Ship Invoice', 'Order Number: 884213007', 'Order Total: $14.37', 'Paid with Visa ending in 4242']);
    mail.INBOX.messages.push({ uid: nextUid++, from: 'support@pirateship.com', subject: 'Your Pirate Ship receipt', date: new Date('2026-03-03'), messageId: '<ps1@pirateship.com>',
      raw: mimeWithPdf({ from: 'support@pirateship.com', subject: 'Your Pirate Ship receipt', html: '<p>Your receipt is attached.</p>', pdf, id: '<ps1@pirateship.com>' }) });
    await prisma.emailMerchantRule.create({ data: { user_id: user.id, merchant: 'pirateship', label: 'Pirate Ship', category: 'Shipping' } });
    const { body } = await send('POST', '/api/email/accounts', connectBody());
    await waitIdle(body.id);
    // Added from the To-Do (never on its own).
    expect((await send('POST', `/api/email/orders/${(await prisma.emailOrder.findFirst()).id}/expense`)).status).toBe(201);

    const message = await prisma.emailMessage.findFirst({ where: { message_id: '<ps1@pirateship.com>' } });
    expect([message.status, message.kind, message.total?.toString(), message.attachment_name]).toEqual(['extracted', 'receipt', '14.37', 'invoice.pdf']);
    const expense = await prisma.expense.findFirst();
    expect(Number(expense.amount)).toBe(14.37);
    // Kept apart from the notes, so find_records and match_deposit can search them.
    const emailOrder = await prisma.emailOrder.findFirst();
    expect([emailOrder.order_number, expense.order_number]).toEqual(['884213007', '884213007']);
    expect(expense.vendor).toBe('Pirate Ship');

    const uploads = [];
    router._deps.cloudinary = { uploader: {
      upload: async (data, opts) => { uploads.push({ data, opts }); return { resource_type: 'image', format: 'pdf', public_id: `${opts.folder}/${opts.public_id}` }; },
      destroy: async () => {},
    } };
    const order = await prisma.emailOrder.findFirst();
    const list = await send('GET', '/api/email/orders?state=linked');
    expect(list.body.orders[0].has_invoice).toBe(true);
    const saved = await send('POST', `/api/email/orders/${order.id}/save-invoice`);
    expect(saved.body).toMatchObject({ saved: true, record_type: 'expense', record_id: expense.id });
    expect(uploads[0].opts).toMatchObject({ type: 'authenticated', resource_type: 'auto' });
    expect(uploads[0].opts.public_id.startsWith(`expense_${expense.id}_`)).toBe(true);
    expect(uploads[0].data.startsWith('data:application/pdf;base64,')).toBe(true);
    expect((await prisma.expense.findUnique({ where: { id: expense.id } })).receipt_url).toMatch(/^private:image:pdf:profittracker\/receipts\/expense_/);
    expect((await send('POST', `/api/email/orders/${order.id}/save-invoice`)).status).toBe(409);
    delete router._deps.cloudinary;
    await prisma.emailMerchantRule.deleteMany({});
    await prisma.expense.deleteMany({});
    await prisma.user.update({ where: { id: user.id }, data: { accounting_preferences: null } });
  });

  it('regroups emails a newer reader reads differently, and keeps links where nothing changed', async () => {
    addMail('INBOX', 'auto-confirm@amazon.com', 'Your Amazon.com order', '2026-03-01', '<a1@amazon.com>',
      '<p>Order #112-1234567-7654321</p><table><tr><td>Order Total:</td><td>$449.99</td></tr></table>');
    addMail('INBOX', 'help@walmart.com', 'Thanks for your order', '2026-03-02', '<w1@walmart.com>',
      '<p>Order number: 2000123-45678901</p><table><tr><td>Total</td><td>$64.74</td></tr></table>');
    addMail('INBOX', 'help@walmart.com', 'Your order is on its way', '2026-03-03', '<w2@walmart.com>',
      '<p>Order number: 2000123-45678901</p><p>Tracking number: 1Z999AA10123456784</p>');
    const { body } = await send('POST', '/api/email/accounts', connectBody());
    await waitIdle(body.id);
    const amazon = await prisma.emailOrder.findFirst({ where: { merchant: 'amazon' } });
    const walmart = await prisma.emailOrder.findFirst({ where: { merchant: 'walmart' } });
    expect(await prisma.emailMessage.count({ where: { order_id: walmart.id } })).toBe(2);

    // As an older reader left them: the Amazon email in its own wrong order,
    // the Walmart shipping email under an undashed number, and an ad as a "shipment".
    const ad = await prisma.emailOrder.create({ data: { user_id: user.id, key: 'msg:old', merchant: 'amazon', type: 'purchase', status: 'shipped' } });
    await prisma.emailMessage.updateMany({ where: { message_id: '<a1@amazon.com>' }, data: { order_id: ad.id, order_number: 'OLD-NUMBER' } });
    await prisma.emailOrder.delete({ where: { id: amazon.id } }).catch(() => {});
    await prisma.emailMessage.updateMany({ where: { message_id: '<w2@walmart.com>' }, data: { order_number: '200012345678901' } });
    await prisma.emailMessage.updateMany({ data: { parser_version: 1 } });
    await prisma.emailAccount.update({ where: { id: body.id }, data: { last_synced_at: null } });

    expect(await sync.syncAccount(body.id, { open: fakeOpen, resolve })).toMatchObject({ status: 'ok', read: 3 });
    expect(await prisma.emailOrder.findUnique({ where: { id: ad.id } })).toBe(null); // left with no emails
    const orders = await prisma.emailOrder.findMany({ orderBy: { merchant: 'asc' } });
    expect(orders.map((o) => [o.merchant, o.order_number, o.total?.toString()])).toEqual([
      ['amazon', '112-1234567-7654321', '449.99'],
      ['walmart', '2000123-45678901', '64.74'],
    ]);
    expect(orders[1].id).toBe(walmart.id); // the unchanged order kept its id (and so its links)
    expect(await prisma.emailMessage.count({ where: { order_id: walmart.id } })).toBe(2);
  });

  it('finds stores in the email from senders and subjects only, and lets the user request one', async () => {
    const recent = new Date(Date.now() - 5 * 86400000).toISOString();
    addMail('INBOX', 'transaction@shop.etsy.com', 'Your Etsy order #1234 is confirmed', recent);
    addMail('INBOX', 'transaction@etsy.com', 'Your order has shipped', recent);
    addMail('INBOX', 'news@etsy.com', '50% off sale this weekend', recent); // an ad: not counted
    addMail('INBOX', 'friend@gmail.com', 'Re: did you order the pizza?', recent); // a person: never a store
    addMail('INBOX', 'once@onetime-shop.com', 'Your order receipt', recent); // one email: too few
    addMail('INBOX', 'codes@pc-store.com', 'Your verification code for your order', recent); // sign-in mail
    addMail('INBOX', 'auto-confirm@amazon.com', 'Your Amazon.com order', recent, '<am@amazon.com>', '<p>Order #112-1234567-7654321</p><p>Order Total: $10.00</p>');
    const { body } = await send('POST', '/api/email/accounts', connectBody());
    await waitIdle(body.id);
    expect((await send('GET', '/api/email/stores')).body).toMatchObject({ candidates: [], scanned_at: null });

    log.length = 0;
    const scan = await send('POST', '/api/email/stores/scan');
    expect(scan.status).toBe(200);
    expect(log.some((e) => e[0] === 'body')).toBe(false); // headers only
    expect(scan.body.supported).toEqual([{ key: 'amazon', label: 'Amazon', order_emails: 1 }]);
    expect(scan.body.candidates).toEqual([expect.objectContaining({ domain: 'etsy.com', label: 'Etsy', order_emails: 2, requested: false })]);
    expect((await send('POST', '/api/email/stores/scan')).status).toBe(429);
    expect((await send('GET', '/api/email/stores')).body.scanned_at).toBeTruthy();
    const saved = await prisma.emailStoreCandidate.findMany();
    expect(Object.keys(saved[0])).not.toContain('subject');

    const id = scan.body.candidates[0].id;
    actingUser = other;
    expect((await send('POST', `/api/email/stores/${id}/request`)).status).toBe(404);
    actingUser = user;
    expect((await send('POST', `/api/email/stores/${id}/request`)).body).toEqual({ requested: true });
    expect((await send('GET', '/api/email/stores')).body.candidates[0].requested).toBe(true);
    expect(await router.storeRequests()).toEqual([expect.objectContaining({ domain: 'etsy.com', label: 'Etsy', requests: 1, order_emails: 2 })]);
    expect((await send('DELETE', `/api/email/stores/${id}/request`)).body).toEqual({ requested: false });
    expect(await router.storeRequests()).toEqual([]);

    // "Not a store": hidden (dropping a request), stays hidden after a new check, and comes back on Show.
    await send('POST', `/api/email/stores/${id}/request`);
    actingUser = other;
    expect((await send('POST', `/api/email/stores/${id}/hide`)).status).toBe(404);
    actingUser = user;
    const hidden = await send('POST', `/api/email/stores/${id}/hide`);
    expect(hidden.body.candidates).toEqual([]);
    expect(hidden.body.hidden).toEqual([expect.objectContaining({ id, label: 'Etsy' })]);
    expect(await router.storeRequests()).toEqual([]);
    router._resetLimits();
    const again = await send('POST', '/api/email/stores/scan');
    expect(again.body.candidates).toEqual([]);
    expect(again.body.hidden).toHaveLength(1);
    const shown = await send('DELETE', `/api/email/stores/${id}/hide`);
    expect(shown.body.candidates).toEqual([expect.objectContaining({ id, requested: false })]);
    expect(shown.body.hidden).toEqual([]);
    router._resetLimits();
  });

  it('moves cash-out sales to Waiting for Payment from a Points4Days receipt, and the check pays them, with Undo', async () => {
    await prisma.activityLog.deleteMany({ where: { user_id: user.id } });
    // Synthetic receipt: two items, the first with its UPC, tracking and serials on their own rows.
    const pdf = makePdf([
      'POINTS4DAYS.COM', 'RECEIPT', 'TITLE  UPC  QTY  PRICE  COMMISION  TOTAL',
      '1  ACME-WIDGET-PRO---BLUE [WP-100]  2  $95.00  $5.00  $200.00', '012345678905',
      '2  TBA TRACKING #: TBA000111222333', '3  SERIALS: SN100A; SN100B',
      '4  GADGET-MAX 64GB  887276000001  1  $50.00  $0.00  $50.00',
      'TOTAL  3  $5.00  $250.00', 'Created: 11/20/2026 07:52pm',
    ]);
    const subject = 'Enclosed is your RECEIPT - ID 211338 from POINTS4DAYS.';
    const receipt = { uid: nextUid++, from: 'support@points4days.com', subject, date: new Date('2026-11-20T19:52:00Z'), messageId: '<p4d1@points4days.com>',
      raw: mimeWithPdf({ from: 'POINTS4DAYS <support@points4days.com>', subject, html: '<p>Your balance has been updated in your account.</p>', pdf, filename: 'receipts (id 211338).pdf', date: 'Fri, 20 Nov 2026 19:52:00 +0000', id: '<p4d1@points4days.com>' }) };
    addMail('INBOX', 'auto-confirm@amazon.com', 'Your Amazon.com order', '2026-11-10');

    const p4d = await prisma.platform.create({ data: { user_id: user.id, name: 'POINTS4DAYS', type: 'Cashout' } });
    const ebay = await prisma.platform.create({ data: { user_id: user.id, name: 'eBay', type: 'Marketplace' } });
    const sell = async (name, quantity, price, platform, extra = {}) => {
      const inv = await prisma.inventory.create({ data: { user_id: user.id, product_name: name, purchase_date: new Date('2026-11-12'), unit_purchase_cost: 80, qty_purchased: quantity, qty_on_hand: 0 } });
      return prisma.sales.create({ data: { inventory_id: inv.id, platform_id: platform.id, quantity, unit_price: price, unit_price_decimal: price, sale_date: new Date('2026-11-15T12:00:00Z'), workflow_type: 'CASHOUT', workflow_status: 'WAITING_FOR_PAYMENT', ...extra } });
    };
    const widget = await sell('Acme Widget Pro Blue', 2, 100, p4d, { workflow_status: 'SCANNED_IN' });
    const gadget = await sell('Gadget Max 64GB', 1, 50, p4d, { notes: 'Committed on P4D', workflow_status: 'DELIVERED_TO_PROVIDER' });
    // Paid to the balance by a receipt before receipts stopped meaning paid.
    const older = await sell('Old Thing', 1, 99.99, p4d, { workflow_status: 'PAID', paid_at: new Date('2026-11-01T12:00:00Z'), paid_amount: 99.99, payout_account: 'Points4Days balance', paid_reference: 'Points4Days receipt 100' });
    const elsewhere = await sell('Acme Widget Pro Blue', 2, 100, ebay, { workflow_type: 'STANDARD_MARKETPLACE' });

    // Connected before Points4Days was on the list: its cursor knows older senders only.
    const { body } = await send('POST', '/api/email/accounts', connectBody());
    await waitIdle(body.id);
    mail.INBOX.messages.push(receipt);
    mail.INBOX.messages.sort((a, b) => a.uid - b.uid);
    addMail('INBOX', 'auto-confirm@amazon.com', 'Your Amazon.com order', '2026-11-21');
    const cursor = await prisma.emailFolderCursor.findFirst({ where: { account_id: body.id, folder: 'INBOX' } });
    expect(cursor.domains).toContain('points4days.com');
    await prisma.emailMessage.deleteMany({ where: { merchant: 'points4days' } });
    await prisma.emailFolderCursor.update({ where: { id: cursor.id }, data: { last_uid: receipt.uid + 0, domains: cursor.domains.filter((d) => d !== 'points4days.com') } });
    await sync.syncAccount(body.id, { open: fakeOpen, resolve });

    const message = await prisma.emailMessage.findFirst({ where: { merchant: 'points4days' } });
    expect([message.status, message.kind, message.order_number, Number(message.total)]).toEqual(['extracted', 'payout', '211338', 250]);
    expect(message.items).toEqual([
      expect.objectContaining({ name: 'ACME-WIDGET-PRO BLUE [WP-100]', upc: '012345678905', quantity: 2, unit_payout: '100.00', total: '200.00', tracking: 'TBA000111222333', serials: ['SN100A', 'SN100B'] }),
      expect.objectContaining({ name: 'GADGET-MAX 64GB', upc: '887276000001', quantity: 1, unit_payout: '50.00', total: '50.00' }),
    ]);
    expect(JSON.stringify(message)).not.toMatch(/balance has been updated/); // the body itself is not kept
    expect((await prisma.emailFolderCursor.findUnique({ where: { id: cursor.id } })).domains).toContain('points4days.com');

    const order = await prisma.emailOrder.findFirst({ where: { merchant: 'points4days' }, include: { matches: true } });
    expect([order.type, order.status, order.match_state]).toEqual(['sale', 'payout', 'linked']);
    expect(order.matches[0].record_ids).toEqual([widget.id, gadget.id].sort());

    // A receipt means owed, not paid: the money comes later (here, as a check).
    const owed = await prisma.sales.findUnique({ where: { id: widget.id } });
    expect([owed.workflow_status, owed.paid_at, owed.paid_amount, owed.tracking_number])
      .toEqual(['WAITING_FOR_PAYMENT', null, null, 'TBA000111222333']);
    expect(owed.notes).toBe('Serials (Points4Days receipt 211338): SN100A, SN100B');
    const second = await prisma.sales.findUnique({ where: { id: gadget.id } });
    expect([second.workflow_status, second.paid_at, second.notes, second.delivered_at?.toISOString()])
      .toEqual(['WAITING_FOR_PAYMENT', null, 'Committed on P4D', '2026-11-20T19:52:00.000Z']);
    expect((await prisma.sales.findUnique({ where: { id: elsewhere.id } })).workflow_status).toBe('WAITING_FOR_PAYMENT');

    // Applied once: another sync changes nothing.
    await sync.syncAccount(body.id, { open: fakeOpen, resolve });
    const entries = await prisma.activityLog.findMany({ where: { user_id: user.id, source: 'email', record_type: 'sale' }, orderBy: { created_at: 'asc' } });
    expect(entries).toHaveLength(3); // serials/tracking, then one Receipt Received per sale
    expect(entries.filter((e) => e.kind === 'status').map((e) => e.detail.action)).toEqual(['receipt_received', 'receipt_received']);
    // The automatic link is logged too, and the Automation page lists only email entries.
    const link = await prisma.activityLog.findFirst({ where: { user_id: user.id, record_type: 'email_link' } });
    expect([link.kind, link.source, link.detail.store, link.detail.order_number, link.detail.count]).toEqual(['event', 'email', 'Points4Days', '211338', 2]);
    const { listActivity } = require('../services/activityLog.js');
    const automatic = await listActivity(user.id, { source: 'email' });
    expect(automatic.entries.map((e) => `${e.kind}:${e.record_type}`).sort()).toEqual(['change:sale', 'event:email_link', 'status:sale', 'status:sale']);
    expect(automatic.entries.every((e) => e.source === 'email')).toBe(true);
    await expect(listActivity(user.id, { source: 'robot' })).rejects.toThrow(/source/);

    // The check pays the receipts that add up to it, and a To-Do asks to deposit it.
    // A check that adds up to a sale already paid to the balance (the old way) moves that sale to it.
    const recentDay = new Date(Date.now() - 2 * 86400000).toISOString();
    const checkText = (amount, number) => `<p>POINTS4DAYS has a check waiting for you for $${amount}.</p><p>Please login and click on "MOBILE CHECKS" on the menu to view check number ${number}.</p>`;
    addMail('INBOX', 'support@points4days.com', 'POINTS4DAYS has a check waiting for you for $99.99!', recentDay, '<chk9@points4days.com>', checkText('99.99', 9));
    addMail('INBOX', 'support@points4days.com', 'POINTS4DAYS has a check waiting for you for $250.00!', recentDay, '<chk77@points4days.com>', checkText('250.00', 77));
    await sync.syncAccount(body.id, { open: fakeOpen, resolve });
    const checks = await prisma.emailOrder.findMany({ where: { type: 'check' }, include: { matches: true }, orderBy: { total: 'asc' } });
    // Check 77 pays sales waiting on receipts: nothing is marked paid on its own; the To-Do asks.
    expect(checks.map((c) => [c.order_number, Number(c.total), c.match_state, c.attention])).toEqual([
      ['CHECK 9', 99.99, 'linked', 'deposit_check'], ['CHECK 77', 250, 'unmatched', 'check_paid'],
    ]);
    expect(checks[0].matches[0].record_ids).toEqual([older.id]);
    expect((await prisma.sales.findUnique({ where: { id: older.id } })).payout_account).toBe('Points4Days check #9');
    expect(checks[1].matches.map((m) => [m.state, m.record_ids])).toEqual([['suggested', [widget.id, gadget.id].sort()]]);
    expect((await prisma.sales.findMany({ where: { id: { in: [widget.id, gadget.id] } } })).map((s) => [s.workflow_status, s.paid_at])).toEqual([['WAITING_FOR_PAYMENT', null], ['WAITING_FOR_PAYMENT', null]]);
    const { listTodos } = require('../services/todos.js');
    const today = new Date().toISOString().slice(0, 10);
    const todoFor = async (key) => (await listTodos(prisma, user.id, today)).items.find((t) => t.key === key);
    const ask = await todoFor(`email-check_paid:${checks[1].id}`);
    expect([ask.title, ask.group, ask.amount, ask.email_check]).toEqual(['Mark these 2 sales paid from Points4Days check #77?', 'cashout', 250, { order_id: checks[1].id }]);
    expect(ask.detail).toMatch(/Acme Widget Pro Blue/);
    expect(await todoFor(`email-deposit_check:${checks[1].id}`)).toBeUndefined();

    // Mark paid, from the To-Do: both sales are paid to the check, then the check asks to be deposited.
    expect((await send('POST', `/api/email/orders/${checks[1].id}/pay-check`)).body).toMatchObject({ paid: 2 });
    const cashed = await prisma.sales.findMany({ where: { id: { in: [widget.id, gadget.id] } }, orderBy: { unit_price: 'desc' } });
    expect(cashed.map((c) => [c.workflow_status, Number(c.paid_amount), c.payout_account, c.paid_reference]))
      .toEqual([['PAID', 200, 'Points4Days check #77', 'Points4Days check #77'], ['PAID', 50, 'Points4Days check #77', 'Points4Days check #77']]);
    expect(await todoFor(`email-check_paid:${checks[1].id}`)).toBeUndefined();
    expect((await todoFor(`email-deposit_check:${checks[1].id}`)).title).toBe('Deposit your Points4Days check #77');
    expect((await send('POST', `/api/email/orders/${checks[1].id}/pay-check`)).status).toBe(409); // never twice
    const { undoActivity } = require('../services/activityLog.js');
    const payEntry = await prisma.activityLog.findFirst({ where: { user_id: user.id, record_type: 'sale', record_id: { in: [widget.id, gadget.id] }, kind: 'change', detail: { path: ['email_order_id'], equals: checks[1].id } }, orderBy: { created_at: 'desc' } });
    await undoActivity(user.id, payEntry.id);
    const unpaid = await prisma.sales.findMany({ where: { id: { in: [widget.id, gadget.id] } } });
    expect(unpaid.map((s) => [s.workflow_status, s.paid_at])).toEqual([['WAITING_FOR_PAYMENT', null], ['WAITING_FOR_PAYMENT', null]]);

    // Undo a Receipt Received: that sale goes back to Scanned In.
    const widgetReceipt = entries.find((e) => e.kind === 'status' && e.record_id === widget.id);
    await undoActivity(user.id, widgetReceipt.id);
    expect((await prisma.sales.findUnique({ where: { id: widget.id } })).workflow_status).toBe('SCANNED_IN');

    await prisma.activityLog.deleteMany({ where: { user_id: user.id } });
    await prisma.sales.deleteMany({ where: { platform_id: { in: [p4d.id, ebay.id] } } });
    await prisma.inventory.deleteMany({ where: { user_id: user.id } });
    await prisma.platform.deleteMany({ where: { id: { in: [p4d.id, ebay.id] } } });
  });

  it('suggests a receipt for a cash-out sale already paid, and linking it never pays it again', async () => {
    const pdf = makePdf(['1 ACME-ECHO-DOT CHARCOAL 1 $42.50 $0.00 $42.50', '2 TBA TRACKING #: TBA000999888777', 'TOTAL 1 $0.00 $42.50']);
    const subject = 'Enclosed is your RECEIPT - ID 190506 from POINTS4DAYS.';
    mail.INBOX.messages.push({ uid: nextUid++, from: 'support@points4days.com', subject, date: new Date('2026-09-29T12:00:00Z'), messageId: '<p4d2@points4days.com>',
      raw: mimeWithPdf({ from: 'support@points4days.com', subject, html: '<p>Your balance has been updated.</p>', pdf, date: 'Tue, 29 Sep 2026 12:00:00 +0000', id: '<p4d2@points4days.com>' }) });
    const p4d = await prisma.platform.create({ data: { user_id: user.id, name: 'POINTS4DAYS', type: 'Cashout' } });
    const inv = await prisma.inventory.create({ data: { user_id: user.id, product_name: 'Acme Echo Dot (newest model)', purchase_date: new Date('2026-09-25'), unit_purchase_cost: 30, qty_purchased: 3, qty_on_hand: 0 } });
    const sale = await prisma.sales.create({ data: { inventory_id: inv.id, platform_id: p4d.id, quantity: 3, unit_price: 43, unit_price_decimal: 43, sale_date: new Date('2026-09-29T12:00:00Z'),
      workflow_type: 'CASHOUT', workflow_status: 'PAID', paid_at: new Date('2026-11-05T12:00:00Z'), paid_amount: 129, payout_account: 'Bank' } });

    const { body } = await send('POST', '/api/email/accounts', connectBody());
    await waitIdle(body.id);
    const order = await prisma.emailOrder.findFirst({ where: { merchant: 'points4days' }, include: { matches: true } });
    expect(order.match_state).toBe('review');
    expect(order.matches[0].reasons.map((r) => r.text)).toEqual(expect.arrayContaining(['Sale already marked paid', '1 of the 3 sold']));
    expect((await send('POST', `/api/email/matches/${order.matches[0].id}/accept`)).body).toEqual({ linked: true });
    const after = await prisma.sales.findUnique({ where: { id: sale.id } });
    expect([Number(after.paid_amount), after.payout_account, after.paid_at.toISOString(), after.tracking_number]).toEqual([129, 'Bank', '2026-11-05T12:00:00.000Z', 'TBA000999888777']);

    await prisma.activityLog.deleteMany({ where: { user_id: user.id } });
    await prisma.sales.deleteMany({ where: { id: sale.id } });
    await prisma.inventory.deleteMany({ where: { id: inv.id } });
    await prisma.platform.deleteMany({ where: { id: p4d.id } });
  });

  it('protects the cron endpoint with its own secret', () => {
    expect(sync.verifySyncSecret('Bearer cron-secret-qa').ok).toBe(true);
    expect(sync.verifySyncSecret('Bearer wrong').ok).toBe(false);
    expect(sync.verifySyncSecret(undefined).ok).toBe(false);
  });

  it('caps a run and continues where it stopped', { timeout: 60000 }, async () => {
    for (let i = 0; i < sync.MAX_PER_RUN + 20; i += 1) addMail('INBOX', 'a@amazon.com', `Order ${i}`, '2026-03-01');
    const { body } = await send('POST', '/api/email/accounts', connectBody());
    await waitIdle(body.id);
    expect(await prisma.emailMessage.count()).toBe(sync.MAX_PER_RUN);
    expect(await sync.syncAccount(body.id, { open: fakeOpen, resolve })).toMatchObject({ status: 'ok', found: 20, more: true }); // bodies still waiting to be read
    // The card shows what's left to read, then catching up reads it all.
    const left = (await send('GET', '/api/email/accounts')).body[0];
    expect([left.message_count, left.pending > 0, left.catching_up]).toEqual([sync.MAX_PER_RUN + 20, true, false]);
    expect(await sync.catchUp(body.id, { open: fakeOpen, resolve })).toMatchObject({ status: 'ok', more: false });
    const done = (await send('GET', '/api/email/accounts')).body[0];
    expect([done.pending, done.catching_up]).toEqual([0, false]);
  });
  it('only reads email the mail provider confirmed came from the store', async () => {
    const html = (n) => `<p>Order #112-1234567-${n}</p><table><tr><td>Order Total:</td><td>$449.99</td></tr></table>`;
    const subject = 'Your Amazon.com order of "Switch"';
    addMail('INBOX', 'auto-confirm@amazon.com', subject, '2026-03-01', '<real@amazon.com>', html('7654321'));
    // Faked From address: the provider's check failed, there is no check at all,
    // or the only "pass" is one the sender wrote themselves.
    addMail('INBOX', 'auto-confirm@amazon.com', subject, '2026-03-02', '<fake1@evil.example>', html('0000001'), 'mx.google.com; spf=fail smtp.mailfrom=a@evil.example; dmarc=fail (p=QUARANTINE) header.from=amazon.com');
    addMail('INBOX', 'auto-confirm@amazon.com', subject, '2026-03-03', '<fake2@evil.example>', html('0000002'), null);
    addMail('INBOX', 'auto-confirm@amazon.com', subject, '2026-03-04', '<fake3@evil.example>', html('0000003'), 'evil.example; dmarc=pass header.from=amazon.com');
    const { body } = await send('POST', '/api/email/accounts', connectBody());
    await waitIdle(body.id);
    const rows = await prisma.emailMessage.findMany({ orderBy: { sent_at: 'asc' } });
    expect(rows.map((r) => [r.status, r.order_number, r.total?.toString() ?? null])).toEqual([
      ['extracted', '112-1234567-7654321', '449.99'],
      ['ignored', null, null],
      ['ignored', null, null],
      ['ignored', null, null],
    ]);
    expect(rows.slice(1).every((r) => /couldn't confirm/.test(r.extract_error) && r.order_id === null)).toBe(true);
    // Nothing is made from them, and they aren't read again on the next sync.
    expect((await prisma.emailOrder.findMany()).map((o) => o.order_number)).toEqual(['112-1234567-7654321']);
    log.length = 0;
    await sync.syncAccount(body.id, { open: fakeOpen, resolve });
    expect(log.filter((l) => l[0] === 'body')).toEqual([]);
  });

  it('answers the cron within its time limit while a long run carries on, one run at a time', async () => {
    const { body } = await send('POST', '/api/email/accounts', connectBody());
    await waitIdle(body.id);
    let opens = 0;
    const slowOpen = async (target) => { opens += 1; await new Promise((r) => setTimeout(r, 500)); return fakeOpen(target); };
    const first = await sync.startScheduledEmailSync({ open: slowOpen, resolve }, { answerMs: 50 });
    expect(first).toEqual({ status: 202, body: { status: 'running' } });
    // A second call during the run doesn't start another.
    const second = await sync.startScheduledEmailSync({ open: slowOpen, resolve }, { answerMs: 50 });
    expect(second.status).toBe(202);
    expect(opens).toBe(1);
    await new Promise((r) => setTimeout(r, 300));
    await waitIdle(body.id);
    await new Promise((r) => setTimeout(r, 100));
    // A run that finishes in time answers with its summary.
    const done = await sync.startScheduledEmailSync({ open: fakeOpen, resolve }, { answerMs: 10000 });
    expect(done.status).toBe(200);
    expect(done.body).toMatchObject({ accounts: 1, synced: 1, errors: 0 });
  });
});
