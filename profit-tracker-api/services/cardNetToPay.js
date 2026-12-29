// Per-card credit-card dashboard math for a month, shared by routes/creditcard.js (the
// Credit Card page) and routes/mcp.js's get_card_net_to_pay tool. Factored out
// so the two can never drift onto different numbers for the same month. What a
// card was charged comes from cardLedger.js, the same rows its statement cycles
// and running balance use; this file adds the month's rewards and item list.
const { chargedIn, chargedWhere } = require('./cardCharge');
const { accountTag, ACCOUNT_SELECT } = require('./storeAccounts');
const { cardEntries, cardSummary, settleCards } = require('./cardLedger');
const { Decimal, isRealizedSale, COUNTING_PURCHASE_WHERE, batchCost, grossBatchCost, countsAsPurchase, effectiveCashbackRate, inventoryCashback, allocatedCashback, saleEconomics, heldSaleQuantity } = require('./decimalFinance');

// The card was charged the full amount in the purchase month; a refund is a
// separate credit in the month it arrived (see the refund loop below), just as
// on a statement. So purchase-month numbers use the purchase before refunds.
const asCharged = (inv) => ({ ...inv, refunded_amount: 0, refunded_qty: 0 });

const zero = () => new Decimal(0);
const money = (d) => d.toDecimalPlaces(2).toNumber();

// Resolves ?month=YYYY-MM to a [monthStart, monthEnd) UTC range, defaulting to
// the month `today` (YYYY-MM-DD, the user's own day) is in. Shared so both
// callers parse the param identically.
function resolveMonthRange(monthParam, today = null) {
  const now = today ? new Date(`${today}T12:00:00.000Z`) : new Date();
  let year = now.getUTCFullYear();
  let month = now.getUTCMonth(); // 0-based
  if (monthParam && /^\d{4}-\d{2}$/.test(monthParam)) {
    const [y, m] = monthParam.split('-').map(Number);
    year = y;
    month = m - 1;
  }
  const monthStart = new Date(Date.UTC(year, month, 1));
  const monthEnd = new Date(Date.UTC(year, month + 1, 1));
  const monthLabel = `${year}-${String(month + 1).padStart(2, '0')}`;
  return { monthStart, monthEnd, monthLabel };
}

// The next calendar date a card's payment is due, counting forward from `now`.
// Mirrors profit-tracker-app/src/pages/CreditCard.jsx's client-side daysUntilDue --
// due_day/statement_close_day are static card settings, not scoped to the
// selected month, so this always looks forward from the real current date.
function nextDueDate(dueDay, now = new Date()) {
  if (!dueDay) return null;
  const thisMonth = new Date(now.getFullYear(), now.getMonth(), dueDay);
  const target = thisMonth > now ? thisMonth : new Date(now.getFullYear(), now.getMonth() + 1, dueDay);
  return target;
}

// Returns the same per-card breakdown the Credit Card page's GET /dashboard
// renders, for the given month (YYYY-MM, optional). Only inventory purchased
// with PaymentMethod.type = 'Credit' counts. With today (YYYY-MM-DD, the user's
// own date) each card also gets `ledger`: its entered statement, the open
// cycle's reselling spend and the estimated reselling balance, as of that day
// whatever month is asked for.
async function computeCardDashboard(prisma, userId, monthParam, { today = null } = {}) {
  const { monthStart, monthEnd, monthLabel } = resolveMonthRange(monthParam, today);
  const [rows, settled] = await Promise.all([
    loadCardRows(prisma, userId, monthStart, monthEnd),
    today ? settleCards(prisma, userId, today) : null,
  ]);
  const { cards, summary } = cardTotals(rows, userId, monthStart, monthEnd);
  if (!settled) return { month: monthLabel, cards, summary };
  const byId = new Map(rows.creditPaymentMethods.map((pm) => [pm.id, pm]));
  const withLedger = cards.filter((c) => settled.has(c.id)).map((c) => ({ ...c, ledger: cardSummary(byId.get(c.id), settled.get(c.id)) }));
  const total = withLedger.reduce((sum, c) => sum.plus(c.ledger.est_reselling_balance), zero());
  return { month: monthLabel, today, cards: withLedger, summary: { ...summary, totalResellingBalance: money(total) } };
}

