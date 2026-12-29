const express = require('express');
const router = express.Router();
const prisma = require('../prisma');
const { validateBody } = require('../middleware/validate');
const { createSaleRequest, createSaleBatch, updateSale, statusActionBody } = require('../validation/schemas');
const crypto = require('crypto');
const { queueCalendarFeed } = require('../services/calendarFeed');
const { requireOwned, checkInOrder } = require('../services/ownership');
const { saleTaxFields } = require('../services/saleTax');
const { checkTrackingRateLimit, refreshSharedTracking, refreshExtraBoxes, refreshOneExtraBox } = require('../services/tracking');
const { clearDeliveryRevert } = require('../services/deliveryRevert');
const { userTime } = require('../services/userTime');
const { isDelivered, stepOf } = require('../services/taxBasis');
const statusTransitions = require('../services/statusTransitions');
const { changeStatusByTracking } = require('../services/trackingStatusChange');
const activityLog = require('../services/activityLog');
const { withExactFields, MAPPINGS } = require('../services/decimalRead');
const { markPaidBatch } = require('../validation/schemas');
const { markSalesPaid, isCompletable } = require('../services/markSalesPaid');
const { Decimal } = require('../services/money');
const { countsAsPurchase, decimal, exactExpectedPayout } = require('../services/decimalFinance');
const { refundSaleInTx } = require('../services/refunds');
const { z } = require('zod');
const pendingCommit = require('../services/cashouts/pendingCommit');
const cashoutCommits = require('../services/cashouts/commits');
const { ACCOUNT_SELECT, ownAccount } = require('../services/storeAccounts');
const clientRequest = require('../services/clientRequest');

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
      include: {
        // The purchase's store and store account (e.g. which Amazon account),
        // shown on Outbound cards on the Statuses board.
        inventory: { include: { vendor: { select: { id: true, name: true } }, account: ACCOUNT_SELECT } },
        platform: true,
        buyer: true,
      },
      orderBy: { sale_date: 'desc' }
    });
    res.json(sales.map((sale) => {
      const exact = exactSale(sale);
      if (exact.inventory) exact.inventory = { ...exact.inventory, account: ownAccount(exact.inventory.account, req.user.id) };
      return withActions(exact);
    }));
  } catch (err) {
    next(err);
  }
});

// A new sale's workflow and stored fields, from the request body. Shared by
// POST / (one item) and POST /batch (several items sold together).
// More boxes: blanks, repeats and the first box's own number left out.
const { cleanBoxes, cleanTracking, boxesPatch } = require('../services/saleTracking');

function saleCreateFields(body, platform) {
  const {
    inventory_id, platform_id, buyer_id, quantity, unit_price, commission_fee, sale_shipping,
    sale_shipping_payment_method_id, sale_date, payout_date, status, taxable, sale_tax_collected,
    customer_tax_exempt, exemption_type, extra_tracking_numbers, handoff_tracking_numbers,
  } = body;
  // A new sale starts unpaid; the payment is recorded with its date and amount.
  const paidRefusal = statusTransitions.paidStatusRefusal(status);
  if (paidRefusal) throw paidRefusal;
  const tracking_number = cleanTracking(body.tracking_number);
  const saleQty = parseInt(quantity, 10) || 1;
  // The platform's preset is copied onto the sale now, so changing that
  // platform's default workflow later never rewrites this sale.
  const workflow_type = statusTransitions.resolveSaleWorkflow(platform && platform.workflow_preset);
  // A tracking number entered at creation time advances status the same
  // way adding one later does — unless the caller explicitly chose a status.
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
  if (workflowData.workflow_status) workflowData.workflow_status_changed_at = new Date();
  return {
    saleQty,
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
      ...saleTaxFields(platform, { taxable, customer_tax_exempt, exemption_type }),
      sale_tax_collected: parseFloat(sale_tax_collected) || 0,
      tracking_number,
      ...cleanBoxes(tracking_number, extra_tracking_numbers, handoff_tracking_numbers),
    },
  };
}

// Takes `qty` units of a purchase out of stock, or refuses if they are no
// longer there (a conditional update, so two sales can't oversell).
async function claimStock(tx, userId, inventoryId, qty) {
  // A cancelled order has nothing to sell, whatever its stock count says.
  const inv = await tx.inventory.findUnique({ where: { id: inventoryId } });
  if (inv && !countsAsPurchase(inv)) throw requestError(400, 'This purchase was cancelled');
  const stockClaim = await tx.inventory.updateMany({
    where: { id: inventoryId, user_id: userId, qty_on_hand: { gte: qty } },
    data: { qty_on_hand: { decrement: qty } },
  });
  if (stockClaim.count !== 1) throw requestError(400, 'Insufficient quantity on hand');
}

