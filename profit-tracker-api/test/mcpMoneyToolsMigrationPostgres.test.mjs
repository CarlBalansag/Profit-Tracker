// The mcp_money_tools migration on real Postgres: rows from before it get their
// deal, item and payout filled in and their expense categories tidied, and
// nothing else about them changes.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import EmbeddedPostgres from 'embedded-postgres';

const { PrismaClient } = createRequire(import.meta.url)('@prisma/client');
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
  const port = await freePort();
  pg = new EmbeddedPostgres({ databaseDir: join(mkdtempSync(join(tmpdir(), 'profittracker-mcp-money-')), 'db'), port, user: 'postgres', password: 'isolated-qa-only', persistent: true, initdbFlags: ['--encoding=UTF8', '--locale=C'], onLog: () => {}, onError: () => {} });
  await pg.initialise();
  await pg.start();
  await pg.createDatabase('mcp_money_qa');
  const url = `postgresql://postgres:isolated-qa-only@127.0.0.1:${port}/mcp_money_qa`;
  execFileSync(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy'], {
    cwd: join(import.meta.dirname, '..'), env: { ...process.env, DATABASE_URL: url, DIRECT_URL: url }, stdio: 'pipe',
  });
  db = new PrismaClient({ datasources: { db: { url } } });
}, 120000);

afterAll(async () => {
  await db?.$disconnect();
  await pg?.stop();
});

// The migration's data steps, run over rows written the way they were before it.
const dataSteps = () => {
  const sql = readFileSync(join(import.meta.dirname, '../prisma/migrations/20261223000000_mcp_money_tools/migration.sql'), 'utf8');
  return sql.slice(sql.indexOf('-- Commitments made before this')).replace(/^\s*--.*$/gm, '').split(';').map((s) => s.trim()).filter(Boolean);
};

describe('mcp_money_tools migration', () => {
  it('fills in old commitments and tidies old expense categories', async () => {
    const user = await db.user.create({ data: { email: 'mcp-money@example.invalid' } });
    const conn = await db.cashoutConnection.create({ data: { user_id: user.id, provider: 'eb', encrypted_key: 'x', key_last4: 'x' } });
    const vendor = await db.platform.create({ data: { user_id: user.id, name: 'QA Store', type: 'Vendor' } });
    const platform = await db.platform.create({ data: { user_id: user.id, name: 'EB', type: 'Cashout' } });
    const inventory = await db.inventory.create({ data: { user_id: user.id, vendor_id: vendor.id, product_name: 'Console, white', qty_purchased: 2, qty_on_hand: 0, unit_purchase_cost: 600, purchase_date: new Date() } });
    const sale = await db.sales.create({ data: { inventory_id: inventory.id, platform_id: platform.id, quantity: 2, unit_price: 650.1, sale_date: new Date() } });
    const snapshot = (item_name, hoursAgo) => ({ user_id: user.id, connection_id: conn.id, provider: 'eb', external_deal_id: 'd1', item_name, payout: 650, captured_at: new Date(Date.now() - hoursAgo * 3600000) });
    await db.cashoutDealSnapshot.createMany({ data: [snapshot('Old name', 5), snapshot('Console deal', 1)] });
    const row = (fields) => db.cashoutCommitment.create({ data: { user_id: user.id, connection_id: conn.id, provider: 'eb', external_deal_id: 'd1', external_item_id: 'i1', quantity: 2, status: 'active', ...fields } });
    const logged = await row({ sale_id: sale.id });
    const unlogged = await row({});
    const unknown = await row({ external_deal_id: 'd2' });
    const categories = ['Fees', 'SHIPPING', 'Software / Tools', 'Storage', null];
    for (const category of categories) await db.expense.create({ data: { user_id: user.id, name: String(category), amount: 1.5, date: new Date(), category } });

    await db.$transaction(async (tx) => { for (const step of dataSteps()) await tx.$executeRawUnsafe(step); });

    const read = (id) => db.cashoutCommitment.findUnique({ where: { id } });
    expect(await read(logged.id)).toMatchObject({ deal_name: 'Console deal', item_name: 'Console, white', quantity: 2, status: 'active' });
    expect(Number((await read(logged.id)).unit_payout)).toBe(650.1);
    expect(await read(unlogged.id)).toMatchObject({ deal_name: 'Console deal', item_name: 'Console, white', unit_payout: null });
    expect(await read(unknown.id)).toMatchObject({ deal_name: null, item_name: null });
    const after = Object.fromEntries((await db.expense.findMany()).map((e) => [e.name, e.category]));
    expect(after).toEqual({ Fees: 'PLATFORM_FEE', SHIPPING: 'SHIPPING', 'Software / Tools': 'SOFTWARE', Storage: 'Storage', null: null });
  });
});
