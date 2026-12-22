import { allocatedCost, allocatedCashback, effectiveCashbackRate, saleEconomics, isRealizedSale, keptQuantity, heldSaleQuantity, countsAsPurchase } from '../../../shared/finance.mjs';
import { purchaseDisplayStatus, partlySoldText, purchaseArrivalStatus, purchaseEditStatus, saleShownStatus } from './purchaseSold';

// The rows Transactions lists, and that the transaction detail window opens
// with. Built here so any page can open that window for a purchase or a sale.

// Which sales group a sale belongs to. A store set up as a cashout counts as
// one even on an old sale saved before sales had a workflow.
export const saleKind = (sale) => {
  if (sale.workflow_type === 'CASHOUT' || sale.platform?.type === 'Cashout') return 'cashout';
  if (sale.workflow_type === 'DIRECT_LOCAL') return 'local';
  return 'marketplace';
};

// The purchase as it happened: every unit bought, and what it cost less store
// refunds. It stays listed sold or not.
export function purchaseRow(inv) {
  const keptUnits = keptQuantity(inv);
  // A cancel you weren't charged for counts in no total (as on the Dashboard);
  // any cancel shows as Cancelled, whatever arrival status it had.
  const counts = countsAsPurchase(inv);
  const cancelled = Boolean(inv.cancelled_at || inv.cancel_kind);
  return {
    id: inv.id + '_unsold',
    rawId: inv.id,
    saleId: null,
    isSale: false,
    date: inv.purchase_date ? new Date(inv.purchase_date).toLocaleDateString() : '—',
    rawDate: inv.purchase_date || null,
    product: inv.product_name,
    vendor: inv.vendor?.name || 'Direct',
    vendorId: inv.vendor_id || '',
    platform: '',
    platformId: '',
    qty: Number(inv.qty_purchased) || 0,
    rawQtyOnHand: inv.qty_on_hand,
    rawQtyPurchased: inv.qty_purchased,
    rawCost: inv.unit_purchase_cost,
    cost: counts ? allocatedCost(inv, keptUnits) : 0,
    rawSale: null,
    sale: null,
    profit: null,
    cashback: counts ? allocatedCashback(inv, keptUnits, effectiveCashbackRate(inv)) : 0,
    payment: inv.payment_method?.name || '',
    paymentMethodId: inv.payment_method_id || '',
    status: inv.status || 'PURCHASED',
    // Shown: the arrival status Statuses uses, or Sold once none are left.
    displayStatus: cancelled ? 'CANCELLED' : purchaseDisplayStatus(inv, purchaseArrivalStatus(inv)),
    editStatus: purchaseEditStatus(inv),
    soldText: partlySoldText(inv),
    tax: Number(inv.sales_tax) || 0,
    shipping: Number(inv.shipping_cost_inbound) || 0,
    category: inv.category || null,
    tracking_number: inv.tracking_number || null,
    account: inv.account?.name || '',
    refundedAmount: Number(inv.refunded_amount) || 0,
    refundedUnits: Number(inv.refunded_qty) || 0,
    orderNumber: inv.order_number || null,
    cancelled,
    notes: inv.notes || null,
  };
}

// One sale of a purchase, with its share of the purchase's tax, shipping and cost.
export function saleRow(inv, sale) {
  // Per kept unit: units sent back to the store no longer carry any cost.
  const keptUnits = keptQuantity(inv);
  const unitTax = keptUnits > 0 ? inv.sales_tax / keptUnits : 0;
  const unitInboundShipping = keptUnits > 0 ? inv.shipping_cost_inbound / keptUnits : 0;
  // Only units still out of stock count: restored units already carry their
  // cost on the purchase row, and counting them here too adds them twice.
  const heldUnits = heldSaleQuantity(sale);
  const economics = saleEconomics(inv, sale);
  return {
    id: sale.id,
    rawId: inv.id,
    saleId: sale.id,
    isSale: true,
    date: sale.sale_date ? new Date(sale.sale_date).toLocaleDateString() : '—',
    rawDate: sale.sale_date || null,
    product: inv.product_name,
    vendor: inv.vendor?.name || 'Direct',
    vendorId: inv.vendor_id || '',
    platform: sale.platform?.name || '',
    platformId: sale.platform_id || '',
    qty: sale.quantity,
    rawQtyOnHand: inv.qty_on_hand,
    rawQtyPurchased: inv.qty_purchased,
    rawCost: inv.unit_purchase_cost,
    cost: allocatedCost(inv, heldUnits),
    soldUnits: isRealizedSale(sale) ? heldSaleQuantity(sale) : 0,
    restoredUnits: Number(sale.restored_qty) || 0,
    rawSale: sale.unit_price,
    sale: sale.unit_price * sale.quantity,
    profit: isRealizedSale(sale) ? economics.netProfit : 0,
    cashback: economics.cashback,
    fees: (Number(sale.commission_fee) || 0) + (Number(sale.sale_shipping) || 0),
    payment: inv.payment_method?.name || '',
    paymentMethodId: inv.payment_method_id || '',
    status: sale.status || 'SOLD',
    // Shown and edited: the sale's step on Statuses.
    displayStatus: saleShownStatus(sale),
    editStatus: sale.workflow_status || undefined,
    workflowType: sale.workflow_type || null,
    saleKind: saleKind(sale),
    tax: unitTax * heldUnits,
    shipping: unitInboundShipping * heldUnits,
    category: inv.category || null,
    tracking_number: inv.tracking_number || null,
    saleTracking: sale.tracking_number || null,
    account: inv.account?.name || '',
    rawCommission: sale.commission_fee,
    refundedAmount: Number(sale.refunded_amount) || 0,
    refundedUnits: Number(sale.refunded_qty) || 0,
    rawSaleDate: sale.sale_date,
    rawPayoutDate: sale.payout_date,
    saleGroupId: sale.sale_group_id || null,
    // The purchase's order number, for the Order # column (the receipt tag reads buy rows only).
    orderNumber: inv.order_number || null,
    notes: inv.notes || null,
    buyer: sale.buyer?.name || '',
    shipOut: Number(sale.sale_shipping) || 0,
    taxCollected: Number(sale.sale_tax_collected) || 0,
    paidAt: sale.paid_at || null,
    paidAmount: sale.paid_amount != null ? Number(sale.paid_amount) : null,
    payoutAccount: sale.payout_account || '',
    extraSaleTracking: sale.extra_tracking_numbers || [],
    // Second numbers of boxes that change carrier (FedEx, then USPS).
    handoffTracking: (sale.handoff_tracking_numbers || []).filter(Boolean),
  };
}

// The row for one purchase (no saleId) or one of its sales. A sale id the
// purchase doesn't have falls back to the purchase, so the window still opens
// on the right item.
export function transactionRow(inv, saleId = null) {
  if (!inv) return null;
  const sale = saleId ? (inv.sales || []).find(s => String(s.id) === String(saleId)) : null;
  return sale ? saleRow(inv, sale) : purchaseRow(inv);
}

// Same, looked up in a list of purchases (the inventory list every page shares).
export function findTransactionRow(inventory, { inventoryId, saleId = null } = {}) {
  if (!inventoryId || !Array.isArray(inventory)) return null;
  const inv = inventory.find(item => String(item.id) === String(inventoryId));
  return transactionRow(inv, saleId);
}
