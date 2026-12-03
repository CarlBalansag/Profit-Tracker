// Which Amazon account an order came from: the address its emails were sent to.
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

let pg, prisma, user, other, amazon, walmart, assignStoreAccounts, organize;

const order = (data = {}) => prisma.emailOrder.create({
  data: { user_id: user.id, key: `k-${Math.random()}`, merchant: 'amazon', type: 'purchase', status: 'order', recipient: 'amz1@example.com', ...data },
});
const acct = (platform_id, email, name = 'x', userId = user.id) => prisma.account.create({ data: { user_id: userId, platform_id, name, email } });
const reload = async (o) => (await prisma.emailOrder.findUnique({ where: { id: o.id } })).store_account_id;

describe('assignStoreAccounts', () => {
  beforeAll(async () => {
    const socket = createServer();
    await new Promise((r) => socket.listen(0, '127.0.0.1', r));
    const { port } = socket.address();
    await new Promise((r) => socket.close(r));
    const directory = await mkdtemp(join(tmpdir(), 'profittracker-email-store-'));
    pg = new EmbeddedPostgres({ databaseDir: join(directory, 'db'), port, user: 'postgres', password: 'isolated-qa-only', persistent: true, initdbFlags: ['--encoding=UTF8', '--locale=C'], onLog: () => {}, onError: () => {} });
    await pg.initialise();
    await pg.start();
    await pg.createDatabase('email_store');
    const url = `postgresql://postgres:isolated-qa-only@127.0.0.1:${port}/email_store`;
    execFileSync(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy'], { env: { ...process.env, DATABASE_URL: url, DIRECT_URL: url }, stdio: 'pipe' });
    prisma = new PrismaClient({ datasources: { db: { url } } });
    user = await prisma.user.create({ data: { email: 'store-qa@example.test' } });
    other = await prisma.user.create({ data: { email: 'store-other@example.test' } });
    amazon = await prisma.platform.create({ data: { user_id: user.id, name: 'Amazon', type: 'Vendor' } });
    walmart = await prisma.platform.create({ data: { user_id: user.id, name: 'Walmart', type: 'Vendor' } });
    require.cache[require.resolve('../prisma.js')] = { id: 'prisma', filename: require.resolve('../prisma.js'), loaded: true, exports: prisma };
    ({ assignStoreAccounts } = require('../services/email/storeAccount.js'));
    ({ organize } = require('../services/email/sync.js'));
  }, 120000);

  afterAll(async () => { await prisma?.$disconnect(); await pg?.stop(); });

  beforeEach(async () => {
    await prisma.emailOrder.deleteMany({});
    await prisma.account.deleteMany({});
  });

  it('recipient matching an Amazon account sets store_account_id', async () => {
    const a = await acct(amazon.id, 'AMZ1@Example.com', 'Amz One');
    const o = await order();
    expect(await assignStoreAccounts(prisma, user.id, [o.id])).toBe(1);
    expect(await reload(o)).toBe(a.id);
  });

  it('no matching account leaves it null and nothing breaks', async () => {
    await acct(amazon.id, 'someone-else@example.com');
    const noRecipient = await order({ recipient: null });
    const o = await order();
    expect(await assignStoreAccounts(prisma, user.id, [o.id, noRecipient.id])).toBe(0);
    expect(await reload(o)).toBeNull();
    expect(await reload(noRecipient)).toBeNull();
  });

  it('a user with no store accounts at all is fine', async () => {
    const o = await order();
    expect(await assignStoreAccounts(prisma, user.id, [o.id])).toBe(0);
    expect(await assignStoreAccounts(prisma, user.id, [])).toBe(0);
    expect(await reload(o)).toBeNull();
  });

  it('two accounts with the same email leave it null', async () => {
    await acct(amazon.id, 'amz1@example.com', 'A');
    await acct(amazon.id, 'amz1@example.com', 'B');
    const o = await order();
    expect(await assignStoreAccounts(prisma, user.id, [o.id])).toBe(0);
    expect(await reload(o)).toBeNull();
  });

  it('an Account on another platform with that email is ignored', async () => {
    await acct(walmart.id, 'amz1@example.com', 'Walmart acct');
    const o = await order();
    await assignStoreAccounts(prisma, user.id, [o.id]);
    expect(await reload(o)).toBeNull();
  });

  it("another user's account with that email is ignored", async () => {
    const p = await prisma.platform.create({ data: { user_id: other.id, name: 'Amazon', type: 'Vendor' } });
    await acct(p.id, 'amz1@example.com', 'theirs', other.id);
    const o = await order();
    await assignStoreAccounts(prisma, user.id, [o.id]);
    expect(await reload(o)).toBeNull();
  });

  it('clears an account that no longer matches, keeps one that does', async () => {
    const a = await acct(amazon.id, 'amz1@example.com');
    const o = await order({ store_account_id: a.id });
    await assignStoreAccounts(prisma, user.id, [o.id]);
    expect(await reload(o)).toBe(a.id);
    await prisma.account.update({ where: { id: a.id }, data: { email: 'moved@example.com' } });
    await assignStoreAccounts(prisma, user.id, [o.id]);
    expect(await reload(o)).toBeNull();
  });

  it('organize fills the account once the user adds it', async () => {
    const o = await order({ last_seen: new Date(), first_seen: new Date() });
    await organize(prisma, user.id);
    expect(await reload(o)).toBeNull();
    const a = await acct(amazon.id, 'amz1@example.com');
    await organize(prisma, user.id);
    expect(await reload(o)).toBe(a.id);
  });
});
