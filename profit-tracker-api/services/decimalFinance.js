// Backend-only exact-decimal mirror of shared/finance.mjs, for routes that
// aggregate money across many rows (analytics, credit card, receipts).
// shared/finance.mjs stays float-based because it's isomorphic (the frontend
// imports it too, for live previews) and can't depend on Prisma.Decimal.
//
// Aggregating in Decimal and converting to Number only once, at the JSON
// response boundary, is what Task 7 means by "exact by construction": every
// number a client receives is already rounded correctly, with no float
// accumulation error from summing many rows along the way.
const { Decimal, decimal } = require('./money');
const { withExactFields, MAPPINGS } = require('./decimalRead');
// services/statusTransitions.js owns the excluded set (EXCLUDED_FROM_FINANCIALS)
// for both status columns, so adding or renaming an excluded status stays a
// one-line change in one file.
const { isExcludedFromFinancials } = require('./statusTransitions');

const number = (value) => Number.isFinite(Number(value)) ? Number(value) : 0;
// A sale counts toward realized revenue/profit unless EITHER status column
// excludes it. Both are checked rather than preferring the new column with the
// legacy one as a fallback, because the two are written by different paths:
// the status-workflow action endpoints write workflow_status (and, for the
// exception statuses, the legacy column alongside it), while the legacy status
// dropdown in the UI still writes only `status` -- on a sale that already has a
// workflow_status from its creation. Preferring one column alone would let a
// sale cancelled through either path back into the totals. The legacy check is
// byte-for-byte the one that has always run, so every pre-existing row (all of
// which have workflow_status = NULL) is classified exactly as before.
const isRealizedSale = sale => !isExcludedFromFinancials(sale.workflow_status) && !isExcludedFromFinancials(sale.status);

// Whether a purchase counts toward money totals and stock (spend, cashback,
// card bills, goals, inventory value). A cancelled order the store never
// charged for does not count anywhere. One that was charged and then refunded
// in full counts like any return: its refund row nets it to zero. Old rows
// cancelled before cancel_kind existed (the Cancel action, or the old status
// dropdown) don't count until the owner settles them from the review list --
// the same rows Schedule C and the tax forecast already left out.
const isCancelledLabel = (value) => String(value || '').toUpperCase() === 'CANCELLED';
const isAwaitingCancelReview = (inv = {}) => !inv.cancel_kind
  && Boolean(inv.cancelled_at || isCancelledLabel(inv.status) || isCancelledLabel(inv.receiving_status));
const countsAsPurchase = (inv = {}) => {
  if (inv.cancel_kind === 'refunded') return true;
  if (inv.cancel_kind === 'not_charged') return false;
  return !isAwaitingCancelReview(inv);
};
// The same rule as a Prisma `where` fragment, for loaders that filter in the
// query. Merge it with AND when the query has an OR of its own. receiving_status
// is nullable, and `not` alone would drop NULL rows, so NULL is allowed
// explicitly. The legacy status column is written upper case by the app.
const COUNTING_PURCHASE_WHERE = Object.freeze({
  OR: [
    { cancel_kind: 'refunded' },
    { AND: [
      { cancel_kind: null },
      { cancelled_at: null },
      { status: { not: 'CANCELLED' } },
      { OR: [{ receiving_status: null }, { receiving_status: { not: 'CANCELLED' } }] },
    ] },
  ],
});

// Same refund rules as shared/finance.mjs: grossBatchCost is the receipt /
// original card charge; batchCost subtracts store refunds (refunded_amount);
// the remaining cost is spread over the units kept (qty_purchased - refunded_qty).
function grossBatchCost(inventory = {}) {
  return decimal(inventory.unit_purchase_cost || 0)
    .times(number(inventory.qty_purchased))
    .plus(decimal(inventory.sales_tax || 0))
    .plus(decimal(inventory.shipping_cost_inbound || 0))
    .plus(decimal(inventory.fees || 0))
    .minus(decimal(inventory.gift_card_amount || 0));
}

function batchCost(inventory = {}) {
  return grossBatchCost(inventory).minus(decimal(inventory.refunded_amount || 0));
}

const keptQuantity = (inventory = {}) => number(inventory.qty_purchased) - number(inventory.refunded_qty);
const keptSaleQuantity = (sale = {}) => number(sale.quantity) - number(sale.refunded_qty);

function allocatedCost(inventory = {}, quantity = 0) {
  const kept = keptQuantity(inventory);
  return kept > 0 ? batchCost(inventory).times(number(quantity)).div(kept) : new Decimal(0);
}

// Rate lookup is unchanged from shared/finance.mjs -- a single percentage
// value doesn't accumulate float error the way a running sum does, so this
// stays a plain number rather than a Decimal.
function effectiveCashbackRate(inventory = {}, today = new Date()) {
  if (inventory.cashback_rate !== null && inventory.cashback_rate !== undefined) {
    return Math.max(0, number(inventory.cashback_rate));
  }
  const card = inventory.payment_method;
  if (!card) return 0;
  let rates = card.category_rates;
  if (typeof rates === 'string') { try { rates = JSON.parse(rates); } catch { rates = []; } }
  const vendor = (inventory.vendor?.name || '').trim().toLowerCase();
  if (vendor && Array.isArray(rates)) {
    const match = rates.find(rate => {
      const store = typeof rate?.store === 'string' ? rate.store.trim().toLowerCase() : '';
      if (!store || !Number.isFinite(Number(rate.rate)) || number(rate.rate) < 0) return false;
      if (rate.expires && (!Number.isFinite(Date.parse(rate.expires)) || new Date(rate.expires) < today)) return false;
      return vendor.includes(store) || store.includes(vendor);
    });
    if (match) return number(match.rate);
  }
  return Math.max(0, number(card.default_cashback_rate));
}

