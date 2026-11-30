// Dashboard "Custom" date range: date=Custom&from=YYYY-MM-DD&to=YYYY-MM-DD
// counts only purchases, sales and expenses on those days (both ends
// included), and rejects a missing or backwards range.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const harness = require('../../qa/harness.cjs');

let server;
let baseUrl;

beforeAll(async () => {
  server = harness.app().listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

beforeEach(() => harness.reset());
afterAll(() => server.close());

const get = async (path) => {
  const response = await fetch(`${baseUrl}${path}`);
  return { status: response.status, body: await response.json() };
};
const custom = (from, to, mode = 'All') => get(`/api/analytics/dashboard?mode=${mode}&date=Custom&from=${from}&to=${to}`);

// The fixture has one purchase on 2026-09-01 and one sale (2 units) on 2026-09-03.
describe('GET /api/analytics/dashboard with a custom range', () => {
  it('counts the sale and purchase when both days are inside the range', async () => {
    const { status, body } = await custom('2026-09-01', '2026-09-03');
    expect(status).toBe(200);
    expect(body.stats.unitsSold).toBe(2);
    expect(body.stats.totalCost).toBeGreaterThan(0);
    expect(body.recentTransactions).toHaveLength(1);
  });

  it('includes the last day in full (a sale at noon on the end date counts)', async () => {
    const { body } = await custom('2026-09-03', '2026-09-03');
    expect(body.stats.unitsSold).toBe(2);
    // The purchase two days earlier is outside this one-day range.
    expect(body.stats.totalCost).toBe(0);
  });

  it('leaves out records after the end date', async () => {
    const { body } = await custom('2026-08-01', '2026-09-02');
    expect(body.stats.unitsSold).toBe(0);
    expect(body.stats.totalCost).toBeGreaterThan(0); // the 09-01 purchase is in
    expect(body.recentTransactions).toHaveLength(0);
  });

  it('matches All Time totals when the range covers every record', async () => {
    const all = (await get('/api/analytics/dashboard?mode=All&date=All%20Time')).body.stats;
    const { body } = await custom('2020-01-01', '2030-12-31');
    expect(body.stats.profit).toBeCloseTo(all.profit, 2);
    expect(body.stats.totalRevenue).toBeCloseTo(all.totalRevenue, 2);
    expect(body.stats.totalCost).toBeCloseTo(all.totalCost, 2);
  });

  it('respects the Cashout / Marketplace mode inside the range', async () => {
    const { body } = await custom('2026-09-01', '2026-09-30', 'Cashout');
    expect(body.stats.unitsSold).toBe(0); // the fixture sale is a marketplace sale
  });

  it('uses daily trend points and the picked days for the chart and calendar', async () => {
    const { body } = await custom('2026-09-01', '2026-09-10');
    expect(body.trendMeta).toEqual({ windowStart: '2026-09-01', windowEnd: '2026-09-10' });
    expect(body.trend.map((p) => p.date)).toContain('2026-09-03');
    expect(body.profitCalendar.from).toBe('2026-09-01');
    expect(body.profitCalendar.to).toBe('2026-09-10');
  });

  it('switches the trend to months for a range longer than about three months', async () => {
    const { body } = await custom('2026-01-01', '2026-12-31');
    expect(body.trendMeta).toBeNull();
    expect(body.trend.map((p) => p.date)).toContain('2026-09');
  });

  it('compares with the same number of days just before the range', async () => {
    // A 3-day range after the sale: the prior 3 days (09-03..09-05) hold the sale.
    const { body } = await custom('2026-09-06', '2026-09-08');
    expect(body.priorStats.from).toBe('2026-09-03');
    expect(body.priorStats.to).toBe('2026-09-05');
    expect(body.priorStats.unitsSold).toBe(2);
    expect(body.stats.unitsSold).toBe(0);
  });

  it('rejects Custom without both dates', async () => {
    expect((await get('/api/analytics/dashboard?date=Custom&from=2026-09-01')).status).toBe(400);
    expect((await get('/api/analytics/dashboard?date=Custom')).status).toBe(400);
  });

  it('rejects an end date before the start date', async () => {
    expect((await custom('2026-09-10', '2026-09-01')).status).toBe(400);
  });

  it('rejects dates that are not real calendar days', async () => {
    expect((await custom('2026-02-30', '2026-03-01')).status).toBe(400);
    expect((await custom('nope', '2026-03-01')).status).toBe(400);
  });

  it('ignores from/to on the preset ranges', async () => {
    const plain = (await get('/api/analytics/dashboard?date=All%20Time')).body.stats;
    const withDates = (await get('/api/analytics/dashboard?date=All%20Time&from=2030-01-01&to=2030-01-02')).body.stats;
    expect(withDates.profit).toBeCloseTo(plain.profit, 2);
  });
});