// POST /api/sales
router.post('/', isAuthenticated, validateBody(createSaleRequest), async (req, res, next) => {
  try {
    const { inventory_id, platform_id, buyer_id, sale_shipping_payment_method_id } = req.body;
    // Check ownership before opening the transaction. Stock itself is claimed
    // below with a conditional update so concurrent requests cannot oversell.
    // All at once (one round trip); the item's answer still comes first.
    const checks = checkInOrder([
      requireOwned('platform', platform_id, req.user.id, 'Sale platform'),
      requireOwned('buyer', buyer_id, req.user.id, 'Buyer'),
      requireOwned('paymentMethod', sale_shipping_payment_method_id, req.user.id, 'Shipping label card'),
    ]);
    checks.catch(() => {}); // answered below, after the item
    const inv = await prisma.inventory.findUnique({ where: { id: inventory_id } });
    if (!inv || inv.user_id !== req.user.id) {
      return res.status(404).json({ error: 'Inventory not found or access denied' });
    }
    const [platform] = await checks;
    const { saleQty, data } = saleCreateFields(req.body, platform);

    // Logged as one change (the new sale + the stock it took) so it can be
    // undone from the toast or the Activity page. The same sale sent again
    // with its request_id (a double tap, a retry after a lost reply) answers
    // with the first save instead of saving another and taking more stock.
    const { result: body, repeated } = await clientRequest.runOnce(prisma, req.user.id, req.body.request_id, 'sale', async (tx) => {
      const { result: sale, activity } = await activityLog.trackChange(tx, req.user.id, {
        action: 'create',
        recordType: 'sale',
        refs: async (t, created) => ({ inventory: [inventory_id], sales: created ? [created.id] : [] }),
        recordId: (created) => created.id,
      }, async () => {
        await claimStock(tx, req.user.id, inventory_id, saleQty);
        return tx.sales.create({ data });
      });
      return { ...exactSale(sale), activity_id: activity?.id ?? null };
    });

    if (!repeated) queueCalendarFeed(req.user.id);
    res.json(body);
  } catch (err) {
    next(err);
  }
});

