// Recurring expenses: resuming after a pause charges nothing for the paused
// months, and moving the start day doesn't charge the current period twice.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const harness = require('../../qa/harness.cjs');
let server; let baseUrl;
beforeAll(async () => { server = harness.app().listen(0, '127.0.0.1'); await new Promise((resolve) => server.once('listening', resolve)); baseUrl = `http://127.0.0.1:${server.address().port}`; });
beforeEach(() => { harness.reset(); vi.useFakeTimers({ toFake: ['Date'] }); });
afterEach(() => vi.useRealTimers());
afterAll(() => server.close());

const on = (day) => vi.setSystemTime(new Date(`${day}T12:00:00`));
const send = async (method, path, body) => {
  const res = await fetch(`${baseUrl}/api/recurring-expenses${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
};
const entries = (id) => harness.db.expense.filter((e) => e.recurring_expense_id === id)
  .map((e) => { const d = new Date(e.date); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; })
  .sort();

describe('recurring expense resume and start edits', () => {
  it('resuming skips the paused months and charges the next one', async () => {
    on('2026-02-20');
    const { body: rec } = await send('POST', '', { name: 'Storage', amount: 100, frequency: 'monthly', start_date: '2026-01-15' });
    expect(entries(rec.id)).toEqual(['2026-01-15', '2026-02-15']);
    on('2026-03-05');
    expect((await send('PUT', `/${rec.id}`, { active: false })).status).toBe(200);
    on('2026-07-20');
    expect((await send('PUT', `/${rec.id}`, { active: true })).status).toBe(200);
    expect(entries(rec.id)).toEqual(['2026-01-15', '2026-02-15']);
    await send('GET', '');
    expect(entries(rec.id)).toEqual(['2026-01-15', '2026-02-15']);
    on('2026-08-16');
    await send('GET', '');
    expect(entries(rec.id)).toEqual(['2026-01-15', '2026-02-15', '2026-08-15']);
  });

  it('moving the start later in the month does not charge the month again', async () => {
    on('2026-11-25');
    const { body: rec } = await send('POST', '', { name: 'Software', amount: 30, frequency: 'monthly', start_date: '2026-11-15' });
    expect(entries(rec.id)).toEqual(['2026-11-15']);
    expect((await send('PUT', `/${rec.id}`, { start_date: '2026-11-20' })).status).toBe(200);
    expect(entries(rec.id)).toEqual(['2026-11-15']);
    await send('GET', '');
    expect(entries(rec.id)).toEqual(['2026-11-15']);
    on('2026-12-21');
    await send('GET', '');
    expect(entries(rec.id)).toEqual(['2026-11-15', '2026-12-20']);
  });

  it('moving the start earlier still charges next month on the new day', async () => {
    on('2026-11-25');
    const { body: rec } = await send('POST', '', { name: 'Software', amount: 30, frequency: 'monthly', start_date: '2026-11-15' });
    await send('PUT', `/${rec.id}`, { start_date: '2026-11-10' });
    expect(entries(rec.id)).toEqual(['2026-11-15']);
    on('2026-12-11');
    await send('GET', '');
    expect(entries(rec.id)).toEqual(['2026-11-15', '2026-12-10']);
  });

  it('a weekly charge moved to later in the same week is not charged twice', async () => {
    on('2026-11-19'); // Thursday
    const { body: rec } = await send('POST', '', { name: 'Ads', amount: 5, frequency: 'weekly', start_date: '2026-11-16' }); // Monday
    expect(entries(rec.id)).toEqual(['2026-11-16']);
    await send('PUT', `/${rec.id}`, { start_date: '2026-11-18' }); // Wednesday, same week
    expect(entries(rec.id)).toEqual(['2026-11-16']);
    on('2026-11-26');
    await send('GET', '');
    expect(entries(rec.id)).toEqual(['2026-11-16', '2026-11-25']);
  });
});
