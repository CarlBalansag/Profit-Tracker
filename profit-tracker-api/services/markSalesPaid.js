// Bulk "mark paid from one deposit" for sales. Shared by the session-authed
// POST /api/sales/mark-paid-batch route and the MCP mark_sale_paid tool, so
// there is exactly one place that owns: ownership checks, eligibility checks,
// and how a deposit smaller than the sales it covers gets split across them.
const prisma = require('../prisma');
const { paidToNames } = require('./payoutDefaults');
const { Decimal, decimal } = require('./money');
const { exactExpectedPayout } = require('./decimalFinance');
const statusTransitions = require('./statusTransitions');
const activityLog = require('./activityLog');

const requestError = (status, message) => Object.assign(new Error(message), { status });

// Proportional, cumulative-boundary allocation (same technique as
// services/money.js's allocate(), generalized from unit counts to arbitrary
// weights): rounding each sale's share independently can make the parts miss
// the total by a cent. Rounding the running total at each boundary and taking
// the difference guarantees the parts always sum to exactly `total`.
function allocateByWeight(total, weights) {
  const sumWeights = weights.reduce((sum, w) => sum.plus(w), decimal(0));
  if (sumWeights.isZero()) return weights.map(() => decimal(0));
  let cumulativeRounded = decimal(0);
  let cumulativeWeight = decimal(0);
  return weights.map((weight) => {
    cumulativeWeight = cumulativeWeight.plus(weight);
    const cumulativeShare = total.times(cumulativeWeight).div(sumWeights).toDecimalPlaces(2);
    const share = cumulativeShare.minus(cumulativeRounded);
    cumulativeRounded = cumulativeShare;
    return share;
  });
}

// A sale already at PAID (or a legacy PAID/COMPLETED row with no workflow
// status) that got there by a status change alone, so no payment was ever
// recorded. mark_paid is not offered on PAID, so without this there would be
// no way to add the payout details afterwards.
const LEGACY_PAID = new Set(['PAID', 'COMPLETED']);
function needsPayoutBackfill(sale) {
  if (sale.paid_at) return false;
  if (sale.workflow_status === 'PAID') return true;
  return !sale.workflow_status && LEGACY_PAID.has(String(sale.status || '').toUpperCase());
}

// Paid with a date but no amount: the amount can still be added.
const needsAmount = (sale) => Boolean(sale.paid_at) && (sale.paid_amount === null || sale.paid_amount === undefined)
  && LEGACY_PAID.has(String(sale.workflow_status || sale.status || '').toUpperCase());

const isPayable = (sale) => statusTransitions.isActionAllowed(sale, 'sale', 'mark_paid') || needsPayoutBackfill(sale) || needsAmount(sale);

// Steps a sale can be moved straight to Completed from (the Dashboard
// pipeline's Completed option): any step of a normal path but Paid itself.
// Cancelled, returned and disputed sales are not.
const PATH_STEPS = new Set(Object.values(statusTransitions.SALE_STATUSES_BY_WORKFLOW).flat().filter((s) => s !== 'PAID'));
// A row from before the status workflow has no workflow_status: its step is
// what its legacy status stands for (as the pipeline places it).
const stepOf = (sale) => sale.workflow_status
  || statusTransitions.legacyWorkflowStatus(sale.status, statusTransitions.resolveSaleWorkflow(sale.workflow_type || sale.platform?.workflow_preset));
const isCompletable = (sale) => isPayable(sale) || (PATH_STEPS.has(stepOf(sale)) && !sale.paid_at);

