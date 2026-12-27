const express = require('express');
const router = express.Router();
const { z } = require('zod');
const prisma = require('../prisma');
const { validateBody } = require('../middleware/validate');
const { createInventory, createInventoryBatch, updateInventory, updateSale, createSale, statusActionBody } = require('../validation/schemas');
const { queueCalendarFeed } = require('../services/calendarFeed');
const { requireOwned, requireStoreAccount, resolveStoreAccountUpdate, checkInOrder } = require('../services/ownership');
const { saleTaxFields } = require('../services/saleTax');
const { withReceiptLink } = require('../services/privateReceipts');
const { checkTrackingRateLimit, refreshSharedTracking } = require('../services/tracking');
const { clearDeliveryRevert } = require('../services/deliveryRevert');
const statusTransitions = require('../services/statusTransitions');
const { changeStatusByTracking } = require('../services/trackingStatusChange');
const { cancelPurchase } = require('../services/cancelPurchase');
const activityLog = require('../services/activityLog');
const { deletedPurchaseRefs } = require('../services/purchaseRefs');
const { editTransaction } = require('../services/transactionEdit');
const pendingCommit = require('../services/cashouts/pendingCommit');
const cashoutCommits = require('../services/cashouts/commits');
const { withExactFields, MAPPINGS } = require('../services/decimalRead');
const { ACCOUNT_SELECT, ownAccount } = require('../services/storeAccounts');
const { checkAmazonOrderNumber, normalizeAmazonOrder } = require('../services/amazonOrderRule');
const linkLogged = require('../services/email/linkLogged');
const clientRequest = require('../services/clientRequest');

// A logged purchase links its email order. Never fails the create.
// Only purchases with an order number can match an email order, so the rest
// skip the lookup (and its round trips) entirely.
const linkEmailOrder = (userId, rows) => linkLogged.linkLoggedPurchases(prisma, userId, rows.filter((r) => r.order_number).map((r) => r.id))
  .catch((err) => console.error('[email] linking a logged purchase failed:', err?.code || err?.name));

const isAuthenticated = (req, res, next) => {
  if (req.user) return next();
  res.status(401).json({ message: 'Unauthorized' });
};

// Parse a YYYY-MM-DD string as local noon to avoid UTC midnight timezone shifts
const { chargeChange } = require('../services/cardCharge');
const parseLocalDate = (str) => {
  if (!str) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return new Date(str + 'T12:00:00.000Z');
  return new Date(str);
};

// Task 8 read cutover: substitute each Decimal column's exact value into its
// paired Float field, for an inventory row and any nested vendor/payment_method/sales.
// `vendor` and a sale's `platform` are both the same Platform model, so both use MAPPINGS.platform.
function exactInventory(item) {
  if (!item) return item;
  // A private receipt is sent as a short-lived signed link (services/privateReceipts.js).
  const result = withReceiptLink(withExactFields(item, MAPPINGS.inventory), 'inventory');
  if (result.vendor) result.vendor = withExactFields(result.vendor, MAPPINGS.platform);
  if (result.payment_method) result.payment_method = withExactFields(result.payment_method, MAPPINGS.paymentMethod);
  if (Array.isArray(result.sales)) result.sales = result.sales.map(sale => {
    const exactSale = withExactFields(sale, MAPPINGS.sales);
    if (exactSale.platform) exactSale.platform = withExactFields(exactSale.platform, MAPPINGS.platform);
    return exactSale;
  });
  return result;
}

// Checkpoint 2: every record a GET returns carries the contextual actions its
// current status allows, so the client never derives them itself and never needs
// a second request after performing one. Computed, never stored.
function withActions(item) {
  if (!item) return item;
  const result = { ...item, allowed_actions: statusTransitions.allowedActions(item, 'inventory') };
  if (Array.isArray(result.sales)) {
    result.sales = result.sales.map((sale) => ({ ...sale, allowed_actions: statusTransitions.allowedActions(sale, 'sale') }));
  }
  return result;
}