// POST /api/sales/batch - several items sold together in one deal (Record
// Sale with more than one item). Each item is its own sale sharing the buyer,
// platform, dates, label card and tracking, tied by one sale_group_id. All
// or nothing: every item's stock is claimed and every sale created in one
// transaction, logged as one change so a single Undo removes the whole sale.
const SALE_SHARED_FIELDS = ['platform_id', 'buyer_id', 'sale_date', 'payout_date', 'sale_shipping_payment_method_id', 'tracking_number', 'extra_tracking_numbers', 'handoff_tracking_numbers', 'taxable', 'customer_tax_exempt', 'exemption_type', 'status'];
router.post('/batch', isAuthenticated, validateBody(createSaleBatch), async (req, res, next) => {
  try {
    const { items } = req.body;
    const shared = items[0];
    const same = (key) => items.every((it) => JSON.stringify(it[key] ?? '') === JSON.stringify(shared[key] ?? ''));
    const mismatch = SALE_SHARED_FIELDS.find((key) => !same(key));
    if (mismatch) {
      return res.status(400).json({ error: 'Every item in one sale must have the same buyer, platform, dates, label card, tracking and tax settings.' });
    }
    const ids = items.map((it) => it.inventory_id);
    if (new Set(ids).size !== ids.length) {
      return res.status(400).json({ error: 'An item is in this sale twice. Use its quantity instead.' });
    }
    // All at once (one round trip); the items' answer still comes first.
    const checks = checkInOrder([
      requireOwned('platform', shared.platform_id, req.user.id, 'Sale platform'),
      requireOwned('buyer', shared.buyer_id, req.user.id, 'Buyer'),
      requireOwned('paymentMethod', shared.sale_shipping_payment_method_id, req.user.id, 'Shipping label card'),
    ]);
    checks.catch(() => {}); // answered below, after the items
    const owned = await prisma.inventory.findMany({ where: { id: { in: ids }, user_id: req.user.id }, select: { id: true, product_name: true } });
    if (owned.length !== ids.length) {
      return res.status(404).json({ error: 'Inventory not found or access denied' });
    }
    const [platform] = await checks;

    const groupId = crypto.randomUUID();
    const rows = items.map((it) => saleCreateFields(it, platform));
    const names = ids.map((id) => owned.find((o) => o.id === id).product_name);
    // The same sale sent again with its request_id answers with the first save.
    const { result: body, repeated } = await clientRequest.runOnce(prisma, req.user.id, req.body.request_id, 'sale_batch', async (tx) => {
      const { result: created, activity } = await activityLog.trackChange(tx, req.user.id, {
        action: 'create',
        recordType: 'sale',
        refs: async (_t, made) => ({ inventory: ids, sales: made ? made.map((m) => m.id) : [] }),
        recordId: (made) => made[0].id,
        productName: `${names[0]} + ${names.length - 1} more`,
      }, async () => {
        const made = [];
        // One at a time, in the order entered.
        for (const { saleQty, data } of rows) {
          await claimStock(tx, req.user.id, data.inventory_id, saleQty);
          made.push(await tx.sales.create({ data: { ...data, sale_group_id: groupId } }));
        }
        return made;
      });
      return { sale_group_id: groupId, items: created.map((c) => exactSale(c)), activity_id: activity?.id ?? null };
    });

    if (!repeated) queueCalendarFeed(req.user.id);
    res.json(body);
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
      sale_date, payout_date, delivered_at, tracking_number, extra_tracking_numbers, handoff_tracking_numbers,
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
    const statusRefusal = status !== undefined && statusTransitions.exceptionStatusRefusal(status, existing.status);
    if (statusRefusal) return res.status(400).json({ error: statusRefusal.message });
    const paidRefusal = statusTransitions.paidStatusRefusal(status, existing.status, existing);
    if (paidRefusal) return res.status(400).json({ error: paidRefusal.message });
    if (delivered_at !== undefined) {
      const refusal = !isDelivered(stepOf(existing)) ? 'Mark this sale delivered first'
        : delivered_at < new Date(sale_date || existing.sale_date).toISOString().slice(0, 10) ? 'The delivery date is before the sale date'
          : delivered_at > (await userTime(prisma, req.user.id, { deviceToday: req.query.today })).today ? 'The delivery date is in the future' : null;
      if (refusal) return res.status(400).json({ error: refusal });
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
    // The items of one sale share their boxes: changing them on one changes
    // them on the rest, in the same change (one Undo).
    const boxes = boxesPatch(existing, req.body);
    const sharesBoxes = extra_tracking_numbers !== undefined || handoff_tracking_numbers !== undefined;
    const boxSiblings = sharesBoxes && existing.sale_group_id
      ? await prisma.sales.findMany({ where: { sale_group_id: existing.sale_group_id, id: { not: existing.id }, inventory: { user_id: req.user.id } }, select: { id: true, inventory_id: true } })
      : [];
    const { result: updated, activity } = await prisma.$transaction(async (tx) => activityLog.trackChange(tx, req.user.id, {
      action: 'edit',
      recordType: 'sale',
      refs: async () => ({
        inventory: [...new Set([existing.inventory_id, ...boxSiblings.map((s) => s.inventory_id)])],
        sales: [req.params.id, ...boxSiblings.map((s) => s.id)],
      }),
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
        ...(delivered_at !== undefined ? { delivered_at: new Date(`${delivered_at}T12:00:00.000Z`) } : {}),
        taxable: taxable !== undefined ? (taxable === true || taxable === 'true') : existing.taxable,
        sale_tax_collected: sale_tax_collected !== undefined ? parseFloat(sale_tax_collected) : existing.sale_tax_collected,
        customer_tax_exempt: customer_tax_exempt !== undefined ? (customer_tax_exempt === true || customer_tax_exempt === 'true') : existing.customer_tax_exempt,
        exemption_type: exemption_type !== undefined ? (exemption_type || null) : existing.exemption_type,
        tracking_number: tracking_number !== undefined ? (tracking_number || null) : existing.tracking_number,
        ...boxes,
        }
      });
      if (claim.count !== 1) throw requestError(409, 'Sale changed while saving. Reload and retry.');
      if (boxSiblings.length) {
        await tx.sales.updateMany({ where: { id: { in: boxSiblings.map((s) => s.id) } }, data: boxes });
      }
      return tx.sales.findUnique({ where: { id: req.params.id } });
    }));

    queueCalendarFeed(req.user.id);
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
    queueCalendarFeed(req.user.id);
    res.json({ success: true, activity_id: activity?.id ?? null, ...(cashoutWarning ? { cashout_warning: cashoutWarning } : {}) });
  } catch (err) {
    next(err);
  }
});

