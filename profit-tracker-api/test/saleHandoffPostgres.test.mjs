// The second tracking number of a box on real Postgres: the migration leaves
// older sales with an empty list, and P4D's received items find a sale by it.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { createTestDatabase } from './setup/testDatabase.mjs';

const require = createRequire(import.meta.url);
const { PrismaClient } = require('@prisma/client');
const { loadCandidateUnits } = require('../services/cashouts/receivedSync');
const { refreshSharedTracking } = require('../services/tracking');

const FEDEX = '387200000148';
const USPS = '9261290100000000000018';
let prisma;

beforeAll(async () => {
  const { url } = await createTestDatabase();
  prisma = new PrismaClient({ datasources: { db: { url } } });
}, 120000);
afterAll(async () => { await prisma?.$disconnect(); }, 60000);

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
