// The scheduled cashout sync's one-at-a-time lock, against a real Postgres.
// It used to be a session lock that could be released on a different pooled
// connection than it was taken on, leaving it held so every later run got 409
// (seen in production, not reproducible with this test's quiet pool). The lock
// is now tied to one transaction; these check it is always released and still
// turns away an overlapping run.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { createTestDatabase } from './setup/testDatabase.mjs';

const require = createRequire(import.meta.url);
const { PrismaClient } = require('@prisma/client');
let db;
let scheduler;

beforeAll(async () => {
  const { url } = await createTestDatabase();
  db = new PrismaClient({ datasources: { db: { url: `${url}?connection_limit=5` } } });
  const prismaPath = require.resolve('../prisma.js');
  require.cache[prismaPath] = { id: prismaPath, filename: prismaPath, loaded: true, exports: db };
  scheduler = require('../services/cashouts/syncScheduler');
}, 180000);

afterAll(async () => {
  if (db) await db.$disconnect();
});

const LOCK_ID = 948273615;

describe('scheduled cashout sync lock', () => {
  it('lets run after run go through (the lock is released every time)', async () => {
    for (let i = 0; i < 5; i += 1) {
      scheduler.wakeScheduledSync(); // skip the wait for the next due connection
      const result = await scheduler.runScheduledSync();
      expect(result.status).not.toBe('locked');
      expect(result).toMatchObject({ total: 0, synced: 0 });
    }
    const held = await db.$queryRaw`SELECT count(*)::int AS n FROM pg_locks JOIN pg_stat_activity USING (pid) WHERE datname = current_database() AND locktype = 'advisory' AND objid = ${LOCK_ID}`;
    expect(held[0].n).toBe(0);
  });

  it('turns away a run while another holds the lock, then runs once it is free', async () => {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    let holding;
    const held = new Promise((resolve) => { holding = resolve; });
    const other = db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_try_advisory_xact_lock(${LOCK_ID}) AS locked`;
      holding();
      await gate;
    }, { timeout: 30000 });
    await held;
    scheduler.wakeScheduledSync();
    expect(await scheduler.runScheduledSync()).toMatchObject({ status: 'locked' });
    release();
    await other;
    scheduler.wakeScheduledSync();
    expect((await scheduler.runScheduledSync()).status).not.toBe('locked');
  });
});
