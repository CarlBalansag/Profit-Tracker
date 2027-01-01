// "Today" in the user's own time zone: YTD, tax years and months start at
// their midnight. Stored calendar days are never converted.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const harness = require('../../qa/harness.cjs');
const { userTime } = require('../services/userTime.js');
const { prisma, ids } = harness;

let server; let baseUrl;
beforeAll(async () => {
  server = harness.app().listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});
beforeEach(() => harness.reset());
afterEach(() => vi.useRealTimers());
afterAll(() => server.close());

const setZone = (timezone) => prisma.notificationSettings.create({ data: { user_id: ids.user, timezone } });
const at = (iso) => { vi.useRealTimers(); vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(iso)); };
const get = async (path) => { const r = await fetch(`${baseUrl}${path}`); return { status: r.status, body: await r.json() }; };

describe('userTime', () => {
  it('turns the year over at the saved zone’s midnight', async () => {
    await setZone('America/Los_Angeles');
    const today = async (iso) => (await userTime(prisma, ids.user, { now: new Date(iso) })).today;
    expect(await today('2027-01-01T00:30:00Z')).toBe('2026-12-31'); // 4:30 PM
    expect(await today('2027-01-01T07:59:00Z')).toBe('2026-12-31'); // 11:59 PM
    expect(await today('2027-01-01T08:01:00Z')).toBe('2027-01-01'); // 12:01 AM
  });
  it('gives New York its own midnight', async () => {
    await setZone('America/New_York');
    expect((await userTime(prisma, ids.user, { now: new Date('2027-01-01T05:01:00Z') })).today).toBe('2027-01-01');
  });
  it('uses the device’s date only when no zone is saved, and only a sane one', async () => {
    at('2027-01-01T05:30:00Z');
    expect((await userTime(prisma, ids.user, { deviceToday: '2026-12-31' })).today).toBe('2026-12-31');
    expect((await userTime(prisma, ids.user, { deviceToday: '2020-01-01' })).today).toBe('2027-01-01');
    await setZone('America/New_York');
    expect((await userTime(prisma, ids.user, { deviceToday: '2026-12-31' })).today).toBe('2027-01-01');
  });
  it('never converts a stored calendar day', async () => {
    await setZone('America/Los_Angeles');
    const { dayOf } = await userTime(prisma, ids.user);
    expect(dayOf('2027-01-01T00:00:00.000Z')).toBe('2027-01-01');
    expect(dayOf('2027-01-01T12:00:00.000Z')).toBe('2027-01-01');
    expect(dayOf('2027-01-01T03:15:22.120Z')).toBe('2026-12-31');
  });
});

describe('date ranges follow the user’s clock', () => {
  it('keeps YTD on the old year until midnight', async () => {
    await setZone('America/Los_Angeles');
    at('2027-01-01T07:59:00Z');
    expect((await get('/api/analytics/dashboard?mode=All&date=YTD')).body.stats.unitsSold).toBe(2);
    const before = (await get('/api/analytics/cashflow/period?date=YTD')).body;
    at('2027-01-01T08:01:00Z');
    expect((await get('/api/analytics/dashboard?mode=All&date=YTD')).body.stats.unitsSold).toBe(0);
    expect((await get('/api/analytics/cashflow/period?date=YTD')).body).not.toEqual(before);
  });
  it('counts a sale stored at midnight UTC on January 1 in the new year', async () => {
    await setZone('America/Los_Angeles');
    await prisma.sales.updateMany({ where: {}, data: { sale_date: new Date('2027-01-01T00:00:00Z') } });
    at('2027-01-01T20:00:00Z');
    expect((await get('/api/analytics/dashboard?mode=All&date=YTD')).body.stats.unitsSold).toBe(2);
  });
});

describe('GET /api/schedule-c/year-end', () => {
  it('needs Schedule C on and a real year, and saves nothing', async () => {
    expect((await get('/api/schedule-c/year-end?year=2026')).status).toBe(403);
    await prisma.user.update({ where: { id: ids.user }, data: { schedule_c_enabled: true } });
    expect((await get('/api/schedule-c/year-end?year=abc')).status).toBe(400);
    const { status, body } = await get('/api/schedule-c/year-end?year=2026');
    expect(status).toBe(200);
    expect(body.lines.map((l) => l.key)).toContain('unpaid');
    expect(await prisma.activityLog.findMany({ where: { user_id: ids.user } })).toHaveLength(0);
  });
  it('sends the methods with the worksheet, sale date matching line 31', async () => {
    await prisma.user.update({ where: { id: ids.user }, data: { schedule_c_enabled: true } });
    const { body } = await get('/api/schedule-c?year=2026');
    expect(body.methods.methods.find((m) => m.key === 'sale_date').profit).toBe(body.books.netProfit);
  });
});

