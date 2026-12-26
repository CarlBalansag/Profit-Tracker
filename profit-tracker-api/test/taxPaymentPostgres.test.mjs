// TaxPayment against real Postgres: the migration creates the table, payments
// save with exact Decimal amounts and dates, and delete is owner-only.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { createTestDatabase } from './setup/testDatabase.mjs';

const require = createRequire(import.meta.url);
const { PrismaClient } = require('@prisma/client');

let prisma, server, base, user;

const send = async (method, path, body) => {
  const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
};

describe('tax payments on Postgres', () => {
  beforeAll(async () => {
    const { url } = await createTestDatabase();
    prisma = new PrismaClient({ datasources: { db: { url } } });
    user = await prisma.user.create({ data: { email: 'taxpayment-qa@example.test', schedule_c_enabled: true } });

    require.cache[require.resolve('../prisma.js')] = { id: 'prisma', filename: require.resolve('../prisma.js'), loaded: true, exports: prisma };
    const express = require('express');
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.user = user; req.apiKeyId = null; next(); });
    app.use('/api/inventory', require('../routes/inventory.js'));
    app.use('/api/schedule-c', require('../routes/scheduleC.js'));
    app.use('/api/tax', require('../routes/tax.js'));
    app.use((err, _req, res, _next) => res.status(err.status || 500).json({ error: err.message }));
    server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
  }, 120000);

  afterAll(async () => {
    if (server) await new Promise(resolve => server.close(resolve));
    if (prisma) await prisma.$disconnect();
  });

  it('records, lists and deletes payments', async () => {
    const saved = await send('POST', '/api/tax/payments/2026', { jurisdiction: 'US', period: 'Q3', amount: '1200.55', paid_date: '2026-09-14', reference: 'DP-9' });
    expect(saved.status).toBe(201);
    expect(saved.body.payments[0]).toMatchObject({ jurisdiction: 'US', period: 'Q3', amount: '1200.55', paid_date: '2026-09-14', reference: 'DP-9' });
    const row = await prisma.taxPayment.findFirst({ where: { user_id: user.id } });
    expect(row.amount.toFixed(2)).toBe('1200.55');
    const other = await prisma.user.create({ data: { email: 'taxpayment-other@example.test' } });
    const theirs = await prisma.taxPayment.create({ data: { user_id: other.id, year: 2026, jurisdiction: 'US', period: 'Q1', amount: 5, paid_date: new Date() } });
    expect((await send('DELETE', `/api/tax/payments/entry/${theirs.id}`)).status).toBe(404);
    expect((await send('DELETE', `/api/tax/payments/entry/${row.id}`)).body.payments).toEqual([]);
    expect(await prisma.taxPayment.count()).toBe(1);
  });
});
