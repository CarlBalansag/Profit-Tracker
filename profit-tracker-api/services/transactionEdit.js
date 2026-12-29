const { updateInventory, updateSale, createSale } = require('../validation/schemas');
const { requireOwned, resolveStoreAccountUpdate } = require('./ownership');
const statusTransitions = require('./statusTransitions');
const { saleTaxFields } = require('./saleTax');
const { cashbackAfterEdit } = require('./decimalFinance');
const { cleanBoxes, boxesPatch } = require('./saleTracking');
const { CHARGE_FIELDS, chargeChange } = require('./cardCharge');

const fail = (status, message) => Object.assign(new Error(message), { status });
const dateValue = value => value ? new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T12:00:00.000Z` : value) : null;

// Only copies fields the given schema actually declares, so a payload built
// from a wider object (e.g. a sale row that also carries an `id`) can't leak
// extra columns into the write. Money/int fields already arrive coerced by
// zod; dates and the boolish fields still need converting for Prisma.
// A sale's status picked in an edit form. workflow_status is the step Statuses
// shows and must be one of this sale's own workflow (same list as Statuses'
// correct step); an old-vocabulary `status` change (e.g. SHIPPED_OUT) moves it
// too. The old column follows for the statuses both share, as on Statuses.
function saleStatusEdit(existing, sale) {
  const legacyRefusal = sale.status !== undefined && statusTransitions.exceptionStatusRefusal(sale.status, existing.status);
  if (legacyRefusal) throw legacyRefusal;
  const unpaid = statusTransitions.paidStatusRefusal(sale.workflow_status, existing.workflow_status, existing)
    || statusTransitions.paidStatusRefusal(sale.status, existing.status, existing);
  if (unpaid) throw unpaid;
  let target = sale.workflow_status;
  if (target === undefined && sale.status !== undefined && sale.status !== existing.status) {
    target = statusTransitions.legacyWorkflowStatus(sale.status, existing.workflow_type) || undefined;
  }
  if (target === undefined || target === existing.workflow_status) return {};
  const workflow = statusTransitions.resolveSaleWorkflow(existing.workflow_type);
  const valid = [...statusTransitions.SALE_STATUSES_BY_WORKFLOW[workflow], ...statusTransitions.SALE_EXCEPTION_STATUSES];
  if (!valid.includes(target)) throw fail(400, `That status isn't a step for this sale. Pick one of: ${valid.join(', ')}`);
  const refusal = statusTransitions.exceptionStatusRefusal(target, existing.workflow_status);
  if (refusal) throw refusal;
  if (statusTransitions.reopensRestoredSale(existing, { workflow_status: target })) throw fail(409, statusTransitions.REOPEN_REFUSED_MESSAGE);
  return {
    workflow_status: target,
    workflow_status_changed_at: new Date(),
    ...statusTransitions.legacySaleStatusPatch(target),
    ...statusTransitions.leaveExceptionPatch(existing, target),
  };
}

// A sale's tracking from this window, under the rules of its own edit
// (PUT /api/sales/:id): a first number only while the sale awaits shipment,
// which then moves it to Outbound unless this save picked a step itself;
// correcting or clearing a number it already has is always allowed. Boxes are
// cleaned against the number the sale ends up with.
function saleTrackingEdit(existing, sale, data) {
  const patch = {};
  const number = sale.tracking_number === undefined ? undefined : (String(sale.tracking_number || '').trim() || null);
  if (number !== undefined) patch.tracking_number = number;
  const first = number && !existing.tracking_number;
  if (first && existing.workflow_status && !statusTransitions.isActionAllowed(existing, 'sale', 'add_outbound_tracking')) {
    throw fail(400, 'A tracking number cannot be added to a sale that is not awaiting shipment');
  }
  const pickedStep = data.workflow_status !== undefined || (sale.status !== undefined && sale.status !== existing.status);
  if (first && !pickedStep) {
    const advanced = statusTransitions.trackingAttached('sale', existing, number);
    if (advanced.legacy_status) patch.status = advanced.legacy_status;
    Object.assign(patch, advanced.data);
    if (advanced.data.workflow_status) patch.workflow_status_changed_at = new Date();
  }
  const main = number !== undefined ? number : existing.tracking_number;
  const boxes = boxesPatch(existing, { ...sale, tracking_number: number });
  if (main) Object.assign(patch, boxes);
  // No first number: this window has no boxes to save either.
  else for (const key of Object.keys(boxes)) patch[key] = [];
  return patch;
}

// On hand after an edit: today's on hand moved by the change in units bought
// and in units sales hold. Moving it (rather than recomputing purchased minus
// sold) keeps a count the owner corrected by hand. Shared by the purchase
// PUT, this batch edit and MCP update_purchase.
function nextOnHand(existing, { purchased, heldBefore = 0, heldAfter = 0 }) {
  return (Number(existing.qty_on_hand) || 0) + (purchased - (Number(existing.qty_purchased) || 0)) - (heldAfter - heldBefore);
}