// payoutDate: Date. payoutAmount: string|number. payoutAccount/payoutReference: string|null.
// source: who made the change, for the Activity log ('web' | 'assistant' | 'email').
// client: the Prisma client to use (the email sync passes its own).
// Returns { sales, activity }: the updated rows and the one Activity entry
// that covers the whole deposit (undoing it un-pays every sale it paid).
// fromAnyStep: also pay sales on an earlier step of their path (moved straight
// to Completed); they go to PAID like the rest.
async function markSalesPaid({ userId, saleIds, payoutDate, payoutAmount, payoutAccount, payoutReference, source = 'web', client = prisma, extra, fromAnyStep = false }) {
  if (!Array.isArray(saleIds) || saleIds.length === 0) throw requestError(400, 'sale_ids must be a non-empty array');
  const uniqueIds = [...new Set(saleIds)];
  const deposit = decimal(payoutAmount);
  if (deposit.isNegative()) throw requestError(400, 'payout_amount cannot be negative');

  return client.$transaction(async (tx) => {
    const sales = await tx.sales.findMany({
      where: { id: { in: uniqueIds } },
      include: { inventory: true, platform: true },
    });
    const foundIds = new Set(sales.map((s) => s.id));
    const missing = uniqueIds.filter((id) => !foundIds.has(id));
    if (missing.length) throw requestError(404, `Sale(s) not found: ${missing.join(', ')}`);

    const foreign = sales.filter((s) => s.inventory.user_id !== userId);
    if (foreign.length) throw requestError(404, `Sale(s) not found or access denied: ${foreign.map((s) => s.id).join(', ')}`);

    const notPayable = sales.filter((s) => !(fromAnyStep ? isCompletable(s) : isPayable(s)));
    if (notPayable.length) {
      throw requestError(409, `Sale(s) not eligible for mark_paid in their current status: ${notPayable.map((s) => s.id).join(', ')}`);
    }

    // Adding an amount to a payment already on record must not move it to
    // another day (or tax year) by accident: only a person changing that one
    // sale in the app can.
    const day = (d) => new Date(d).toISOString().slice(0, 10);
    const moved = sales.find((s) => s.paid_at && day(s.paid_at) !== day(payoutDate || new Date()));
    if (moved && !(source === 'web' && sales.length === 1)) {
      const fix = moved.paid_amount === null || moved.paid_amount === undefined ? 'Add its amount on its own, with that date.' : 'Change that payment on its own first.';
      throw requestError(409, `"${moved.inventory.product_name}" already has a payment dated ${day(moved.paid_at)}. ${fix}`);
    }

    // Preserve the order the caller asked for, not the DB's return order, so
    // the response lines up with sale_ids and rounding remainders always land
    // on the same (last) sale for a given request.
    const orderedSales = uniqueIds.map((id) => sales.find((s) => s.id === id));
    // From the exact Decimal prices, as Mark Paid on one sale does.
    const expected = orderedSales.map((sale) => exactExpectedPayout(sale));
    const expectedTotal = expected.reduce((sum, v) => sum.plus(v), decimal(0));
    const shortfallTotal = Decimal.max(0, expectedTotal.minus(deposit));
    const shortfalls = allocateByWeight(shortfallTotal, expected);
    // Money received above what was expected isn't dropped: it goes on the
    // last sale, so paid amounts always add up to the deposit.
    const overpay = Decimal.max(0, deposit.minus(expectedTotal));

    // Paid to: what was given, else what the sale has, else the debit card the
    // buyer's payouts land on (services/payoutDefaults.js).
    const paidTo = payoutAccount ? new Map() : await paidToNames(tx, userId, orderedSales.map((sale) => sale.platform_id));
    const now = new Date();
    const inventoryIds = [...new Set(orderedSales.map((sale) => sale.inventory_id))];
    const { result: updated, activity } = await activityLog.trackChange(tx, userId, {
      action: 'edit', recordType: 'sale', recordId: orderedSales[0].id, source, extra,
      refs: async () => ({ inventory: inventoryIds, sales: uniqueIds }),
    }, async () => {
      const rows = [];
      for (let i = 0; i < orderedSales.length; i++) {
        const sale = orderedSales[i];
        const shortfall = shortfalls[i];
        const paidAmount = expected[i].minus(shortfall).plus(i === orderedSales.length - 1 ? overpay : 0);
        const data = {
          paid_at: payoutDate || now,
          paid_amount: paidAmount.toNumber(),
          // Adding the amount to a sale paid earlier keeps its reference.
          paid_reference: payoutReference || (sale.paid_at ? sale.paid_reference : null) || null,
          payout_account: payoutAccount || sale.payout_account || paidTo.get(sale.platform_id) || null,
          payout_short_amount: shortfall.gt(0) ? shortfall.toNumber() : null,
        };
        // Mirrors statusTransitions.SALE_TRANSITIONS.mark_paid: payment before
        // handoff is recorded but a DIRECT_LOCAL sale stays actionable until the
        // item actually changes hands. A backfill onto a sale already PAID
        // leaves its status (and when it changed) alone.
        if ((fromAnyStep || sale.workflow_status !== 'AWAITING_HANDOFF') && sale.workflow_status !== 'PAID') {
          data.workflow_status = 'PAID';
          data.workflow_status_changed_at = now;
        }
        rows.push(await tx.sales.update({ where: { id: sale.id }, data }));
      }
      return rows;
    });
    return { sales: updated, activity };
  });
}

module.exports = { markSalesPaid, allocateByWeight, needsPayoutBackfill, isCompletable };
