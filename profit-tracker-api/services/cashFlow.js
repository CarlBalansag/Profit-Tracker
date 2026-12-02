// Everything the Cash Flow page shows, worked out in one place:
//   - owed:      unpaid and short-paid sales, grouped by who owes the money,
//                with how long each has waited and whether it is late
//   - cards:     an estimated bill and balance per credit card, from the
//                purchases, expenses and shipping labels charged to it, less
//                store refunds credited back to it
//   - coverage:  for each upcoming card due date, the payouts expected to
//                land before it, and whether they cover the bills so far
//   - monthly:   money in vs money out per month (payouts and store refunds
//                in; purchases, business expenses and buyer refunds out)
//   - tiedUp:    weekly cost of unsold stock plus sold-but-unpaid sales,
//                split into still on the way vs delivered, waiting for payout
//   - map:       where the money put in sits right now
//
// Card bills are estimates: the app records what was charged to a card, not
// the payments made to it, so a bill is "what was charged in that statement
// cycle, less store refunds" (see cardBalances). Cashback is left out of cash in, because the card pays it out on
// its own schedule.
const { Decimal, decimal, isRealizedSale, countsAsPurchase, grossBatchCost, batchCost, keptQuantity, heldSaleQuantity, allocatedCost, saleEconomics, expectedPayout } = require('./decimalFinance');
const { payoutStatus } = require('./payoutStatus');
const { withExactFields, MAPPINGS } = require('./decimalRead');
const { ACCOUNT_SELECT, ownAccount } = require('./storeAccounts');

const DAY = 24 * 60 * 60 * 1000;
const DEFAULT_PAYOUT_DAYS = 14;
const DUE_SOON_DAYS = 3;
const MONTHS = 12;
const WEEKS = 16;

const zero = () => new Decimal(0);
const money = (d) => decimal(d || 0).toDecimalPlaces(2).toNumber();
const utcDay = (date) => {
  const d = new Date(date);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
};
const isoDay = (date) => utcDay(date).toISOString().slice(0, 10);
const monthKey = (date) => new Date(date).toISOString().slice(0, 7);
const daysBetween = (a, b) => Math.floor((utcDay(b) - utcDay(a)) / DAY);
const addDays = (date, n) => new Date(utcDay(date).getTime() + n * DAY);

// A day-of-month clamped to the month's length, so a 31 on a 30-day month
// lands on the 30th instead of rolling into the next month.
function dayInMonth(year, month, day) {
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month, Math.min(day, last)));
}

// The most recent date on or before `today` that falls on `day` of a month.
function lastOccurrence(day, today) {
  const t = utcDay(today);
  const thisMonth = dayInMonth(t.getUTCFullYear(), t.getUTCMonth(), day);
  return thisMonth <= t ? thisMonth : dayInMonth(t.getUTCFullYear(), t.getUTCMonth() - 1, day);
}
// The first date strictly after `after` that falls on `day` of a month.
function nextOccurrenceAfter(day, after) {
  const a = utcDay(after);
  const thisMonth = dayInMonth(a.getUTCFullYear(), a.getUTCMonth(), day);
  return thisMonth > a ? thisMonth : dayInMonth(a.getUTCFullYear(), a.getUTCMonth() + 1, day);
}
const monthBefore = (date, day) => dayInMonth(date.getUTCFullYear(), date.getUTCMonth() - 1, day);