// The same Net to Pay for other date ranges, such as statement cycles, read
// from the database once. windows: [{ start, end }] as YYYY-MM-DD, both
// included. Returns, in the same order, a Map of card id -> Net to Pay.
async function computeCardWindows(prisma, userId, windows) {
  if (!windows.length) return [];
  const range = ({ start, end }) => [new Date(`${start}T00:00:00.000Z`), new Date(Date.parse(`${end}T00:00:00.000Z`) + 24 * 60 * 60 * 1000)];
  const ranges = windows.map(range);
  const rows = await loadCardRows(
    prisma, userId,
    new Date(Math.min(...ranges.map(([from]) => from))), new Date(Math.max(...ranges.map(([, to]) => to))),
  );
  const done = new Map();
  return ranges.map(([from, to]) => {
    const key = `${+from}:${+to}`;
    if (!done.has(key)) done.set(key, new Map(cardTotals(rows, userId, from, to).cards.map((card) => [card.id, { net: card.amountToPay, spend: card.totalSpend }])));
    return done.get(key);
  });
}

// Everything on credit cards dated in [monthStart, monthEnd).
async function loadCardRows(prisma, userId, monthStart, monthEnd) {
  const creditPaymentMethods = await prisma.paymentMethod.findMany({
    where: { user_id: userId, type: 'Credit' },
  });

  const inventories = await prisma.inventory.findMany({
    where: {
      user_id: userId,
      payment_method: { type: 'Credit' },
      // By the day the card was charged.
      ...chargedWhere({ gte: monthStart, lt: monthEnd }),
      // A cancel you weren't charged for was never on the card.
      ...COUNTING_PURCHASE_WHERE,
    },
    include: {
      payment_method: true,
      vendor: true,
      account: ACCOUNT_SELECT,
      sales: { include: { platform: true } },
    },
  });

  // Shipping labels bought on a credit card (Sales.sale_shipping_payment_method_id).
  const labelSales = await prisma.sales.findMany({
    where: {
      inventory: { user_id: userId },
      sale_date: { gte: monthStart, lt: monthEnd },
      sale_shipping_payment_method: { type: 'Credit' },
    },
    include: { inventory: true, sale_shipping_payment_method: true },
  });
  const refunds = await prisma.refund.findMany({
    where: {
      user_id: userId,
      date: { gte: monthStart, lt: monthEnd },
      inventory: { user_id: userId, payment_method: { type: 'Credit' } },
    },
    include: { inventory: { include: { payment_method: true, vendor: true } } },
  });
  const expenses = await prisma.expense.findMany({
    where: { user_id: userId, date: { gte: monthStart, lt: monthEnd }, payment_method: { type: 'Credit' } },
  });
  return { creditPaymentMethods, inventories, labelSales, refunds, expenses };
}

