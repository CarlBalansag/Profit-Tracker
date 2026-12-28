// How far each goal has got, from the user's own records.
//
// Every goal covers a window of whole days: the current week / month /
// quarter / year for a repeating goal, or start_date..end_date for a one-time
// goal. Days are UTC dates, like the Dashboard's 7 Days / 30 Days / YTD, and
// the sale-side numbers (net profit, revenue, units, ROI) are added up exactly
// the way routes/analytics.js does for the Dashboard, so a goal over the same
// days shows the same figure.
const { chargedIn, chargedWhere } = require('./cardCharge');
const prisma = require('../prisma');
const {
  Decimal, decimal, isRealizedSale, COUNTING_PURCHASE_WHERE, batchCost, effectiveCashbackRate, saleEconomics, heldSaleQuantity,
} = require('./decimalFinance');
const { withExactFields, MAPPINGS } = require('./decimalRead');

const DAY = 24 * 60 * 60 * 1000;
const METRICS = ['netProfit', 'totalRevenue', 'unitsSold', 'cardSpend', 'cashoutPayouts', 'oldStock', 'roi', 'taxSetAside', 'custom'];
const REPEATS = ['week', 'month', 'quarter', 'year'];
const COUNT_METRICS = new Set(['unitsSold', 'oldStock', 'custom']);
const UNIT = (metric) => (metric === 'roi' ? 'percent' : COUNT_METRICS.has(metric) ? 'count' : 'money');
const DEFAULT_STOCK_DAYS = 60;

const dayKey = (date) => new Date(date).toISOString().slice(0, 10);
const utcDay = (key) => new Date(`${key}T00:00:00.000Z`);
const addDays = (date, n) => new Date(date.getTime() + n * DAY);
const num = (value) => (value === null || value === undefined ? null : Number(value));

// The window a goal covers on `today` (a YYYY-MM-DD key): from is the first
// day, toExclusive the day after the last.
function goalWindow(goal, today) {
  const t = utcDay(today);
  const y = t.getUTCFullYear();
  const m = t.getUTCMonth();
  if (goal.repeat === 'week') {
    const from = addDays(t, -((t.getUTCDay() + 6) % 7)); // weeks start on Monday
    return { from, toExclusive: addDays(from, 7) };
  }
  if (goal.repeat === 'month') return { from: new Date(Date.UTC(y, m, 1)), toExclusive: new Date(Date.UTC(y, m + 1, 1)) };
  if (goal.repeat === 'quarter') {
    const q = Math.floor(m / 3) * 3;
    return { from: new Date(Date.UTC(y, q, 1)), toExclusive: new Date(Date.UTC(y, q + 3, 1)) };
  }
  if (goal.repeat === 'year') return { from: new Date(Date.UTC(y, 0, 1)), toExclusive: new Date(Date.UTC(y + 1, 0, 1)) };
  const from = utcDay(dayKey(goal.start_date || goal.created_at || t));
  const last = goal.end_date ? utcDay(dayKey(goal.end_date)) : from;
  return { from, toExclusive: addDays(last < from ? from : last, 1) };
}

const exactInventory = (inv) => {
  const result = withExactFields(inv, MAPPINGS.inventory);
  if (result.payment_method) result.payment_method = withExactFields(result.payment_method, MAPPINGS.paymentMethod);
  return result;
};
const exactSale = (sale) => {
  const result = withExactFields(sale, MAPPINGS.sales);
  if (result.inventory) result.inventory = exactInventory(result.inventory);
  return result;
};

// Realized sales dated in the window, by sale date (or paid date for payouts).
async function salesIn(db, userId, from, toExclusive, { byPaidDate = false, cashoutOnly = false } = {}) {
  const dateField = byPaidDate ? 'paid_at' : 'sale_date';
  const where = { inventory: { user_id: userId }, [dateField]: { gte: from, lt: toExclusive } };
  if (cashoutOnly) where.platform = { type: 'Cashout' };
  const rows = await db.sales.findMany({
    where,
    include: { inventory: { include: { payment_method: true, vendor: true } }, platform: true },
  });
  return rows.map(exactSale).filter(isRealizedSale);
}

// salesIn for one request: goals over the same days (this month's profit and
// this month's revenue) read those sales once. The rows are only read, never
// changed, so sharing them is safe.
function sharedSales(db, userId) {
  const reads = new Map();
  return (from, toExclusive, options = {}) => {
    const key = JSON.stringify([from, toExclusive, Boolean(options.byPaidDate), Boolean(options.cashoutOnly)]);
    if (!reads.has(key)) reads.set(key, salesIn(db, userId, from, toExclusive, options));
    return reads.get(key);
  };
}