// The statement that closed on `lastClose` and the cycle open since, from a
// card's dated entries ({ day, charge } or { day, credit }, as Decimals).
// Payments aren't recorded, so every statement counts as paid in full once its
// due date passes (at once on a card with no due day). A store refund is a
// credit on its own date, inside the same (close, next close] window as charges:
//   - while the last statement is still unpaid (up to and on its due date) it
//     pays that statement down first, as card issuers do;
//   - anything left comes off the cycle it arrived in;
//   - if that takes a cycle below zero, its bill is $0 and the rest carries into
//     the following cycles until charges use it up.
// So a bill is never negative, and no refund is dropped or counted twice.
// `sinceClose` is below zero when the card owes the user.
function cardBalances(entries, { closeDay, dueDay, lastClose, prevClose, today }) {
  const cycles = new Map([[prevClose.getTime(), []], [lastClose.getTime(), []]]);
  const current = [];
  entries.forEach((entry) => {
    if (entry.day > today) return;
    if (entry.day > lastClose) { current.push(entry); return; }
    // The cycle an entry belongs to is named by its close: the first one on or
    // after the entry's day. Without a close day cycles are calendar months.
    const close = nextOccurrenceAfter(closeDay || 31, addDays(entry.day, -1)).getTime();
    if (!cycles.has(close)) cycles.set(close, []);
    cycles.get(close).push(entry);
  });

  let statement = { close: null, amount: zero(), credit: zero() };
  // What one cycle's entries do to the statement before it and to the cycle.
  const apply = (cycle, followsStatement) => {
    const owed = followsStatement ? statement.amount : zero();
    const due = dueDay && statement.close ? nextOccurrenceAfter(dueDay, statement.close) : null;
    let charges = zero();
    let credits = zero();
    let creditsByDue = zero();
    cycle.forEach(({ day, charge, credit }) => {
      if (charge) charges = charges.plus(charge);
      if (!credit) return;
      credits = credits.plus(credit);
      if (due && day <= due) creditsByDue = creditsByDue.plus(credit);
    });
    const paidDown = Decimal.min(owed, creditsByDue);
    return { owed: owed.minus(paidDown), net: charges.minus(credits.minus(paidDown)).minus(statement.credit) };
  };
  Array.from(cycles.keys()).sort((a, b) => a - b).forEach((time) => {
    const close = new Date(time);
    // Cycles with nothing in them aren't listed; the statement before a gap has
    // been paid by now, and only a leftover credit carries over it.
    const follows = Boolean(statement.close) && monthBefore(close, closeDay || 31).getTime() === statement.close.getTime();
    const { net } = apply(cycles.get(time), follows);
    statement = { close, amount: Decimal.max(0, net), credit: Decimal.max(0, net.negated()) };
  });
  const { owed, net } = apply(current, true);
  return { statement: owed, sinceClose: net };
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

// When the money from a paid sale actually arrived. Older sales marked paid by
// hand have no paid_at, so fall back to the payout date, then the sale date.
const paidDateOf = (sale) => sale.paid_at || sale.payout_date || sale.completed_at || sale.sale_date;

// What the buyer/platform paid you for a sale, before any later buyer refund
// (refunds go out as their own line on the day they happened). Without a
// recorded amount it is the expected payout (a label paid by card never came
// out of it) with buyer refunds added back.
function payoutAmountOf(sale) {
  if (sale.paid_amount !== null && sale.paid_amount !== undefined) return decimal(sale.paid_amount);
  const beforeRefunds = expectedPayout(sale).plus(decimal(sale.refunded_amount || 0));
  const short = decimal(sale.payout_short_amount || 0);
  return beforeRefunds.minus(short);
}

// A sale counts as owed once the buyer or cash-out provider has it and has
// taken it in: scanned in, authenticated, handed over, or waiting for
// payment. Before that it is still on the way: waiting to ship, outbound,
// delivered but not scanned in yet, or at the authenticator. Each step's
// label is what the Cash Flow page shows for an item on the way.
const ON_THE_WAY_STEPS = {
  AWAITING_SHIPMENT: 'Waiting to ship',
  AWAITING_HANDOFF: 'Waiting for handoff',
  OUTBOUND: 'Outbound',
  DELIVERED_TO_PROVIDER: 'Not scanned in yet',
  DELIVERED_TO_AUTHENTICATOR: 'At authenticator',
  AUTHENTICATING: 'Authenticating',
};
const LEGACY_ON_THE_WAY_STEPS = { SOLD: 'Waiting to ship', SHIPPED_OUT: 'Outbound' };
// The on-the-way label for a sale, or null when it counts as owed. A sale
// already part-paid has been taken in.
const onTheWayStep = (sale, status = payoutStatus(sale)) => {
  if (status === 'partial') return null;
  if (sale.workflow_status) return ON_THE_WAY_STEPS[sale.workflow_status] || null;
  if (sale.delivered_at) return null;
  return LEGACY_ON_THE_WAY_STEPS[String(sale.status || '').toUpperCase()] || null;
};
// Best guess at when a sale became owed, for the weekly history: the last
// status change, else the delivery date, else the sale date.
const owedSinceOf = (sale) => sale.workflow_status_changed_at || sale.delivered_at || sale.sale_date;

const ownerKeyOf = (sale) => sale.buyer_id ? `buyer:${sale.buyer_id}` : sale.platform_id ? `platform:${sale.platform_id}` : 'direct';
const ownerNameOf = (sale) => sale.buyer?.name || sale.platform?.name || 'Direct';

async function computeCashFlow(prisma, userId, now = new Date()) {
  const today = utcDay(now);

  const [rawInventories, rawSales, rawExpenses, refunds, cards] = await Promise.all([
    prisma.inventory.findMany({ where: { user_id: userId }, include: { payment_method: true } }),
    prisma.sales.findMany({
      where: { inventory: { user_id: userId } },
      include: { inventory: { include: { payment_method: true, account: ACCOUNT_SELECT } }, platform: true, buyer: true },
    }),
    prisma.expense.findMany({ where: { user_id: userId } }),
    prisma.refund.findMany({ where: { user_id: userId } }),
    prisma.paymentMethod.findMany({ where: { user_id: userId, type: 'Credit' } }),
  ]);
  // A cancel you weren't charged for counts nowhere (decimalFinance.countsAsPurchase).
  const inventories = rawInventories.filter(countsAsPurchase).map(exactInventory);
  const sales = rawSales.map(exactSale);
  const expenses = rawExpenses.map((e) => withExactFields(e, MAPPINGS.expense));

  // `revenue` here is what the sale should pay out (expectedPayout): a label
  // paid by card is not owed by the buyer or platform.
  const realized = sales.filter(isRealizedSale).map((sale) => ({ sale, revenue: expectedPayout(sale), status: payoutStatus(sale) }));

  // ── Payout speed per buyer/platform, from sales that have been paid ──────
  const paidDays = new Map();
  realized.forEach(({ sale, status }) => {
    if (status === 'unpaid' || !sale.paid_at) return;
    const days = daysBetween(sale.sale_date, sale.paid_at);
    if (days < 0) return;
    const key = ownerKeyOf(sale);
    const p = paidDays.get(key) || { total: 0, count: 0, short: 0 };
    p.total += days; p.count += 1;
    if (status === 'partial') p.short += 1;
    paidDays.set(key, p);
  });
  const expectedDaysFor = (sale) => {
    if (sale.buyer?.avg_days_to_payout) return { days: sale.buyer.avg_days_to_payout, basis: 'buyer setting' };
    const p = paidDays.get(ownerKeyOf(sale));
    if (p && p.count > 0) return { days: Math.round(p.total / p.count), basis: `average of ${p.count} paid` };
    return { days: DEFAULT_PAYOUT_DAYS, basis: 'default' };
  };

  // ── Owed to you, and sold items still on the way ──────────────────────
  // Two lists grouped by who will pay: `owed` (taken in, waiting for the
  // payout, with late/due-soon/on-time) and `onTheWay` (not taken in yet,
  // with the step it's at). Items sold together are one row.
  const owedGroups = new Map();
  const wayGroups = new Map();
  const expectedPayouts = [];
  realized.forEach(({ sale, revenue, status }) => {
    if (status === 'paid') return;
    const amount = status === 'partial' ? decimal(sale.payout_short_amount || 0) : revenue;
    if (amount.lte(0)) return;
    const { days: expectedDays, basis } = expectedDaysFor(sale);
    const expected = sale.payout_date && status === 'unpaid'
      ? utcDay(sale.payout_date)
      : addDays(sale.sale_date, expectedDays);
    const waitingDays = Math.max(0, daysBetween(sale.sale_date, today));
    const step = onTheWayStep(sale, status);
    // On-the-way items aren't late yet: they haven't been taken in.
    const lateDays = step ? 0 : Math.max(0, daysBetween(expected, today));
    const dueIn = daysBetween(today, expected);
    const state = step ? null : lateDays > 0 ? 'late' : dueIn <= DUE_SOON_DAYS ? 'due_soon' : 'on_time';
    // A late payout could land any day, so count it as expected today.
    expectedPayouts.push({ date: expected < today ? today : expected, amount });

    const groups = step ? wayGroups : owedGroups;
    const key = ownerKeyOf(sale);
    if (!groups.has(key)) {
      groups.set(key, { key, name: ownerNameOf(sale), amount: zero(), count: 0, oldestDays: 0, maxLateDays: 0, expectedDays, basis, items: [] });
    }
    const g = groups.get(key);
    g.amount = g.amount.plus(amount);
    g.oldestDays = Math.max(g.oldestDays, waitingDays);
    g.maxLateDays = Math.max(g.maxLateDays, lateDays);
    // Items sold together in one sale are one sale here: one row, its
    // amounts added up, named "first item + N more".
    const together = sale.sale_group_id && g.items.find((i) => i.saleGroupId === sale.sale_group_id);
    if (together) {
      together.amount = money(decimal(together.amount).plus(amount));
      together.itemCount += 1;
      together.product = `${together.firstProduct} + ${together.itemCount - 1} more`;
      if (status === 'partial') together.payoutStatus = 'partial';
      if (lateDays > together.lateDays) Object.assign(together, { lateDays, state, expectedDate: isoDay(expected) });
      return;
    }
    g.count += 1;
    g.items.push({
      saleGroupId: sale.sale_group_id || null,
      itemCount: 1,
      firstProduct: sale.inventory?.product_name || 'Untitled item',
      id: sale.id,
      // The purchase it came from, so the item can open its details.
      inventoryId: sale.inventory_id,
      product: sale.inventory?.product_name || 'Untitled item',
      // The store account it was bought on (name only), or null.
      account: ownAccount(sale.inventory?.account, userId)?.name ?? null,
      storeId: sale.inventory?.vendor_id ?? null,
      saleDate: isoDay(sale.sale_date),
      amount: money(amount),
      payoutStatus: status,
      waitingDays,
      expectedDate: isoDay(expected),
      lateDays,
      state,
      ...(step ? { step } : {}),
    });
  });
  const stateRank = { late: 2, due_soon: 1, on_time: 0 };
  const groupRow = (g) => {
    const p = paidDays.get(g.key);
    return {
      name: g.name,
      amount: money(g.amount),
      count: g.count,
      oldestDays: g.oldestDays,
      maxLateDays: g.maxLateDays,
      expectedDays: g.expectedDays,
      expectedBasis: g.basis,
      shortPaidPct: p && p.count ? Math.round((p.short / p.count) * 100) : null,
      items: g.items.sort((a, b) => b.waitingDays - a.waitingDays).map(({ firstProduct: _f, saleGroupId: _g, ...rest }) => rest),
    };
  };
  const owed = Array.from(owedGroups.values())
    .map((g) => ({ ...groupRow(g), state: g.items.reduce((st, i) => (stateRank[i.state] > stateRank[st] ? i.state : st), 'on_time') }))
    .sort((a, b) => stateRank[b.state] - stateRank[a.state] || b.oldestDays - a.oldestDays);
  const onTheWay = Array.from(wayGroups.values()).map(groupRow).sort((a, b) => b.oldestDays - a.oldestDays);
  const onTheWayTotal = onTheWay.reduce((t, g) => t.plus(g.amount), zero());
  const onTheWayCount = onTheWay.reduce((n, g) => n + g.count, 0);
  const owedTotal = owed.reduce((s, g) => s.plus(g.amount), zero());

  // ── Card bills and balances ──────────────────────────────────────────────
  const entriesByCard = new Map(cards.map((card) => [card.id, []]));
  const addEntry = (cardId, date, entry) => entriesByCard.get(cardId)?.push({ day: utcDay(date), ...entry });
  inventories.forEach((inv) => addEntry(inv.payment_method_id, inv.purchase_date, { charge: grossBatchCost(inv) }));
  expenses.forEach((e) => addEntry(e.payment_method_id, e.date, { charge: decimal(e.amount || 0) }));
  sales.forEach((s) => addEntry(s.sale_shipping_payment_method_id, s.sale_date, { charge: decimal(s.sale_shipping || 0) }));
  // Store refunds go back to the card that paid for the purchase. A buyer
  // refund (sale_id) is money the user pays out, not a card credit.
  const cardOfPurchase = new Map(inventories.map((inv) => [inv.id, inv.payment_method_id]));
  refunds.forEach((r) => {
    const amount = decimal(r.amount || 0);
    if (r.inventory_id && !r.sale_id && amount.gt(0)) addEntry(cardOfPurchase.get(r.inventory_id), r.date, { credit: amount });
  });
  const bills = [];
  const cardRows = cards.map((rawCard) => {
    const card = withExactFields(rawCard, MAPPINGS.paymentMethod);
    const closeDay = card.statement_close_day || null;
    const dueDay = card.due_day || null;
    // Without a close day, treat each calendar month as the statement cycle.
    const lastClose = closeDay ? lastOccurrence(closeDay, today) : new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 0));
    const prevClose = closeDay ? monthBefore(lastClose, closeDay) : new Date(Date.UTC(lastClose.getUTCFullYear(), lastClose.getUTCMonth(), 0));
    const nextClose = closeDay ? nextOccurrenceAfter(closeDay, today) : new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 1, 0));
    const { statement, sinceClose } = cardBalances(entriesByCard.get(card.id), { closeDay, dueDay, lastClose, prevClose, today });
    const statementDue = dueDay ? nextOccurrenceAfter(dueDay, lastClose) : null;
    const statementOpen = statementDue && statementDue >= today;
    const balance = (statementOpen ? statement : zero()).plus(sinceClose);
    const limit = card.credit_limit ? decimal(card.credit_limit) : null;

    if (statementOpen && statement.gt(0)) {
      bills.push({ card: card.name, cardId: card.id, dueDate: statementDue, amount: statement, final: true });
    }
    if (dueDay && sinceClose.gt(0)) {
      bills.push({ card: card.name, cardId: card.id, dueDate: nextOccurrenceAfter(dueDay, nextClose), amount: sinceClose, final: false });
    }
    return {
      id: card.id,
      name: card.name,
      last4: card.last4 || null,
      balance: money(balance),
      statementBalance: money(statement),
      currentCycle: money(sinceClose),
      statementDue: statementDue ? isoDay(statementDue) : null,
      statementOpen: Boolean(statementOpen),
      nextClose: isoDay(nextClose),
      limit: limit ? money(limit) : null,
      utilizationPct: limit && limit.gt(0) ? money(Decimal.max(0, balance).div(limit).times(100)) : null,
      hasDates: Boolean(closeDay && dueDay),
    };
  }).sort((a, b) => b.balance - a.balance);

  // ── Do expected payouts cover each bill in time? ─────────────────────────
  bills.sort((a, b) => a.dueDate - b.dueDate);
  let billsSoFar = zero();
  const coverage = bills.map((bill) => {
    billsSoFar = billsSoFar.plus(bill.amount);
    const payoutsBefore = expectedPayouts
      .filter((p) => p.date <= bill.dueDate)
      .reduce((s, p) => s.plus(p.amount), zero());
    const gap = payoutsBefore.minus(billsSoFar);
    return {
      card: bill.card,
      cardId: bill.cardId,
      dueDate: isoDay(bill.dueDate),
      dueInDays: daysBetween(today, bill.dueDate),
      amount: money(bill.amount),
      final: bill.final,
      payoutsBefore: money(payoutsBefore),
      billsSoFar: money(billsSoFar),
      covered: gap.gte(0),
      gap: money(gap),
    };
  });
  const horizon = addDays(today, 30);
  const billsDue30 = bills.filter((b) => b.dueDate <= horizon).reduce((s, b) => s.plus(b.amount), zero());

  // ── Money in vs out by month ─────────────────────────────────────────────
  const monthKeys = [];
  for (let i = MONTHS - 1; i >= 0; i -= 1) {
    monthKeys.push(new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - i, 1)).toISOString().slice(0, 7));
  }
  const monthly = new Map(monthKeys.map((m) => [m, { month: m, payouts: zero(), storeRefunds: zero(), purchases: zero(), expenses: zero(), buyerRefunds: zero() }]));
  // A buyer refund counts only while its sale does: once every unit came back
  // (Returned) or the sale was cancelled, its money in and out both drop.
  // A refund dated on or before the day the sale's payout was recorded was
  // already taken out of that payout (the recorded amount is what arrived),
  // so it isn't money out a second time. One after the payout still is.
  const countedSales = new Map(realized.map(({ sale }) => [sale.id, sale]));
  const inPayout = (r, sale) => Boolean(sale.paid_at) && sale.paid_amount !== null && sale.paid_amount !== undefined
    && utcDay(r.date) <= utcDay(sale.paid_at);
  const countedSale = (r) => Boolean(r.sale_id) && countedSales.has(r.sale_id) && !inPayout(r, countedSales.get(r.sale_id));
  const addTo = (date, field, amount) => { const row = monthly.get(monthKey(date)); if (row) row[field] = row[field].plus(amount); };
  realized.forEach(({ sale, status }) => {
    if (status === 'unpaid') return;
    addTo(paidDateOf(sale), 'payouts', payoutAmountOf(sale));
  });
  inventories.forEach((inv) => addTo(inv.purchase_date, 'purchases', grossBatchCost(inv)));
  expenses.forEach((e) => addTo(e.date, 'expenses', decimal(e.amount || 0)));
  refunds.forEach((r) => {
    if (r.inventory_id) addTo(r.date, 'storeRefunds', decimal(r.amount || 0));
    else if (countedSale(r)) addTo(r.date, 'buyerRefunds', decimal(r.amount || 0));
  });
  const monthlyRows = Array.from(monthly.values()).map((m) => {
    const moneyIn = m.payouts.plus(m.storeRefunds);
    const moneyOut = m.purchases.plus(m.expenses).plus(m.buyerRefunds);
    return {
      month: m.month,
      payouts: money(m.payouts),
      storeRefunds: money(m.storeRefunds),
      purchases: money(m.purchases),
      expenses: money(m.expenses),
      buyerRefunds: money(m.buyerRefunds),
      in: money(moneyIn),
      out: money(moneyOut),
      net: money(moneyIn.minus(moneyOut)),
    };
  });

  // ── Cash tied up, week by week ───────────────────────────────────────────
  const soldUnitsBy = (invId, t) => sales.reduce((n, s) => (
    s.inventory_id === invId && utcDay(s.sale_date) <= t && isRealizedSale(s) ? n + heldSaleQuantity(s) : n
  ), 0);
  const tiedUp = [];
  for (let i = WEEKS - 1; i >= 0; i -= 1) {
    const t = addDays(today, -7 * i);
    let stock = zero();
    inventories.forEach((inv) => {
      if (utcDay(inv.purchase_date) > t) return;
      const held = Math.max(0, keptQuantity(inv) - soldUnitsBy(inv.id, t));
      stock = stock.plus(allocatedCost(inv, held));
    });
    let onTheWay = zero();
    let awaitingPayout = zero();
    realized.forEach(({ sale, revenue, status }) => {
      if (utcDay(sale.sale_date) > t) return;
      const paidBy = status !== 'unpaid' && utcDay(paidDateOf(sale)) <= t;
      if (paidBy) return;
      if (!onTheWayStep(sale, status) && utcDay(owedSinceOf(sale)) <= t) awaitingPayout = awaitingPayout.plus(revenue);
      else onTheWay = onTheWay.plus(revenue);
    });
    const unpaid = onTheWay.plus(awaitingPayout);
    tiedUp.push({
      date: isoDay(t),
      inventory: money(stock),
      onTheWay: money(onTheWay),
      awaitingPayout: money(awaitingPayout),
      unpaid: money(unpaid),
      total: money(stock.plus(unpaid)),
    });
  }

  // ── Where the money is right now ─────────────────────────────────────────
  const putIn = inventories.reduce((s, inv) => s.plus(batchCost(inv)), zero());
  const inStock = inventories.reduce((s, inv) => s.plus(allocatedCost(inv, inv.qty_on_hand)), zero());
  const stockUnits = inventories.reduce((n, inv) => n + (inv.qty_on_hand || 0), 0);
  const paidBack = realized.reduce((s, { sale, status }) => (status === 'unpaid' ? s : s.plus(payoutAmountOf(sale))), zero())
    .minus(refunds.filter(countedSale).reduce((s, r) => s.plus(decimal(r.amount || 0)), zero()));
  const unpaidCount = owed.reduce((n, g) => n + g.count, 0);

  const thisMonth = monthlyRows[monthlyRows.length - 1];
  const lastMonth = monthlyRows[monthlyRows.length - 2];

  return {
    asOf: isoDay(today),
    summary: {
      owedTotal: money(owedTotal),
      owedCount: unpaidCount,
      lateCount: owed.reduce((n, g) => n + g.items.filter((i) => i.state === 'late').length, 0),
      billsDue30: money(billsDue30),
      // Bills are covered by everything coming, on the way included.
      coverageGap: money(owedTotal.plus(onTheWayTotal).minus(billsDue30)),
      inStock: money(inStock),
      stockUnits,
      onTheWay: money(onTheWayTotal),
      onTheWayCount,
      awaitingPayout: money(owedTotal),
      netThisMonth: thisMonth.net,
      netLastMonth: lastMonth.net,
    },
    owed,
    onTheWay,
    cards: cardRows,
    coverage,
    monthly: monthlyRows,
    tiedUp,
    map: {
      putIn: money(putIn),
      inStock: money(inStock),
      stockUnits,
      unpaid: money(owedTotal.plus(onTheWayTotal)),
      unpaidCount: unpaidCount + onTheWayCount,
      onTheWay: money(onTheWayTotal),
      onTheWayCount,
      awaitingPayout: money(owedTotal),
      awaitingPayoutCount: unpaidCount,
      paidBack: money(paidBack),
    },
  };
}

