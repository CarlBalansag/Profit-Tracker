// Which tax year each sale's money and cost belong to, under each accounting
// method, and the year's Schedule C profit that follows. Read-only: nothing
// here changes the books, which count sales on the sale date.
//
// The dates that decide it:
//   sale      the sale date
//   payment   the day the payout arrived (cash method: 26 CFR 1.446-1(c)(1)(i))
//   delivery  the day the goods reached the buyer. Merchandise cost is
//             recovered then or when it was bought, whichever is later
//             (26 CFR 1.471-1(b)(4)(i)), and never on the payment date.
//
// A missing date is never made up. When the records still pin it to one year
// (sold in March, marked delivered in May), that year is used; otherwise the
// sale is "uncertain", left out of the total and reported on its own.
const { Decimal, decimal, isRealizedSale } = require('./decimalFinance');
const { computeBooks, finishProfit, batchFactsForForecast, unitsOut, isCancelledPurchase } = require('./scheduleCBooks');
const { payoutStatus } = require('./payoutStatus');
const { resolveSaleWorkflow, legacyWorkflowStatus } = require('./statusTransitions');

const ZERO = new Decimal(0);
const money = (d) => decimal(d).toDecimalPlaces(2).toFixed(2);
const utcDay = (value) => new Date(value).toISOString().slice(0, 10);
const yearOfDay = (day) => Number(day.slice(0, 4));

const METHODS = [
  { key: 'sale_date', income: 'sale', cost: 'sale', fees: 'sale' },
  { key: 'accrual_delivery', income: 'delivery', cost: 'delivery', fees: 'sale' },
  { key: 'cash_delivery', income: 'payment', cost: 'delivery', fees: 'payment' },
  { key: 'cash_with_payment', income: 'payment', cost: 'payment', fees: 'payment' },
];

const NOT_DELIVERED = new Set(['AWAITING_SHIPMENT', 'AWAITING_HANDOFF', 'OUTBOUND']);
// A sale from before the status steps has only its old status.
const stepOf = (sale) => sale.workflow_status || legacyWorkflowStatus(sale.status, resolveSaleWorkflow(sale.workflow_type));
const isDelivered = (step) => Boolean(step) && !NOT_DELIVERED.has(step);
// Being paid doesn't prove the item arrived: a marketplace can pay while it is
// still on its way. A cash-out only pays for what it has received.
const provesDelivery = (step, cashout) => isDelivered(step) && (cashout || step !== 'PAID');
// A paid sale this many days old by December 31 has long arrived, so its
// delivery is in the year it sold even with nothing else recorded.
const LONGEST_TRANSIT_DAYS = 60;
const arrivedInSaleYear = (saleDay) => (Date.parse(`${saleDay.slice(0, 4)}-12-31`) - Date.parse(saleDay)) / 86400000 >= LONGEST_TRANSIT_DAYS;

const known = (year) => ({ state: 'known', year });
const NOT_YET = { state: 'not_yet', year: null };
const UNCERTAIN = { state: 'uncertain', year: null };

// Something that happened after the sale and by the earliest of `days`.
function between(saleDay, days) {
  const latest = days.filter(Boolean).sort()[0];
  return latest && latest >= saleDay && yearOfDay(latest) === yearOfDay(saleDay) ? known(yearOfDay(saleDay)) : UNCERTAIN;
}

/**
 * Where a sale's payment and delivery fall.
 * moves: its status changes, oldest first: [{ at, from, to }] (loadStatusMoves).
 * time: { today, dayOf } from services/userTime.js.
 */
