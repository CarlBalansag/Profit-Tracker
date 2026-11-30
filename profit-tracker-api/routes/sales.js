const express = require('express');
const router = express.Router();
const prisma = require('../prisma');
const { validateBody } = require('../middleware/validate');
const { createSale, updateSale, statusActionBody } = require('../validation/schemas');
const { publishCalendarFeed } = require('../services/calendarFeed');
const { requireOwned } = require('../services/ownership');
const { checkTrackingRateLimit, refreshSharedTracking } = require('../services/tracking');
const statusTransitions = require('../services/statusTransitions');
const activityLog = require('../services/activityLog');
const { withExactFields, MAPPINGS } = require('../services/decimalRead');
const { markPaidBatch } = require('../validation/schemas');
const { markSalesPaid } = require('../services/markSalesPaid');
const { saleEconomics } = require('../services/decimalFinance');
const { z } = require('zod');
const pendingCommit = require('../services/cashouts/pendingCommit');
const cashoutCommits = require('../services/cashouts/commits');

// Task 8 read cutover: substitute each Decimal column's exact value into its
// paired Float field, for a sale and its nested inventory/platform (if included).
function exactSale(sale) {
  if (!sale) return sale;
  const result = withExactFields(sale, MAPPINGS.sales);
  if (result.inventory) result.inventory = withExactFields(result.inventory, MAPPINGS.inventory);
  if (result.platform) result.platform = withExactFields(result.platform, MAPPINGS.platform);
  return result;
}

const isAuthenticated = (req, res, next) => {
  if (req.user) return next();
  res.status(401).json({ message: 'Unauthorized' });
};

const parseLocalDate = (str) => {
  if (!str) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return new Date(str + 'T12:00:00.000Z');
  return new Date(str);
};

const requestError = (status, message) => Object.assign(new Error(message), { status });

// Checkpoint 2: every record a GET returns carries the contextual actions its
// current workflow status allows, so the client never derives them itself and
// never needs a second request after performing one. Computed, never stored.
const withActions = (sale) =>
  (sale ? { ...sale, allowed_actions: statusTransitions.allowedActions(sale, 'sale') } : sale);

// GET /api/sales
router.get('/', isAuthenticated, async (req, res, next) => {
  try {
    const sales = await prisma.sales.findMany({
      where: { inventory: { user_id: req.user.id } },
      include: { inventory: true, platform: true, buyer: true },
      orderBy: { sale_date: 'desc' }
    });
    res.json(sales.map((sale) => withActions(exactSale(sale))));
  } catch (err) {
    next(err);
  }
});