// ── KPI totals for a date range ────────────────────────────────────────────
// The Cash Flow tiles: what was sold, what was paid to you and what you spent
// in a range, next to the same-length period just before it. Ranges match the
// Dashboard's: '7 Days' and '30 Days' end today, 'YTD' is Jan 1 to today,
// 'Custom' is two inclusive UTC days, 'All Time' has no start (and nothing to
// compare with). Days are UTC days, like the rest of this file.
function periodWindow(date, from, to, today) {
  const end = addDays(today, 1);
  if (date === '7 Days') return { start: addDays(today, -6), end };
  if (date === '30 Days') return { start: addDays(today, -29), end };
  if (date === 'YTD') return { start: new Date(Date.UTC(today.getUTCFullYear(), 0, 1)), end };
  if (date === 'Custom' && from && to) return { start: utcDay(new Date(`${from}T00:00:00Z`)), end: addDays(new Date(`${to}T00:00:00Z`), 1) };
  return { start: null, end };
}

// YTD compares with the same days last year; the others with the days just before.
function previousWindow(date, win) {
  if (!win.start) return null;
  if (date === 'YTD') {
    const back = (d) => new Date(Date.UTC(d.getUTCFullYear() - 1, d.getUTCMonth(), d.getUTCDate()));
    return { start: back(win.start), end: back(win.end) };
  }
  const days = daysBetween(win.start, win.end);
  return { start: addDays(win.start, -days), end: win.start };
}