// GET all inventory items for current user
router.get('/', isAuthenticated, async (req, res, next) => {
  try {
    const items = await prisma.inventory.findMany({
      where: { user_id: req.user.id },
      select: {
        id: true, product_name: true, category: true, status: true,
        // Status-workflow columns, needed to compute allowed_actions below.
        receiving_status: true, receiving_status_changed_at: true, is_listed: true,
        vendor_id: true, account_id: true, payment_method_id: true,
        purchase_date: true, received_date: true, return_by_date: true,
        refunded_amount: true, refunded_qty: true, cancelled_at: true, cancel_kind: true,
        unit_purchase_cost: true, qty_purchased: true, qty_on_hand: true,
        sales_tax: true, shipping_cost_inbound: true, fees: true,
        cashback_earned: true, cashback_rate: true, gift_card_amount: true,
        unit_purchase_cost_decimal: true, sales_tax_decimal: true, shipping_cost_inbound_decimal: true,
        fees_decimal: true, cashback_earned_decimal: true, cashback_rate_decimal: true, gift_card_amount_decimal: true,
        order_number: true, tracking_number: true, tracking_info: true, receipt_url: true,
        tax_exempt: true, notes: true,
        vendor: { select: { id: true, name: true, type: true } },
        // The store account the purchase was made on (shown on the Statuses board).
        account: ACCOUNT_SELECT,
        payment_method: { select: { id: true, name: true, type: true, default_cashback_rate: true, default_cashback_rate_decimal: true, preset_card_id: true, category_rates: true } },
        sales: {
          select: {
            id: true, platform_id: true, quantity: true, unit_price: true, commission_fee: true,
            sale_shipping: true, sale_shipping_payment_method_id: true, sale_date: true, payout_date: true, status: true,
            refunded_amount: true, refunded_qty: true, restored_qty: true,
            workflow_type: true, workflow_status: true, workflow_status_changed_at: true,
            taxable: true, sale_tax_collected: true, customer_tax_exempt: true, exemption_type: true,
            tracking_number: true, extra_tracking_numbers: true, handoff_tracking_numbers: true, sale_group_id: true,
            // Payout columns on Transactions.
            paid_at: true, paid_amount: true, payout_account: true,
            unit_price_decimal: true, commission_fee_decimal: true, sale_shipping_decimal: true, sale_tax_collected_decimal: true,
            platform: { select: { id: true, name: true, type: true, tax_exempt_place: true } },
            buyer: { select: { id: true, name: true } },
            sale_shipping_payment_method: { select: { id: true, name: true, type: true } },
          }
        },
      },
      orderBy: { purchase_date: 'desc' }
    });
    res.json(items.map((item) => withActions(exactInventory({ ...item, account: ownAccount(item.account, req.user.id) }))));
  } catch (err) {
    next(err);
  }
});

// The inventory row a new purchase is saved as, from a validated create body.
// Shared by POST / (one purchase) and POST /batch (several from one receipt).
function purchaseCreateData(userId, body) {
  const {
    product_name, vendor_id, account_id, payment_method_id, purchase_date, return_by_date,
    unit_purchase_cost, qty_purchased, sales_tax, shipping_cost_inbound, fees,
    gift_card_amount, gift_card_cost, cashback_rate, cashback_earned,
    order_number, tracking_number, category, tax_exempt, status,
  } = body;
  const qty = parseInt(qty_purchased, 10) || 1;
  // A tracking number entered at creation time advances status the same
  // way adding one later does — unless the caller explicitly chose a status.
  // The legacy `status` column keeps the exact values it has always had; the
  // status-workflow columns are written alongside it from the same decision.
  let resolvedStatus = status || 'PURCHASED';
  let workflowData = statusTransitions.legacyReceivingPatch(resolvedStatus);
  if (!status && tracking_number) {
    const advanced = statusTransitions.trackingAttached(
      'inventory',
      { status: resolvedStatus, qty_on_hand: qty, ...workflowData },
      tracking_number,
    );
    if (advanced.legacy_status) resolvedStatus = advanced.legacy_status;
    workflowData = { ...workflowData, ...advanced.data };
  }
  // The receiving status starts its life right now, so the "last status
  // updated" stamp starts with it rather than being NULL until the first
  // action. One clock for the purchase and for any sale created with it, so
  // the two cannot be stamped microseconds apart. A legacy status with no
  // new-column equivalent sets no receiving_status at all, and so gets no
  // stamp either.
  const statusChangedAt = new Date();
  if (workflowData.receiving_status) workflowData.receiving_status_changed_at = statusChangedAt;
  const data = {
    user_id: userId,
    product_name,
    vendor_id: vendor_id || null,
    account_id: account_id || null,
    payment_method_id: payment_method_id || null,
    purchase_date: parseLocalDate(purchase_date) || new Date(),
    return_by_date: return_by_date ? parseLocalDate(return_by_date) : null,
    unit_purchase_cost: parseFloat(unit_purchase_cost) || 0,
    qty_purchased: qty,
    qty_on_hand: qty, // Initialize to purchased qty
    sales_tax: parseFloat(sales_tax) || 0,
    shipping_cost_inbound: parseFloat(shipping_cost_inbound) || 0,
    fees: parseFloat(fees) || 0,
    gift_card_amount: parseFloat(gift_card_amount) || 0,
    // Only meaningful alongside a gift card amount; NULL means not entered.
    gift_card_cost: (parseFloat(gift_card_amount) || 0) > 0 && gift_card_cost != null ? gift_card_cost : null,
    order_number: order_number || null,
    tracking_number: tracking_number || null,
    // A non-null rate marks this purchase as a snapshotted/overridden
    // cashback value. Callers that omit it retain legacy dynamic rates.
    cashback_rate: cashback_rate !== undefined ? parseFloat(cashback_rate) : null,
    cashback_earned: cashback_earned !== undefined ? parseFloat(cashback_earned) || 0 : 0,
    category: category || null,
    tax_exempt: tax_exempt === true || tax_exempt === 'true',
    status: resolvedStatus,
    ...workflowData,
  };
  return { qty, statusChangedAt, data };
}

