// Several Amazon orders in one email: sibling rows, no duplicates, cleanup.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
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

let pg, prisma, user, sync, account;
let mailbox = [];

const fixture = (name) => {
  const text = readFileSync(new URL(`./fixtures/amazon/${name}.eml`, import.meta.url), 'utf8');
  return Buffer.from(`Authentication-Results: ${passingAuth('auto-confirm@amazon.com')}\r\n${text}`);
};
const fakeOpen = async () => ({
  async listFolders() { return [{ path: 'INBOX', specialUse: null }]; },
  async openReadOnly() { return { uidValidity: '100', exists: mailbox.length }; },
  async searchUids({ afterUid }) { return mailbox.filter((m) => m.uid > (afterUid || 0)).map((m) => m.uid); },
  async fetchHeaders(uids) {
    return mailbox.filter((m) => uids.includes(m.uid)).map((m) => ({ uid: m.uid, messageId: m.messageId, fromAddress: 'auto-confirm@amazon.com', fromName: null, subject: 'Ordered', date: new Date('2026-11-30T12:00:00Z') }));
  },
  async fetchSources(uids) { return mailbox.filter((m) => uids.includes(m.uid)).map((m) => ({ uid: m.uid, source: m.raw })); },
  async findUidByMessageId(id) { return mailbox.find((m) => m.messageId === id)?.uid || null; },
  async close() {},
});
const resolve = async () => '93.184.216.34';
const run = () => sync.syncAccount(account.id, { open: fakeOpen, resolve });

