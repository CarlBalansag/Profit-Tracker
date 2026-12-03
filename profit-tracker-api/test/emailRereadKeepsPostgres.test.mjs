// An email that was read before and is due to be read again (a newer reader)
// but can't be fetched any more keeps its earlier read and its order link; it
// is not tried again for a week. A folder that can't be opened leaves its
// emails alone. An email that was never read and is gone is still marked
// failed, as before.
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

let pg, prisma, user, amazon, sync, emailAccount;
let mailbox = [];
let nextUid = 1;
let calls = { open: [], find: [], fetch: [] };
let brokenFolders = new Set();

const freePort = async () => {
  const socket = createServer();
  await new Promise((r) => socket.listen(0, '127.0.0.1', r));
  const { port } = socket.address();
  await new Promise((r) => socket.close(r));
  return port;
};
const fixtureText = (name) => readFileSync(new URL(`./fixtures/amazon/${name}.eml`, import.meta.url), 'utf8');
const fromOf = (text) => (text.match(/^From:.*<([^>]+)>/m) || [])[1];
const deliver = (name) => {
  const text = fixtureText(name);
  const from = fromOf(text);
  const uid = nextUid++;
  mailbox.push({ uid, from, messageId: `<${name}-${uid}@amazon.com>`, date: new Date(Date.now() - 3600000), raw: Buffer.from(`Authentication-Results: ${passingAuth(from)}\r\n${text}`) });
};
const fakeOpen = async () => ({
  async listFolders() { return [{ path: 'INBOX', specialUse: null }]; },
  async openReadOnly(folder) {
    calls.open.push(folder);
    if (brokenFolders.has(folder)) throw new Error('cannot open');
    return { uidValidity: '100', exists: mailbox.length };
  },
  async searchUids({ afterUid }) { return mailbox.filter((m) => m.uid > (afterUid || 0)).map((m) => m.uid); },
  async fetchHeaders(uids) {
    return mailbox.filter((m) => uids.includes(m.uid)).map((m) => ({ uid: m.uid, messageId: m.messageId, fromAddress: m.from, fromName: 'Amazon.com', subject: (m.raw.toString().match(/^Subject: (.*)$/m) || [])[1], date: m.date }));
  },
  async fetchSources(uids) { calls.fetch.push(...uids); return mailbox.filter((m) => uids.includes(m.uid)).map((m) => ({ uid: m.uid, source: m.raw })); },
  async findUidByMessageId(id) { calls.find.push(id); return mailbox.find((m) => m.messageId === id)?.uid || null; },
  async close() {},
});
const resolve = async () => '93.184.216.34';
const runSync = async () => {
  calls = { open: [], find: [], fetch: [] };
  const result = await sync.syncAccount(emailAccount.id, { open: fakeOpen, resolve });
  expect(result).toMatchObject({ status: 'ok' });
  return result;
};
const orderOf = (number) => prisma.emailOrder.findFirst({ where: { user_id: user.id, order_number: number } });

