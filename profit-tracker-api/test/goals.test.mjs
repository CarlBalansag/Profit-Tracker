import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';

const require = createRequire(import.meta.url);
const harness = require('../../qa/harness.cjs');
const { goalsWithProgress, goalWindow, standing, withProgress } = require('../services/goalProgress');
let server;
let baseUrl;

beforeAll(async () => {
  server = harness.app().listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});
beforeEach(() => harness.reset());
afterAll(() => server.close());

const request = async (method, path, body) => {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
};
const card = harness.ids.card;
const today = new Date().toISOString().slice(0, 10);

describe('goal validation', () => {
  it('refuses goals that are missing what they need, and writes nothing', async () => {
    const results = await Promise.all([
      request('POST', '/api/goals', { metric: 'netProfit', repeat: 'month' }), // no target
      request('POST', '/api/goals', { metric: 'netProfit', target: -1, repeat: 'month' }),
      request('POST', '/api/goals', { metric: 'margin', target: 10, repeat: 'month' }),
      request('POST', '/api/goals', { metric: 'netProfit', target: 500 }), // no end date, no repeat
      request('POST', '/api/goals', { metric: 'netProfit', target: 500, start_date: '2026-12-10', end_date: '2026-12-01' }),
      request('POST', '/api/goals', { metric: 'cardSpend', target: 3000, end_date: '2026-12-31' }), // no card
      request('POST', '/api/goals', { metric: 'unitsSold', target: 2.5, repeat: 'week' }),
      request('POST', '/api/goals', { metric: 'netProfit', target: 500, repeat: 'fortnight' }),
      request('POST', '/api/goals', { metric: 'netProfit', target: 500, end_date: '2026-02-30' }),
    ]);
    for (const result of results) expect(result.status).toBe(400);
    expect(harness.db.goal).toHaveLength(0);
  });

  it('will not use another user\'s card for a card bonus', async () => {
    const foreignCard = randomUUID();
    harness.db.paymentMethod.push({ id: foreignCard, user_id: harness.ids.other, name: 'Not yours', type: 'Credit', default_cashback_rate: 0, category_rates: '[]' });
    const result = await request('POST', '/api/goals', { metric: 'cardSpend', target: 3000, payment_method_id: foreignCard, end_date: '2026-12-31' });
    expect(result.status).toBe(400);
    expect(harness.db.goal).toHaveLength(0);
  });

  it('keeps the fields an edit leaves out, and only edits your own goals', async () => {
    const created = await request('POST', `/api/goals?today=${today}`, {
      metric: 'cardSpend', name: 'Ink bonus', target: '3000', payment_method_id: card,
      start_date: '2026-10-01', end_date: '2027-01-01', reward: '90,000 points', reward_value: 1125,
    });
    expect(created.status).toBe(200);
    const edited = await request('PUT', `/api/goals/${created.body.id}`, { target: 4000 });
    expect(edited.status).toBe(200);
    expect(edited.body).toMatchObject({
      metric: 'cardSpend', name: 'Ink bonus', target: 4000, payment_method_id: card, payment_method_name: 'QA Credit Card',
      start_date: '2026-10-01', end_date: '2027-01-01', reward: '90,000 points', reward_value: 1125, repeat: null,
    });

    harness.db.goal[0].user_id = harness.ids.other;
    expect((await request('PUT', `/api/goals/${created.body.id}`, { target: 1 })).status).toBe(404);
    expect((await request('DELETE', `/api/goals/${created.body.id}`)).status).toBe(404);
    expect((await request('GET', '/api/goals')).body).toEqual([]);
  });

  it('clears fields that do not belong to the goal type', async () => {
    const created = await request('POST', '/api/goals', {
      metric: 'netProfit', target: 500, repeat: 'month', payment_method_id: card, include_expenses: true, stock_days: 30, manual_progress: 9,
    });
    expect(created.status).toBe(200);
    expect(created.body).toMatchObject({ payment_method_id: null, include_expenses: false, stock_days: null, manual_progress: null, start_date: null, end_date: null });
  });
});