// The Dashboard pipeline's "Completed": the sale is paid the amount received
// on paid_date, from whatever step of its path it is on. Items sold together
// are paid together: the others in its sale group that aren't paid yet come
// along, from one payout with one Undo.
async function salesToComplete(id, userId) {
  const existing = await prisma.sales.findUnique({ where: { id }, include: { inventory: true } });
  if (!existing || existing.inventory.user_id !== userId) throw requestError(404, 'Sale not found or access denied');
  const group = existing.sale_group_id
    ? (await prisma.sales.findMany({ where: { sale_group_id: existing.sale_group_id, id: { not: existing.id }, inventory: { user_id: userId } }, include: { inventory: true, platform: true } }))
      .filter((s) => isCompletable(s))
    : [];
  return [existing, ...group];
}

// GET /api/sales/:id/complete - what it is expected to pay out (price less
// fees and shipping), for the form to show before anything is saved.
router.get('/:id/complete', isAuthenticated, async (req, res, next) => {
  try {
    const sales = await salesToComplete(req.params.id, req.user.id);
    const total = sales.reduce((sum, s) => sum.plus(exactExpectedPayout(s)), new Decimal(0));
    res.json({ expected: total.toFixed(2), count: sales.length });
  } catch (err) {
    next(err);
  }
});

const completeBody = z.object({
  paid_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'A paid date (YYYY-MM-DD) is required'),
  amount: z.string({ required_error: 'The amount received is required', invalid_type_error: 'The amount received is required' }).regex(/^\d{1,10}(\.\d{1,2})?$/, 'The amount received must be a dollar amount'),
}).strict();
router.post('/:id/complete', isAuthenticated, validateBody(completeBody), async (req, res, next) => {
  try {
    const sales = await salesToComplete(req.params.id, req.user.id);
    const { sales: updated, activity } = await markSalesPaid({
      userId: req.user.id,
      saleIds: sales.map((s) => s.id),
      payoutDate: parseLocalDate(req.body.paid_date),
      payoutAmount: req.body.amount,
      fromAnyStep: true,
    });
    queueCalendarFeed(req.user.id);
    res.json({ ...withActions(exactSale(updated[0])), count: updated.length, activity_id: activity?.id ?? null });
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
    queueCalendarFeed(req.user.id);
    res.json(updated.map((sale) => withActions(exactSale(sale))));
  } catch (err) {
    next(err);
  }
});

// Mark Return Received with money given back. Only for a partial return: a
// full return takes the whole sale out of your totals already, and a sale that
// counts nowhere takes no refunds (refunds.js). The returned units, the buyer
// refund and the sale are logged as one change with one Undo.
async function partialReturn(tx, userId, existing, payload) {
  const amount = decimal(payload.refund_amount);
  if (amount.isNegative()) throw requestError(400, 'Refund amount must be zero or more');
  const held = statusTransitions.unitsHeld(existing);
  const quantity = payload.quantity === undefined ? held : Number(payload.quantity);
  if (amount.greaterThan(0) && quantity === held) {
    throw requestError(400, "A full return already takes the whole sale out of your totals, so there's no refund to record");
  }
  const now = new Date();
  const { result: transition, activity } = await activityLog.trackChange(tx, userId, {
    action: 'return',
    recordType: 'sale',
    recordId: existing.id,
    refs: async (t) => ({
      inventory: [existing.inventory_id],
      sales: [existing.id],
      refund: (await t.refund.findMany({ where: { sale_id: existing.id }, select: { id: true } })).map((r) => r.id),
    }),
  }, async () => {
    if (amount.greaterThan(0)) {
      await refundSaleInTx(tx, userId, existing.id, amount, 0, {
        user_id: userId, amount: amount.toFixed(2), quantity: 0, date: now, note: 'Partial return',
      });
    }
    return statusTransitions.applyTransition(tx, 'sale', existing, 'mark_returned', { ...payload, now });
  });
  return { ...transition, activity };
}