// POST several purchases from one receipt (Add Transaction with more than one
// item). Every line is its own purchase; they share the store, account, card,
// date and order number, and are saved and logged as one change so a single
// Undo removes the whole receipt. Sales are not recorded here.
router.post('/batch', isAuthenticated, validateBody(createInventoryBatch), async (req, res, next) => {
  try {
    const { items } = req.body;
    const shared = items[0];
    // Order numbers compare in their normalized form ("111 1234567 1234567" is "111-1234567-1234567").
    const same = (key, it) => (key === 'order_number'
      ? (normalizeAmazonOrder(it[key]) ?? (String(it[key] ?? '').trim() || null))
      : (it[key] || null));
    const sameAsFirst = (key) => items.every((it) => same(key, it) === same(key, shared));
    for (const key of ['vendor_id', 'account_id', 'payment_method_id', 'purchase_date', 'order_number']) {
      if (!sameAsFirst(key)) {
        return res.status(400).json({ error: 'Every item on one receipt must have the same store, account, card, date and order number.' });
      }
    }
    const [, , , orderNumber] = await checkInOrder([
      requireOwned('platform', shared.vendor_id, req.user.id, 'Vendor'),
      requireStoreAccount(shared.account_id, shared.vendor_id, req.user.id),
      requireOwned('paymentMethod', shared.payment_method_id, req.user.id, 'Payment method'),
      checkAmazonOrderNumber(prisma, req.user.id, { vendorId: shared.vendor_id, orderNumber: shared.order_number }),
    ]);
    const rows = items.map((it) => purchaseCreateData(req.user.id, { ...it, order_number: orderNumber }).data);
    for (const [i, row] of rows.entries()) Object.assign(row, await chargeChange(prisma, req.user.id, null, row, items[i]));
    const names = [...new Set(rows.map((r) => r.product_name))];
    // The same receipt sent again with its request_id answers with the first save.
    const { result: body, repeated } = await clientRequest.runOnce(prisma, req.user.id, req.body.request_id, 'inventory_batch', async (tx) => {
      const { result: created, activity } = await activityLog.trackChange(tx, req.user.id, {
        action: 'create',
        recordType: 'purchase',
        refs: async (_t, made) => (made ? { inventory: made.map((m) => m.id) } : {}),
        recordId: (made) => made[0].id,
        productName: names.length === 1 ? names[0] : `${names[0]} + ${rows.length - 1} more`,
      }, async () => {
        const made = [];
        // One at a time so the rows keep the receipt's order.
        for (const data of rows) made.push(await tx.inventory.create({ data }));
        return made;
      });
      return { items: created.map((c) => exactInventory(c)), activity_id: activity?.id ?? null };
    });

    if (!repeated) {
      await linkEmailOrder(req.user.id, body.items);
      queueCalendarFeed(req.user.id);
    }
    res.json(body);
  } catch (err) {
    next(err);
  }
});