// An edit doesn't set on hand; one that sends it must send the value the edit
// leaves (old clients send purchased minus sold, which is that value unless the
// count was corrected). Corrections go through the Restore stock action.
const ON_HAND_EDIT_MESSAGE = 'On-hand quantity follows the quantities in this edit. Use Restore stock to correct the count.';

function writable(data, schema) {
  const result = {};
  for (const key of Object.keys(schema.shape)) {
    if (data[key] === undefined) continue;
    result[key] = key.endsWith('_date') ? dateValue(data[key]) :
      ['tax_exempt', 'taxable', 'customer_tax_exempt'].includes(key) ? data[key] === true || data[key] === 'true' : data[key];
  }
  return result;
}

// Saves a purchase and its sales (plus, optionally, one new sale) in a single
// atomic write so a partial save can never leave quantities inconsistent
// across the batch.
// `options.track(tx, work)`: runs `work` inside this function's transaction,
// so the caller can record what it changed (routes/inventory.js logs it to the
// Activity log). Without it, `work` simply runs.
async function editTransaction(prisma, inventoryId, userId, payload, options = {}) {
  const existing = await prisma.inventory.findUnique({ where: { id: inventoryId } });
  if (!existing || existing.user_id !== userId) throw fail(404, 'Inventory not found or access denied');
  const purchaseRefusal = statusTransitions.purchaseStatusRefusal(payload.inventory?.status, existing.status);
  if (purchaseRefusal) throw purchaseRefusal;
  const newSalePaid = payload.newSale && statusTransitions.paidStatusRefusal(payload.newSale.status);
  if (newSalePaid) throw newSalePaid;
  const ids = payload.sales.map(sale => sale.id);
  if (new Set(ids).size !== ids.length) throw fail(400, 'A sale can only appear once');
  await requireOwned('platform', payload.inventory.vendor_id, userId, 'Vendor');
  await requireOwned('paymentMethod', payload.inventory.payment_method_id, userId, 'Payment method');
  const nextAccountId = await resolveStoreAccountUpdate(existing, payload.inventory, userId);
  let newSalePlatform = null;
  for (const sale of [...payload.sales, ...(payload.newSale ? [payload.newSale] : [])]) {
    const ownedPlatform = await requireOwned('platform', sale.platform_id, userId, 'Sale platform');
    if (sale === payload.newSale) newSalePlatform = ownedPlatform;
    await requireOwned('buyer', sale.buyer_id, userId, 'Buyer');
    await requireOwned('paymentMethod', sale.sale_shipping_payment_method_id, userId, 'Shipping label card');
  }
  return prisma.$transaction(async tx => (options.track || ((t, work) => work()))(tx, async () => {
    // Claim the inventory row before touching anything else, using the same
    // lock order as the standalone sale PUT/POST/DELETE routes, so a
    // concurrent edit elsewhere can't interleave with this batch.
    const claim = await tx.inventory.updateMany({
      where: { id: inventoryId, user_id: userId, qty_purchased: existing.qty_purchased, qty_on_hand: existing.qty_on_hand },
      data: { qty_on_hand: { increment: 0 } },
    });
    if (claim.count !== 1) throw fail(409, 'Inventory changed while saving. Reload and retry.');

    const sales = await tx.sales.findMany({ where: { inventory_id: inventoryId } });
    const byId = new Map(sales.map(sale => [sale.id, sale]));
    for (const sale of payload.sales) {
      if (!byId.has(sale.id)) throw fail(404, 'Sale not found in this transaction');
      if (statusTransitions.reopensRestoredSale(byId.get(sale.id), { status: sale.status })) {
        throw fail(409, statusTransitions.REOPEN_REFUSED_MESSAGE);
      }
    }
    const changes = new Map(payload.sales.map(sale => [sale.id, sale]));
    // A sale can't drop below the units already back in stock from it (sent
    // back by the buyer, or restored by a cancel/void/return action).
    const held = sale => statusTransitions.unitsHeld({ ...sale, quantity: changes.get(sale.id)?.quantity ?? sale.quantity });
    for (const sale of sales) {
      if (held(sale) < 0) throw fail(400, 'A sale quantity cannot be lower than the units already returned to stock');
    }
    // Units out of stock: still held by sales (sold minus units back in stock
    // from them) plus units sent back to the store.
    const heldBefore = sales.reduce((sum, sale) => sum + statusTransitions.unitsHeld(sale), 0);
    const heldAfter = sales.reduce((sum, sale) => sum + held(sale), 0) + (payload.newSale?.quantity ?? 0);
    const sold = heldAfter + (existing.refunded_qty || 0);
    const purchased = payload.inventory.qty_purchased ?? existing.qty_purchased;
    if (sold > purchased) throw fail(400, 'Quantity purchased cannot be lower than units sold or returned to the store');
    const onHand = nextOnHand(existing, { purchased, heldBefore, heldAfter });
    if (onHand < 0) throw fail(400, 'Quantity purchased cannot be lower than units sold or returned to the store');
    if (payload.inventory.qty_on_hand !== undefined && payload.inventory.qty_on_hand !== onHand) {
      throw fail(400, ON_HAND_EDIT_MESSAGE);
    }

    const inventoryData = { ...writable(payload.inventory, updateInventory), qty_purchased: purchased, qty_on_hand: onHand };
    delete inventoryData.account_id;
    for (const key of CHARGE_FIELDS) delete inventoryData[key];
    // Same rule as PUT /api/inventory/:id: no gift card, no gift card cost.
    if (inventoryData.gift_card_amount === 0) inventoryData.gift_card_cost = null;
    if (nextAccountId !== undefined) inventoryData.account_id = nextAccountId;
    // A saved cashback amount follows a change to what the card was charged.
    const nextCashback = cashbackAfterEdit(existing, inventoryData, payload.inventory.cashback_earned);
    if (nextCashback !== undefined) inventoryData.cashback_earned = nextCashback;
    // Same rules as PUT /api/inventory/:id: a first tracking number is only
    // valid while the purchase is still on its way, and it moves the status
    // along unless this save picked a different status itself.
    const firstTracking = payload.inventory.tracking_number && !existing.tracking_number;
    if (firstTracking && existing.receiving_status && !statusTransitions.isActionAllowed(existing, 'inventory', 'add_tracking')) {
      throw fail(400, 'A tracking number cannot be added to a purchase that has already been received');
    }
    if (firstTracking && (payload.inventory.status === undefined || payload.inventory.status === existing.status)) {
      const advanced = statusTransitions.trackingAttached('inventory', existing, payload.inventory.tracking_number);
      if (advanced.legacy_status) inventoryData.status = advanced.legacy_status;
      Object.assign(inventoryData, advanced.data);
      if (advanced.data.receiving_status) inventoryData.receiving_status_changed_at = new Date();
    }
    if (existing.status?.toUpperCase().includes('PRE') && inventoryData.status === 'On Hand') inventoryData.received_date = new Date();
    Object.assign(inventoryData, statusTransitions.legacyStatusEditPatch(existing, payload.inventory.status));
    Object.assign(inventoryData, await chargeChange(tx, userId, existing, inventoryData, payload.inventory));
    await tx.inventory.update({ where: { id: inventoryId }, data: inventoryData });

    for (const sale of payload.sales) {
      const before = byId.get(sale.id);
      const data = { ...writable(sale, updateSale), ...saleStatusEdit(before, sale) };
      Object.assign(data, saleTrackingEdit(before, sale, data));
      const saleClaim = await tx.sales.updateMany({
        where: { id: sale.id, inventory_id: inventoryId, quantity: before.quantity },
        data,
      });
      if (saleClaim.count !== 1) throw fail(409, 'Sale changed while saving. Reload and retry.');
      // The items of one sale share their boxes, as in the sale's own edit.
      if ((sale.extra_tracking_numbers !== undefined || sale.handoff_tracking_numbers !== undefined) && before.sale_group_id) {
        await tx.sales.updateMany({
          where: { sale_group_id: before.sale_group_id, id: { not: before.id }, inventory: { user_id: userId } },
          data: { extra_tracking_numbers: data.extra_tracking_numbers, handoff_tracking_numbers: data.handoff_tracking_numbers },
        });
      }
    }
    if (payload.newSale) {
      // Mirrors routes/sales.js's POST handler: a sale created here (the
      // Transactions page's inline "mark as sold" edit) must get the same
      // workflow_type/workflow_status as one created through the dedicated
      // Record Sale form, or it silently drops out of every Statuses column.
      const workflow_type = statusTransitions.resolveSaleWorkflow(newSalePlatform && newSalePlatform.workflow_preset);
      let resolvedStatus = payload.newSale.status || 'SOLD';
      let workflowData = { workflow_type, workflow_status: statusTransitions.legacyWorkflowStatus(resolvedStatus, workflow_type) };
      if (!payload.newSale.status && payload.newSale.tracking_number) {
        const advanced = statusTransitions.trackingAttached(
          'sale',
          { status: resolvedStatus, quantity: payload.newSale.quantity ?? 1, ...workflowData },
          payload.newSale.tracking_number,
        );
        if (advanced.legacy_status) resolvedStatus = advanced.legacy_status;
        workflowData = { ...workflowData, ...advanced.data };
      }
      // Same as the POST handler: the workflow status starts its life here, so
      // the "last status updated" stamp starts with it instead of staying NULL
      // until this sale's first action.
      if (workflowData.workflow_status) workflowData.workflow_status_changed_at = new Date();
      await tx.sales.create({
        data: {
          ...writable(payload.newSale, createSale),
          ...cleanBoxes(payload.newSale.tracking_number, payload.newSale.extra_tracking_numbers, payload.newSale.handoff_tracking_numbers),
          ...saleTaxFields(newSalePlatform, payload.newSale),
          inventory_id: inventoryId,
          sale_date: dateValue(payload.newSale.sale_date) || new Date(),
          status: resolvedStatus,
          ...workflowData,
        },
      });
    }
    return tx.inventory.findUnique({ where: { id: inventoryId }, include: { sales: true, vendor: true, payment_method: true } });
  }));
}

module.exports = { editTransaction, nextOnHand, ON_HAND_EDIT_MESSAGE };
