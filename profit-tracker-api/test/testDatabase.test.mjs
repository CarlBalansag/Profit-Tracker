import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { clearUserData, createTestDatabase } from './setup/testDatabase.mjs';

const require = createRequire(import.meta.url);
const { PrismaClient } = require('@prisma/client');

describe('the database each test file gets', () => {
  let mine, other;
  const addUser = (db, email) => db.user.create({ data: { email, platforms: { create: { name: 'Shop', type: 'VENDOR' } } } });

  beforeAll(async () => {
    const made = await Promise.all([createTestDatabase(), createTestDatabase()]);
    [mine, other] = made.map(({ url }) => new PrismaClient({ datasources: { db: { url } } }));
  }, 60000);
  afterAll(async () => { await Promise.all([mine?.$disconnect(), other?.$disconnect()]); });

  it("is migrated, local, and can't see another file's rows", async () => {
    const [{ applied }] = await mine.$queryRaw`SELECT count(*)::int AS applied FROM _prisma_migrations WHERE finished_at IS NOT NULL`;
    expect(applied).toBeGreaterThan(100);
    const [{ address }] = await mine.$queryRaw`SELECT host(inet_server_addr()) AS address`;
    expect(address).toBe('127.0.0.1');
    await addUser(mine, 'mine@example.test');
    expect(await other.user.count()).toBe(0);
  });

  it('clears users and what belongs to them, keeps shared tables, and keeps its triggers', async () => {
    await addUser(mine, 'again@example.test');
    await addUser(other, 'other@example.test');
    await mine.ebayPriceCache.create({ data: { product_name: 'shared', last_sold_price: 1 } });

    await clearUserData(mine);

    expect(await mine.user.count()).toBe(0);
    expect(await mine.platform.count()).toBe(0);
    expect(await mine.ebayPriceCache.count()).toBe(1);
    expect(await other.platform.count()).toBe(1);
    const [{ role }] = await mine.$queryRaw`SELECT current_setting('session_replication_role') AS role`;
    expect(role).toBe('origin');
  });
});