// POST new inventory explicitly
router.post('/', isAuthenticated, validateBody(createInventory), async (req, res, next) => {
  try {
    // The purchase row itself comes from purchaseCreateData(req.body).
    const {
      vendor_id,
      account_id,
      payment_method_id,
      purchase_date,
      // optional direct sale posting: recorded only when has_sale is true, so
      // sale fields left over from a switched-off "sold" toggle never make a sale
      has_sale,
      sale_price: rawSalePrice,
      payout_date,
      sale_tab,
      cashout_platform_id,
      marketplace_platform_id,
      buyer_id,
      commission_fee,
      sale_shipping,
      sale_shipping_payment_method_id,
      sale_date,
      qty_sold,
      taxable,
      sale_tax_collected,
      customer_tax_exempt,
      exemption_type,
    } = req.body;

    const sale_price = has_sale === true && Number(rawSalePrice) > 0 ? rawSalePrice : null;
    const platform_id = sale_price
      ? (sale_tab === 'marketplace' ? (marketplace_platform_id || null) : (cashout_platform_id || null))
      : null;
    // Every check at once (one round trip), but answered in the order they
    // were always made: purchase checks, then the quantity, then the sale's.
    const purchaseChecks = checkInOrder([
      requireOwned('platform', vendor_id, req.user.id, 'Vendor'),
      requireStoreAccount(account_id, vendor_id, req.user.id),
      requireOwned('paymentMethod', payment_method_id, req.user.id, 'Payment method'),
      checkAmazonOrderNumber(prisma, req.user.id, { vendorId: vendor_id, orderNumber: req.body.order_number }),
    ]);
    const saleChecks = checkInOrder([
      requireOwned('platform', platform_id, req.user.id, 'Sale platform'),
      requireOwned('buyer', buyer_id, req.user.id, 'Buyer'),
      requireOwned('paymentMethod', sale_shipping_payment_method_id, req.user.id, 'Shipping label card'),
    ]);
    saleChecks.catch(() => {}); // answered below, after the quantity check
    const [, , , orderNumber] = await purchaseChecks;
    const { qty, statusChangedAt, data: purchaseData } = purchaseCreateData(req.user.id, { ...req.body, order_number: orderNumber });

    Object.assign(purchaseData, await chargeChange(prisma, req.user.id, null, purchaseData, req.body));

    const saleQty = sale_price ? (parseInt(qty_sold, 10) || qty) : 0;
    if (saleQty > qty) {
      return res.status(400).json({ error: 'Quantity sold cannot exceed quantity purchased' });
    }
    const [salePlatform] = await saleChecks;
    const saleWorkflow = statusTransitions.resolveSaleWorkflow(salePlatform && salePlatform.workflow_preset);

    // Logged as one change (the purchase + any sale recorded with it) so the
    // whole add can be undone. The same request sent again with its
    // request_id answers with the first save instead of saving another.
    const { result: body, repeated } = await clientRequest.runOnce(prisma, req.user.id, req.body.request_id, 'inventory', async (tx) => {
      const { result: inventory, activity } = await activityLog.trackChange(tx, req.user.id, {
        action: 'create',
        recordType: 'purchase',
        // A new purchase has only the sale recorded with it (if any).
        refs: async (t, made) => (made
          ? { inventory: [made.id], sales: sale_price ? (await t.sales.findMany({ where: { inventory_id: made.id }, select: { id: true } })).map((s) => s.id) : [] }
          : {}),
        recordId: (made) => made.id,
      }, async () => {
        const created = await tx.inventory.create({ data: purchaseData });

        if (sale_price) {
          await tx.sales.create({
              data: {
                  inventory_id: created.id,
                  platform_id,
                  buyer_id: buyer_id || null,
                  quantity: saleQty,
                  unit_price: parseFloat(sale_price),
                  commission_fee: parseFloat(commission_fee) || 0,
                  sale_shipping: parseFloat(sale_shipping) || 0,
                  sale_shipping_payment_method_id: sale_shipping_payment_method_id || null,
                  sale_date: parseLocalDate(sale_date || purchase_date) || new Date(),
                  payout_date: payout_date ? parseLocalDate(payout_date) : null,
                  status: 'SOLD',
                  workflow_type: saleWorkflow,
                  workflow_status: statusTransitions.legacyWorkflowStatus('SOLD', saleWorkflow),
                  workflow_status_changed_at: statusChangedAt,
                  ...saleTaxFields(salePlatform, { taxable, customer_tax_exempt, exemption_type }),
                  sale_tax_collected: parseFloat(sale_tax_collected) || 0,
              }
          });
          await tx.inventory.update({
              where: { id: created.id },
              data: { qty_on_hand: qty - saleQty }
          });
        }
        return created;
      });
      return { ...exactInventory(inventory), activity_id: activity?.id ?? null };
    });

    if (!repeated) {
      await linkEmailOrder(req.user.id, [body]);
      queueCalendarFeed(req.user.id);
    }
    res.json(body);
  } catch (err) {
    next(err);
  }
});

// GET distinct product names for autocomplete
router.get('/product-names', isAuthenticated, async (req, res, next) => {
  try {
    const items = await prisma.inventory.findMany({
      where: { user_id: req.user.id },
      select: { product_name: true },
      distinct: ['product_name'],
      orderBy: { product_name: 'asc' },
    });
    res.json(items.map(i => i.product_name));
  } catch (err) { next(err); }
});

// GET most recent inventory item matching a product name added within the last hour
router.get('/recent-by-name', isAuthenticated, async (req, res, next) => {
  try {
    const { product_name } = req.query;
    if (!product_name) return res.json(null);
    const since = new Date(Date.now() - 60 * 60 * 1000);
    const item = await prisma.inventory.findFirst({
      where: {
        user_id: req.user.id,
        product_name: { equals: product_name, mode: 'insensitive' },
        created_at: { gte: since },
      },
      select: {
        unit_purchase_cost: true, qty_purchased: true,
        sales_tax: true, shipping_cost_inbound: true, fees: true,
        gift_card_amount: true, gift_card_cost: true, cashback_rate: true, cashback_earned: true, tax_exempt: true, category: true,
        vendor_id: true, account_id: true, payment_method_id: true,
        unit_purchase_cost_decimal: true, sales_tax_decimal: true, shipping_cost_inbound_decimal: true,
        fees_decimal: true, gift_card_amount_decimal: true, cashback_rate_decimal: true, cashback_earned_decimal: true,
        vendor: { select: { id: true, name: true } },
        payment_method: { select: { id: true, name: true } },
      },
      orderBy: { created_at: 'desc' },
    });
    res.json(item ? exactInventory(item) : null);
  } catch (err) { next(err); }
});

