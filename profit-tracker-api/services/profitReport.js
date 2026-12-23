// The numbers behind the MCP tool get_profit_report: profit over a date range,
// by month, buyer, store, card or product. Pure: rows in, plain object out.
//
// Same rules as Cash Flow and the Dashboard (saleEconomics, isRealizedSale,
// payoutStatus, UTC days), so with sale dates and unpaid sales included,
// net_revenue is Cash Flow's Sold tile and expenses its expenses for the range.
const { decimal, saleEconomics, isRealizedSale } = require('./decimalFinance');
const { payoutStatus } = require('./payoutStatus');
const { withExactFields, MAPPINGS } = require('./decimalRead');
const { exactSale, paidDateOf } = require('./cashFlow');

const GROUPS = ['month', 'buyer', 'store', 'card', 'product'];
const DATE_BASES = ['sale_date', 'payout_date'];

const dayOf = (d) => (d ? new Date(d).toISOString().slice(0, 10) : null);
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const monthGroup = (day) => ({ key: day.slice(0, 7), label: `${MONTHS[Number(day.slice(5, 7)) - 1]} ${day.slice(0, 4)}` });
const named = (id, row, none) => (id ? { key: id, label: row?.name || none } : { key: 'none', label: none });

const saleGroup = {
  month: (sale, day) => monthGroup(day),
  // "buyer" as everywhere in the MCP tools: the sale's marketplace or cash-out.
  buyer: (sale) => named(sale.platform_id, sale.platform, 'Unknown'),
  store: (sale) => named(sale.inventory.vendor_id, sale.inventory.vendor, 'No store'),
  card: (sale) => named(sale.inventory.payment_method_id, sale.inventory.payment_method, 'No card'),
  product: (sale) => {
    const label = String(sale.inventory.product_name || '').trim() || 'Unnamed';
    return { key: label.toLowerCase(), label };
  },
};
// Which group an expense belongs to, or null when it belongs to none of them.
const expenseGroup = {
  month: (expense, day) => monthGroup(day),
  card: (expense) => (expense.payment_method_id ? named(expense.payment_method_id, expense.payment_method, 'No card') : null),
};

const MONEY = ['gross_revenue', 'platform_fees', 'shipping_labels', 'buyer_refunds', 'cogs', 'expenses', 'unallocated_expenses', 'realized_gross_profit', 'unpaid_gross_profit', 'cashback'];
const emptySums = () => ({ sale_count: 0, units_sold: 0, ...Object.fromEntries(MONEY.map((k) => [k, decimal(0)])) });

// Rounded once, from the exact sums.
function present(sum) {
  const money = (v) => v.toDecimalPlaces(2).toNumber();
  const fees = sum.platform_fees.plus(sum.shipping_labels).plus(sum.buyer_refunds);
  const netRevenue = sum.gross_revenue.minus(fees);
  const grossProfit = netRevenue.minus(sum.cogs);
  const netProfit = grossProfit.minus(sum.expenses);
  return {
    sale_count: sum.sale_count,
    units_sold: sum.units_sold,
    gross_revenue: money(sum.gross_revenue),
    fees: money(fees),
    platform_fees: money(sum.platform_fees),
    shipping_labels: money(sum.shipping_labels),
    buyer_refunds: money(sum.buyer_refunds),
    net_revenue: money(netRevenue),
    cogs: money(sum.cogs),
    gross_profit: money(grossProfit),
    expenses: money(sum.expenses),
    net_profit: money(netProfit),
    realized_gross_profit: money(sum.realized_gross_profit),
    unpaid_gross_profit: money(sum.unpaid_gross_profit),
    realized_net_profit: money(sum.realized_gross_profit.minus(sum.expenses)),
    cashback: money(sum.cashback),
    net_profit_with_cashback: money(netProfit.plus(sum.cashback)),
  };
}

// sales: rows with inventory (vendor, payment_method) and platform.
// expenses: rows with payment_method. Dates are YYYY-MM-DD, both included.
function profitReport({ sales, expenses }, {
  startDate = null, endDate, groupBy = 'month', dateBasis = 'sale_date', includeUnpaid = true,
}) {
  const inside = (day) => Boolean(day) && (!startDate || day >= startDate) && day <= endDate;
  const totals = emptySums();
  const groups = new Map();
  const groupFor = ({ key, label }) => {
    if (!groups.has(key)) groups.set(key, { key, label, ...emptySums() });
    return groups.get(key);
  };
  const leftOut = { sale_count: 0, net_revenue: decimal(0) };

  for (const raw of sales) {
    if (!isRealizedSale(raw)) continue;
    const sale = exactSale(raw);
    const unpaid = payoutStatus(sale) === 'unpaid';
    const econ = saleEconomics(sale.inventory, sale);
    // An unpaid sale has no payout date, so a report by payout date can't
    // place it: it is counted in unpaid_left_out instead of vanishing.
    if (unpaid && (!includeUnpaid || dateBasis === 'payout_date')) {
      if (dateBasis === 'payout_date' || inside(dayOf(sale.sale_date))) {
        leftOut.sale_count += 1;
        leftOut.net_revenue = leftOut.net_revenue.plus(econ.revenue);
      }
      continue;
    }
    const day = dayOf(dateBasis === 'payout_date' ? paidDateOf(sale) : sale.sale_date);
    if (!inside(day)) continue;
    const qty = Number(sale.quantity) || 0;
    for (const sum of [totals, groupFor(saleGroup[groupBy](sale, day))]) {
      const add = (key, value) => { sum[key] = sum[key].plus(value); };
      sum.sale_count += 1;
      sum.units_sold += qty;
      add('gross_revenue', decimal(sale.unit_price || 0).times(qty));
      add('platform_fees', decimal(sale.commission_fee || 0));
      add('shipping_labels', decimal(sale.sale_shipping || 0));
      add('buyer_refunds', decimal(sale.refunded_amount || 0));
      add('cogs', econ.cost);
      add(unpaid ? 'unpaid_gross_profit' : 'realized_gross_profit', econ.grossProfit);
      add('cashback', econ.cashback);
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

  const rows = [...groups.values()].map((sum) => ({ key: sum.key, label: sum.label, ...present(sum) }));
  rows.sort(groupBy === 'month'
    ? (a, b) => a.key.localeCompare(b.key)
    : (a, b) => b.net_profit - a.net_profit || a.label.localeCompare(b.label));
  return {
    filters: { start_date: startDate, end_date: endDate, group_by: groupBy, date_basis: dateBasis, include_unpaid: includeUnpaid },
    totals: { ...present(totals), unallocated_expenses: totals.unallocated_expenses.toDecimalPlaces(2).toNumber() },
    groups: rows,
    unpaid_left_out: { sale_count: leftOut.sale_count, net_revenue: leftOut.net_revenue.toDecimalPlaces(2).toNumber() },
  };
}

module.exports = { profitReport, PROFIT_GROUPS: GROUPS, DATE_BASES };
