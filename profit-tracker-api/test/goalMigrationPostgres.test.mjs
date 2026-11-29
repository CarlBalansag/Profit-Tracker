// The goal_types migration turns each old 7-day / 30-day / year target into
// its own repeating goal. Run against a real (throwaway) Postgres: legacy
// rows are written after migrate deploy, then the migration's data steps are
// run again over them, as they ran over real data.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import EmbeddedPostgres from 'embedded-postgres';

const require = createRequire(import.meta.url);
const { PrismaClient } = require('@prisma/client');

const ME = '00000000-0000-4000-8000-0000000000c1';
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
  const directory = mkdtempSync(join(tmpdir(), 'profittracker-goal-migration-'));
  const port = await freePort();
  pg = new EmbeddedPostgres({ databaseDir: join(directory, 'db'), port, user: 'postgres', password: 'isolated-qa-only', persistent: false, onLog: () => {}, onError: () => {} });
  await pg.initialise();
  await pg.start();
  await pg.createDatabase('goal_migration_qa');
  const url = `postgresql://postgres:isolated-qa-only@127.0.0.1:${port}/goal_migration_qa`;
  execFileSync(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy'], {
    cwd: join(import.meta.dirname, '..'),
    env: { ...process.env, DATABASE_URL: url, DIRECT_URL: url },
    stdio: 'pipe',
  });
  db = new PrismaClient({ datasources: { db: { url } } });
  await db.user.create({ data: { id: ME, username: 'goal-migration', email: 'goal-migration@example.invalid' } });
}, 120000);

afterAll(async () => {
  await db?.$disconnect();
  await pg?.stop();
});

// The migration's data steps: everything after its schema changes.
function dataSteps() {
  const sql = readFileSync(join(import.meta.dirname, '../prisma/migrations/20261130120000_goal_types/migration.sql'), 'utf8');
  const tail = sql.slice(sql.indexOf('-- Every goal so far'));
  return tail.replace(/^\s*--.*$/gm, '').split(';').map((s) => s.trim()).filter(Boolean);
}

describe('goal_types migration', () => {
  it('turns every old target into its own repeating goal and loses none', async () => {
    const legacy = (id, metric, t7, t30, tytd, active = true) => db.goal.create({ data: {
      id, user_id: ME, metric, active,
      target_7d: t7, target_7d_decimal: metric === 'unitsSold' ? null : t7,
      target_30d: t30, target_30d_decimal: metric === 'unitsSold' ? null : t30,
      target_ytd: tytd, target_ytd_decimal: metric === 'unitsSold' ? null : tytd,
    } });
    await legacy('00000000-0000-4000-8000-00000000a001', 'netProfit', 500, 2000, 20000);
    await legacy('00000000-0000-4000-8000-00000000a002', 'unitsSold', 10, null, null, false);
    await legacy('00000000-0000-4000-8000-00000000a003', 'totalRevenue', null, null, 90000);
    await legacy('00000000-0000-4000-8000-00000000a004', 'netProfit', null, null, null);

    for (const step of dataSteps()) await db.$executeRawUnsafe(step);

    const rows = await db.goal.findMany({ where: { user_id: ME } });
    const shape = rows.map((g) => `${g.metric} ${g.repeat} ${g.target === null ? 'null' : Number(g.target)} ${g.active}`).sort();
    expect(shape).toEqual([
      'netProfit month 2000 true', // the original row keeps the monthly target
      'netProfit month null true', // a goal with no targets stays, with none
      'netProfit week 500 true',
      'netProfit year 20000 true',
      'totalRevenue year 90000 true',
      'unitsSold week 10 false', // counts come from the Float column; paused stays paused
    ]);
    const original = rows.find((g) => g.id === '00000000-0000-4000-8000-00000000a001');
    expect(original).toMatchObject({ repeat: 'month' });

    // Running the data steps again changes nothing.
    for (const step of dataSteps()) await db.$executeRawUnsafe(step);
    expect(await db.goal.count({ where: { user_id: ME } })).toBe(6);
  });
});