// GET single inventory item by id
router.get('/:id', isAuthenticated, async (req, res, next) => {
  try {
    const item = await prisma.inventory.findUnique({
      where: { id: req.params.id },
      include: {
        vendor: true,
        payment_method: true,
        sales: {
          include: { platform: true, buyer: true }
        }
      }
    });
    if (!item || item.user_id !== req.user.id) return res.status(404).json({ error: 'Not found' });
    res.json(withActions(exactInventory(item)));
  } catch (err) {
    next(err);
  }
});

// PUT - save a purchase and its sales (plus optionally one new sale) atomically
const transactionEditBody = z.object({
  inventory: updateInventory,
  // workflow_status: the sale's step as Statuses shows it (Transactions and the
  // detail window edit this one); checked against the sale's own workflow.
  sales: updateSale.extend({ id: z.string().uuid(), workflow_status: z.string().trim().toUpperCase().optional() }).array().max(500),
  newSale: createSale.omit({ inventory_id: true }).optional(),
});
router.put('/:id/transaction', isAuthenticated, validateBody(transactionEditBody), async (req, res, next) => {
  try {
    // The purchase and every one of its sales, before and after: the detail
    // window saves them together, so they undo together.
    let activity = null;
    // Tracking before the save, to tell which numbers are new (below).
    const before = await prisma.inventory.findUnique({ where: { id: req.params.id }, include: { sales: true } });
    const result = await editTransaction(prisma, req.params.id, req.user.id, req.body, {
      track: async (tx, work) => {
        const tracked = await activityLog.trackChange(tx, req.user.id, {
          action: 'edit',
          recordType: 'purchase',
          // Plus the other items of its sales: they share boxes with these.
          refs: async (t) => {
            const own = await t.sales.findMany({ where: { inventory_id: req.params.id }, select: { id: true, sale_group_id: true } });
            const groups = [...new Set(own.map((s) => s.sale_group_id).filter(Boolean))];
            const siblings = groups.length
              ? await t.sales.findMany({ where: { sale_group_id: { in: groups }, inventory_id: { not: req.params.id }, inventory: { user_id: req.user.id } }, select: { id: true, inventory_id: true } })
              : [];
            return {
              inventory: [...new Set([req.params.id, ...siblings.map((s) => s.inventory_id)])],
              sales: [...own.map((s) => s.id), ...siblings.map((s) => s.id)],
            };
          },
          recordId: req.params.id,
        }, work);
        activity = tracked.activity;
        return tracked.result;
      },
    });
    queueCalendarFeed(req.user.id);
    const cashoutCommitPending = (await transactionCommitPending(req.params.id, before, req.body))
      || (await purchaseCommitPending(req.params.id, before, req.body));
    const cashoutTrackingChanged = cashoutCommitPending ? null : await transactionTrackingChanged(before, req.body);
    res.json({
      ...exactInventory(result),
      activity_id: activity?.id ?? null,
      ...(cashoutCommitPending ? { cashout_commit_pending: cashoutCommitPending } : {}),
      ...(cashoutTrackingChanged ? { cashout_tracking_changed: cashoutTrackingChanged } : {}),
    });
  } catch (err) {
    next(err);
  }
});

// The detail window can add tracking to a sale or to the purchase. Either one
// on a cashout purchase logged before it shipped gets the same commit prompt
// the other screens give (a new sale number first: that's the package to the
// cashout for sure). Nothing is committed here.
async function transactionCommitPending(inventoryId, before, body) {
  const oldSales = new Map((before?.sales || []).map((s) => [s.id, s.tracking_number]));
  for (const sale of body.sales || []) {
    if (sale.tracking_number === undefined || !pendingCommit.newTracking(sale.tracking_number, oldSales.get(sale.id))) continue;
    const pending = await pendingCommit.pendingForSale(sale.id);
    if (pending) return pending;
  }
  return null;
}

// A sale already committed whose tracking number the detail window changed.
async function transactionTrackingChanged(before, body) {
  const oldSales = new Map((before?.sales || []).map((s) => [s.id, s.tracking_number]));
  for (const sale of body.sales || []) {
    const value = sale.tracking_number === undefined ? null : pendingCommit.newTracking(sale.tracking_number, oldSales.get(sale.id));
    if (!value) continue;
    const changed = await cashoutCommits.trackingChangedForSale(sale.id, value);
    if (changed) return changed;
  }
  return null;
}