// POST /api/sales/tracking-status - change every sale in one package (same
// tracking number) to one status at once. Skips the ones that can't take it and
// says why; all or none, one Activity entry with one Undo.
router.post('/tracking-status', isAuthenticated, async (req, res, next) => {
  try {
    const result = await changeStatusByTracking(prisma, { kind: 'sale', userId: req.user.id, body: req.body });
    if (result.changed.length) queueCalendarFeed(req.user.id);
    res.json({ changed: result.changed, skipped: result.skipped, activity_id: result.activity?.id ?? null });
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
    // Items sold together ship together: tracking added to one goes on the
    // others still waiting to ship, as one change with one Undo.
    const siblings = action === 'add_outbound_tracking' && existing.sale_group_id
      ? (await prisma.sales.findMany({
        where: { sale_group_id: existing.sale_group_id, id: { not: existing.id }, inventory: { user_id: req.user.id } },
        include: { inventory: true },
      })).filter((s) => statusTransitions.isActionAllowed(s, 'sale', action))
      : [];
    const result = await prisma.$transaction(async (tx) => {
      if (action === 'mark_returned' && payload.refund_amount !== undefined && payload.refund_amount !== null && payload.refund_amount !== '') {
        return partialReturn(tx, req.user.id, existing, payload);
      }
      if (siblings.length) {
        const ids = [existing.id, ...siblings.map((s) => s.id)];
        const { result: transition, activity } = await activityLog.trackChange(tx, req.user.id, {
          action: 'edit',
          recordType: 'sale',
          recordId: existing.id,
          refs: async () => ({ sales: ids }),
        }, async () => {
          const first = await statusTransitions.applyTransition(tx, 'sale', existing, action, payload);
          for (const sibling of siblings) await statusTransitions.applyTransition(tx, 'sale', sibling, action, payload);
          return first;
        });
        return { ...transition, activity, group_count: ids.length };
      }
      const transition = await statusTransitions.applyTransition(tx, 'sale', existing, action, payload);
      // Logged in the same transaction, so every action shows in Activity and
      // can be undone from there or from the toast (activity_id below).
      const activity = await activityLog.logStatus(tx, req.user.id, 'sale', existing, transition);
      return { ...transition, activity };
    });

    queueCalendarFeed(req.user.id);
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
      activity_id: result.activity?.id ?? null,
      ...(result.group_count ? { group_count: result.group_count } : {}),
      ...(cashoutCommitPending ? { cashout_commit_pending: cashoutCommitPending } : {}),
      ...(cashoutTrackingChanged ? { cashout_tracking_changed: cashoutTrackingChanged } : {}),
      ...(cashoutCommitLower ? { cashout_commit_lower: cashoutCommitLower } : {}),
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/sales/:id/track - refresh live carrier status for this sale's tracking number.
// With { box: "<number>" } it checks just that extra box of the sale.
router.post('/:id/track', isAuthenticated, async (req, res, next) => {
  try {
    const box = req.body?.box;
    if (box !== undefined && (typeof box !== 'string' || !box.trim())) {
      return res.status(400).json({ error: "box must be one of the sale's extra tracking numbers" });
    }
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
    if (box !== undefined && !(existing.extra_tracking_numbers || []).includes(box.trim())) {
      return res.status(400).json({ error: 'That box is not on this sale' });
    }

    const rate = await checkTrackingRateLimit(prisma, req.user.id);
    if (!rate.allowed) {
      res.set('Retry-After', String(rate.retryAfterSeconds));
      return res.status(429).json({ error: 'Too many tracking checks. Please try again later.', retryAfterSeconds: rate.retryAfterSeconds });
    }

    // Pressing Check Status is the user asking for the delivery to count again:
    // drop any "you reverted this" mark on the package (and the box) first.
    await clearDeliveryRevert(prisma, req.user.id, existing.tracking_number);
    if (box !== undefined) await clearDeliveryRevert(prisma, req.user.id, box.trim());

    if (box !== undefined) {
      const checked = await refreshOneExtraBox({
        prisma, userId: req.user.id, sale: existing, boxNumber: box.trim(),
      });
      const updated = checked.sales.find((row) => row.id === req.params.id) || existing;
      return res.json({
        ...withActions(exactSale(updated)),
        box_info: checked.box_info,
        rate_limit: { remaining: rate.remaining, resetAt: rate.resetAt },
      });
    }

    // More boxes: check each one first, so the first box's check below only
    // marks the sale delivered once every box is.
    if (existing.extra_tracking_numbers?.length) {
      await refreshExtraBoxes(prisma, req.user.id, existing);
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
    select: { connection: { select: { provider: true, display_name: true } } },
  });
  if (!active) return null;
  const name = active.connection?.display_name || active.connection?.provider || 'the cashout';
  return `Your commitment with ${name} is still active: deleting here doesn't withdraw it. Withdraw it in Cashout > Commitments if you're not sending the item.`;
}

module.exports = router;

// Shared with the MCP tool for a sale of several items (routes/mcp.js).
module.exports.saleCreateFields = saleCreateFields;
module.exports.claimStock = claimStock;