describe('goal progress', () => {
  it('counts net profit, revenue and units exactly like the Dashboard over the same days', async () => {
    const goals = {};
    for (const metric of ['netProfit', 'totalRevenue', 'unitsSold']) {
      goals[metric] = (await request('POST', `/api/goals?today=${today}`, { metric, target: 1, repeat: 'year' })).body;
    }
    // The Dashboard's YTD is this calendar year up to today, the same days as a yearly goal.
    const dashboard = (await request('GET', '/api/analytics/dashboard?date=YTD')).body.stats;
    expect(goals.netProfit.progress.current).toBe(dashboard.profit);
    expect(goals.totalRevenue.progress.current).toBe(dashboard.totalRevenue);
    expect(goals.unitsSold.progress.current).toBe(dashboard.unitsSold);
  });

  it('adds up a card\'s purchases in the bonus window, and its expenses when asked', async () => {
    const window = { metric: 'cardSpend', target: 3000, payment_method_id: card, start_date: '2026-08-01', end_date: '2026-10-31' };
    const purchasesOnly = (await request('POST', '/api/goals?today=2026-09-15', window)).body;
    const dashboard = (await request('GET', '/api/analytics/dashboard?date=All%20Time')).body;
    const cardSpend = dashboard.topCards.find((c) => c.name === 'QA Credit Card').amount;
    expect(purchasesOnly.progress.current).toBe(cardSpend);

    harness.db.expense.push({ id: randomUUID(), user_id: harness.ids.user, name: 'Shipping labels', amount: 40, date: new Date('2026-09-10T12:00:00Z'), payment_method_id: card, category: 'Shipping' });
    harness.db.expense.push({ id: randomUUID(), user_id: harness.ids.user, name: 'Too late', amount: 99, date: new Date('2026-11-10T12:00:00Z'), payment_method_id: card, category: 'Shipping' });
    const withExpenses = (await request('POST', '/api/goals?today=2026-09-15', { ...window, include_expenses: true })).body;
    expect(withExpenses.progress.current).toBe(cardSpend + 40);

    // A window that holds none of the card's purchases counts nothing.
    const later = (await request('POST', '/api/goals?today=2026-11-15', { ...window, start_date: '2026-11-01', end_date: '2026-12-31' })).body;
    expect(later.progress.current).toBe(0);
  });

  it('counts tax set aside, less what was released, inside the window only', async () => {
    const entry = (kind, amount, date) => ({ id: randomUUID(), user_id: harness.ids.user, year: 2026, kind, amount, date: new Date(`${date}T12:00:00Z`) });
    harness.db.taxReserveEntry.push(entry('set_aside', 1000, '2026-10-05'), entry('set_aside', 600, '2026-11-02'), entry('released', 150, '2026-11-20'), entry('set_aside', 999, '2026-09-30'));
    const goal = (await request('POST', '/api/goals?today=2026-11-29', { metric: 'taxSetAside', target: 4000, start_date: '2026-10-01', end_date: '2027-01-15' })).body;
    expect(goal.progress.current).toBe(1450);
    expect(goal.progress.remaining).toBe(2550);
  });

  it('counts only units that had been on hand long enough for an old-stock goal', async () => {
    // The fixture sale is 2 days after its purchase.
    const twoDays = (await request('POST', '/api/goals?today=2026-09-30', { metric: 'oldStock', target: 5, stock_days: 2, start_date: '2026-09-01', end_date: '2026-09-30' })).body;
    const sixty = (await request('POST', '/api/goals?today=2026-09-30', { metric: 'oldStock', target: 5, start_date: '2026-09-01', end_date: '2026-09-30' })).body;
    expect(twoDays.progress.current).toBe(2);
    expect(sixty).toMatchObject({ stock_days: 60, progress: { current: 0 } });
  });

  it('counts cashout payouts by the day they were paid', async () => {
    const cashout = randomUUID();
    harness.db.platform.push({ id: cashout, user_id: harness.ids.user, name: 'QA Cashout', type: 'Cashout', fee_pct: 0 });
    Object.assign(harness.db.sales[0], { platform_id: cashout, paid_at: new Date('2026-10-02T12:00:00Z') });
    const october = (await request('POST', '/api/goals?today=2026-10-20', { metric: 'cashoutPayouts', target: 3000, repeat: 'month' })).body;
    const september = (await request('POST', '/api/goals?today=2026-09-20', { metric: 'cashoutPayouts', target: 3000, repeat: 'month' })).body;
    expect(october.progress.current).toBe(150 * 2 - 15 - 12);
    expect(september.progress.current).toBe(0);
  });

  it('previews a goal\'s progress without saving it', async () => {
    const preview = await request('POST', '/api/goals/preview?today=2026-09-15', {
      metric: 'cardSpend', target: 3000, payment_method_id: card, start_date: '2026-08-01', end_date: '2026-10-31',
    });
    expect(preview.status).toBe(200);
    expect(preview.body).toMatchObject({ id: null, payment_method_name: 'QA Credit Card', progress: { days_left: 47 } });
    expect(preview.body.progress.current).toBeGreaterThan(0);
    expect(harness.db.goal).toHaveLength(0);
    expect((await request('POST', '/api/goals/preview', { metric: 'cardSpend', target: 3000, end_date: '2026-10-31' })).status).toBe(400);
  });

  it('uses the number a custom goal is given', async () => {
    const goal = (await request('POST', '/api/goals?today=2026-11-29', { metric: 'custom', name: 'Listings', target: 50, manual_progress: 20, repeat: 'month' })).body;
    expect(goal.progress).toMatchObject({ current: 20, remaining: 30, pct: 40, from: '2026-11-01', to: '2026-11-30', days_left: 2, per_day: 15 });
    const moved = (await request('PUT', `/api/goals/${goal.id}?today=2026-11-29`, { manual_progress: 50 })).body;
    expect(moved.progress).toMatchObject({ current: 50, status: 'done' });
  });
});