async function computeCashFlowPeriod(prisma, userId, { date = '30 Days', from, to } = {}, now = new Date()) {
  const today = utcDay(now);
  const [rawInventories, rawSales, rawExpenses] = await Promise.all([
    prisma.inventory.findMany({ where: { user_id: userId } }),
    prisma.sales.findMany({ where: { inventory: { user_id: userId } }, include: { inventory: true } }),
    prisma.expense.findMany({ where: { user_id: userId } }),
  ]);
  // A cancel you weren't charged for counts nowhere (decimalFinance.countsAsPurchase).
  const inventories = rawInventories.filter(countsAsPurchase).map(exactInventory);
  const sales = rawSales.map(exactSale);
  const expenses = rawExpenses.map((e) => withExactFields(e, MAPPINGS.expense));
  const realized = sales.filter(isRealizedSale).map((sale) => {
    const { revenue } = saleEconomics(sale.inventory, sale);
    return { sale, revenue, status: payoutStatus(sale) };
  });

  const totals = (win) => {
    const inside = (d) => {
      if (!d) return false;
      const day = utcDay(d);
      return (!win.start || day >= win.start) && day < win.end;
    };
    let sold = zero();
    const soldSales = new Set();
    let paid = zero();
    const paidSales = new Set();
    realized.forEach(({ sale, revenue, status }) => {
      // Items sold together are one sale.
      const key = sale.sale_group_id || sale.id;
      if (inside(sale.sale_date)) { sold = sold.plus(revenue); soldSales.add(key); }
      if (status !== 'unpaid' && inside(paidDateOf(sale))) { paid = paid.plus(payoutAmountOf(sale)); paidSales.add(key); }
    });
    const purchases = inventories.filter((inv) => inside(inv.purchase_date)).reduce((t, inv) => t.plus(grossBatchCost(inv)), zero());
    const spentOnExpenses = expenses.filter((e) => inside(e.date)).reduce((t, e) => t.plus(decimal(e.amount || 0)), zero());
    return {
      sold: money(sold),
      soldCount: soldSales.size,
      paid: money(paid),
      paidCount: paidSales.size,
      spent: money(purchases.plus(spentOnExpenses)),
      purchases: money(purchases),
      expenses: money(spentOnExpenses),
    };
  };

  const win = periodWindow(date, from, to, today);
  const prev = previousWindow(date, win);
  return {
    date,
    from: win.start ? isoDay(win.start) : null,
    to: isoDay(addDays(win.end, -1)),
    ...totals(win),
    previous: prev ? { from: isoDay(prev.start), to: isoDay(addDays(prev.end, -1)), ...totals(prev) } : null,
  };
}

module.exports = { computeCashFlow, computeCashFlowPeriod, _internal: { cardBalances, lastOccurrence, nextOccurrenceAfter, dayInMonth } };