describe('filling in what the check finds', () => {
  const saleId = async () => (await prisma.sales.findMany({ where: {} }))[0].id;
  const put = async (id, body) => { const r = await fetch(`${baseUrl}/api/sales/${id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
  it('adds a delivery date to a delivered sale, not before it sold, not in the future', async () => {
    const id = await saleId();
    await prisma.sales.update({ where: { id }, data: { workflow_status: 'OUTBOUND' } });
    expect((await put(id, { delivered_at: '2026-09-05' })).status).toBe(400);
    await prisma.sales.update({ where: { id }, data: { workflow_status: 'WAITING_FOR_PAYMENT' } });
    expect((await put(id, { delivered_at: '2026-09-01' })).status).toBe(400);
    expect((await put(id, { delivered_at: '2099-01-01' })).status).toBe(400);
    expect((await put(id, { delivered_at: '2026-09-05' })).status).toBe(200);
    expect(new Date((await prisma.sales.findUnique({ where: { id } })).delivered_at).toISOString().slice(0, 10)).toBe('2026-09-05');
  });
  it('adds the amount to a sale paid with only a date', async () => {
    const id = await saleId();
    await prisma.sales.update({ where: { id }, data: { workflow_status: 'PAID', status: 'PAID', paid_at: new Date('2026-09-09T12:00:00Z'), paid_amount: null } });
    const pay = () => fetch(`${baseUrl}/api/sales/mark-paid-batch`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sale_ids: [id], payout_date: '2026-09-09', payout_amount: '20.00' }) });
    expect((await pay()).status).toBe(200);
    expect((await prisma.sales.findUnique({ where: { id } })).paid_amount).toBe(20);
    expect((await pay()).status).toBe(409);
  });
});

// 11 PM on December 31 in Los Angeles; already January 1 in UTC.
const NEW_YEARS_EVE = '2027-01-01T07:00:00Z';
let rpcId = 1;
const tool = async (name, args = {}) => {
  const response = await fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: rpcId++, method: 'tools/call', params: { name, arguments: args } }),
  });
  const { result, error } = await response.json();
  if (error || result.isError) throw new Error(error?.message || result.content[0].text);
  return JSON.parse(result.content[0].text);
};

describe('without a saved time zone, the ranges use the device’s date', () => {
  it('keeps YTD on the old year for a device still on December 31', async () => {
    at(NEW_YEARS_EVE);
    const units = async (today) => (await get(`/api/analytics/dashboard?mode=All&date=YTD&today=${today}`)).body.stats.unitsSold;
    expect(await units('2026-12-31')).toBe(2);
    expect(await units('2027-01-01')).toBe(0);
    const paidTiles = async (today) => (await get(`/api/analytics/cashflow/period?date=YTD&today=${today}`)).body;
    expect((await paidTiles('2026-12-31')).from).toBe('2026-01-01');
    expect((await paidTiles('2027-01-01')).from).toBe('2027-01-01');
  });
});

describe('the assistant’s dates follow the user’s clock', () => {
  beforeEach(async () => { await setZone('America/Los_Angeles'); at(NEW_YEARS_EVE); });

  it('counts the profit report and the return window to the user’s today', async () => {
    const inv = (await prisma.inventory.findMany({ where: {} }))[0];
    await prisma.inventory.update({ where: { id: inv.id }, data: { return_by_date: new Date('2027-01-02T12:00:00Z') } });
    await prisma.sales.updateMany({ where: {}, data: { sale_date: new Date('2027-01-01T12:00:00Z') } });
    expect((await tool('get_profit_report')).totals.sale_count).toBe(0);
    expect((await tool('list_inventory')).items[0].return_days_left).toBe(2);
  });

  it('starts the cash-flow year and dates a market value on that day', async () => {
    expect((await tool('get_cashflow_summary', { period: 'YTD' })).period.from).toBe('2026-01-01');
    await tool('set_market_value', { purchase_id: ids.inventory, market_value: 120 });
    const saved = await prisma.inventory.findUnique({ where: { id: ids.inventory } });
    expect(new Date(saved.market_checked_at).toISOString().slice(0, 10)).toBe('2026-12-31');
  });

  it('refuses a delivery date that is still tomorrow for the user', async () => {
    const [{ id }] = await prisma.sales.findMany({ where: {} });
    await prisma.sales.update({ where: { id }, data: { workflow_status: 'WAITING_FOR_PAYMENT' } });
    const put = (delivered_at) => fetch(`${baseUrl}/api/sales/${id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ delivered_at }) });
    expect((await put('2027-01-01')).status).toBe(400);
    expect((await put('2026-12-31')).status).toBe(200);
  });
});

describe('the credit card page’s default month', () => {
  const { resolveMonthRange } = require('../services/cardNetToPay.js');
  it('is the month of the user’s day, and a picked month still wins', () => {
    expect(resolveMonthRange(null, '2026-12-31').monthLabel).toBe(resolveMonthRange('2026-12').monthLabel);
    expect(resolveMonthRange('2026-03', '2026-12-31').monthLabel).toBe(resolveMonthRange('2026-03').monthLabel);
    expect(resolveMonthRange(null, '2027-01-01').monthStart.toISOString()).toBe('2027-01-01T00:00:00.000Z');
  });
});