async function purchaseCommitPending(inventoryId, before, body) {
  const purchaseTracking = pendingCommit.newTracking(body.inventory?.tracking_number, before?.tracking_number);
  return purchaseTracking ? pendingCommit.pendingForPurchase(inventoryId, purchaseTracking) : null;
}

// PUT - update an inventory record
const { cashbackAfterEdit } = require('../services/decimalFinance');
const { nextOnHand, ON_HAND_EDIT_MESSAGE } = require('../services/transactionEdit');
router.put('/:id', isAuthenticated, validateBody(updateInventory), async (req, res, next) => {
  try {
    const existing = await prisma.inventory.findUnique({
      where: { id: req.params.id },
      include: { sales: { select: { quantity: true, refunded_qty: true, restored_qty: true } } },
    });
    if (!existing || existing.user_id !== req.user.id) return res.status(404).json({ error: 'Not found' });

    const {
      product_name,
      unit_purchase_cost,
      qty_purchased,
      qty_on_hand,
      status,
      sales_tax,
      shipping_cost_inbound,
      fees,
      gift_card_amount,
      gift_card_cost,
      order_number,
      tracking_number,
      cashback_rate,
      cashback_earned,
      category,
      vendor_id,
      account_id,
      payment_method_id,
      purchase_date,
      return_by_date,
      tax_exempt,
    } = req.body;

    const data = {};
    await requireOwned('platform', vendor_id, req.user.id, 'Vendor');
    await requireOwned('paymentMethod', payment_method_id, req.user.id, 'Payment method');
    // Units no longer in stock: still held by sales (sold minus units back in
    // stock from them -- refunded, or restored by a cancel/void/return action)
    // plus units sent back to the store. On hand = purchased - this.
    const soldQty = existing.sales.reduce((sum, sale) => sum + statusTransitions.unitsHeld(sale), 0)
      + (existing.refunded_qty || 0);
    // On hand moves by the change in units bought, so a count corrected by
    // hand (Restore stock) survives the edit.
    const requestedQty = qty_purchased !== undefined ? parseInt(qty_purchased, 10) : existing.qty_purchased;
    const onHand = nextOnHand(existing, { purchased: requestedQty });
    if (requestedQty < soldQty || onHand < 0) {
      return res.status(400).json({ error: 'Quantity purchased cannot be lower than units already sold or returned to the store' });
    }
    if (qty_on_hand !== undefined && parseInt(qty_on_hand, 10) !== onHand) {
      return res.status(400).json({ error: ON_HAND_EDIT_MESSAGE });
    }
    if (qty_purchased !== undefined) {
      data.qty_purchased = requestedQty;
      data.qty_on_hand = onHand;
    }
    if (product_name !== undefined)          data.product_name = product_name;
    if (unit_purchase_cost !== undefined)    data.unit_purchase_cost = parseFloat(unit_purchase_cost);
    if (status !== undefined) {
      const refusal = statusTransitions.purchaseStatusRefusal(status, existing.status);
      if (refusal) return res.status(400).json({ error: refusal.message });
      data.status = status;
      if (existing.status?.toUpperCase().includes('PRE') && status === 'On Hand') {
        data.received_date = new Date();
      }
      Object.assign(data, statusTransitions.legacyStatusEditPatch(existing, status));
    }
    if (sales_tax !== undefined)             data.sales_tax = parseFloat(sales_tax) || 0;
    if (shipping_cost_inbound !== undefined) data.shipping_cost_inbound = parseFloat(shipping_cost_inbound) || 0;
    if (fees !== undefined)                  data.fees = parseFloat(fees) || 0;
    if (gift_card_amount !== undefined)      data.gift_card_amount = parseFloat(gift_card_amount) || 0;
    if (gift_card_cost !== undefined)        data.gift_card_cost = gift_card_cost;
    // No gift card used means there is nothing for a gift card cost to describe.
    if (data.gift_card_amount === 0)         data.gift_card_cost = null;
    if (order_number !== undefined)          data.order_number = order_number || null;
    if (tracking_number !== undefined)       data.tracking_number = tracking_number || null;
    // Adding a tracking number for the FIRST time *is* the add_tracking business
    // action, so it is only valid where that action is: a purchase still waiting
    // to arrive. Editing, replacing or clearing a number the purchase already has
    // is deliberately NOT gated -- correcting tracking after delivery has to stay
    // possible. A row with no receiving_status at all (one the backfill could not
    // resolve) is not gated either: there is no stored state to judge it against,
    // and its legacy column must keep advancing exactly as it does today.
    if (tracking_number && !existing.tracking_number && existing.receiving_status
      && !statusTransitions.isActionAllowed(existing, 'inventory', 'add_tracking')) {
      return res.status(400).json({ error: 'A tracking number cannot be added to a purchase that has already been received' });
    }
    // Adding a tracking number to a still-pre-shipment item automatically
    // advances its status — never overrides an explicit status change in the
    // same request, and never touches an item that's already further along.
    // The legacy column advances to exactly the value it always did; the
    // status-workflow column advances alongside it when the row has one.
    if (status === undefined && tracking_number && !existing.tracking_number) {
      const advanced = statusTransitions.trackingAttached('inventory', existing, tracking_number);
      if (advanced.legacy_status) data.status = advanced.legacy_status;
      Object.assign(data, advanced.data);
      // An auto-advance here is a real receiving-status change, so it carries the
      // same "last status updated" stamp an action endpoint would write.
      if (advanced.data.receiving_status) data.receiving_status_changed_at = new Date();
    }
    if (cashback_rate !== undefined)         data.cashback_rate = parseFloat(cashback_rate);
    if (cashback_earned !== undefined)       data.cashback_earned = parseFloat(cashback_earned) || 0;
    if (category !== undefined)              data.category = category || null;
    if (vendor_id !== undefined)             data.vendor_id = vendor_id || null;
    const nextAccountId = await resolveStoreAccountUpdate(existing, { vendor_id, account_id }, req.user.id);
    if (nextAccountId !== undefined)         data.account_id = nextAccountId;
    if (payment_method_id !== undefined)     data.payment_method_id = payment_method_id || null;
    if (purchase_date !== undefined)         data.purchase_date = parseLocalDate(purchase_date);
    if (return_by_date !== undefined)        data.return_by_date = return_by_date ? parseLocalDate(return_by_date) : null;
    if (tax_exempt !== undefined)            data.tax_exempt = tax_exempt === true || tax_exempt === 'true';
    // A saved cashback amount follows a change to what the card was charged.
    const nextCashback = cashbackAfterEdit(existing, data, cashback_earned);
    if (nextCashback !== undefined)          data.cashback_earned = nextCashback;
    Object.assign(data, await chargeChange(prisma, req.user.id, existing, data, req.body));

    // Quantity fields double as the basis for every sale's stock math, so a
    // concurrent sale changing qty_on_hand between the read above and this
    // write must not be silently overwritten.
    const track = (work) => prisma.$transaction((tx) => activityLog.trackChange(tx, req.user.id, {
      action: 'edit',
      recordType: 'purchase',
      refs: async () => ({ inventory: [req.params.id] }),
      recordId: req.params.id,
    }, () => work(tx)));
    const { result: updated, activity } = (qty_purchased !== undefined || qty_on_hand !== undefined)
      ? await track(async (tx) => {
        const claim = await tx.inventory.updateMany({
          where: {
            id: req.params.id, user_id: req.user.id,
            qty_purchased: existing.qty_purchased, qty_on_hand: existing.qty_on_hand,
          },
          data,
        });
        if (claim.count !== 1) throw Object.assign(new Error('Inventory changed while saving. Reload and retry.'), { status: 409 });
        return tx.inventory.findUnique({ where: { id: req.params.id }, include: { vendor: true, payment_method: true } });
      })
      : await track((tx) => tx.inventory.update({
        where: { id: req.params.id },
        data,
        include: { vendor: true, payment_method: true }
      }));
    queueCalendarFeed(req.user.id);
    // A purchase tracking number may be the package going straight to the
    // cashout; the client asks before using it for a commit.
    const purchaseTracking = pendingCommit.newTracking(tracking_number, existing.tracking_number);
    const cashoutCommitPending = purchaseTracking ? await pendingCommit.pendingForPurchase(updated.id, purchaseTracking) : null;
    res.json({
      ...exactInventory(updated),
      activity_id: activity?.id ?? null,
      ...(cashoutCommitPending ? { cashout_commit_pending: cashoutCommitPending } : {}),
    });
  } catch (err) {
    next(err);
  }
});