describe('goals over the same days', () => {
  it('read the sales once and get the same numbers as on their own', async () => {
    const inventory = { qty_purchased: 2, unit_purchase_cost: 40, cashback_rate: 5, cashback_earned: 4, purchase_date: new Date('2026-09-01') };
    const sales = [
      { sale_date: new Date('2026-12-03'), quantity: 1, unit_price: 70.1, commission_fee: 3.33, inventory },
      { sale_date: new Date('2026-12-04'), quantity: 1, unit_price: 65, workflow_status: 'CANCELLED', inventory },
    ];
    let reads = 0;
    const db = { sales: { findMany: async () => { reads += 1; return sales; } } };
    const goals = ['netProfit', 'totalRevenue', 'unitsSold', 'roi', 'oldStock'].map((metric) => ({ id: metric, metric, target: 100, repeat: 'month' }));

    const together = await goalsWithProgress(goals, 'me', '2026-12-10', db);
    expect(reads).toBe(1);
    expect(together.map((g) => g.progress.current)).toEqual([28.77, 66.77, 1, 71.93, 1]);

    const alone = await Promise.all(goals.map((g) => withProgress(g, 'me', '2026-12-10', db)));
    expect(together).toEqual(alone);

    reads = 0;
    await goalsWithProgress([goals[0], { ...goals[1], repeat: 'year' }, { ...goals[1], metric: 'cashoutPayouts' }], 'me', '2026-12-10', db);
    expect(reads).toBe(3); // other days, or other sales: never shared
  });

  it('keeps no sales between users or between requests', async () => {
    const inventory = { qty_purchased: 9, unit_purchase_cost: 1, purchase_date: new Date('2026-12-01') };
    const price = { me: 10, them: 20 };
    const db = { sales: { findMany: async ({ where }) => [{ sale_date: new Date('2026-12-03'), quantity: 1, unit_price: price[where.inventory.user_id], commission_fee: 0, inventory }] } };
    const goals = [{ id: 'g', metric: 'totalRevenue', target: 100, repeat: 'month' }];
    const current = async (user) => (await goalsWithProgress(goals, user, '2026-12-10', db))[0].progress.current;

    expect([await current('me'), await current('them')]).toEqual([10, 20]);
    price.me = 15;
    expect(await current('me')).toBe(15);
  });
});

describe('goal windows and status', () => {
  const window = (goal, day) => {
    const { from, toExclusive } = goalWindow(goal, day);
    return [from.toISOString().slice(0, 10), new Date(toExclusive - 86400000).toISOString().slice(0, 10)];
  };

  it('starts weeks on Monday and fits months, quarters and years', () => {
    expect(window({ repeat: 'week' }, '2026-11-29')).toEqual(['2026-11-23', '2026-11-29']); // a Sunday
    expect(window({ repeat: 'week' }, '2026-11-30')).toEqual(['2026-11-30', '2026-12-06']); // a Monday
    expect(window({ repeat: 'month' }, '2026-02-10')).toEqual(['2026-02-01', '2026-02-28']);
    expect(window({ repeat: 'quarter' }, '2026-11-29')).toEqual(['2026-10-01', '2026-12-31']);
    expect(window({ repeat: 'year' }, '2026-11-29')).toEqual(['2026-01-01', '2026-12-31']);
    expect(window({ start_date: new Date('2026-10-01T00:00:00Z'), end_date: new Date('2027-01-01T00:00:00Z') }, '2026-11-29')).toEqual(['2026-10-01', '2027-01-01']);
  });

  it('calls a goal done, ahead, on pace, behind, at risk or missed', () => {
    const at = (current, daysLeft, extra = {}) => standing({ metric: 'netProfit', current, target: 100, daysTotal: 30, daysLeft, started: true, ...extra });
    expect(at(100, 10)).toBe('done');
    expect(at(80, 15)).toBe('ahead'); // 16 of 30 days gone = 53%
    expect(at(52, 15)).toBe('on');
    expect(at(40, 45, { daysTotal: 90 })).toBe('behind'); // 51% of the time gone, plenty left
    expect(at(30, 15)).toBe('risk'); // 53% gone, 30% done, 15 days left
    expect(at(30, 10)).toBe('risk'); // 21 days gone = 70%, 30% done, 10 days left
    expect(at(90, 0)).toBe('missed');
    expect(at(0, 30, { started: false })).toBe('upcoming');
    expect(at(0, 30, { target: 0 })).toBe('no_target');
    // A floor (ROI) is judged on where it is now.
    expect(standing({ metric: 'roi', current: 16, target: 15, daysTotal: 90, daysLeft: 30, started: true })).toBe('ahead');
    expect(standing({ metric: 'roi', current: 13.8, target: 15, daysTotal: 90, daysLeft: 30, started: true })).toBe('behind');
    expect(standing({ metric: 'roi', current: 10, target: 15, daysTotal: 90, daysLeft: 0, started: true })).toBe('missed');
  });
});
