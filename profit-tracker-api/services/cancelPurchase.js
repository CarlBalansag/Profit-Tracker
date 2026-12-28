// Cancelling a purchase, shared by the website's Cancel action, the AI's
// void_purchase tool and the To-Do review of old cancels.
//
// The store either never charged you (the order never happened: no stock, and
// it counts nowhere) or charged you and gave the money back (the rest of the
// charge is recorded as one refund dated today, so the card still shows the
// charge and the credit). Both are one Activity entry that undo reverses.
const { decimal, grossBatchCost } = require('./decimalFinance');
const { withExactFields, MAPPINGS } = require('./decimalRead');
const statusTransitions = require('./statusTransitions');
const { refundPurchaseInTx } = require('./refunds');
const { transitionPatch, todayFor } = require('./cardCharge');
const activityLog = require('./activityLog');

const requestError = (status, message) => Object.assign(new Error(message), { status });

// A sale that still keeps units of this purchase out of stock and may count:
// anything not voided, cancelled or returned -- a disputed sale too, since a
// won dispute counts again (statusTransitions.leaveExceptionPatch).
const CLOSED = ['CANCELLED', 'RETURNED'];
function holdsLiveUnits(sale) {
  if (sale.voided_at) return false;
  if (CLOSED.includes(String(sale.workflow_status ?? '').toUpperCase())) return false;
  if (CLOSED.includes(String(sale.status ?? '').toUpperCase())) return false;
  return statusTransitions.unitsHeld(sale) > 0;
}

const refundIds = async (tx, inventoryId) =>
  (await tx.refund.findMany({ where: { inventory_id: inventoryId }, select: { id: true } })).map((r) => r.id);

/**
 * Runs inside the caller's transaction.
 *   record   the purchase as read (owned by userId)
 *   charged  true when the store charged you
 *   review   true from the To-Do review of an old cancel (cancelled_at or a
 *            Cancelled status but no answer yet): keeps its cancel date and
 *            skips the receiving-step check, which old rows may not pass.
 * Returns { result: { record, refund, transition }, activity }.
 */
async function cancelPurchase(tx, userId, record, { charged, now = new Date(), source, voidReason, review = false } = {}) {
  if (record.cancel_kind || (!review && record.cancelled_at)) throw requestError(409, 'This purchase was already cancelled');
  const sales = await tx.sales.findMany({ where: { inventory_id: record.id } });
  if (sales.some(holdsLiveUnits)) throw requestError(409, 'Cancel the sale first');
  // Money already came back from the store, so the card was charged.
  if (!charged && decimal(record.refunded_amount || 0).greaterThan(0)) {
    throw requestError(409, 'The store already refunded part of this order, so you were charged. Pick "I was charged".');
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
          // The user's own day: on a US evening UTC is already tomorrow, and the
          // card would show the charge without its refund until midnight.
          user_id: userId, amount: amount.toFixed(2), quantity, date: await todayFor(tx, userId, record, now), note: 'Order cancelled',
        }, { cancelling: true }));
      }
    }
    if (review) {
      const data = { cancelled_at: record.cancelled_at || now, cancel_kind: charged ? 'refunded' : 'not_charged', qty_on_hand: 0 };
      const claim = await tx.inventory.updateMany({
        where: { id: record.id, user_id: userId, cancel_kind: null },
        data: { ...data, ...await transitionPatch(tx, userId, record, data, now) },
      });
      if (claim.count !== 1) throw requestError(409, 'Already sorted out');
      return { record: await tx.inventory.findUnique({ where: { id: record.id } }), refund, transition: null };
    }
    const transition = await statusTransitions.applyTransition(tx, 'inventory', record, 'cancel', {
      user_id: userId, now, charged: charged === true, void_reason: voidReason,
    });
    return { record: transition.record, refund, transition };
  });
}

module.exports = { cancelPurchase, holdsLiveUnits };