// DELETE an inventory item (and cascade-delete any linked sales)
router.delete('/:id', isAuthenticated, async (req, res, next) => {
  try {
    const existing = await prisma.inventory.findUnique({ where: { id: req.params.id } });
    if (!existing || existing.user_id !== req.user.id) {
      return res.status(404).json({ error: 'Not found or access denied' });
    }

    // The foreign-key cascade deletes linked sales atomically with inventory
    // in one statement. A failed purchase delete must preserve its entire
    // sale history — a separate manual deleteMany here could otherwise
    // succeed while the inventory delete that follows it fails.
    // Snapshotted first (purchase, sales, their refunds, any cashout
    // commitment linked to a sale) so the Activity log can put it all back.
    const saleIds = (await prisma.sales.findMany({ where: { inventory_id: req.params.id } })).map((sale) => sale.id);
    const cashoutWarning = await activeCommitmentWarning(saleIds);
    const { activity } = await prisma.$transaction((tx) => activityLog.trackChange(tx, req.user.id, {
      action: 'delete',
      recordType: 'purchase',
      recordId: req.params.id,
      productName: existing.product_name,
      refs: (t) => deletedPurchaseRefs(t, req.params.id),
    }, () => tx.inventory.delete({ where: { id: req.params.id } })));

    queueCalendarFeed(req.user.id);
    res.json({ success: true, activity_id: activity?.id ?? null, ...(cashoutWarning ? { cashout_warning: cashoutWarning } : {}) });
  } catch (err) {
    console.error('DELETE inventory error:', err);
    next(err);
  }
});

