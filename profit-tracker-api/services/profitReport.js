// The numbers behind the MCP tool get_profit_report: profit over a date range,
// by month, buyer, store, card or product. Pure: rows in, plain object out.
//
// Same rules as Cash Flow and the Dashboard (saleEconomics, isRealizedSale,
// payoutStatus, UTC days), so with sale dates and unpaid sales included,
// net_revenue is Cash Flow's Sold tile and expenses its expenses for the range.
const { decimal, isRealizedSale } = require('./decimalFinance');
const { saleParts, roiPct } = require('./saleProfit');
const { payoutStatus } = require('./payoutStatus');
const { withExactFields, MAPPINGS } = require('./decimalRead');
const { exactSale, paidDateOf } = require('./cashFlow');

const GROUPS = ['month', 'buyer', 'store', 'card', 'product'];
const DATE_BASES = ['sale_date', 'payout_date'];

const dayOf = (d) => (d ? new Date(d).toISOString().slice(0, 10) : null);
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const monthGroup = (day) => ({ key: day.slice(0, 7), label: `${MONTHS[Number(day.slice(5, 7)) - 1]} ${day.slice(0, 4)}` });
const named = (id, row, none) => (id ? { key: id, label: row?.name || none } : { key: 'none', label: none });
// "Amex Blue ••1234", or just the name when it has the digits already.
const cardGroup = (id, card) => {
  const group = named(id, card, 'No card');
  return card?.last4 && !group.label.includes(card.last4) ? { ...group, label: `${group.label} ••${card.last4}` } : group;
};

const saleGroup = {
  month: (sale, day) => monthGroup(day),
  // "buyer" as everywhere in the MCP tools: the sale's marketplace or cash-out.
  buyer: (sale) => named(sale.platform_id, sale.platform, 'Unknown'),
  store: (sale) => named(sale.inventory.vendor_id, sale.inventory.vendor, 'No store'),
  card: (sale) => cardGroup(sale.inventory.payment_method_id, sale.inventory.payment_method),
  product: (sale) => {
    const label = String(sale.inventory.product_name || '').trim() || 'Unnamed';
    return { key: label.toLowerCase(), label };
  },
};
// Which group an expense belongs to, or null when it belongs to none of them.
const expenseGroup = {
  month: (expense, day) => monthGroup(day),
  card: (expense) => (expense.payment_method_id ? cardGroup(expense.payment_method_id, expense.payment_method) : null),
};

const MONEY = ['gross_revenue', 'fees', 'shipping', 'refunds', 'cost', 'expenses', 'unallocated_expenses', 'realized_gross_profit', 'unpaid_gross_profit', 'cashback', 'realized_cashback'];
const FORMULA = 'net_revenue = gross_revenue - fees - shipping - refunds_to_buyers; gross_profit = net_revenue - cost_of_units_sold; net_profit = gross_profit - expenses (cashback apart); roi_pct = net_profit / cost_of_units_sold x 100';
const emptySums = () => ({ sale_count: 0, units_sold: 0, ...Object.fromEntries(MONEY.map((k) => [k, decimal(0)])) });

// Rounded once, from the exact sums.
function present(sum) {
  const money = (v) => v.toDecimalPlaces(2).toNumber();
  const netRevenue = sum.gross_revenue.minus(sum.fees).minus(sum.shipping).minus(sum.refunds);
  const grossProfit = netRevenue.minus(sum.cost);
  const netProfit = grossProfit.minus(sum.expenses);
  const realizedNet = sum.realized_gross_profit.minus(sum.expenses);
  return {
    sale_count: sum.sale_count,
    units_sold: sum.units_sold,
    gross_revenue: money(sum.gross_revenue),
    fees: money(sum.fees),
    shipping: money(sum.shipping),
    refunds_to_buyers: money(sum.refunds),
    net_revenue: money(netRevenue),
    cost_of_units_sold: money(sum.cost),
    gross_profit: money(grossProfit),
    expenses: money(sum.expenses),
    net_profit: money(netProfit),
    realized_gross_profit: money(sum.realized_gross_profit),
    unpaid_gross_profit: money(sum.unpaid_gross_profit),
    realized_net_profit: money(realizedNet),
    cashback: money(sum.cashback),
    net_profit_with_cashback: money(netProfit.plus(sum.cashback)),
    realized_net_profit_with_cashback: money(realizedNet.plus(sum.realized_cashback)),
    roi_pct: roiPct(netProfit, sum.cost),
    roi_with_cashback_pct: roiPct(netProfit.plus(sum.cashback), sum.cost),
  };
}

// Records in the range that make the figures less reliable than they look.
const WARNINGS = {
  zero_cost_sales: (n) => `${n} sale${n === 1 ? '' : 's'} with no cost recorded, so all of its revenue counts as profit.`,
  paid_missing_details: (n) => `${n} sale${n === 1 ? '' : 's'} marked paid with no payout amount or payout date recorded.`,
  short_paid_sales: (n) => `${n} sale${n === 1 ? '' : 's'} paid short. The full expected amount counts as realized, not what arrived.`,
};
const MAX_WARNING_IDS = 20;

