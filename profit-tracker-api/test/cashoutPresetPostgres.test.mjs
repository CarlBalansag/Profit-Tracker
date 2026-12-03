// The cashout_workflow_preset migration on real Postgres: cashout platforms
// get the CASHOUT preset, and only their new and unpaid sales on a step the
// cash-out path shares move to the CASHOUT workflow. Paid, exception and
// authentication-path sales, and sales on other platforms, are left alone.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:net';
import EmbeddedPostgres from 'embedded-postgres';

const require = createRequire(import.meta.url);
const { PrismaClient } = require('@prisma/client');

let pg, prisma;

const freePort = async () => {
  const socket = createServer();
  await new Promise((r) => socket.listen(0, '127.0.0.1', r));
  const { port } = socket.address();
  await new Promise((r) => socket.close(r));
  return port;
};

// Runs the migration again over the data below (migrate deploy already ran it
// on the empty database). Prisma sends one statement at a time.
async function runMigration() {
  const sql = await readFile(new URL('../prisma/migrations/20261201050000_cashout_workflow_preset/migration.sql', import.meta.url), 'utf8');
  const at = sql.indexOf('DO $$');
  await prisma.$executeRawUnsafe(sql.slice(0, at));
  await prisma.$executeRawUnsafe(sql.slice(at));
}

describe('cashout_workflow_preset migration', () => {
  beforeAll(async () => {
    const port = await freePort();
    const directory = await mkdtemp(join(tmpdir(), 'profittracker-cashoutpreset-qa-'));
    pg = new EmbeddedPostgres({ databaseDir: join(directory, 'db'), port, user: 'postgres', password: 'isolated-qa-only', persistent: false, initdbFlags: ['--encoding=UTF8', '--locale=C'], onLog: () => {}, onError: () => {} });
    await pg.initialise();
    await pg.start();
    await pg.createDatabase('cashoutpreset_qa');
    const url = `postgresql://postgres:isolated-qa-only@127.0.0.1:${port}/cashoutpreset_qa`;
    execFileSync(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy'], { env: { ...process.env, DATABASE_URL: url, DIRECT_URL: url }, stdio: 'pipe' });
    prisma = new PrismaClient({ datasources: { db: { url } } });
  }, 120000);

  afterAll(async () => {
    await prisma?.$disconnect();
    await pg?.stop();
  });

  it('moves new and unpaid cashout sales and leaves the rest', async () => {
    const user = await prisma.user.create({ data: { email: 'cashoutpreset-qa@example.test' } });
    const cashout = await prisma.platform.create({ data: { user_id: user.id, name: 'EB', type: 'Cashout' } });
    const market = await prisma.platform.create({ data: { user_id: user.id, name: 'Market', type: 'Marketplace' } });
    const inv = await prisma.inventory.create({ data: { user_id: user.id, product_name: 'Item', unit_purchase_cost: 10, qty_purchased: 20, qty_on_hand: 10, purchase_date: new Date('2026-11-01') } });
    const sale = (platform, data) => prisma.sales.create({ data: { inventory_id: inv.id, platform_id: platform.id, quantity: 1, unit_price: 50, sale_date: new Date('2026-11-20'), workflow_type: 'STANDARD_MARKETPLACE', ...data } });

    const outbound = await sale(cashout, { status: 'SHIPPED', workflow_status: 'OUTBOUND' });
    const waiting = await sale(cashout, { status: 'SOLD', workflow_status: 'AWAITING_SHIPMENT' });
    const paid = await sale(cashout, { status: 'PAID', workflow_status: 'PAID', paid_at: new Date('2026-11-25'), paid_amount: 50 });
    const auth = await sale(cashout, { status: 'SHIPPED', workflow_type: 'AUTH_MARKETPLACE', workflow_status: 'AUTHENTICATING' });
    const cancelled = await sale(cashout, { status: 'CANCELLED', workflow_status: 'CANCELLED' });
    const legacyException = await sale(cashout, { status: 'DISPUTED', workflow_status: 'OUTBOUND' });
    const elsewhere = await sale(market, { status: 'SHIPPED', workflow_status: 'OUTBOUND' });

    await runMigration();

    expect((await prisma.platform.findUnique({ where: { id: cashout.id } })).workflow_preset).toBe('CASHOUT');
    expect((await prisma.platform.findUnique({ where: { id: market.id } })).workflow_preset).toBeNull();

    const now = async (s) => {
      const row = await prisma.sales.findUnique({ where: { id: s.id } });
      return [row.workflow_type, row.workflow_status];
    };
    expect(await now(outbound)).toEqual(['CASHOUT', 'OUTBOUND']);
    expect(await now(waiting)).toEqual(['CASHOUT', 'AWAITING_SHIPMENT']);
    expect(await now(paid)).toEqual(['STANDARD_MARKETPLACE', 'PAID']);
    expect(await now(auth)).toEqual(['AUTH_MARKETPLACE', 'AUTHENTICATING']);
    expect(await now(cancelled)).toEqual(['STANDARD_MARKETPLACE', 'CANCELLED']);
    expect(await now(legacyException)).toEqual(['STANDARD_MARKETPLACE', 'OUTBOUND']);
    expect(await now(elsewhere)).toEqual(['STANDARD_MARKETPLACE', 'OUTBOUND']);

    // Running it again changes nothing more.
    await runMigration();
    expect(await now(paid)).toEqual(['STANDARD_MARKETPLACE', 'PAID']);
    expect(await now(outbound)).toEqual(['CASHOUT', 'OUTBOUND']);
  });
});