// POST /api/inventory/tracking-status - change every purchase in one package (same
// tracking number) to one status at once. Skips the ones that can't take it and
// says why; all or none, one Activity entry with one Undo.
router.post('/tracking-status', isAuthenticated, async (req, res, next) => {
  try {
    const result = await changeStatusByTracking(prisma, { kind: 'inventory', userId: req.user.id, body: req.body });
    if (result.changed.length) queueCalendarFeed(req.user.id);
    res.json({ changed: result.changed, skipped: result.skipped, activity_id: result.activity?.id ?? null });
  } catch (err) {
    next(err);
  }
});

// POST /api/inventory/:id/actions/:action - perform one status-workflow action
router.post('/:id/actions/:action', isAuthenticated, validateBody(statusActionBody), async (req, res, next) => {
  try {
    const { id, action } = req.params;
    const existing = await prisma.inventory.findUnique({ where: { id } });
    if (!existing || existing.user_id !== req.user.id) {
      return res.status(404).json({ error: 'Not found or access denied' });
    }
    // The record's own current status decides what it can do, so a client
    // cannot force an action the state does not support. applyTransition
    // re-checks this inside the transaction, against the row it actually
    // claims, which is what makes a concurrent action safe rather than this.
    if (!statusTransitions.isActionAllowed(existing, 'inventory', action)) {
      return res.status(409).json({ error: `Action "${action}" is not available for this purchase's current status` });
    }

    const payload = { ...statusTransitions.actionPayload(action, req.body), user_id: req.user.id };
    const result = await prisma.$transaction(async (tx) => {
      // Cancel may record a refund too; both go in one Activity entry.
      if (action === 'cancel') {
        const { result: cancelled, activity } = await cancelPurchase(tx, req.user.id, existing, { charged: payload.charged });
        return { record: cancelled.record, activity };
      }
      const transition = await statusTransitions.applyTransition(tx, 'inventory', existing, action, payload);
      // Logged in the same transaction, so every action shows in Activity and
      // can be undone from there or from the toast (activity_id below).
      const activity = await activityLog.logStatus(tx, req.user.id, 'inventory', existing, transition);
      return { ...transition, activity };
    });

    queueCalendarFeed(req.user.id);
    // The recomputed actions travel with the record so the client can redraw
    // its buttons without a second request.
    const purchaseTracking = action === 'add_tracking'
      ? pendingCommit.newTracking(result.record.tracking_number, existing.tracking_number) : null;
    const cashoutCommitPending = purchaseTracking ? await pendingCommit.pendingForPurchase(id, purchaseTracking) : null;
    res.json({
      ...withActions(exactInventory(result.record)),
      activity_id: result.activity.id,
      ...(cashoutCommitPending ? { cashout_commit_pending: cashoutCommitPending } : {}),
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/inventory/:id/track - refresh live carrier status for this item's tracking number
router.post('/:id/track', isAuthenticated, async (req, res, next) => {
  try {
    const existing = await prisma.inventory.findUnique({ where: { id: req.params.id } });
    if (!existing || existing.user_id !== req.user.id) {
      return res.status(404).json({ error: 'Not found or access denied' });
    }
    if (!existing.tracking_number) {
      return res.status(400).json({ error: 'No tracking number set for this item' });
    }

    const rate = await checkTrackingRateLimit(prisma, req.user.id);
    if (!rate.allowed) {
      res.set('Retry-After', String(rate.retryAfterSeconds));
      return res.status(429).json({ error: 'Too many tracking checks. Please try again later.', retryAfterSeconds: rate.retryAfterSeconds });
    }

    // Pressing Check Status is the user asking for the delivery to count again:
    // drop any "you reverted this" mark on the package first.
    await clearDeliveryRevert(prisma, req.user.id, existing.tracking_number);
    // One carrier request for the package, applied to every purchase and sale
    // of this user sharing the number -- not one request per row.
    const shared = await refreshSharedTracking({
      prisma, userId: req.user.id, trackingNumber: existing.tracking_number,
    });
    const updated = shared.inventory.find((row) => row.id === req.params.id)
      || { ...existing, tracking_info: shared.tracking_info };
    res.json({ ...withActions(exactInventory(updated)), rate_limit: { remaining: rate.remaining, resetAt: rate.resetAt } });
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

// Shared with the MCP tool for a receipt of several items (routes/mcp.js).
module.exports.purchaseCreateData = purchaseCreateData;