function inventoryCashback(inventory = {}, rate = effectiveCashbackRate(inventory)) {
  if (inventory.cashback_rate !== null && inventory.cashback_rate !== undefined) {
    // A snapshot is the cashback on the full charge; a refund claws back its share.
    const gross = grossBatchCost(inventory);
    const earned = Decimal.max(0, decimal(inventory.cashback_earned || 0));
    return gross.greaterThan(0) ? earned.times(Decimal.max(0, batchCost(inventory))).div(gross) : earned;
  }
  return batchCost(inventory).times(number(rate)).div(100);
}

// A purchase with a saved rate stores its cashback as an amount, so an edit
// to what the card was charged (cost, quantity, tax, shipping, fees, gift
// card) or to the rate must move that amount with it. Returns the new amount,
// or undefined when there is nothing to write: no saved rate (the cashback is
// worked out live from the card) or none of those fields changed.
const CASHBACK_BASIS_FIELDS = ['unit_purchase_cost', 'qty_purchased', 'sales_tax', 'shipping_cost_inbound', 'fees', 'gift_card_amount', 'cashback_rate'];
function recomputeCashbackEarned(before = {}, after = {}) {
  if (after.cashback_rate === null || after.cashback_rate === undefined) return undefined;
  const changed = CASHBACK_BASIS_FIELDS.some(field => number(before[field]) !== number(after[field])
    || (before[field] === null || before[field] === undefined) !== (after[field] === null || after[field] === undefined));
  if (!changed) return undefined;
  const earned = grossBatchCost(after).times(Math.max(0, number(after.cashback_rate))).div(100);
  return Decimal.max(0, earned).toDecimalPlaces(2).toNumber();
}

// The cashback amount an edit should save, or undefined to leave it alone.
// `sentEarned` is the amount the request itself carried: it wins when it is a
// new value. The detail window always sends back the amount it loaded, so an
// unchanged amount counts as not sent and the amount follows the edit.
function cashbackAfterEdit(existing = {}, data = {}, sentEarned) {
  const own = sentEarned !== undefined && sentEarned !== null && number(sentEarned) !== number(existing.cashback_earned);
  if (own) return undefined;
  return recomputeCashbackEarned(existing, { ...existing, ...data });
}

function allocatedCashback(inventory = {}, quantity = 0, rate = effectiveCashbackRate(inventory)) {
  const kept = keptQuantity(inventory);
  return kept > 0
    ? inventoryCashback(inventory, rate).times(number(quantity)).div(kept)
    : new Decimal(0);
}

// Units a sale still keeps out of stock: a partial return puts some back
// (restored_qty) while the sale keeps counting for the rest.
const heldSaleQuantity = (sale = {}) => keptSaleQuantity(sale) - number(sale.restored_qty);

function saleEconomics(inventory = {}, sale = {}, rate = effectiveCashbackRate(inventory)) {
  const kept = heldSaleQuantity(sale);
  const cost = allocatedCost(inventory, kept);
  const revenue = decimal(sale.unit_price || 0).times(number(sale.quantity))
    .minus(decimal(sale.commission_fee || 0))
    .minus(decimal(sale.sale_shipping || 0))
    .minus(decimal(sale.refunded_amount || 0));
  const cashback = allocatedCashback(inventory, kept, rate);
  const grossProfit = revenue.minus(cost);
  return { cost, revenue, cashback, grossProfit, netProfit: grossProfit.plus(cashback) };
}

// What a sale's payout should be: its revenue (price less fees, the label and
// buyer refunds), except that a label paid by card never came out of the
// payout, so it is added back. Mark Paid prefills, the Owed list and
// Completed all use this; the label stays a cost in profit either way.
function expectedPayout(sale = {}) {
  const { revenue } = saleEconomics({}, sale);
  return sale.sale_shipping_payment_method_id ? revenue.plus(decimal(sale.sale_shipping || 0)) : revenue;
}

// The same, from the exact Decimal price columns of a sale row read straight
// from the database (its Float columns can be off by a fraction of a cent).
// Mark Paid uses it to work out how short a payment is.
const exactExpectedPayout = (sale = {}) => expectedPayout(withExactFields(sale, MAPPINGS.sales));

module.exports = { Decimal, decimal, isRealizedSale, countsAsPurchase, isAwaitingCancelReview, COUNTING_PURCHASE_WHERE, grossBatchCost, batchCost, keptQuantity, keptSaleQuantity, heldSaleQuantity, allocatedCost, effectiveCashbackRate, inventoryCashback, recomputeCashbackEarned, cashbackAfterEdit, allocatedCashback, saleEconomics, expectedPayout, exactExpectedPayout };