// The current value of one goal over [from, toExclusive), as a Decimal.
async function measure(db, userId, goal, from, toExclusive, loadSales = sharedSales(db, userId)) {
  const zero = new Decimal(0);
  switch (goal.metric) {
    case 'netProfit':
    case 'totalRevenue':
    case 'unitsSold':
    case 'roi': {
      const sales = await loadSales(from, toExclusive);
      let revenue = zero; let cost = zero; let cashback = zero; let units = 0;
      for (const sale of sales) {
        const e = saleEconomics(sale.inventory, sale, effectiveCashbackRate(sale.inventory));
        revenue = revenue.plus(e.revenue); cost = cost.plus(e.cost); cashback = cashback.plus(e.cashback);
        units += heldSaleQuantity(sale);
      }
      const profit = revenue.minus(cost).plus(cashback);
      if (goal.metric === 'netProfit') return profit;
      if (goal.metric === 'totalRevenue') return revenue;
      if (goal.metric === 'unitsSold') return new Decimal(units);
      return cost.greaterThan(0) ? profit.div(cost).times(100) : zero;
    }
    case 'cashoutPayouts': {
      const sales = await loadSales(from, toExclusive, { byPaidDate: true, cashoutOnly: true });
      return sales.reduce((sum, sale) => sum.plus(saleEconomics(sale.inventory, sale, 0).revenue), zero);
    }
    case 'oldStock': {
      // Units sold in the window that had been on hand at least stock_days.
      const days = goal.stock_days || DEFAULT_STOCK_DAYS;
      const sales = await loadSales(from, toExclusive);
      return new Decimal(sales.reduce((n, sale) => {
        const bought = sale.inventory?.purchase_date ? new Date(sale.inventory.purchase_date) : null;
        const held = bought ? (new Date(sale.sale_date) - bought) / DAY : 0;
        return held >= days ? n + heldSaleQuantity(sale) : n;
      }, 0));
    }
    case 'cardSpend': {
      if (!goal.payment_method_id) return zero;
      // Purchases charged to the card, refunds taken off (as on every other screen).
      const purchases = await db.inventory.findMany({
        where: { user_id: userId, payment_method_id: goal.payment_method_id, ...COUNTING_PURCHASE_WHERE, ...chargedWhere({ gte: from, lt: toExclusive }) },
      });
      let total = purchases.filter((inv) => chargedIn(inv, from, toExclusive)).map(exactInventory).reduce((sum, inv) => sum.plus(batchCost(inv)), zero);
      if (goal.include_expenses) {
        const expenses = await db.expense.findMany({
          where: { user_id: userId, payment_method_id: goal.payment_method_id, date: { gte: from, lt: toExclusive } },
        });
        total = expenses.map((e) => withExactFields(e, MAPPINGS.expense))
          .reduce((sum, e) => sum.plus(decimal(e.amount || 0)), total);
      }
      return total;
    }
    case 'taxSetAside': {
      const entries = await db.taxReserveEntry.findMany({
        where: { user_id: userId, date: { gte: from, lt: toExclusive } },
      });
      return entries.reduce((sum, e) => (e.kind === 'released' ? sum.minus(decimal(e.amount)) : sum.plus(decimal(e.amount))), zero);
    }
    case 'custom':
      return decimal(goal.manual_progress || 0);
    default:
      return zero;
  }
}

// Where a goal stands, from its numbers. Pace is how much of the window has
// gone by, today included, so on the last day it is 100%.
function standing({ metric, current, target, daysTotal, daysLeft, started }) {
  if (!target || target <= 0) return 'no_target';
  if (!started) return 'upcoming';
  const ended = daysLeft === 0;
  const pct = (current / target) * 100;
  if (metric === 'roi') {
    // A floor to hold, not a total to build: judged on where it is now.
    if (ended) return current >= target ? 'done' : 'missed';
    return pct >= 100 ? 'ahead' : pct >= 90 ? 'behind' : 'risk';
  }
  if (pct >= 100) return 'done';
  if (ended) return 'missed';
  const pace = ((daysTotal - daysLeft + 1) / daysTotal) * 100;
  if (pct >= pace + 5) return 'ahead';
  if (pct >= pace - 8) return 'on';
  if (daysLeft <= 21 && pct < pace - 15) return 'risk';
  return 'behind';
}

const round = (value, places) => Math.round(value * 10 ** places) / 10 ** places;

// One goal as the API sends it: its stored fields as plain numbers, plus
// `progress` for the current window.
async function withProgress(goal, userId, today, db = prisma, loadSales = undefined) {
  const { from, toExclusive } = goalWindow(goal, today);
  const t = utcDay(today);
  const daysTotal = Math.max(1, Math.round((toExclusive - from) / DAY));
  const started = t >= from;
  const daysLeft = !started ? daysTotal : Math.max(0, Math.round((toExclusive - t) / DAY));
  const places = UNIT(goal.metric) === 'count' && goal.metric !== 'custom' ? 0 : 2;
  const current = started ? round((await measure(db, userId, goal, from, toExclusive, loadSales)).toNumber(), places) : 0;
  const target = num(goal.target);
  const remaining = target ? Math.max(0, round(target - current, 2)) : null;
  return {
    id: goal.id,
    metric: goal.metric,
    name: goal.name,
    target,
    repeat: goal.repeat,
    start_date: goal.start_date ? dayKey(goal.start_date) : null,
    end_date: goal.end_date ? dayKey(goal.end_date) : null,
    payment_method_id: goal.payment_method_id,
    payment_method_name: goal.payment_method?.name ?? null,
    include_expenses: goal.include_expenses,
    reward: goal.reward,
    reward_value: num(goal.reward_value),
    stock_days: goal.stock_days,
    manual_progress: num(goal.manual_progress),
    active: goal.active,
    created_at: goal.created_at,
    progress: {
      unit: UNIT(goal.metric),
      from: dayKey(from),
      to: dayKey(addDays(toExclusive, -1)),
      current,
      remaining,
      pct: target ? round((current / target) * 100, 1) : null,
      pace_pct: started ? round(((daysTotal - daysLeft + (daysLeft > 0 ? 1 : 0)) / daysTotal) * 100, 1) : 0,
      days_total: daysTotal,
      days_left: daysLeft,
      per_day: target && daysLeft > 0 && goal.metric !== 'roi' ? round(remaining / daysLeft, 2) : null,
      status: standing({ metric: goal.metric, current, target, daysTotal, daysLeft, started }),
    },
  };
}

async function goalsWithProgress(goals, userId, today, db = prisma) {
  const loadSales = sharedSales(db, userId);
  return Promise.all(goals.map((goal) => withProgress(goal, userId, today, db, loadSales)));
}

module.exports = { METRICS, REPEATS, COUNT_METRICS, UNIT, goalWindow, standing, withProgress, goalsWithProgress, measure, salesIn };