function placeSale(sale, { moves = [], time }) {
  const saleDay = utcDay(sale.sale_date);
  const step = stepOf(sale);
  const firstDay = (test) => { const move = moves.find((m) => test(m.to)); return move ? time.dayOf(move.at) : null; };
  // The step it is on now began on or before this day.
  const changed = sale.workflow_status_changed_at ? time.dayOf(sale.workflow_status_changed_at) : null;
  const completed = sale.completed_at ? time.dayOf(sale.completed_at) : null;

  let payment;
  if (sale.paid_at) payment = known(yearOfDay(time.dayOf(sale.paid_at)));
  else if (payoutStatus(sale) === 'unpaid') payment = NOT_YET;
  else payment = between(saleDay, [firstDay((to) => to === 'PAID'), step === 'PAID' ? changed : null, completed, time.today]);

  let delivery;
  if (!isDelivered(step)) delivery = NOT_YET;
  else if (sale.delivered_at) delivery = known(yearOfDay(time.dayOf(sale.delivered_at)));
  else {
    const cashout = resolveSaleWorkflow(sale.workflow_type) === 'CASHOUT' || sale.platform?.type === 'Cashout';
    const proves = (to) => provesDelivery(to, cashout);
    const now = proves(step);
    delivery = between(saleDay, [firstDay(proves), ...(now ? [changed, completed, time.today] : [])]);
    if (delivery.state === 'uncertain' && !now && arrivedInSaleYear(saleDay)) delivery = known(yearOfDay(saleDay));
  }

  return { sale: known(yearOfDay(saleDay)), payment, delivery };
}

const later = (place, year) => (place.state === 'known' ? known(Math.max(place.year, year)) : place);

/**
 * The year's profit under every method. refunds: Refund rows on sales, with
 * the sale. movesBySale: Map(sale id -> moves). records: the logs the books use.
 */
function compareMethods({ inventories = [], refunds = [], year, worksheet, bookArgs, movesBySale = new Map(), time }) {
  const { books, raw } = computeBooks({ inventories, year, worksheet, ...bookArgs });
  const refundsBySale = new Map();
  for (const refund of refunds) {
    if (!refund.sale || !isRealizedSale(refund.sale)) continue;
    refundsBySale.set(refund.sale_id, [...(refundsBySale.get(refund.sale_id) || []), refund]);
  }

  const sales = inventories.flatMap((inv) => {
    const batch = batchFactsForForecast(inv);
    // The books take no cost for a cancelled purchase, nor for units sold
    // beyond the ones bought, so neither can move.
    let left = isCancelledPurchase(inv) ? 0 : batch.kept;
    const costed = (units) => { const n = Math.min(left, units); left -= n; return n; };
    return [...batch.sales].sort((a, b) => new Date(a.sale_date) - new Date(b.sale_date)).map((sale) => ({
      places: placeSale(sale, { moves: movesBySale.get(sale.id), time }),
      purchaseYear: batch.purchaseYear,
      gross: decimal(sale.unit_price || 0).times(Number(sale.quantity) || 0),
      cost: batch.unit.times(costed(unitsOut(sale))),
      // Taken out of the payout, so it moves with it. A label paid by card
      // stays on its own date.
      withheld: Decimal.max(0, decimal(sale.commission_fee || 0)).toDecimalPlaces(2)
        .plus(sale.sale_shipping_payment_method ? ZERO : Decimal.max(0, decimal(sale.sale_shipping || 0)).toDecimalPlaces(2)),
      short: decimal(sale.payout_short_amount || 0),
      refunds: (refundsBySale.get(sale.id) || []).map((r) => ({ amount: decimal(r.amount || 0), year: new Date(r.date).getUTCFullYear() })),
    }));
  });

  const placeFor = (row, basis, arrived) => (basis === 'delivery' && arrived && row.places.delivery.state === 'not_yet' ? known(year) : row.places[basis]);
  const totals = (method, { arrived = false } = {}) => {
    const sum = { income: ZERO, cost: ZERO, fees: ZERO, returns: ZERO, short: ZERO };
    const moved = { out: { count: 0, amount: ZERO }, in: { count: 0, amount: ZERO }, uncertain: { count: 0, amount: ZERO } };
    const note = (bucket, row) => { bucket.count += 1; bucket.amount = bucket.amount.plus(row.gross); };
    for (const row of sales) {
      const soldYear = row.places.sale.year;
      const income = placeFor(row, method.income, arrived);
      const cost = later(placeFor(row, method.cost, arrived), row.purchaseYear);
      if (income.year === year) { sum.income = sum.income.plus(row.gross); sum.short = sum.short.plus(row.short); }
      if (cost.year === year) sum.cost = sum.cost.plus(row.cost);
      if (row.places[method.fees].year === year) sum.fees = sum.fees.plus(row.withheld);
      for (const refund of row.refunds) {
        // Money can't go back before it came in: a refund on a sale that isn't
        // income yet came off its payout.
        const at = method.income === 'sale' ? refund.year : later(income, refund.year).year;
        if (at === year) sum.returns = sum.returns.plus(refund.amount);
      }
      if ((income.state === 'uncertain' || cost.state === 'uncertain') && soldYear <= year) note(moved.uncertain, row);
      else if (soldYear === year && income.year !== year) note(moved.out, row);
      else if (soldYear !== year && income.year === year) note(moved.in, row);
    }
    return { sum, moved };
  };

  const base = totals(METHODS[0]).sum;
  // Everything but the sales themselves (untracked stock, reviewed expenses,
  // mileage, equipment, home office) comes from the books, so "sale date" is
  // the books' own line 31 and the others differ only by what moved.
  const result = (sum) => {
    const receipts = raw.gross.plus(sum.income.minus(base.income));
    const returns = raw.returns.plus(sum.returns.minus(base.returns));
    const cogs = raw.cogs.plus(sum.cost.minus(base.cost));
    const done = finishProfit({
      grossIncome: receipts.minus(returns).minus(cogs),
      worksheetExpenses: raw.worksheetExpenses.plus(sum.fees.minus(base.fees)),
      records: bookArgs?.records, year,
    });
    return { receipts: money(receipts), returns: money(returns), cogs: money(cogs), expenses: money(done.expenses.plus(done.homeOffice._total)), profit: money(done.netProfit) };
  };
  const bucket = (b) => ({ count: b.count, amount: money(b.amount) });
  const thisYear = yearOfDay(time.today) === year;
  const onTheWay = sales.filter((row) => row.places.delivery.state === 'not_yet' && row.places.sale.year <= year).length;

  return {
    year,
    current: 'sale_date',
    year_open: thisYear,
    methods: METHODS.map((method) => {
      const { sum, moved } = totals(method);
      return {
        key: method.key,
        ...result(sum),
        moved_out: bucket(moved.out),
        moved_in: bucket(moved.in),
        uncertain: bucket(moved.uncertain),
        short: money(sum.short),
        // What it becomes if everything still on the way arrives this year.
        if_all_arrive: thisYear && onTheWay && method.cost === 'delivery' ? { count: onTheWay, profit: result(totals(method, { arrived: true }).sum).profit } : null,
      };
    }),
    books_profit: books.netProfit,
  };
}

