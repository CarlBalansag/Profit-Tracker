// What a sale still owes you, by Cash Flow's rule. Shared by Cash Flow and the
// Dashboard's Owed to You card so the two always agree.
const { decimal, isRealizedSale, expectedPayout } = require('./decimalFinance');
const { payoutStatus } = require('./payoutStatus');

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

module.exports = { onTheWayStep, unpaidAmount, owedAmount };
