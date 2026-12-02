// Cancelling a purchase, shared by the website's Cancel action, the AI's
// void_purchase tool and the To-Do review of old cancels.
//
// The store either never charged you (the order never happened: no stock, and
// it counts nowhere) or charged you and gave the money back (the rest of the
// charge is recorded as one refund dated today, so the card still shows the
// charge and the credit). Both are one Activity entry that undo reverses.
const { decimal, grossBatchCost, isRealizedSale } = require('./decimalFinance');
const { withExactFields, MAPPINGS } = require('./decimalRead');
const statusTransitions = require('./statusTransitions');
const { refundPurchaseInTx } = require('./refunds');
const activityLog = require('./activityLog');

const requestError = (status, message) => Object.assign(new Error(message), { status });

const refundIds = async (tx, inventoryId) =>
  (await tx.refund.findMany({ where: { inventory_id: inventoryId }, select: { id: true } })).map((r) => r.id);

/**
 * Runs inside the caller's transaction.
 *   record   the purchase as read (owned by userId)
 *   charged  true when the store charged you
 * Returns { result: { record, refund, transition }, activity }.
 */
async function cancelPurchase(tx, userId, record, { charged, now = new Date(), source, voidReason } = {}) {
  if (record.cancelled_at || record.cancel_kind) throw requestError(409, 'This purchase was already cancelled');
  const sales = await tx.sales.findMany({ where: { inventory_id: record.id } });
  if (sales.some((sale) => isRealizedSale(sale) && statusTransitions.unitsHeld(sale) > 0)) {
    throw requestError(409, 'Cancel the sale first');
  }

  return activityLog.trackChange(tx, userId, {
    action: 'cancel',
    recordType: 'purchase',
    recordId: record.id,
    source,
    refs: async (t) => ({ inventory: [record.id], refund: await refundIds(t, record.id) }),
  }, async () => {
    let refund = null;
    if (charged) {
      const inv = withExactFields(record, MAPPINGS.inventory);
      const amount = grossBatchCost(inv).minus(decimal(inv.refunded_amount || 0)).toDecimalPlaces(2);
      if (amount.greaterThan(0)) {
        const quantity = Number(record.qty_on_hand) || 0;
        ({ refund } = await refundPurchaseInTx(tx, userId, record.id, amount, quantity, {
          user_id: userId, amount: amount.toFixed(2), quantity, date: now, note: 'Order cancelled',
        }));
      }
    }
    const transition = await statusTransitions.applyTransition(tx, 'inventory', record, 'cancel', {
      user_id: userId, now, charged: charged === true, void_reason: voidReason,
    });
    return { record: transition.record, refund, transition };
  });
}

module.exports = { cancelPurchase };