// POST /api/sales
router.post('/', isAuthenticated, validateBody(createSale), async (req, res, next) => {
  try {
    const {
      inventory_id,
      platform_id,
      buyer_id,
      quantity,
      unit_price,
      commission_fee,
      sale_shipping,
      sale_shipping_payment_method_id,
      sale_date,
      payout_date,
      status,
      taxable,
      sale_tax_collected,
      customer_tax_exempt,
      exemption_type,
      tracking_number,
    } = req.body;

    // Check ownership before opening the transaction. Stock itself is claimed
    // below with a conditional update so concurrent requests cannot oversell.
    const inv = await prisma.inventory.findUnique({ where: { id: inventory_id } });
    if (!inv || inv.user_id !== req.user.id) {
      return res.status(404).json({ error: 'Inventory not found or access denied' });
    }

    const saleQty = parseInt(quantity, 10) || 1;
    const platform = await requireOwned('platform', platform_id, req.user.id, 'Sale platform');
    await requireOwned('buyer', buyer_id, req.user.id, 'Buyer');
    await requireOwned('paymentMethod', sale_shipping_payment_method_id, req.user.id, 'Shipping label card');
    // The platform's preset is copied onto the sale now, so changing that
    // platform's default workflow later never rewrites this sale.
    const workflow_type = statusTransitions.resolveSaleWorkflow(platform && platform.workflow_preset);
    // A tracking number entered at creation time advances status the same
    // way adding one later does — unless the caller explicitly chose a status.
    // The legacy `status` column keeps the exact values it has always had; the
    // status-workflow columns are written alongside it from the same decision.
    let resolvedStatus = status || 'SOLD';
    let workflowData = { workflow_type, workflow_status: statusTransitions.legacyWorkflowStatus(resolvedStatus, workflow_type) };
    if (!status && tracking_number) {
      const advanced = statusTransitions.trackingAttached(
        'sale',
        { status: resolvedStatus, quantity: saleQty, ...workflowData },
        tracking_number,
      );
      if (advanced.legacy_status) resolvedStatus = advanced.legacy_status;
      workflowData = { ...workflowData, ...advanced.data };
    }
    // The workflow status starts its life right now, so the "last status
    // updated" stamp starts with it rather than being NULL until the first
    // action. A legacy status with no new-column equivalent resolves
    // workflow_status to null, and such a sale gets no stamp either.
    if (workflowData.workflow_status) workflowData.workflow_status_changed_at = new Date();
    // Logged as one change (the new sale + the stock it took) so it can be
    // undone from the toast or the Activity page.
    const { result: sale, activity } = await prisma.$transaction(async (tx) => activityLog.trackChange(tx, req.user.id, {
      action: 'create',
      recordType: 'sale',
      refs: async (t, created) => ({ inventory: [inventory_id], sales: created ? [created.id] : [] }),
      recordId: (created) => created.id,
    }, async () => {
      const stockClaim = await tx.inventory.updateMany({
        where: {
          id: inventory_id,
          user_id: req.user.id,
          qty_on_hand: { gte: saleQty },
        },
        data: { qty_on_hand: { decrement: saleQty } },
      });
      if (stockClaim.count !== 1) {
        throw requestError(400, 'Insufficient quantity on hand');
      }

      return tx.sales.create({
        data: {
          inventory_id,
          platform_id: platform_id || null,
          buyer_id: buyer_id || null,
          quantity: saleQty,
          unit_price: parseFloat(unit_price),
          commission_fee: parseFloat(commission_fee) || 0,
          sale_shipping: parseFloat(sale_shipping) || 0,
          sale_shipping_payment_method_id: sale_shipping_payment_method_id || null,
          sale_date: parseLocalDate(sale_date) || new Date(),
          payout_date: payout_date ? parseLocalDate(payout_date) : null,
          status: resolvedStatus,
          ...workflowData,
          taxable: taxable !== undefined ? (taxable === true || taxable === 'true') : true,
          sale_tax_collected: parseFloat(sale_tax_collected) || 0,
          customer_tax_exempt: customer_tax_exempt === true || customer_tax_exempt === 'true',
          exemption_type: exemption_type || null,
          tracking_number: tracking_number || null,
        }
      });
    }));

    await publishCalendarFeed(req.user.id);
    res.json({ ...exactSale(sale), activity_id: activity?.id ?? null });
  } catch (err) {
    next(err);
  }
});