// Sales whose year only the history might settle.
function needsHistory(inventories, time) {
  return inventories.some((inv) => (inv.sales || []).filter(isRealizedSale).some((sale) => {
    const places = placeSale(sale, { time });
    return places.payment.state === 'uncertain' || places.delivery.state === 'uncertain';
  }));
}

/**
 * Status changes from the activity history, oldest first, as
 * { sales: Map(id -> [{ at, from, to }]), purchases: Map(...), since }.
 * since: when the history starts. Before it, a missing entry proves nothing.
 * Undoing a change is an entry of its own, so it is a move back.
 */
async function loadStatusMoves(client, userId) {
  const entries = await client.activityLog.findMany({
    where: { user_id: userId, kind: { in: ['status', 'change'] } },
    select: { kind: true, record_type: true, record_id: true, detail: true, created_at: true },
    orderBy: { created_at: 'asc' },
  });
  const out = { sales: new Map(), purchases: new Map(), since: entries[0]?.created_at ?? null };
  const add = (map, id, at, from, to) => {
    if ((from ?? null) === (to ?? null)) return;
    map.set(id, [...(map.get(id) || []), { at, from: from ?? null, to: to ?? null }]);
  };
  for (const entry of entries) {
    const detail = entry.detail || {};
    if (entry.kind === 'status') {
      add(entry.record_type === 'sale' ? out.sales : out.purchases, entry.record_id, entry.created_at, detail.from, detail.to);
      continue;
    }
    for (const row of detail.rows || []) {
      if (row.op !== 'update') continue;
      const field = row.model === 'sales' ? row.fields?.workflow_status : row.model === 'inventory' ? row.fields?.receiving_status : null;
      if (field) add(row.model === 'sales' ? out.sales : out.purchases, row.id, entry.created_at, field.before, field.after);
    }
  }
  return out;
}

module.exports = { METHODS, compareMethods, placeSale, needsHistory, loadStatusMoves, stepOf, isDelivered };