// Every month from one YYYY-MM to another, both included.
function monthsBetween(first, last) {
  const months = [];
  let [y, m] = first.split('-').map(Number);
  for (let key = first; key <= last;) {
    months.push(key);
    if (m === 12) { y += 1; m = 1; } else m += 1;
    key = `${y}-${String(m).padStart(2, '0')}`;
  }
  return months;
}

// sales: rows with inventory (vendor, payment_method) and platform.
// expenses: rows with payment_method. Dates are YYYY-MM-DD, both included.
function profitReport({ sales, expenses }, {
  startDate = null, endDate, groupBy = 'month', dateBasis = 'sale_date', includeUnpaid = true, includeZeroMonths = false,
}) {
  const inside = (day) => Boolean(day) && (!startDate || day >= startDate) && day <= endDate;
  const totals = emptySums();
  const groups = new Map();
  const groupFor = ({ key, label }) => {
    if (!groups.has(key)) groups.set(key, { key, label, ...emptySums() });
    return groups.get(key);
  };
  const leftOut = { sale_count: 0, net_revenue: decimal(0) };
  const flagged = new Map();
  const flag = (type, sale) => flagged.set(type, [...(flagged.get(type) || []), sale.id]);

  for (const raw of sales) {
    if (!isRealizedSale(raw)) continue;
    const sale = exactSale(raw);
    const status = payoutStatus(sale);
    const unpaid = status === 'unpaid';
    const parts = saleParts(sale.inventory, sale);
    // An unpaid sale has no payout date, so a report by payout date can't
    // place it: it is counted in unpaid_excluded, by its sale date.
    if (unpaid && (!includeUnpaid || dateBasis === 'payout_date')) {
      if (inside(dayOf(sale.sale_date))) {
        leftOut.sale_count += 1;
        leftOut.net_revenue = leftOut.net_revenue.plus(parts.net);
      }
      continue;
    }
    const day = dayOf(dateBasis === 'payout_date' ? paidDateOf(sale) : sale.sale_date);
    if (!inside(day)) continue;
    if (parts.cost.isZero()) flag('zero_cost_sales', sale);
    if (status === 'paid' && (sale.paid_amount === null || sale.paid_amount === undefined || !sale.paid_at)) flag('paid_missing_details', sale);
    if (status === 'partial') flag('short_paid_sales', sale);
    const qty = Number(sale.quantity) || 0;
    for (const sum of [totals, groupFor(saleGroup[groupBy](sale, day))]) {
      const add = (key, value) => { sum[key] = sum[key].plus(value); };
      sum.sale_count += 1;
      sum.units_sold += qty;
      add('gross_revenue', parts.revenue);
      add('fees', parts.fees);
      add('shipping', parts.shipping);
      add('refunds', parts.refunds);
      add('cost', parts.cost);
      add(unpaid ? 'unpaid_gross_profit' : 'realized_gross_profit', parts.profit);
      add('cashback', parts.cashback);
      if (!unpaid) add('realized_cashback', parts.cashback);
    }
  }

  for (const raw of expenses) {
    const day = dayOf(raw.date);
    if (!inside(day)) continue;
    const amount = decimal(withExactFields(raw, MAPPINGS.expense).amount || 0);
    totals.expenses = totals.expenses.plus(amount);
    const group = expenseGroup[groupBy]?.(raw, day);
    if (group) {
      const sum = groupFor(group);
      sum.expenses = sum.expenses.plus(amount);
    } else {
      totals.unallocated_expenses = totals.unallocated_expenses.plus(amount);
    }
  }

  if (groupBy === 'month' && includeZeroMonths) {
    const first = startDate ? startDate.slice(0, 7) : [...groups.keys()].sort()[0];
    if (first) monthsBetween(first, endDate.slice(0, 7)).forEach((month) => groupFor(monthGroup(month)));
  }

  const rows = [...groups.values()].map((sum) => ({ key: sum.key, label: sum.label, ...present(sum) }));
  rows.sort(groupBy === 'month'
    ? (a, b) => a.key.localeCompare(b.key)
    : (a, b) => b.net_profit - a.net_profit || a.label.localeCompare(b.label));
  return {
    filters: { start_date: startDate, end_date: endDate, group_by: groupBy, date_basis: dateBasis, include_unpaid: includeUnpaid, include_zero_months: includeZeroMonths, formula: FORMULA },
    totals: { ...present(totals), unallocated_expenses: totals.unallocated_expenses.toDecimalPlaces(2).toNumber() },
    groups: rows,
    unpaid_excluded: { sale_count: leftOut.sale_count, net_revenue: leftOut.net_revenue.toDecimalPlaces(2).toNumber() },
    warnings: [...flagged].map(([type, ids]) => ({ type, count: ids.length, message: WARNINGS[type](ids.length), sale_ids: ids.slice(0, MAX_WARNING_IDS) })),
  };
}

module.exports = { profitReport, PROFIT_GROUPS: GROUPS, DATE_BASES };