describe('an email read again that can no longer be fetched', () => {
  beforeAll(async () => {
    process.env.EMAIL_TOKEN_KEY = 'b'.repeat(64);
    const port = await freePort();
    const directory = await mkdtemp(join(tmpdir(), 'profittracker-emailreread-qa-'));
    pg = new EmbeddedPostgres({ databaseDir: join(directory, 'db'), port, user: 'postgres', password: 'isolated-qa-only', persistent: true, initdbFlags: ['--encoding=UTF8', '--locale=C'], onLog: () => {}, onError: () => {} });
    await pg.initialise();
    await pg.start();
    await pg.createDatabase('emailreread_qa');
    const url = `postgresql://postgres:isolated-qa-only@127.0.0.1:${port}/emailreread_qa`;
    execFileSync(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy'], { env: { ...process.env, DATABASE_URL: url, DIRECT_URL: url }, stdio: 'pipe' });
    prisma = new PrismaClient({ datasources: { db: { url } } });

    user = await prisma.user.create({ data: { email: 'emailreread-qa@example.test' } });
    amazon = await prisma.platform.create({ data: { user_id: user.id, name: 'Amazon', type: 'VENDOR' } });

    require.cache[require.resolve('../prisma.js')] = { id: 'prisma', filename: require.resolve('../prisma.js'), loaded: true, exports: prisma };
    sync = require('../services/email/sync.js');
    const { encryptSecret } = require('../services/email/crypto');
    emailAccount = await prisma.emailAccount.create({
      data: { user_id: user.id, provider: 'imap', preset: 'gmail', email_address: 'me@gmail.com', imap_host: 'imap.gmail.com', imap_port: 993, imap_username: 'me@gmail.com', encrypted_secret: encryptSecret('x'), sync_since: new Date('2026-01-01'), status: 'active' },
    });
  }, 120000);

  afterAll(async () => {
    await prisma?.$disconnect();
    await pg?.stop();
  });

  let parent, order, match, purchase;

  it('keeps the earlier read, the order and its link', async () => {
    deliver('ordered-two-orders');
    await runSync();
    order = await orderOf(CSG_ORDER);
    expect(order).toBeTruthy();
    parent = await prisma.emailMessage.findFirst({ where: { user_id: user.id, part_of: null, order_id: order.id } });
    expect(parent.status).toBe('extracted');
    purchase = await prisma.inventory.create({ data: { user_id: user.id, vendor_id: amazon.id, product_name: 'Echo Show 5', unit_purchase_cost: 34.99, qty_purchased: 10, qty_on_hand: 10, purchase_date: new Date('2026-11-30') } });
    match = await prisma.emailMatch.create({ data: { user_id: user.id, order_id: order.id, record_type: 'purchase', record_ids: [purchase.id], score: 100, band: 'high', reasons: [], state: 'linked' } });
    await prisma.emailOrder.update({ where: { id: order.id }, data: { match_state: 'linked' } });

    // An older reader read it, and it has since left the mailbox.
    await prisma.emailMessage.update({ where: { id: parent.id }, data: { parser_version: 2 } });
    mailbox = [];
    await runSync();
    expect(calls.fetch).toContain(parent.uid);

    const after = await prisma.emailMessage.findUnique({ where: { id: parent.id } });
    expect(after.status).toBe('extracted');
    expect(after.order_id).toBe(order.id);
    expect(after.order_number).toBe(CSG_ORDER);
    expect(after.fetch_failed_at).toBeInstanceOf(Date);
    expect(after.extract_error).toBeNull();
    expect(await prisma.emailOrder.findUnique({ where: { id: order.id } })).toBeTruthy();
    expect(await prisma.emailMatch.findUnique({ where: { id: match.id } })).toMatchObject({ state: 'linked', record_ids: [purchase.id] });
    // Its extra-order row is kept too.
    expect(await prisma.emailMessage.count({ where: { part_of: parent.id } })).toBe(1);
  });

  it('is not tried again within a week', async () => {
    await runSync();
    expect(calls.fetch).not.toContain(parent.uid);
    // After a week it is tried again (and still kept).
    await prisma.emailMessage.update({ where: { id: parent.id }, data: { fetch_failed_at: new Date(Date.now() - 8 * 86400000) } });
    await runSync();
    expect(calls.fetch).toContain(parent.uid);
    expect((await prisma.emailMessage.findUnique({ where: { id: parent.id } })).status).toBe('extracted');
  });

  it('a folder that cannot be opened changes none of its emails', async () => {
    const before = await prisma.emailMessage.create({
      data: { user_id: user.id, account_id: emailAccount.id, dedupe_key: 'archive-new-1', message_id: '<archive-1@amazon.com>', folder: 'Archive', uid: 77, uid_validity: '100', from_address: 'auto-confirm@amazon.com', merchant: 'amazon', status: 'new' },
    });
    brokenFolders = new Set(['Archive']);
    await runSync();
    expect(calls.open).toContain('Archive');
    const after = await prisma.emailMessage.findUnique({ where: { id: before.id } });
    expect([after.status, after.extract_error, after.fetch_failed_at]).toEqual(['new', null, null]);
    brokenFolders = new Set();
    await prisma.emailMessage.delete({ where: { id: before.id } });
  });

  it('an email never read that is gone is still marked failed', async () => {
    const lost = await prisma.emailMessage.create({
      data: { user_id: user.id, account_id: emailAccount.id, dedupe_key: 'inbox-new-1', message_id: '<lost-1@amazon.com>', folder: 'INBOX', uid: 9999, uid_validity: '99', from_address: 'auto-confirm@amazon.com', merchant: 'amazon', status: 'new' },
    });
    await runSync();
    const after = await prisma.emailMessage.findUnique({ where: { id: lost.id } });
    expect(after.status).toBe('failed');
    expect(after.extract_error).toMatch(/no longer in the mailbox/);
    expect(after.fetch_failed_at).toBeNull();
  });
});