// The per-card figures for the loaded rows dated in [start, end).
function cardTotals(loaded, userId, start, end) {
  const inside = (date) => new Date(date) >= start && new Date(date) < end;
  const { creditPaymentMethods } = loaded;
  const inventories = loaded.inventories.filter((inv) => chargedIn(inv, start, end));
  const labelSales = loaded.labelSales.filter((sale) => inside(sale.sale_date));
  // The same refunds cardEntries counts: store refunds on counting purchases.
  const refunds = loaded.refunds.filter((refund) => inside(refund.date) && !refund.sale_id && countsAsPurchase(refund.inventory));
  const expenses = loaded.expenses.filter((expense) => inside(expense.date));
  const entries = cardEntries({ inventories, sales: labelSales, refunds, expenses });

  const cardMap = {};
  for (const pm of creditPaymentMethods) {
    cardMap[pm.id] = {
      id: pm.id,
      name: pm.name,
      last4: pm.last4 ?? null,
      cashbackRate: 0,
      // Points cards: every dollar figure below is already the dollar value
      // of the points (multiplier x point value); these let the page also
      // show the points themselves.
      rewardType: pm.reward_type === 'points' ? 'points' : 'cashback',
      pointValueCents: pm.reward_type === 'points' ? (pm.point_value_cents ?? 1) : null,
      rewardsLabel: pm.rewards_label ?? null,
      totalSpend: (entries.get(pm.id) || []).reduce((sum, e) => sum.plus(e.amount), zero()),
      cashbackEarned: zero(),
      totalLosses: zero(),
      txnCount: 0,
      soldCount: 0,
      pendingCount: 0,
      items: [],
      statement_close_day: pm.statement_close_day ?? null,
      due_day: pm.due_day ?? null,
      credit_limit: pm.credit_limit ?? null,
      min_payment_pct: pm.min_payment_pct ?? null,
    };
  }

  for (const chargedInv of inventories) {
    const inv = asCharged(chargedInv);
    const pm = inv.payment_method;
    if (!pm) continue;
    if (!cardMap[pm.id]) continue;

    const card = cardMap[pm.id];
    const rate = effectiveCashbackRate(inv);
    const qty = inv.qty_purchased || 1;
    const itemCost = batchCost(inv);
    const itemCashback = inventoryCashback(inv, rate);

    card.cashbackEarned = card.cashbackEarned.plus(itemCashback);
    card.txnCount += 1;

    const hasSales = inv.sales && inv.sales.length > 0;

    if (hasSales) {
      for (const sale of inv.sales) {
        if (!isRealizedSale(sale)) continue;
        const { cost: allocatedCost, cashback: itemAllocatedCashback, revenue: saleRevenue, grossProfit: netPnl } = saleEconomics(inv, sale, rate);
        const isLoss = netPnl.isNegative();
        const lossAmount = isLoss ? netPnl.abs() : zero();
        const lossToRedeem = Decimal.min(itemAllocatedCashback, lossAmount);

        card.soldCount += sale.quantity;
        if (isLoss) card.totalLosses = card.totalLosses.plus(lossAmount);

        card.items.push({
          id: inv.id,
          saleId: sale.id,
          product: inv.product_name,
          ...accountTag(inv, userId),
          cost: money(allocatedCost),
          cashback: money(itemAllocatedCashback),
          status: sale.status || 'SOLD',
          revenue: money(saleRevenue),
          netPnl: money(netPnl),
          lossAmount: money(lossAmount),
          lossToRedeem: money(lossToRedeem),
          cashbackRate: rate,
        });
      }

      // Units a buyer sent back are unsold stock again.
      const soldQty = inv.sales.reduce((s, sa) => s + heldSaleQuantity(sa), 0);
      const unsoldQty = qty - soldQty;
      if (unsoldQty > 0) {
        const unsoldShare = new Decimal(unsoldQty).div(qty);
        const unsoldCost = new Decimal(inv.unit_purchase_cost || 0).times(unsoldQty)
          .plus(new Decimal(inv.sales_tax || 0).times(unsoldShare))
          .plus(new Decimal(inv.shipping_cost_inbound || 0).times(unsoldShare))
          .plus(new Decimal(inv.fees || 0).times(unsoldShare))
          .minus(new Decimal(inv.gift_card_amount || 0).times(unsoldShare));
        const unsoldCashback = allocatedCashback(inv, unsoldQty, rate);
        // Units sent back to the store aren't waiting to sell; their cost is
        // offset by the refund credit row.
        card.pendingCount += Math.max(0, unsoldQty - (chargedInv.refunded_qty || 0));
        card.items.push({
          id: inv.id,
          saleId: null,
          product: inv.product_name,
          ...accountTag(inv, userId),
          cost: money(unsoldCost),
          cashback: money(unsoldCashback),
          status: inv.status || 'PURCHASED',
          revenue: null,
          netPnl: null,
          lossAmount: 0,
          lossToRedeem: 0,
          cashbackRate: rate,
        });
      }
    } else {
      card.pendingCount += qty;
      card.items.push({
        id: inv.id,
        saleId: null,
        product: inv.product_name,
        ...accountTag(inv, userId),
        cost: money(itemCost),
        cashback: money(itemCashback),
        status: inv.status || 'PURCHASED',
        revenue: null,
        netPnl: null,
        lossAmount: 0,
        lossToRedeem: 0,
        cashbackRate: rate,
      });
    }
  }

  // Shipping labels bought on a credit card (Sales.sale_shipping_payment_method_id)
  // are card spend in the month of the sale, and earn the card's default rate --
  // there is no store to match a category rate against. Only realized sales
  // count, the same rule as every sale-side total.
  for (const sale of labelSales) {
    if (!isRealizedSale(sale)) continue;
    const card = cardMap[sale.sale_shipping_payment_method_id];
    const labelCost = new Decimal(sale.sale_shipping_decimal ?? sale.sale_shipping ?? 0);
    if (!card || !labelCost.greaterThan(0)) continue;
    const rate = Math.max(0, Number(sale.sale_shipping_payment_method.default_cashback_rate) || 0);
    const labelCashback = labelCost.times(rate).div(100);
    card.cashbackEarned = card.cashbackEarned.plus(labelCashback);
    card.txnCount += 1;
    card.items.push({
      id: sale.inventory_id,
      saleId: sale.id,
      kind: 'shipping_label',
      product: `${sale.inventory.product_name} · Shipping label`,
      cost: money(labelCost),
      cashback: money(labelCashback),
      status: 'Shipping label',
      revenue: null,
      netPnl: null,
      lossAmount: 0,
      lossToRedeem: 0,
      cashbackRate: rate,
    });
  }

  // Expenses put on the card. No cashback is counted on them.
  for (const expense of expenses) {
    const card = cardMap[expense.payment_method_id];
    const amount = new Decimal(expense.amount || 0);
    if (!card || amount.isZero()) continue;
    card.txnCount += 1;
    card.items.push({
      id: expense.id,
      saleId: null,
      kind: 'expense',
      product: expense.name,
      cost: money(amount),
      cashback: 0,
      status: 'Expense',
      revenue: null,
      netPnl: null,
      lossAmount: 0,
      lossToRedeem: 0,
      cashbackRate: 0,
    });
  }

  // Store refunds on a credit card: a credit in the month the refund arrived,
  // taking back the matching share of the cashback that charge earned.
  for (const refund of refunds) {
    const inv = refund.inventory;
    const card = inv && cardMap[inv.payment_method_id];
    const amount = new Decimal(refund.amount || 0);
    if (!card || !amount.greaterThan(0)) continue;
    const charged = asCharged(inv);
    const rate = effectiveCashbackRate(charged);
    const gross = grossBatchCost(charged);
    const cashbackBack = gross.greaterThan(0) ? inventoryCashback(charged, rate).times(amount).div(gross) : new Decimal(0);
    card.cashbackEarned = card.cashbackEarned.minus(cashbackBack);
    card.txnCount += 1;
    card.items.push({
      id: inv.id,
      saleId: null,
      kind: 'refund',
      refundId: refund.id,
      product: `${inv.product_name} · Refund`,
      cost: money(amount.negated()),
      cashback: money(cashbackBack.negated()),
      status: 'Refund',
      revenue: null,
      netPnl: null,
      lossAmount: 0,
      lossToRedeem: 0,
      cashbackRate: rate,
    });
  }

  const cardsDecimal = Object.values(cardMap).map(card => {
    // A month can net to negative cashback when a store refund claws back more
    // than was earned; only positive cashback can cover a loss.
    const availableCashback = Decimal.max(0, card.cashbackEarned);
    const cashbackToRedeem = Decimal.min(availableCashback, card.totalLosses);
    const cashbackToKeep = card.cashbackEarned.minus(cashbackToRedeem);
    const uncoveredLoss = Decimal.max(0, card.totalLosses.minus(availableCashback));
    const amountToPay = card.totalSpend.minus(cashbackToRedeem);

    return { ...card, cashbackToRedeem, cashbackToKeep, uncoveredLoss, amountToPay };
  });

  const summaryDecimal = cardsDecimal.reduce((acc, card) => ({
    totalSpend: acc.totalSpend.plus(card.totalSpend),
    totalCashbackEarned: acc.totalCashbackEarned.plus(card.cashbackEarned),
    totalCashbackToRedeem: acc.totalCashbackToRedeem.plus(card.cashbackToRedeem),
    totalCashbackToKeep: acc.totalCashbackToKeep.plus(card.cashbackToKeep),
    totalAmountToPay: acc.totalAmountToPay.plus(card.amountToPay),
    totalUncoveredLoss: acc.totalUncoveredLoss.plus(card.uncoveredLoss),
  }), {
    totalSpend: zero(),
    totalCashbackEarned: zero(),
    totalCashbackToRedeem: zero(),
    totalCashbackToKeep: zero(),
    totalAmountToPay: zero(),
    totalUncoveredLoss: zero(),
  });

  const cards = cardsDecimal
    .map(card => ({
      ...card,
      totalSpend: money(card.totalSpend),
      cashbackEarned: money(card.cashbackEarned),
      totalLosses: money(card.totalLosses),
      cashbackToRedeem: money(card.cashbackToRedeem),
      cashbackToKeep: money(card.cashbackToKeep),
      uncoveredLoss: money(card.uncoveredLoss),
      amountToPay: money(card.amountToPay),
    }))
    .sort((a, b) => b.totalSpend - a.totalSpend);

  const summary = Object.fromEntries(
    Object.entries(summaryDecimal).map(([key, value]) => [key, money(value)])
  );

  return { cards, summary };
}

module.exports = { computeCardDashboard, computeCardWindows, resolveMonthRange, nextDueDate };