describe('several Amazon orders in one email', () => {
  beforeAll(async () => {
    process.env.EMAIL_TOKEN_KEY = 'b'.repeat(64);
    const socket = createServer();
    await new Promise((r) => socket.listen(0, '127.0.0.1', r));
    const { port } = socket.address();
    await new Promise((r) => socket.close(r));
    const directory = await mkdtemp(join(tmpdir(), 'profittracker-email-parts-'));
    pg = new EmbeddedPostgres({ databaseDir: join(directory, 'db'), port, user: 'postgres', password: 'isolated-qa-only', persistent: true, initdbFlags: ['--encoding=UTF8', '--locale=C'], onLog: () => {}, onError: () => {} });
    await pg.initialise();
    await pg.start();
    await pg.createDatabase('email_parts');
    const url = `postgresql://postgres:isolated-qa-only@127.0.0.1:${port}/email_parts`;
    execFileSync(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy'], { env: { ...process.env, DATABASE_URL: url, DIRECT_URL: url }, stdio: 'pipe' });
    prisma = new PrismaClient({ datasources: { db: { url } } });
    user = await prisma.user.create({ data: { email: 'parts-qa@example.test' } });
    require.cache[require.resolve('../prisma.js')] = { id: 'prisma', filename: require.resolve('../prisma.js'), loaded: true, exports: prisma };
    sync = require('../services/email/sync.js');
  }, 120000);

  afterAll(async () => { await prisma?.$disconnect(); await pg?.stop(); });

  beforeEach(async () => {
    await prisma.emailMessage.deleteMany({});
    await prisma.emailOrder.deleteMany({});
    await prisma.emailAccount.deleteMany({});
    const { encryptSecret } = require('../services/email/crypto');
    account = await prisma.emailAccount.create({
      data: { user_id: user.id, provider: 'imap', preset: 'gmail', email_address: 'me@gmail.com', imap_host: 'imap.gmail.com', imap_port: 993, imap_username: 'me@gmail.com', encrypted_secret: encryptSecret('x'), sync_since: new Date('2026-01-01') },
    });
    mailbox = [{ uid: 1, messageId: '<two@amazon.com>', raw: fixture('ordered-two-orders') }];
  });

  it('sibling rows are found by an index on part_of', async () => {
    const rows = await prisma.$queryRaw`SELECT indexname FROM pg_indexes WHERE tablename = 'EmailMessage' AND indexdef LIKE '%(part_of)%'`;
    expect(rows.map((r) => r.indexname)).toEqual(['EmailMessage_part_of_idx']);
  });

  it('two orders in one email make two EmailOrders', async () => {
    expect(await run()).toMatchObject({ status: 'ok' });
    const orders = await prisma.emailOrder.findMany({ orderBy: { order_number: 'asc' } });
    expect(orders.map((o) => [o.order_number, o.total?.toString(), o.ship_name, o.recipient])).toEqual([
      ['111-0000001-0000001', '349.9', 'CSG', 'amz1@example.com'],
      ['111-0000002-0000002', '279.92', 'Testy', 'amz1@example.com'],
    ]);
    expect(orders.map((o) => o.arriving)).toEqual(['Thursday', 'Friday']);
    const rows = await prisma.emailMessage.findMany({ orderBy: { dedupe_key: 'asc' } });
    expect(rows).toHaveLength(2);
    const first = rows.find((r) => !r.part_of);
    expect(rows.find((r) => r.part_of).part_of).toBe(first.id);
  });

  it('reading again does not duplicate', async () => {
    await run();
    await run();
    expect([await prisma.emailMessage.count(), await prisma.emailOrder.count()]).toEqual([2, 2]);
    await prisma.emailMessage.updateMany({ where: { part_of: null }, data: { parser_version: 0 } });
    await run();
    expect([await prisma.emailMessage.count(), await prisma.emailOrder.count()]).toEqual([2, 2]);
    expect((await prisma.emailMessage.findFirst({ where: { part_of: null } })).parser_version).toBeGreaterThan(0);
  });

  it('a block that disappears removes its sibling and its order', async () => {
    await run();
    mailbox[0].raw = fixture('ordered');
    await prisma.emailMessage.updateMany({ where: { part_of: null }, data: { parser_version: 0 } });
    await run();
    expect(await prisma.emailMessage.count()).toBe(1);
    expect((await prisma.emailOrder.findMany()).map((o) => o.order_number)).toEqual(['111-0000001-0000001']);
  });

  it('siblings are never fetched themselves', async () => {
    await run();
    await prisma.emailMessage.updateMany({ where: { NOT: { part_of: null } }, data: { parser_version: 0 } });
    const fetched = [];
    const spyOpen = async (t) => { const c = await fakeOpen(t); const f = c.fetchSources; c.fetchSources = async (u) => { fetched.push(...u); return f(u); }; return c; };
    await sync.syncAccount(account.id, { open: spyOpen, resolve });
    expect(fetched).toEqual([]);
    expect((await prisma.emailMessage.findMany({ where: { NOT: { part_of: null } } })).map((r) => r.parser_version)).toEqual([0]);
  });

  it('parent becomes private drops its siblings and their orders', async () => {
    await run();
    const parent = await prisma.emailMessage.findFirst({ where: { part_of: null } });
    await prisma.emailMessage.update({ where: { id: parent.id }, data: { subject: 'Your verification code', parser_version: 0 } });
    await run();
    expect(await prisma.emailMessage.count({ where: { NOT: { part_of: null } } })).toBe(0);
    expect(await prisma.emailOrder.count()).toBe(0);
    expect((await prisma.emailMessage.findUnique({ where: { id: parent.id } })).status).toBe('ignored');
  });

  it('parent marked failed drops its siblings', async () => {
    await run();
    // A read parent that is gone keeps its read (emailRereadKeepsPostgres);
    // one waiting to be read that is gone is marked failed.
    await prisma.emailMessage.updateMany({ where: { part_of: null }, data: { parser_version: 0, status: 'new' } });
    mailbox.length = 0;
    await run();
    expect(await prisma.emailMessage.count({ where: { NOT: { part_of: null } } })).toBe(0);
    expect(await prisma.emailOrder.count()).toBe(0);
    expect((await prisma.emailMessage.findFirst({ where: { part_of: null } })).status).toBe('failed');
  });
});
