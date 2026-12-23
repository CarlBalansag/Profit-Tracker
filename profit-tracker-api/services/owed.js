// What a sale still owes you, by Cash Flow's rule. Shared by Cash Flow, the
// Dashboard's Owed to You card, the To-Do list's waiting payments and the MCP
// tools (receivablesSummary below) so they always agree.
const { decimal, isRealizedSale, expectedPayout } = require('./decimalFinance');
const { payoutStatus } = require('./payoutStatus');
const { withExactFields, MAPPINGS } = require('./decimalRead');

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

// What is still to come for a sale: its expected payout, or the short part of
// a short-paid one. Zero when it's paid in full or not a real sale.
const unpaidAmount = (sale) => {
  if (!isRealizedSale(sale)) return decimal(0);
  const status = payoutStatus(sale);
  if (status === 'paid') return decimal(0);
  const amount = status === 'partial' ? decimal(sale.payout_short_amount || 0) : expectedPayout(sale);
  return amount.gt(0) ? amount : decimal(0);
};

// Owed to you: unpaid and already taken in.
const owedAmount = (sale) => (onTheWayStep(sale) ? decimal(0) : unpaidAmount(sale));

// Everything still owed, added up by who pays (the sale's marketplace or
// cash-out). One calculation behind get_unpaid_by_buyer, get_cashflow_summary
// and the To-Do list's waiting payments. Two parts that add up to `total`:
//   owed_now    the buyer or cash-out has taken the item in (or paid short)
//   on_the_way  sold, but not shipped or not taken in yet
// `sales` are rows with their platform. Cancelled, voided, returned and
// disputed sales owe nothing. Counts are sale records, one per item.
function receivablesSummary(sales) {
  const part = () => ({ total: decimal(0), owed_now: decimal(0), on_the_way: decimal(0), sale_count: 0, owed_now_count: 0, on_the_way_count: 0 });
  const all = part();
  const byPayer = new Map();
  for (const raw of sales) {
    if (raw.voided_at || raw.cancelled_at) continue;
    const sale = withExactFields(raw, MAPPINGS.sales);
    const amount = unpaidAmount(sale);
    if (!amount.gt(0)) continue;
    const key = sale.platform_id || 'none';
    if (!byPayer.has(key)) byPayer.set(key, { platform_id: sale.platform_id || null, platform: sale.platform || null, ...part(), sales: [] });
    const payer = byPayer.get(key);
    const where = onTheWayStep(sale) ? 'on_the_way' : 'owed_now';
    for (const sum of [all, payer]) {
      sum.total = sum.total.plus(amount);
      sum[where] = sum[where].plus(amount);
      sum.sale_count += 1;
      sum[`${where}_count`] += 1;
    }
    payer.sales.push({ sale: raw, amount, owed_now: where === 'owed_now' });
  }
  const rounded = (sum) => ({
    ...sum,
    total: sum.total.toDecimalPlaces(2).toNumber(),
    owed_now: sum.owed_now.toDecimalPlaces(2).toNumber(),
    on_the_way: sum.on_the_way.toDecimalPlaces(2).toNumber(),
  });
  return { ...rounded(all), payers: [...byPayer.values()].map(rounded).sort((a, b) => b.total - a.total) };
}

// The Prisma filter for sales that can still owe something: no payment
// recorded, or one that came in short.
const UNPAID_SALE_WHERE = Object.freeze({ OR: [{ paid_at: null }, { payout_short_amount: { gt: 0 } }] });

module.exports = { onTheWayStep, unpaidAmount, owedAmount, receivablesSummary, UNPAID_SALE_WHERE };
