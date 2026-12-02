// Current product convention: batch overhead, gift cards, and snapshotted
// transaction cashback are allocated by units. Legacy purchases without a
// snapshot continue to fall back to the current stored card configuration.
const number = value => Number.isFinite(Number(value)) ? Number(value) : 0;
// Deliberate copy of profit-tracker-api/services/statusTransitions.js
// EXCLUDED_FROM_FINANCIALS: this module is isomorphic (the Vite frontend imports
// it for live previews) and so cannot require a CommonJS backend service. The
// two are pinned together by profit-tracker-api/test/statusFinancialExclusion.test.mjs.
const EXCLUDED_FROM_FINANCIALS = ['CANCELLED', 'RETURNED', 'DISPUTED'];
export const isExcludedFromFinancials = status => EXCLUDED_FROM_FINANCIALS.includes(String(status || '').toUpperCase());
// Both status columns are checked, matching services/decimalFinance.js exactly:
// the new status-workflow actions write workflow_status, the legacy status
// dropdown still writes `status`, and a sale excluded by either must not count.
export const isRealizedSale = sale => !isExcludedFromFinancials(sale.workflow_status) && !isExcludedFromFinancials(sale.status);
// Whether a purchase counts toward money totals and stock. Mirrors
// countsAsPurchase in profit-tracker-api/services/decimalFinance.js (pinned by
// test/cancelledPurchaseRule.test.mjs): a cancel you weren't charged for never
// counts, a charged-and-refunded cancel counts (its refund nets it), and old
// cancels with no cancel_kind don't count until reviewed.
const isCancelledLabel = value => String(value || '').toUpperCase() === 'CANCELLED';
export const countsAsPurchase = (inv = {}) => {
  if (inv.cancel_kind === 'refunded') return true;
  if (inv.cancel_kind === 'not_charged') return false;
  return !(inv.cancelled_at || isCancelledLabel(inv.status) || isCancelledLabel(inv.receiving_status));
};
// What the purchase cost before any refund -- the amount on the receipt and
// the amount the card was originally charged.
export function grossBatchCost(inventory = {}) {
  return number(inventory.unit_purchase_cost) * number(inventory.qty_purchased)
    + number(inventory.sales_tax) + number(inventory.shipping_cost_inbound)
    + number(inventory.fees) - number(inventory.gift_card_amount);
}
// Refunds from the store (refunded_amount, the running total of the purchase's
// Refund rows) lower what the batch cost; units sent back (refunded_qty) leave
// the batch, so the remaining cost is spread over the units actually kept.
export function batchCost(inventory = {}) {
  return grossBatchCost(inventory) - number(inventory.refunded_amount);
}
// The store refunded the whole cost but the item was kept and is still in
// stock: it sells at $0 cost (and $0 cashback). Shown as a tag, not an error.
export function isRefundedInFull(inventory = {}) {
  const gross = grossBatchCost(inventory);
  return gross > 0 && number(inventory.refunded_amount) >= gross - 0.005 && number(inventory.qty_on_hand) > 0;
}
export const keptQuantity = (inventory = {}) => number(inventory.qty_purchased) - number(inventory.refunded_qty);
export function allocatedCost(inventory = {}, quantity = 0) {
  const kept = keptQuantity(inventory);
  return kept > 0 ? batchCost(inventory) * number(quantity) / kept : 0;
}
export function effectiveCashbackRate(inventory = {}, today = new Date()) {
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
export function inventoryCashback(inventory = {}, rate = effectiveCashbackRate(inventory)) {
  if (inventory.cashback_rate !== null && inventory.cashback_rate !== undefined) {
    // A snapshot is the cashback on the full charge; a refund claws back its share.
    const gross = grossBatchCost(inventory);
    const earned = Math.max(0, number(inventory.cashback_earned));
    return gross > 0 ? earned * Math.max(0, batchCost(inventory)) / gross : earned;
  }
  return batchCost(inventory) * number(rate) / 100;
}
export function allocatedCashback(inventory = {}, quantity = 0, rate = effectiveCashbackRate(inventory)) {
  const kept = keptQuantity(inventory);
  return kept > 0 ? inventoryCashback(inventory, rate) * number(quantity) / kept : 0;
}
// Units of a sale the buyer did not send back. Returned units are back in
// stock, so their cost belongs to inventory again, not to this sale.
export const keptSaleQuantity = (sale = {}) => number(sale.quantity) - number(sale.refunded_qty);
// Units a sale still keeps out of stock: a cancel, void or return action also
// puts units back (restored_qty), and their cost then sits on the purchase's
// on-hand row. Mirrors unitsHeld in services/statusTransitions.js.
export const heldSaleQuantity = (sale = {}) => keptSaleQuantity(sale) - number(sale.restored_qty);
// Cents the same way the API rounds (half away from zero, on the decimal value),
// so a total summed in the browser shows the same figure the API reports. Going
// through toFixed(6) drops the binary noise a long float sum picks up, and the
// exponent strings shift the decimal point without adding any more of it.
export function roundCents(value) {
  const amount = number(value);
  const cents = Math.round(Number(`${Math.abs(Number(amount.toFixed(6)))}e2`));
  return (Math.sign(amount) * Number(`${cents}e-2`)) || 0;
}
export function saleEconomics(inventory = {}, sale = {}, rate = effectiveCashbackRate(inventory)) {
  // Units a partial return put back in stock aren't this sale's cost any more.
  const kept = heldSaleQuantity(sale);
  const cost = allocatedCost(inventory, kept);
  // Refunds to the buyer come off revenue; fees and the label stay as costs.
  const revenue = number(sale.unit_price) * number(sale.quantity) - number(sale.commission_fee) - number(sale.sale_shipping)
    - number(sale.refunded_amount);
  const cashback = allocatedCashback(inventory, kept, rate);
  const grossProfit = revenue - cost;
  return { cost, revenue, cashback, grossProfit, netProfit: grossProfit + cashback };
}
// Mirror of services/decimalFinance.js expectedPayout: revenue, plus the
// label when a card paid it (it never came out of the payout).
export function expectedPayout(sale = {}) {
  const { revenue } = saleEconomics({}, sale);
  return sale.sale_shipping_payment_method_id ? revenue + number(sale.sale_shipping) : revenue;
}
export function realizedSummary(inventory = {}, sales = [], rate = effectiveCashbackRate(inventory)) {
  return sales.filter(isRealizedSale).reduce((totals, sale) => {
    const economics = saleEconomics(inventory, sale, rate);
    for (const key of Object.keys(totals)) totals[key] += economics[key];
    return totals;
  }, { cost: 0, revenue: 0, cashback: 0, grossProfit: 0, netProfit: 0 });
}
