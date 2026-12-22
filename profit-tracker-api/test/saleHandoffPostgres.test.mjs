// The second tracking number of a box on real Postgres: the migration leaves
// older sales with an empty list, and P4D's received items find a sale by it.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:net';
import EmbeddedPostgres from 'embedded-postgres';

const require = createRequire(import.meta.url);
const { PrismaClient } = require('@prisma/client');
const { loadCandidateUnits } = require('../services/cashouts/receivedSync');
const { refreshSharedTracking } = require('../services/tracking');

const FEDEX = '387200000148';
const USPS = '9261290100000000000018';
let pg; let prisma;

beforeAll(async () => {
  const socket = createServer();
  await new Promise((resolve) => socket.listen(0, '127.0.0.1', resolve));
  const { port } = socket.address();
  await new Promise((resolve) => socket.close(resolve));
  const directory = await mkdtemp(join(tmpdir(), 'profittracker-handoff-qa-'));
  pg = new EmbeddedPostgres({
    databaseDir: join(directory, 'db'), port, user: 'postgres', password: 'isolated-qa-only',
    persistent: true, initdbFlags: ['--encoding=UTF8', '--locale=C'], onLog: () => {}, onError: () => {},
  });
  await pg.initialise();
  await pg.start();
  await pg.createDatabase('handoff_qa');
  const url = `postgresql://postgres:isolated-qa-only@127.0.0.1:${port}/handoff_qa`;
  execFileSync(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy'], {
    env: { ...process.env, DATABASE_URL: url, DIRECT_URL: url }, stdio: 'pipe',
  });
  prisma = new PrismaClient({ datasources: { db: { url } } });
}, 120000);
afterAll(async () => { await prisma?.$disconnect(); await pg?.stop(); }, 60000);

it('is stored, found by, and checked', async () => {
  const user = await prisma.user.create({ data: { username: 'handoff-qa', email: 'handoff@example.test' } });
  const inventory = await prisma.inventory.create({ data: { user_id: user.id, product_name: 'Box', unit_purchase_cost: 10, qty_purchased: 2, qty_on_hand: 0, purchase_date: new Date() } });
  const make = (data) => prisma.sales.create({ data: { inventory_id: inventory.id, quantity: 1, unit_price: 20, sale_date: new Date(), status: 'SHIPPED_OUT', workflow_type: 'STANDARD_MARKETPLACE', workflow_status: 'OUTBOUND', ...data } });
  const plain = await make({ tracking_number: '1Z999AA10123456784' });
  expect(plain.handoff_tracking_numbers).toEqual([]);
  const sale = await make({ tracking_number: FEDEX, handoff_tracking_numbers: [USPS] });

  const units = await loadCandidateUnits(user.id, [USPS], prisma);
  expect(units.get(USPS).flatMap((u) => u.saleIds)).toEqual([sale.id]);

  const answer = (status) => ({ isConfigured: () => true, trackByNumber: async () => ({ status, events: [], deliveredAt: null, estimatedDelivery: null }) });
  await refreshSharedTracking({ prisma, userId: user.id, trackingNumber: FEDEX, clients: { FedEx: answer('In Transit'), USPS: answer('Delivered') } });
  const after = await prisma.sales.findUnique({ where: { id: sale.id } });
  expect(after.workflow_status).not.toBe('OUTBOUND');
  expect(after.extra_tracking_info[USPS]).toMatchObject({ status: 'Delivered', carrier: 'USPS' });
}, 60000);
