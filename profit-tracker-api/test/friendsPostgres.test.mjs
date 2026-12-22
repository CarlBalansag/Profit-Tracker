// Friends against a real (throwaway) Postgres with every migration applied:
// the tables, what a follower is allowed to see, and the /api/friends routes.
process.env.FRIENDS_RATE_LIMIT = '100000';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import EmbeddedPostgres from 'embedded-postgres';

const require = createRequire(import.meta.url);
const { PrismaClient } = require('@prisma/client');

const OWNER = '00000000-0000-4000-8000-0000000000f1';
const VIEWER = '00000000-0000-4000-8000-0000000000f2';
const STRANGER = '00000000-0000-4000-8000-0000000000f3';
let pg;
let db;

const freePort = () => new Promise((resolve, reject) => {
  const probe = createServer();
  probe.once('error', reject);
  probe.listen(0, '127.0.0.1', () => {
    const { port } = probe.address();
    probe.close(() => resolve(port));
  });
});

beforeAll(async () => {
  const directory = mkdtempSync(join(tmpdir(), 'profittracker-friends-'));
  const port = await freePort();
  pg = new EmbeddedPostgres({ databaseDir: join(directory, 'db'), port, user: 'postgres', password: 'isolated-qa-only', persistent: false, onLog: () => {}, onError: () => {} });
  await pg.initialise();
  await pg.start();
  await pg.createDatabase('friends_qa');
  const url = `postgresql://postgres:isolated-qa-only@127.0.0.1:${port}/friends_qa`;
  expect(new URL(url).hostname).toBe('127.0.0.1');
  execFileSync(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy'], {
    cwd: join(import.meta.dirname, '..'),
    env: { ...process.env, DATABASE_URL: url, DIRECT_URL: url },
    stdio: 'pipe',
  });
  db = new PrismaClient({ datasources: { db: { url } } });
  const prismaPath = require.resolve('../prisma.js');
  require.cache[prismaPath] = { id: prismaPath, filename: prismaPath, loaded: true, exports: db };
}, 180000);

afterAll(async () => {
  if (db) await db.$disconnect();
  if (pg) await pg.stop();
});

beforeEach(async () => {
  await db.$executeRaw`TRUNCATE "User" CASCADE`;
  await db.user.create({ data: { id: OWNER, username: 'owner-private', email: 'owner@example.invalid', handle: 'maya', display_name: 'Maya Chen' } });
  await db.user.create({ data: { id: VIEWER, username: 'viewer-private', email: 'viewer@example.invalid', handle: 'jordan', display_name: 'Jordan Reyes' } });
  await db.user.create({ data: { id: STRANGER, username: 'stranger-private', email: 'stranger@example.invalid', handle: 'dev', display_name: 'Dev Patel' } });
});

describe('friends schema', () => {
  it('stores each handle once', async () => {
    await expect(db.user.create({ data: { email: 'dupe@example.invalid', handle: 'maya', display_name: 'Other Maya' } }))
      .rejects.toMatchObject({ code: 'P2002' });
  });

  it('allows one follow per pair', async () => {
    await db.follow.create({ data: { follower_id: VIEWER, followee_id: OWNER } });
    await expect(db.follow.create({ data: { follower_id: VIEWER, followee_id: OWNER } }))
      .rejects.toMatchObject({ code: 'P2002' });
  });

  it('removes follows, blocks, settings and invites with the user', async () => {
    await db.follow.create({ data: { follower_id: STRANGER, followee_id: OWNER } });
    await db.follow.create({ data: { follower_id: OWNER, followee_id: STRANGER } });
    await db.followBlock.create({ data: { blocker_id: STRANGER, blocked_id: OWNER } });
    await db.followBlock.create({ data: { blocker_id: OWNER, blocked_id: STRANGER } });
    await db.friendSettings.create({ data: { user_id: STRANGER } });
    await db.friendInvite.create({ data: { user_id: STRANGER, token_hash: 'hash-1', expires_at: new Date(Date.now() + 86400000) } });

    await db.user.delete({ where: { id: STRANGER } });

    expect(await db.follow.count({ where: { OR: [{ follower_id: STRANGER }, { followee_id: STRANGER }] } })).toBe(0);
    expect(await db.followBlock.count({ where: { OR: [{ blocker_id: STRANGER }, { blocked_id: STRANGER }] } })).toBe(0);
    expect(await db.friendSettings.count({ where: { user_id: STRANGER } })).toBe(0);
    expect(await db.friendInvite.count({ where: { user_id: STRANGER } })).toBe(0);
  });
});
