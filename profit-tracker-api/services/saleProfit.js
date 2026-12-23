// One sale's money, piece by piece, for get_item_profit and get_profit_report,
// so the two always do the same sum:
//   revenue - fees - shipping - refunds - cost = profit (cashback apart)
// Priced with saleEconomics, like the analytics pages. `cost` already has the
// purchase's tax, fees and inbound shipping in it.
const { decimal, saleEconomics } = require('./decimalFinance');

function saleParts(inv, sale) {
  const econ = saleEconomics(inv, sale);
  const revenue = decimal(sale.unit_price || 0).times(Number(sale.quantity) || 0);
  const fees = decimal(sale.commission_fee || 0);
  const shipping = decimal(sale.sale_shipping || 0);
  const refunds = decimal(sale.refunded_amount || 0);
  const net = revenue.minus(fees).minus(shipping).minus(refunds);
  return { revenue, fees, shipping, refunds, net, cost: econ.cost, profit: net.minus(econ.cost), cashback: econ.cashback };
}

// Return on cost as a percentage, or null when nothing was spent.
const roiPct = (profit, cost) => (cost.isZero() ? null : profit.div(cost).times(100).toDecimalPlaces(2).toNumber());

module.exports = { saleParts, roiPct };