// PUT /api/sales/:id - update a sale record inline
router.put('/:id', isAuthenticated, validateBody(updateSale), async (req, res, next) => {
  try {
    const {
      unit_price, quantity, status, commission_fee, platform_id,
      sale_shipping, sale_shipping_payment_method_id, taxable, sale_tax_collected, customer_tax_exempt, exemption_type,
      sale_date, payout_date, tracking_number,
    } = req.body;
    const existing = await prisma.sales.findUnique({
      where: { id: req.params.id },
      include: { inventory: true }
    });
    if (!existing || existing.inventory.user_id !== req.user.id) {
      return res.status(404).json({ error: 'Sale not found or access denied' });
    }
    const newQty = quantity !== undefined ? (parseInt(quantity) || existing.quantity) : existing.quantity;
    // Units the buyer sent back, or a cancel/void/return action restored, are
    // already in stock; the quantity can't drop below them.
    if (statusTransitions.unitsHeld({ ...existing, quantity: newQty }) < 0) {
      return res.status(400).json({ error: 'Quantity cannot be lower than the units already returned to stock' });
    }
    if (statusTransitions.reopensRestoredSale(existing, { status })) {
      return res.status(409).json({ error: statusTransitions.REOPEN_REFUSED_MESSAGE });
    }
    await requireOwned('platform', platform_id, req.user.id, 'Sale platform');
    await requireOwned('paymentMethod', sale_shipping_payment_method_id, req.user.id, 'Shipping label card');
    const qtyDiff = existing.quantity - newQty;

    // Adding a tracking number for the FIRST time *is* the add_outbound_tracking
    // business action, so it is only valid where that action is: a sale still
    // awaiting shipment. Editing, replacing or clearing a number the sale already
    // has is deliberately NOT gated -- correcting tracking after delivery has to
    // stay possible. A sale with no workflow_status at all (one the backfill could
    // not resolve) is not gated either: there is no stored state to judge it
    // against, and its legacy column must keep advancing exactly as it does today.
    if (tracking_number && !existing.tracking_number && existing.workflow_status
      && !statusTransitions.isActionAllowed(existing, 'sale', 'add_outbound_tracking')) {
      return res.status(400).json({ error: 'A tracking number cannot be added to a sale that is not awaiting shipment' });
    }

    // Adding a tracking number to a still-unshipped sale automatically
    // advances its status — never overrides an explicit status change in the
    // same request, and never touches a sale that's already further along.
    // The legacy column advances to exactly the value it always did; the
    // status-workflow column advances alongside it when the row has one.
    let resolvedStatus = status !== undefined ? status : existing.status;
    const workflowData = {};
    if (status === undefined && tracking_number && !existing.tracking_number) {
      const advanced = statusTransitions.trackingAttached('sale', existing, tracking_number);
      if (advanced.legacy_status) resolvedStatus = advanced.legacy_status;
      Object.assign(workflowData, advanced.data);
      // An auto-advance here is a real workflow-status change, so it carries the
      // same "last status updated" stamp an action endpoint would write.
      if (advanced.data.workflow_status) workflowData.workflow_status_changed_at = new Date();
    }
    const { result: updated, activity } = await prisma.$transaction(async (tx) => activityLog.trackChange(tx, req.user.id, {
      action: 'edit',
      recordType: 'sale',
      refs: async () => ({ inventory: [existing.inventory_id], sales: [req.params.id] }),
      recordId: req.params.id,
    }, async () => {
      // Claim the inventory row first, using the same lock order as the
      // combined transaction-edit route, so the two can't deadlock when they
      // run concurrently against the same purchase.
      const inventoryClaim = await tx.inventory.updateMany({
        where: { id: existing.inventory_id, user_id: req.user.id },
        data: { qty_on_hand: { increment: 0 } },
      });
      if (inventoryClaim.count !== 1) throw requestError(404, 'Inventory not found or access denied');
      if (qtyDiff < 0) {
        const stockClaim = await tx.inventory.updateMany({
          where: { id: existing.inventory_id, qty_on_hand: { gte: -qtyDiff } },
          data: { qty_on_hand: { decrement: -qtyDiff } },
        });
        if (stockClaim.count !== 1) {
          throw requestError(400, 'Insufficient quantity on hand for this update');
        }
      } else if (qtyDiff > 0) {
        await tx.inventory.update({
          where: { id: existing.inventory_id },
          data: { qty_on_hand: { increment: qtyDiff } },
        });
      }

      // Claim the sale version the stock delta above was calculated from. A
      // concurrent edit must not have this write silently re-apply that delta
      // or clobber fields this request never touched.
      const claim = await tx.sales.updateMany({
        where: {
          id: req.params.id, quantity: existing.quantity, inventory: { user_id: req.user.id },
          ...(existing.refunded_qty !== undefined ? { refunded_qty: existing.refunded_qty } : {}),
          ...(existing.restored_qty !== undefined ? { restored_qty: existing.restored_qty } : {}),
        },
        data: {
        unit_price: unit_price !== undefined ? parseFloat(unit_price) : existing.unit_price,
        quantity: newQty,
        status: resolvedStatus,
        ...workflowData,
        commission_fee: commission_fee !== undefined ? parseFloat(commission_fee) : existing.commission_fee,
        sale_shipping: sale_shipping !== undefined ? parseFloat(sale_shipping) : existing.sale_shipping,
        sale_shipping_payment_method_id: sale_shipping_payment_method_id !== undefined ? (sale_shipping_payment_method_id || null) : existing.sale_shipping_payment_method_id,
        platform_id: platform_id !== undefined ? (platform_id || null) : existing.platform_id,
        sale_date: sale_date !== undefined ? (parseLocalDate(sale_date) || existing.sale_date) : existing.sale_date,
        payout_date: payout_date !== undefined ? (payout_date ? parseLocalDate(payout_date) : null) : existing.payout_date,
        taxable: taxable !== undefined ? (taxable === true || taxable === 'true') : existing.taxable,
        sale_tax_collected: sale_tax_collected !== undefined ? parseFloat(sale_tax_collected) : existing.sale_tax_collected,
        customer_tax_exempt: customer_tax_exempt !== undefined ? (customer_tax_exempt === true || customer_tax_exempt === 'true') : existing.customer_tax_exempt,
        exemption_type: exemption_type !== undefined ? (exemption_type || null) : existing.exemption_type,
        tracking_number: tracking_number !== undefined ? (tracking_number || null) : existing.tracking_number,
        }
      });
      if (claim.count !== 1) throw requestError(409, 'Sale changed while saving. Reload and retry.');
      return tx.sales.findUnique({ where: { id: req.params.id } });
    }));

    await publishCalendarFeed(req.user.id);
    // A new tracking number on a cashout sale logged before it shipped: the
    // client asks whether to commit it now (nothing is committed here).
    const trackingAdded = Boolean(tracking_number) && tracking_number !== existing.tracking_number;
    const cashoutCommitPending = trackingAdded ? await pendingCommit.pendingForSale(updated.id) : null;
    // Already committed: the cashout has the old number (or none), so the
    // client offers to send this one.
    const cashoutTrackingChanged = trackingAdded && !cashoutCommitPending
      ? await cashoutCommits.trackingChangedForSale(updated.id, tracking_number) : null;
    res.json({
      ...exactSale(updated),
      activity_id: activity?.id ?? null,
      ...(cashoutCommitPending ? { cashout_commit_pending: cashoutCommitPending } : {}),
      ...(cashoutTrackingChanged ? { cashout_tracking_changed: cashoutTrackingChanged } : {}),
    });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/sales/:id - remove only this sale and restore its stock, preserving the purchase batch
router.delete('/:id', isAuthenticated, async (req, res, next) => {
  try {
    const existing = await prisma.sales.findUnique({ where: { id: req.params.id }, include: { inventory: true } });
    if (!existing || existing.inventory.user_id !== req.user.id) {
      return res.status(404).json({ error: 'Sale not found or access denied' });
    }
    // Snapshotted first (the sale, its refunds, the stock it gives back, any
    // cashout commitment linked to it) so the Activity log can put it back.
    const cashoutWarning = await activeCommitmentWarning([existing.id]);
    const { activity } = await prisma.$transaction(async (tx) => activityLog.trackChange(tx, req.user.id, {
      action: 'delete',
      recordType: 'sale',
      recordId: existing.id,
      productName: existing.inventory.product_name,
      refs: async (t) => ({
        inventory: [existing.inventory_id],
        sales: [existing.id],
        refund: (await t.refund.findMany({ where: { sale_id: existing.id }, select: { id: true } })).map((r) => r.id),
        cashoutCommitment: (await t.cashoutCommitment.findMany({ where: { sale_id: existing.id }, select: { id: true } })).map((c) => c.id),
      }),
    }, async () => {
      const inventory = await tx.inventory.updateMany({
        where: { id: existing.inventory_id, user_id: req.user.id },
        data: { qty_on_hand: { increment: 0 } },
      });
      if (inventory.count !== 1) throw requestError(404, 'Inventory not found or access denied');
      const removed = await tx.sales.deleteMany({
        where: {
          id: existing.id, inventory_id: existing.inventory_id, quantity: existing.quantity,
          ...(existing.refunded_qty !== undefined ? { refunded_qty: existing.refunded_qty } : {}),
          ...(existing.restored_qty !== undefined ? { restored_qty: existing.restored_qty } : {}),
        },
      });
      if (removed.count !== 1) throw requestError(409, 'Sale changed while deleting. Reload and retry.');
      // Units the buyer already sent back, and units a cancel/void/return
      // action already restored, are in stock already; only the units the sale
      // still holds come back now. The sale's refunds are deleted with it.
      const held = statusTransitions.unitsHeld(existing);
      if (held > 0) {
        await tx.inventory.update({
          where: { id: existing.inventory_id },
          data: { qty_on_hand: { increment: held } },
        });
      }
    }));
    await publishCalendarFeed(req.user.id);
    res.json({ success: true, activity_id: activity?.id ?? null, ...(cashoutWarning ? { cashout_warning: cashoutWarning } : {}) });
  } catch (err) {
    next(err);
  }
});

// POST /api/sales/:id/complete - the Dashboard pipeline's "Completed": the
// sale is paid what it was expected to pay out (its price less fees and
// shipping) on paid_date, from whatever step of its path it is on. One
// Activity entry with Undo.
const completeBody = z.object({ paid_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'A paid date (YYYY-MM-DD) is required') }).strict();
router.post('/:id/complete', isAuthenticated, validateBody(completeBody), async (req, res, next) => {
  try {
    const existing = await prisma.sales.findUnique({ where: { id: req.params.id }, include: { inventory: true } });
    if (!existing || existing.inventory.user_id !== req.user.id) {
      return res.status(404).json({ error: 'Sale not found or access denied' });
    }
    const { revenue } = saleEconomics({}, existing);
    const { sales: updated, activity } = await markSalesPaid({
      userId: req.user.id,
      saleIds: [existing.id],
      payoutDate: parseLocalDate(req.body.paid_date),
      payoutAmount: revenue.toFixed(2),
      fromAnyStep: true,
    });
    await publishCalendarFeed(req.user.id);
    res.json({ ...withActions(exactSale(updated[0])), activity_id: activity?.id ?? null });
  } catch (err) {
    next(err);
  }
});

// POST /api/sales/mark-paid-batch - mark several sales paid from one deposit.
// Shared with the MCP mark_sale_paid tool via services/markSalesPaid.js.
router.post('/mark-paid-batch', isAuthenticated, validateBody(markPaidBatch), async (req, res, next) => {
  try {
    const { sale_ids, payout_date, payout_amount, payout_account, payout_reference } = req.body;
    const { sales: updated } = await markSalesPaid({
      userId: req.user.id,
      saleIds: sale_ids,
      payoutDate: parseLocalDate(payout_date),
      payoutAmount: payout_amount,
      payoutAccount: payout_account || null,
      payoutReference: payout_reference || null,
    });
    await publishCalendarFeed(req.user.id);
    res.json(updated.map((sale) => withActions(exactSale(sale))));
  } catch (err) {
    next(err);
  }
});

// POST /api/sales/:id/actions/:action - perform one status-workflow action
router.post('/:id/actions/:action', isAuthenticated, validateBody(statusActionBody), async (req, res, next) => {
  try {
    const { id, action } = req.params;
    const existing = await prisma.sales.findUnique({
      where: { id },
      include: { inventory: true },
    });
    if (!existing || existing.inventory.user_id !== req.user.id) {
      return res.status(404).json({ error: 'Sale not found or access denied' });
    }
    // The sale's own current status decides what it can do, so a client cannot
    // force an action the state does not support. applyTransition re-checks
    // this inside the transaction, against the row it actually claims, which is
    // what makes a concurrent action safe rather than this.
    if (!statusTransitions.isActionAllowed(existing, 'sale', action)) {
      return res.status(409).json({ error: `Action "${action}" is not available for this sale's current status` });
    }

    const payload = { ...statusTransitions.actionPayload(action, req.body), user_id: req.user.id };
    const result = await prisma.$transaction(async (tx) => {
      const transition = await statusTransitions.applyTransition(tx, 'sale', existing, action, payload);
      // Logged in the same transaction, so every action shows in Activity and
      // can be undone from there or from the toast (activity_id below).
      const activity = await activityLog.logStatus(tx, req.user.id, 'sale', existing, transition);
      return { ...transition, activity };
    });

    await publishCalendarFeed(req.user.id);
    // The recomputed actions travel with the record so the client can redraw
    // its buttons without a second request.
    const cashoutCommitPending = action === 'add_outbound_tracking' ? await pendingCommit.pendingForSale(id) : null;
    const cashoutTrackingChanged = action === 'add_outbound_tracking' && !cashoutCommitPending
      ? await cashoutCommits.trackingChangedForSale(id, result.record.tracking_number) : null;
    // Units that won't ship any more but are still committed: the client
    // asks whether to take them off the cashout commitment.
    const cashoutCommitLower = ['cancel_sale', 'void_sale', 'mark_returned'].includes(action)
      ? await cashoutCommits.lowerOfferForSale(id) : null;
    res.json({
      ...withActions(exactSale(result.record)),
      activity_id: result.activity.id,
      ...(cashoutCommitPending ? { cashout_commit_pending: cashoutCommitPending } : {}),
      ...(cashoutTrackingChanged ? { cashout_tracking_changed: cashoutTrackingChanged } : {}),
      ...(cashoutCommitLower ? { cashout_commit_lower: cashoutCommitLower } : {}),
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/sales/:id/track - refresh live carrier status for this sale's tracking number
router.post('/:id/track', isAuthenticated, async (req, res, next) => {
  try {
    const existing = await prisma.sales.findUnique({
      where: { id: req.params.id },
      include: { inventory: true },
    });
    if (!existing || existing.inventory.user_id !== req.user.id) {
      return res.status(404).json({ error: 'Sale not found or access denied' });
    }
    if (!existing.tracking_number) {
      return res.status(400).json({ error: 'No tracking number set for this sale' });
    }

    const rate = await checkTrackingRateLimit(prisma, req.user.id);
    if (!rate.allowed) {
      res.set('Retry-After', String(rate.retryAfterSeconds));
      return res.status(429).json({ error: 'Too many tracking checks. Please try again later.', retryAfterSeconds: rate.retryAfterSeconds });
    }

    // One carrier request for the package, applied to every purchase and sale
    // of this user sharing the number -- not one request per row.
    const shared = await refreshSharedTracking({
      prisma, userId: req.user.id, trackingNumber: existing.tracking_number,
    });
    const updated = shared.sales.find((row) => row.id === req.params.id)
      || { ...existing, tracking_info: shared.tracking_info };
    res.json({ ...withActions(exactSale(updated)), rate_limit: { remaining: rate.remaining, resetAt: rate.resetAt } });
  } catch (err) {
    next(err);
  }
});

// Deleting a purchase or sale here doesn't withdraw its cashout commitment:
// that pledge stays live with the provider. Said in the delete response.
async function activeCommitmentWarning(saleIds) {
  if (!saleIds.length) return null;
  const active = await prisma.cashoutCommitment.findFirst({
    where: { sale_id: { in: saleIds }, status: 'active' },
    include: { connection: true },
  });
  if (!active) return null;
  const name = active.connection?.display_name || active.connection?.provider || 'the cashout';
  return `Your commitment with ${name} is still active: deleting here doesn't withdraw it. Withdraw it in Cashout > Commitments if you're not sending the item.`;
}

module.exports = router;
